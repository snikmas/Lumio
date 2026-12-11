"""Explicit LangSmith tracing with redacted content and completed-only exports."""

import copy
import json
import logging
import os
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import wraps
from typing import ParamSpec, Protocol, TypedDict, TypeVar, runtime_checkable
from uuid import UUID, uuid4

from langsmith import Client
from langsmith.schemas import RunLikeDict, RunTypeEnum
from urllib3.util.retry import Retry

from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.local_activity import bounded, emit, observer
from study_abroad.infrastructure.provider_usage import validated_usage
from study_abroad.infrastructure.trace_content import redact
from study_abroad.infrastructure.tracing_check import _failure, verify_trace

ENDPOINTS = {
    "us": "https://api.smith.langchain.com",
    "eu": "https://eu.api.smith.langchain.com",
}


@runtime_checkable
class ModelClient(Protocol):
    model: str


class LocalSpan(TypedDict):
    id: str
    models: int


_active: ContextVar[tuple["LangSmithTracing", str, list[RunLikeDict]] | None] = ContextVar(
    "study_abroad_trace", default=None
)
_parent: ContextVar[tuple[UUID, UUID, str] | None] = ContextVar(
    "study_abroad_trace_parent", default=None
)
_export_error: ContextVar[Exception | None] = ContextVar(
    "study_abroad_trace_export_error", default=None
)
_local_parent: ContextVar[LocalSpan | None] = ContextVar("study_abroad_local_span", default=None)
P = ParamSpec("P")
R = TypeVar("R")


def _record_export_error(error: Exception) -> None:
    _export_error.set(error)


logger = logging.getLogger(__name__)
ERROR_CODES = frozenset(
    {
        "search_timeout",
        "search_unavailable",
        "invalid_search_output",
        "source_not_found",
        "source_unavailable",
        "source_intake_mismatch",
        "invalid_research",
        "unsupported_evidence",
        "unsupported_identity",
        "missing_scope",
        "source_scope_mismatch",
        "missing_source",
        "invalid_provenance",
        "stale_evidence",
        "provider_failure",
        "provider_timeout",
        "provider_unavailable",
        "provider_route_guard",
        "provider_auth_unavailable",
        "provider_insufficient_funds",
        "provider_model_unavailable",
        "provider_output_limit",
        "invalid_provider_output",
        "invalid_model_response",
        "invalid_provider_request",
        "development_budget_exceeded",
        "development_budget_unavailable",
        "target_choice_required",
        "target_choice_conflict",
        "draft_conflict",
        "application_storage_error",
        "application_not_found",
        "invalid_arguments",
        "cancelled",
        "cloud_consent_required",
        "turn_limit",
        "context_limit",
        "clarification_required",
    }
)


class _SafeSDKLogs(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = "LangSmith SDK diagnostic; raw details omitted."
        record.args = ()
        record.exc_info = record.exc_text = record.stack_info = None
        return True


_safe_sdk_logs = _SafeSDKLogs()


@dataclass
class Step:
    identifier: UUID = field(default_factory=uuid4)
    started_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    outputs: JsonObject = field(default_factory=dict)
    metadata: JsonObject = field(default_factory=dict)
    failed: bool = False
    capture_content: bool = False
    inputs: JsonObject = field(default_factory=dict)

    local_result: JsonObject | None = None
    local_usage: dict[str, int] | None = None

    def input(self, value: Mapping[str, object]) -> None:
        if self.capture_content:
            self.inputs.update(redact(value))

    def output(self, value: Mapping[str, object]) -> None:
        if self.capture_content:
            self.outputs.update(redact(value))

    def outcome(self, success: bool) -> None:
        self.failed = not success

    def result(self, result: JsonObject) -> None:
        """Retain operational outcomes and, when requested, the redacted tool result."""
        self.output(result)
        self.outcome(result.get("ok") is True)
        if self.failed:
            error = result.get("error") or {}
            assert isinstance(error, dict)
            self.error(error.get("code"))
        if observer.get() is not None:
            self.local_result = bounded(result)
        data = result.get("data") or {}
        assert isinstance(data, dict)
        if type(data.get("saved")) is bool:
            self.outputs["saved"] = data["saved"]
        draft = data.get("draft", {})
        assert isinstance(draft, dict)
        for key in ("requirements", "evidence", "source_gaps"):
            value = draft.get(key)
            if isinstance(value, list):
                self.outputs[key + "_count"] = len(value)
        sources = data.get("sources")
        if isinstance(sources, list):
            self.outputs["evidence_count"] = len(sources)
        for key in ("total_count", "returned_count"):
            if type(data.get(key)) is int:
                self.outputs[key] = data[key]
        provenance = data.get("provenance", {})
        assert isinstance(provenance, dict)
        mode = provenance.get("mode")
        if mode in {"fixture", "live"}:
            self.outputs["source_mode"] = mode

    def error(self, code: object) -> None:
        self.metadata["error_code"] = (
            code if isinstance(code, str) and code in ERROR_CODES else "operation_failed"
        )

    def usage(self, usage: object, *, format: str = "omp") -> None:
        counters = validated_usage(usage, format=format)
        self.local_usage = counters
        # Preserve the remote metadata contract without exporting raw payloads.
        if "input_tokens" not in counters or "output_tokens" not in counters:
            return
        incoming, output = counters["input_tokens"], counters["output_tokens"]
        self.metadata["usage_metadata"] = {
            "input_tokens": incoming,
            "output_tokens": output,
            "total_tokens": incoming + output,
            **(
                {"input_token_details": {"cache_read": counters["cached_input_tokens"]}}
                if "cached_input_tokens" in counters
                else {}
            ),
        }


class LangSmithTracing:
    def __init__(
        self, client: Client | None, project: str, *, capture_content: bool = False
    ) -> None:
        self.client = client
        self.project = project
        self.last_run_id: UUID | None = None
        self.last_run_start: datetime | None = None
        self.failed = False
        self.capture_content = capture_content

    @classmethod
    def configured(
        cls, *, project: str | None = None, region: str | None = None, capture_content: bool = False
    ) -> "LangSmithTracing":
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
        tracing = cls(None, project, capture_content=capture_content)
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
                auto_batch_tracing=False,
                hide_inputs=not capture_content,
                hide_outputs=False,
                hide_metadata=False,
                omit_traced_runtime_info=True,
                timeout_ms=5000,
                retry_config=Retry(total=0),
                # batch_ingest_runs reports transport errors via callback, not raises.
                tracing_error_callback=_record_export_error,
            )
        except Exception:
            raise ValueError("LangSmith configuration failed; check local setup.") from None
        tracing.client = client
        return tracing

    def _failed(self) -> None:
        if not self.failed:
            logger.warning("LangSmith export failed; application work is retained.")
        self.failed = True

    def _export(self, records: list[RunLikeDict]) -> None:
        # One completed tree, never an upload of a start followed by a losable patch.
        # The SDK batch endpoint upserts by stable run ID. Retry telemetry only.
        for attempt in range(3):
            token = _export_error.set(None)
            try:
                assert self.client is not None
                self.client.batch_ingest_runs(create=copy.deepcopy(records))
                error = _export_error.get()
                if error is not None:
                    raise error
                return
            except Exception as error:
                _, retry = _failure(error)
                if not retry or attempt == 2:
                    self._failed()
                    return
                time.sleep(0.5 * (attempt + 1))
            finally:
                _export_error.reset(token)

    @contextmanager
    def turn(
        self, identifier: str, *, inputs: Mapping[str, object] | None = None
    ) -> Iterator[Step]:
        records: list[RunLikeDict] = []
        token = _active.set((self, str(UUID(identifier)), records))
        parent = _parent.set(None)
        try:
            with trace_step("chat.turn") as step:
                step.input(inputs or {})
                self.last_run_id = step.identifier
                self.last_run_start = step.started_at
                yield step
        finally:
            _parent.reset(parent)
            _active.reset(token)
            self._export(sorted(records, key=lambda record: record["dotted_order"]))

    def verify(self) -> str:
        """Read back a synthetic run; enqueueing alone is not connection evidence."""
        if self.last_run_id is None or self.last_run_start is None:
            raise ValueError("Create a synthetic trace before checking the connection.")
        assert self.client is not None
        return verify_trace(self.client, self.project, self.last_run_id, self.last_run_start)


@contextmanager
def _recorded_step(
    name: str,
    run_type: str = "chain",
    *,
    provider: str | None = None,
    model: str | None = None,
    inputs: Mapping[str, object] | None = None,
) -> Iterator[Step]:
    step = Step()
    active = _active.get()
    if active is None:
        yield step
        return
    recorder, thread_id, records = active
    step.capture_content = recorder.capture_content
    step.input(inputs or {})
    parent = _parent.get()
    start = step.started_at
    order = start.strftime("%Y%m%dT%H%M%S%fZ") + str(step.identifier)
    trace_id = parent[0] if parent else step.identifier
    dotted_order = parent[2] + "." + order if parent else order
    metadata = {
        "thread_id": thread_id,
        "content": "redacted" if recorder.capture_content else "omitted",
        "trace_version": 2,
    }
    if provider and model:
        metadata.update(ls_provider=provider, ls_model_name=model)
    token = _parent.set((trace_id, step.identifier, dotted_order))
    try:
        yield step
    except BaseException as error:
        step.failed = True
        step.error(getattr(error, "code", None))
        raise
    finally:
        _parent.reset(token)
        records.append(
            {
                "name": name,
                "run_type": RunTypeEnum(run_type),
                "inputs": step.inputs,
                "id": step.identifier,
                "trace_id": trace_id,
                "parent_run_id": parent[1] if parent else None,
                "dotted_order": dotted_order,
                "start_time": start,
                "end_time": datetime.now(UTC),
                "session_name": recorder.project,
                "outputs": {**step.outputs, "success": not step.failed},
                "error": str(step.metadata.get("error_code", "operation_failed"))
                if step.failed
                else None,
                "extra": {"metadata": {**metadata, **step.metadata}},
            }
        )


@contextmanager
def trace_step(
    name: str,
    run_type: str = "chain",
    *,
    provider: str | None = None,
    model: str | None = None,
    inputs: Mapping[str, object] | None = None,
) -> Iterator[Step]:
    """Observe lifecycle locally without enabling content export or remote tracing."""
    kind = "model" if run_type == "llm" else run_type
    interested = observer.get() is not None and kind in {"model", "tool"}
    parent = _local_parent.get()
    span: LocalSpan = {"id": str(uuid4()), "models": 0}
    if interested and kind == "model" and parent is not None:
        parent["models"] += 1
    event = {
        "kind": kind,
        "name": name,
        "provider": provider,
        "model": model,
        "span": span["id"],
        "parent": parent["id"] if parent else None,
    }
    started = time.monotonic()
    token = _local_parent.set(span) if interested else None
    step = None
    try:
        if interested:
            emit({**event, "phase": "start"})
        with _recorded_step(name, run_type, provider=provider, model=model, inputs=inputs) as step:
            yield step
    except BaseException as error:
        if interested:
            code = getattr(error, "code", None)
            emit(
                {
                    **event,
                    "phase": "error",
                    "code": code if code in ERROR_CODES else "operation_failed",
                    "duration": max(0, time.monotonic() - started),
                    "leaf": kind == "model" and span["models"] == 0,
                    "usage": step.local_usage if step else None,
                }
            )
        raise
    else:
        if interested:
            data = (step.local_result or {}).get("data") or {}
            assert isinstance(data, dict)
            count = data.get("returned_count")
            emit(
                {
                    **event,
                    "phase": "error" if step.failed else "finish",
                    "code": step.metadata.get("error_code"),
                    "duration": max(0, time.monotonic() - started),
                    "leaf": kind == "model" and span["models"] == 0,
                    "usage": step.local_usage,
                    **({"count": count} if type(count) is int and count >= 0 else {}),
                }
            )
    finally:
        if token is not None:
            _local_parent.reset(token)


def traced(
    name: str,
    run_type: str = "chain",
    *,
    provider: str | None = None,
    model: str | Callable[[ModelClient], str] | None = None,
) -> Callable[[Callable[P, R]], Callable[P, R]]:
    """Capture explicit provider payloads only when chat content tracing is selected."""

    def decorate(function: Callable[P, R]) -> Callable[P, R]:
        @wraps(function)
        def wrapped(*args: P.args, **kwargs: P.kwargs) -> R:
            if callable(model):
                client = args[0]
                assert isinstance(client, ModelClient)
                selected_model: str | None = model(client)
            else:
                selected_model = model
            with trace_step(name, run_type, provider=provider, model=selected_model) as step:
                try:
                    if run_type == "llm" and step.capture_content:
                        step.input(
                            {
                                "messages": [
                                    {"role": "system", "content": kwargs.get("system_prompt", "")},
                                    {
                                        "role": "user",
                                        "content": json.dumps(kwargs.get("payload", {})),
                                    },
                                ]
                            }
                        )
                    result = function(*args, **kwargs)
                    if run_type == "llm" and step.capture_content:
                        step.output(
                            {"messages": [{"role": "assistant", "content": json.dumps(result)}]}
                        )
                    return result
                finally:
                    if run_type == "llm" and args:
                        step.usage(
                            getattr(args[0], "last_usage", None),
                            format=getattr(args[0], "usage_format", "omp"),
                        )

        return wrapped

    return decorate
