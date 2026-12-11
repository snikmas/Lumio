"""Opt-in local activity, independent of remote tracing and provider diagnostics."""

import json
import os
import re
import unicodedata
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from itertools import islice
from typing import BinaryIO, TypedDict, overload

from pydantic import ConfigDict, JsonValue, TypeAdapter, with_config

from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.provider_usage import UsageSnapshot, validated_usage
from study_abroad.infrastructure.trace_content import redact


@with_config(ConfigDict(extra="allow"))
class ActivityEvent(TypedDict, total=False):
    kind: str
    phase: str
    name: str
    provider: str | None
    model: str | None
    span: str | None
    parent: str | None
    turn: str
    scope: str
    status: str
    role: str
    message_id: str | None
    after_message_id: str | None
    label: str
    text: str
    code: str | None
    elapsed: float
    duration: float
    count: int
    block: int
    leaf: bool
    display: bool
    pending: bool
    usage: dict[str, int] | UsageSnapshot | None
    result: JsonValue


_activity_event = TypeAdapter(ActivityEvent)
observer: ContextVar[Callable[[ActivityEvent], None] | None] = ContextVar(
    "study_abroad_local_activity", default=None
)
summary_observation = ContextVar("study_abroad_local_summaries", default=False)

# Per invocation, independent of provider token/output budgets.
MAX_SUMMARY_TEXT = 8000
MAX_SUMMARY_EVENTS = 32
MAX_SUMMARY_DISPLAY = 16000
MAX_SUMMARY_FRAME = 65536


_PRIVATE_KEY_START = re.compile(r"-----BEGIN [\w ]*PRIVATE KEY-----", re.IGNORECASE)


def _redacted_prefix(value: str, limit: int) -> str:
    text = redact(value[:limit])
    # Truncation can remove a PEM's END marker. Never retain its exposed body.
    marker = _PRIVATE_KEY_START.search(text)
    if marker:
        text = text[: marker.start()] + "[REDACTED]"
    return text


@overload
def bounded(value: Mapping[str, object], depth: int = 0) -> JsonObject: ...


@overload
def bounded(value: object, depth: int = 0) -> JsonValue: ...


def bounded(value: object, depth: int = 0) -> JsonValue:
    if depth > 5:
        return "[truncated]"
    if isinstance(value, dict):
        return {str(k)[:100]: bounded(v, depth + 1) for k, v in islice(value.items(), 20)}
    if isinstance(value, (list, tuple)):
        return [bounded(v, depth + 1) for v in value[:10]]
    if isinstance(value, str):
        return _redacted_prefix(value, 1000) + (" [truncated]" if len(value) > 1000 else "")
    if value is None or (
        isinstance(value, (bool, int, float)) and type(value) in (bool, int, float)
    ):
        return value
    return "[omitted]"


def safe_text(value: object, limit: int = 12000) -> str:
    text = (
        str(redact(bounded(value)))
        if not isinstance(value, str)
        else _redacted_prefix(value, limit)
    )
    truncated = isinstance(value, str) and len(value) > limit
    text = text[:limit] + (" [truncated]" if truncated or len(text) > limit else "")
    return "".join(
        f"\\u{ord(c):04x}" if unicodedata.category(c).startswith("C") and c != "\n" else c
        for c in text
    )


def emit(event: Mapping[str, object]) -> None:
    callback = observer.get()
    if callback:
        # Bound before recursive redaction; never feed arbitrary objects to repr.
        value = redact(bounded(event))
        if len(json.dumps(value)) > 12000:
            value = {key: value[key] for key in ("kind", "phase", "name")}
            value["result"] = "[truncated]"
        callback(_activity_event.validate_python(value))


@contextmanager
def observe_activity(
    callback: Callable[[ActivityEvent], None], *, summaries: bool = False
) -> Iterator[None]:
    token = observer.set(callback)
    summary_token = summary_observation.set(summaries)
    try:
        yield
    finally:
        observer.reset(token)
        summary_observation.reset(summary_token)


class SummaryObserver:
    """Allowlisted provider text only; never part of trace exports or model context.

    Streaming snapshots are line-buffered so a credential split between deltas
    is redacted as a unit. Final snapshots replace, rather than append to, deltas.
    """

    def __init__(self, route: str, label: str) -> None:
        self.callback = observer.get() if summary_observation.get() else None
        self.route = route
        self.label = label
        self.blocks: dict[str | int, tuple[str, bool]] = {}
        self.count = 0
        self.remaining = {False: MAX_SUMMARY_DISPLAY, True: MAX_SUMMARY_DISPLAY}
        self.updates = 0
        self.finished: set[str | int] = set()
        self.seen = False

    @property
    def enabled(self) -> bool:
        return self.callback is not None

    def publish(
        self, block: object, text: object, *, final: bool = True, truncated: bool = False
    ) -> None:
        callback = self.callback
        if callback is None or not isinstance(text, str) or not text.strip():
            return
        if not isinstance(block, (str, int)) or len(str(block)) > 100:
            return
        if block not in self.blocks and len(self.blocks) >= 16:
            return
        if (
            block in self.finished
            or self.count >= MAX_SUMMARY_EVENTS
            or self.remaining[final] <= 0
            or (not final and self.updates >= 16)
        ):
            return
        # Do not reveal incomplete lines (including partially received secrets).
        clipped = text[:MAX_SUMMARY_TEXT]
        if not final:
            clipped = clipped[: clipped.rfind("\n") + 1]
        if not clipped:
            return
        # An incomplete PEM must not leak before its closing marker arrives.
        if "-----BEGIN" in clipped:
            clipped = clipped[: clipped.index("-----BEGIN")] + "[REDACTED]"
        safe = safe_text(clipped, limit=MAX_SUMMARY_TEXT)
        limit = min(6000, self.remaining[final])
        truncated = truncated or len(safe) > limit or len(text) > MAX_SUMMARY_TEXT
        marker = " [truncated]" if truncated else ""
        safe = safe[: max(0, limit - len(marker))] + marker[:limit]
        previous = self.blocks.get(block)
        snapshot = (safe, final)
        if previous == snapshot:
            return
        self.blocks[block] = snapshot
        self.remaining[final] -= len(safe)
        self.count += 1
        self.updates += not final
        self.seen = True
        if final:
            self.finished.add(block)
        callback(
            {
                "kind": "reasoning",
                "phase": "finish" if final else "update",
                "name": self.route,
                "label": self.label,
                "block": list(self.blocks).index(block),
                "text": safe,
            }
        )

    def finish(self) -> None:
        if self.callback is not None and not self.seen:
            self.callback(
                {
                    "kind": "reasoning",
                    "phase": "unavailable",
                    "name": self.route,
                    "label": self.label,
                    "text": "No provider reasoning or summary supplied for this call.",
                }
            )


class JsonlSummaryReader:
    """Tail a bounded native event file without moving the child's write offset."""

    def __init__(self, summary: SummaryObserver) -> None:
        self.summary = summary
        self.offset = 0
        self.pending = b""
        self.usage: dict[str, int] | None = None
        self.completed = False
        self.skipping = False

    def drain(self, file: BinaryIO) -> None:
        # Drain only the current file extent; a producer must not keep this loop
        # alive past the provider's next timeout/output-size check.
        end = os.fstat(file.fileno()).st_size
        while self.offset < end:
            chunk = os.pread(file.fileno(), min(16384, end - self.offset), self.offset)
            if not chunk:
                break
            self.offset += len(chunk)
            for index, part in enumerate(chunk.split(b"\n")):
                if index:
                    if not self.skipping:
                        self._line(self.pending)
                    self.pending = b""
                    self.skipping = False
                if not self.skipping:
                    if len(self.pending) + len(part) > MAX_SUMMARY_FRAME:
                        self.pending = b""
                        self.skipping = True
                    else:
                        self.pending += part

    def finish(self) -> None:
        # The child has exited; a final bounded frame need not end in a newline.
        if self.pending and not self.skipping:
            self._line(self.pending)
        self.pending = b""

    def _line(self, line: bytes) -> None:
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError, RecursionError):
            return
        if not isinstance(event, dict):
            return
        if event.get("type") == "turn.completed":
            # One bounded completion snapshot, independent of thinking opt-in.
            # Repeated native completion frames must never add tokens twice.
            if not self.completed:
                self.completed = True
                self.usage = validated_usage(event.get("usage"))
            return
        if event.get("type") != "item.completed" or not self.summary.enabled:
            return
        item = event.get("item")
        if isinstance(item, dict) and item.get("type") == "reasoning":
            # Codex exec projects summary only into this field; raw content,
            # diagnostics, unknown events and native tool payloads stay private.
            self.summary.publish(item.get("id"), item.get("text"))
