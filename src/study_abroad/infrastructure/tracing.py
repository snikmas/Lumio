"""Opt-in LangSmith operational traces. Never capture function arguments or results."""

import logging
import os
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import wraps
from uuid import UUID, uuid4

from langsmith import Client
from urllib3.util.retry import Retry

ENDPOINTS = {
    "us": "https://api.smith.langchain.com",
    "eu": "https://eu.api.smith.langchain.com",
}
_active = ContextVar("study_abroad_trace", default=None)
_parent = ContextVar("study_abroad_trace_parent", default=None)
logger = logging.getLogger(__name__)


class _SafeSDKLogs(logging.Filter):
    def filter(self, record):
        record.msg = "LangSmith SDK diagnostic; raw details omitted."
        record.args = ()
        record.exc_info = record.exc_text = record.stack_info = None
        return True


_safe_sdk_logs = _SafeSDKLogs()


@dataclass
class Step:
    identifier: UUID = field(default_factory=uuid4)
    outputs: dict = field(default_factory=dict)
    metadata: dict = field(default_factory=dict)
    failed: bool = False

    def outcome(self, success: bool):
        self.failed = not success

    def usage(self, usage):
        names = ("input", "output", "cacheRead", "cacheWrite")
        if not isinstance(usage, dict) or any(
            type(usage.get(key)) is not int or usage[key] < 0 for key in names
        ):
            return
        incoming = usage["input"] + usage["cacheRead"] + usage["cacheWrite"]
        self.metadata["usage_metadata"] = {
            "input_tokens": incoming,
            "output_tokens": usage["output"],
            "total_tokens": incoming + usage["output"],
            "input_token_details": {"cache_read": usage["cacheRead"]},
        }


class LangSmithTracing:
    def __init__(self, client, project: str):
        self.client = client
        self.project = project
        self.last_run_id = None
        self.failed = False

    @classmethod
    def configured(cls, *, project: str | None = None, region: str | None = None):
        project = project or os.environ.get("LANGSMITH_PROJECT", "study-abroad-dev")
        if region is None:
            endpoint = os.environ.get("LANGSMITH_ENDPOINT", ENDPOINTS["us"])
            region = next((key for key, value in ENDPOINTS.items() if value == endpoint), None)
        if not project or len(project) > 100 or any(ord(c) < 32 for c in project):
            raise ValueError("Choose a LangSmith project name of 1 to 100 characters.")
        if region not in ENDPOINTS:
            raise ValueError("Choose LangSmith region us or eu.")
        if not os.environ.get("LANGSMITH_API_KEY", "").strip():
            raise ValueError("Set LANGSMITH_API_KEY locally before enabling tracing.")
        tracing = cls(None, project)
        # The SDK logs raw transport exceptions before its failure callback.
        # Both its client and background exporter use the langsmith.client logger.
        logger_names = {
            "langsmith.client",
            "langsmith._base_client",
            "langsmith._response",
            *[name for name in logging.Logger.manager.loggerDict if name.startswith("langsmith.")],
        }
        for name in logger_names:
            logging.getLogger(name).addFilter(_safe_sdk_logs)
        try:
            # SDK handles the environment credential; no secret files or profile auth.
            client = Client(
                api_url=ENDPOINTS[region],
                profile_config_path="/dev/null",
                tracing_mode="langsmith",
                otel_enabled=False,
                tracing_sampling_rate=1.0,
                auto_batch_tracing=True,
                hide_inputs=True,
                hide_outputs=False,
                hide_metadata=False,
                omit_traced_runtime_info=True,
                timeout_ms=2000,
                retry_config=Retry(total=0),
                tracing_error_callback=lambda _error: tracing._failed(),
            )
        except Exception:
            raise ValueError("LangSmith configuration failed; check local setup.") from None
        tracing.client = client
        return tracing

    def _failed(self):
        if not self.failed:
            logger.warning("LangSmith export failed; application work is retained.")
        self.failed = True

    def _call(self, operation, *args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except Exception:
            self._failed()
            return None

    @contextmanager
    def turn(self, identifier: str):
        token = _active.set((self, str(UUID(identifier))))
        parent = _parent.set(None)
        try:
            with trace_step("chat.turn") as step:
                self.last_run_id = step.identifier
                yield step
        finally:
            _parent.reset(parent)
            _active.reset(token)
            self._call(self.client.flush, timeout=3)

    def verify(self):
        """Read back a synthetic run; enqueueing alone is not connection evidence."""
        if self.last_run_id is None:
            raise ValueError("Create a synthetic trace before checking the connection.")
        try:
            run = self.client.read_run(self.last_run_id, load_child_runs=True)
            if run.end_time is None or not run.child_runs:
                raise ValueError("Trace is incomplete.")
            return self.client.get_run_url(run=run, project_name=self.project)
        except Exception:
            raise ValueError(
                "LangSmith trace read-back failed; check the key, project and region."
            ) from None


@contextmanager
def trace_step(name: str, run_type="chain", *, provider=None, model=None):
    step = Step()
    active = _active.get()
    if active is None:
        yield step
        return
    recorder, thread_id = active
    parent = _parent.get()
    start = datetime.now(UTC)
    order = start.strftime("%Y%m%dT%H%M%S%fZ") + str(step.identifier)
    trace_id = parent[0] if parent else step.identifier
    dotted_order = parent[2] + "." + order if parent else order
    metadata = {"thread_id": thread_id, "content": "omitted", "trace_version": 1}
    if provider and model:
        metadata.update(ls_provider=provider, ls_model_name=model)
    recorder._call(
        recorder.client.create_run,
        name=name,
        run_type=run_type,
        inputs={},
        id=step.identifier,
        trace_id=trace_id,
        parent_run_id=parent[1] if parent else None,
        dotted_order=dotted_order,
        start_time=start,
        project_name=recorder.project,
        extra={"metadata": metadata},
    )
    token = _parent.set((trace_id, step.identifier, dotted_order))
    try:
        yield step
    except BaseException:
        step.failed = True
        raise
    finally:
        _parent.reset(token)
        recorder._call(
            recorder.client.update_run,
            step.identifier,
            end_time=datetime.now(UTC),
            outputs={"success": not step.failed, **step.outputs},
            error="operation_failed" if step.failed else None,
            trace_id=trace_id,
            dotted_order=dotted_order,
            extra={"metadata": {**metadata, **step.metadata}},
        )


def traced(name: str, run_type="chain", *, provider=None, model=None):
    """Only static operation names and numeric provider usage leave this decorator."""

    def decorate(function):
        @wraps(function)
        def wrapped(*args, **kwargs):
            with trace_step(name, run_type, provider=provider, model=model) as step:
                try:
                    return function(*args, **kwargs)
                finally:
                    if run_type == "llm" and args:
                        step.usage(getattr(args[0], "last_usage", None))

        return wrapped

    return decorate
