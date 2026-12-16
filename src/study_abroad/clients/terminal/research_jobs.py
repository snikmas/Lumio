"""Local research job controls and the single workspace worker."""

from __future__ import annotations

import argparse
import json
import os
import signal
import threading
from pathlib import Path
from types import FrameType
from typing import Literal

from pydantic import TypeAdapter

from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_recovery import rule_for
from study_abroad.application.preparation_views import PreparationControlResult
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.application.research_jobs import (
    SHIPPED_FIXTURES,
    ResearchConfiguration,
    ResearchJobs,
)


def add_research_job_commands(
    commands: argparse._SubParsersAction[argparse.ArgumentParser],
) -> None:
    control = commands.add_parser("research-job", help="Durable local research controls")
    control.add_argument(
        "operation", choices=("enqueue", "list", "show", "cancel", "retry", "answer", "save")
    )
    control.add_argument("job_id", nargs="?")
    control.add_argument("--workspace", type=Path, required=True)
    control.add_argument("--chat-id", help="Origin chat/workflow namespace UUID")
    control.add_argument("--action-id", help="Stable unique ID for safe mutation replay")
    control.add_argument("--input-file", type=Path, help="JSON inspection request (enqueue only)")
    control.add_argument("--workflow-id")
    control.add_argument("--workflow-revision", type=int)
    control.add_argument("--expected-attempt", type=int, help="Displayed job attempt for answer")
    control.add_argument("--question-revision", type=int, help="Displayed question revision")
    control.add_argument("--answer", help="Exact clarification answer; queues continuation")
    control.add_argument(
        "--provider",
        choices=("fixture", "codex-subscription", "codex-subscription-sol", "deepseek"),
        default="fixture",
    )
    control.add_argument("--fixtures", type=Path)
    control.add_argument("--source-host", action="append")
    control.add_argument("--search-provider", choices=("none", "deepseek"), default="none")
    worker = commands.add_parser(
        "research-worker", help="Run the local research queue independently"
    )
    worker.add_argument("--workspace", type=Path, required=True)
    worker.add_argument(
        "--once", action="store_true", help="Reconcile recovery and execute at most one queued job"
    )
    worker.add_argument("--poll-seconds", type=float, default=2)
    worker.add_argument(
        "--fixtures", type=Path, help="Matching shipped fixture directory for a relocated workspace"
    )
    worker.add_argument(
        "--provider",
        choices=("fixture", "codex-subscription", "codex-subscription-sol", "deepseek"),
        default="fixture",
        help="Execution mode (default: offline fixture); live jobs remain held until selected.",
    )
    worker.add_argument("--source-host", action="append")
    worker.add_argument("--search-provider", choices=("none", "deepseek"), default="none")
    worker.add_argument("--supervised-ready-fd", type=int, help=argparse.SUPPRESS)


def _supervised_status(state: str | None, code: str | None = None) -> None:
    if state not in (
        "running",
        "completed",
        "awaiting_clarification",
        "failed",
        "interrupted",
        "cancelled",
    ):
        state = "failed"
    event = {"research_worker": state}
    if code:
        event["error_code"] = (
            code
            if code in ("job_corrupt", "worker_busy") or rule_for(code).category != "unknown"
            else "unknown_error"
        )
    print(json.dumps(event), flush=True)


def _poll_retry(attempt: int) -> None:
    print(
        json.dumps(
            {
                "research_worker": "waiting",
                "error_code": "storage_busy",
                "retry": attempt,
                "max_retries": 2,
            }
        ),
        flush=True,
    )


def run_research_jobs(args: argparse.Namespace) -> None:
    result: OperationResult[ResearchJobData] | PreparationControlResult
    fixtures = getattr(args, "fixtures", None)
    if fixtures is None:
        jobs = ResearchJobs(args.workspace)
    else:
        jobs = ResearchJobs(args.workspace, fixtures_dir=fixtures)
    if args.command == "research-worker":
        active_provider = TypeAdapter(
            Literal["fixture", "codex-subscription", "codex-subscription-sol", "deepseek"]
        ).validate_python(getattr(args, "provider", None) or "fixture")
        active_fixtures = fixtures
        if active_provider == "fixture" and active_fixtures is None:
            active_fixtures = Path(__file__).resolve().parents[4].joinpath(*SHIPPED_FIXTURES)
        jobs.worker_configuration = ResearchConfiguration.capture(
            args.workspace,
            provider=active_provider,
            fixtures=active_fixtures,
            source_hosts=getattr(args, "source_host", None),
            search_provider=getattr(args, "search_provider", "none"),
        )
        if not 0.1 <= args.poll_seconds <= 60:
            raise ValueError("Worker poll interval must be between 0.1 and 60 seconds.")
        if args.once:
            try:
                result = jobs.run_once()
            except PreparationWorkflowError as error:
                failed: OperationResult[ResearchJobData] = {
                    "ok": False,
                    "error": {"code": error.code, "message": str(error)},
                }
                result = failed
            print(json.dumps(result, ensure_ascii=False))
            if not result["ok"]:
                raise SystemExit(1)
            return
        stop = threading.Event()

        def poll_wait(delay: float) -> None:
            stop.wait(delay)

        def shutdown(_signum: int, _frame: FrameType | None) -> None:
            stop.set()
            # The current in-flight call may finish; later graph boundaries stop.
            jobs.shutdown_requested = True

        previous = {s: signal.signal(s, shutdown) for s in (signal.SIGINT, signal.SIGTERM)}
        ready_fd = getattr(args, "supervised_ready_fd", None)
        supervised = ready_fd is not None
        try:
            # Hold one ownership lock across polling as well as execution.
            with jobs.worker_lock():
                jobs._poll_storage_operation(
                    jobs._recover, poll_retry_wait=poll_wait, on_poll_retry=_poll_retry
                )
                if stop.is_set():
                    return
                if ready_fd is not None:
                    os.write(ready_fd, b"ready\n")
                    os.close(ready_fd)
                    ready_fd = None
                while not stop.is_set():
                    if supervised:
                        result = jobs._run_once_locked(
                            on_running=lambda: _supervised_status("running"),
                            poll_retry_wait=poll_wait,
                            on_poll_retry=_poll_retry,
                        )
                    else:
                        result = jobs._run_once_locked(
                            poll_retry_wait=poll_wait, on_poll_retry=_poll_retry
                        )
                    data = result.get("data", {})
                    if not supervised:
                        print(json.dumps(result, ensure_ascii=False), flush=True)
                    elif not data.get("idle"):
                        code = data.get("error_code") or result.get("error", {}).get("code")
                        assert code is None or isinstance(code, str)
                        _supervised_status(data.get("state"), code)
                    if data.get("idle"):
                        stop.wait(args.poll_seconds)
        except PreparationWorkflowError as error:
            if ready_fd is not None and error.code == "worker_busy":
                os.write(ready_fd, b"busy\n")
            raise
        finally:
            if ready_fd is not None:
                os.close(ready_fd)
            for sig, handler in previous.items():
                signal.signal(sig, handler)
        return
    request = None
    if args.operation == "enqueue":
        jobs.configuration = ResearchConfiguration.capture(
            args.workspace,
            provider=args.provider,
            fixtures=args.fixtures,
            source_hosts=args.source_host,
            search_provider=args.search_provider,
        )
        if args.input_file:
            if args.input_file.stat().st_size > 500_000:
                raise ValueError("Research request exceeds the input limit.")
            request = json.loads(args.input_file.read_text(encoding="utf-8"))
    if args.operation == "save":
        result = jobs.save_preview(args.job_id, action_id=args.action_id)
    elif args.operation == "answer":
        from study_abroad.application.research_job_contracts import ResearchJobControl

        control = ResearchJobControl(
            action="answer",
            job_id=args.job_id,
            expected_attempt=args.expected_attempt,
            workflow_revision=args.workflow_revision,
            question_revision=args.question_revision,
            answer=args.answer,
        )
        result = jobs.answer(
            args.chat_id,
            action_id=args.action_id,
            **control.model_dump(exclude_none=True, exclude={"action"}),
        )
    else:
        result = jobs.perform(
            args.operation,
            chat_id=args.chat_id,
            job_id=args.job_id,
            action_id=args.action_id,
            request=request,
            workflow_id=args.workflow_id,
            workflow_revision=args.workflow_revision,
        )
    print(json.dumps(result, ensure_ascii=False))
    if not result["ok"]:
        raise SystemExit(1)
