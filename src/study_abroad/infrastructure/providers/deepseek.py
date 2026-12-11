"""Bounded DeepSeek Flash/high through OMP's existing native authentication.

No credential/configuration file is opened by this adapter. The native OMP
process resolves authentication normally; an exact trusted module replaces the
wire payload and allows one reserved request to the official DeepSeek endpoint.
"""

import json
import math
import shutil
import sqlite3
import subprocess
import tempfile
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.local_activity import SummaryObserver
from study_abroad.infrastructure.private_files import private_directory, private_file
from study_abroad.infrastructure.providers.codex_subscription import (
    _CHAT_PREFIX,
    _PREFIX,
    MAX_INPUT_BYTES,
    MAX_OUTPUT_BYTES,
    _environment,
    _terminate,
)
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.tracing import traced

MODEL = "deepseek-flash"  # Official API alias for DeepSeek-V4.1-Flash-1017.
ROUTE = "deepseek:deepseek-flash:high"
MAX_TOKENS = 32768  # Includes reasoning and final output; reserved before every call.
MAX_DIAGNOSTIC_BYTES = 65_536
DAILY_LIMIT_MICROCNY = 5_000_000
# Official peak CNY prices checked 2026-11-12; no off-peak/cache discount assumed.
INPUT_MICROCNY_PER_TOKEN = 2
OUTPUT_MICROCNY_PER_TOKEN = 8


class DevelopmentBudget:
    """One shared ledger, atomic pre-dispatch reservations, no failed-call refunds."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    def _open(self) -> sqlite3.Connection:
        private_directory(self.path.parent)
        private_file(self.path)
        connection = sqlite3.connect(self.path, timeout=5)
        try:
            connection.execute(
                "CREATE TABLE IF NOT EXISTS deepseek_costs ("
                "id TEXT PRIMARY KEY, day TEXT NOT NULL, reserved INTEGER NOT NULL, "
                "charged INTEGER, state TEXT NOT NULL)"
            )
            connection.commit()
        except BaseException:
            connection.close()
            raise
        return connection

    def reserve(self, maximum: int) -> str:
        if not 0 < maximum <= DAILY_LIMIT_MICROCNY:
            raise ProviderError(
                "development_budget_exceeded", "The request exceeds the ¥5 daily cap."
            )
        try:
            with closing(self._open()) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                day = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
                spent = connection.execute(
                    "SELECT COALESCE(SUM(COALESCE(charged, reserved)), 0) "
                    "FROM deepseek_costs WHERE day=?",
                    (day,),
                ).fetchone()[0]
                if spent + maximum > DAILY_LIMIT_MICROCNY:
                    raise ProviderError(
                        "development_budget_exceeded",
                        "The DeepSeek ¥5 daily development allowance cannot cover this request.",
                    )
                identifier = str(uuid4())
                connection.execute(
                    "INSERT INTO deepseek_costs VALUES (?, ?, ?, NULL, 'reserved')",
                    (identifier, day, maximum),
                )
                return identifier
        except (OSError, sqlite3.Error, ValueError):
            raise ProviderError(
                "development_budget_unavailable", "Cost reservation failed."
            ) from None

    def settle(self, identifier: str, usage: object) -> None:
        # OMP normalizes uncached/cached input into disjoint input/cacheRead/cacheWrite.
        names = ("input", "output", "cacheRead", "cacheWrite")
        if not isinstance(usage, dict):
            return
        counts: dict[str, int] = {}
        for name in names:
            count: object = usage.get(name)
            if not isinstance(count, int) or type(count) is not int or count < 0:
                return  # Unknown metadata retains the full conservative reservation.
            counts[name] = count
        cost = (counts["input"] + counts["cacheRead"] + counts["cacheWrite"]) * 2 + counts[
            "output"
        ] * 8
        if cost <= 0:
            return
        try:
            with closing(self._open()) as connection, connection:
                connection.execute(
                    "UPDATE deepseek_costs SET charged=?, state='reported' "
                    "WHERE id=? AND state='reserved'",
                    (cost, identifier),
                )
        except (OSError, sqlite3.Error, ValueError):
            raise ProviderError(
                "development_budget_unavailable",
                "Usage could not be recorded; reservation retained.",
            ) from None


def _failure(diagnostic: bytes) -> ProviderError:
    text = diagnostic.lower()
    if any(
        marker in text
        for marker in (
            b"insufficient balance",
            b"insufficient_balance",
            b"insufficient funds",
            b"402 insufficient",
            b"status 402",
            b"http 402",
            b"credit balance",
        )
    ):
        return ProviderError(
            "provider_insufficient_funds",
            "DeepSeek reports insufficient funds; no fallback was used.",
        )
    if any(
        marker in text
        for marker in (
            b"no api key",
            b"no credentials",
            b"authentication",
            b"401 unauthorized",
            b"status 401",
            b"http 401",
        )
    ):
        return ProviderError(
            "provider_auth_unavailable",
            "DeepSeek authentication is unavailable; no fallback was used.",
        )
    if any(marker in text for marker in (b"model not found", b"model_not_found", b"unknown model")):
        return ProviderError(
            "provider_model_unavailable",
            "The selected DeepSeek model is unavailable; no fallback was used.",
        )
    return ProviderError(
        "provider_failure", "The selected DeepSeek provider failed; no fallback was used."
    )


class DeepSeekClient:
    """Same structured-object contract as subscription extraction/chat clients."""

    def __init__(
        self,
        *,
        ledger_path: Path,
        timeout_seconds: float = 90,
        context_scope: str = "public_sources",
    ) -> None:
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("Provider timeout must be positive.")
        if context_scope not in {"public_sources", "chat"}:
            raise ValueError("Unsupported provider context scope.")
        self.budget = DevelopmentBudget(ledger_path)
        self.timeout_seconds = timeout_seconds
        self.context_scope = context_scope
        self.last_usage: JsonObject | None = None
        self.last_stop_reason: str | None = None

    @traced("deepseek.complete", "llm", provider="deepseek", model=MODEL)
    def complete(
        self,
        *,
        system_prompt: str,
        payload: JsonObject,
        schema: JsonObject,
        web_search: bool = False,
    ) -> JsonObject:
        self.last_usage = None
        self.last_stop_reason = None
        if web_search:
            raise ProviderError(
                "provider_search_unavailable", "DeepSeek web search is not enabled for this route."
            )
        if (
            not isinstance(system_prompt, str)
            or not isinstance(payload, dict)
            or not isinstance(schema, dict)
        ):
            raise ProviderError(
                "invalid_provider_request", "Expected instructions, JSON data and schema."
            )
        try:
            prefix = _CHAT_PREFIX if self.context_scope == "chat" else _PREFIX
            instructions = (
                prefix
                + "\n\n"
                + system_prompt
                + "\nJSON SCHEMA\n"
                + json.dumps(schema, allow_nan=False)
            )
            data = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            request = {
                "model": MODEL,
                "messages": [
                    {"role": "system", "content": instructions},
                    {"role": "user", "content": data},
                ],
                "max_tokens": MAX_TOKENS,
                "thinking": {"type": "enabled"},
                "reasoning_effort": "high",
                "response_format": {"type": "json_object"},
                "stream": True,
                "stream_options": {"include_usage": True},
            }
            serialized = json.dumps(request, ensure_ascii=False, allow_nan=False)
            size = len(serialized.encode())
            if size > MAX_INPUT_BYTES:
                raise ValueError
        except (TypeError, ValueError, UnicodeError):
            raise ProviderError(
                "invalid_provider_request", "Provider input is invalid or too large."
            ) from None
        try:
            raw = self._invoke_request(serialized, size)
            if raw.get("provider") != "deepseek" or raw.get("model") != MODEL:
                raise ProviderError(
                    "invalid_provider_output", "Provider returned an unexpected model route."
                )
            usage = raw.get("usage")
            self.last_usage = usage if isinstance(usage, dict) else None
            stop_reason = raw.get("stop_reason")
            self.last_stop_reason = (
                stop_reason
                if isinstance(stop_reason, str)
                and stop_reason in {"stop", "length", "error", "aborted", "toolUse"}
                else None
            )
            if stop_reason != "stop":
                if raw.get("error"):
                    raise _failure(str(raw["error"]).encode())
                if stop_reason == "length":
                    raise ProviderError(
                        "provider_output_limit",
                        "DeepSeek reached its output-token limit before completing JSON.",
                    )
                raise ProviderError(
                    "invalid_provider_output", "DeepSeek did not complete its JSON response."
                )
            content = raw["content"]
            if not isinstance(content, str):
                raise ValueError
            result = json.loads(
                content, parse_constant=lambda value: (_ for _ in ()).throw(ValueError())
            )
            if not isinstance(result, dict):
                raise ValueError
            return json_object(result)
        except ProviderError:
            raise
        except (OSError, ValueError, KeyError, TypeError, UnicodeError):
            raise ProviderError(
                "invalid_provider_output", "DeepSeek did not return a valid JSON object."
            ) from None

    operation = "completion"

    def _invoke_request(self, serialized: str, size: int) -> JsonObject:
        binary = shutil.which("omp")
        if binary is None:
            raise ProviderError(
                "provider_unavailable", "OMP is required for the DeepSeek authentication route."
            )
        try:
            with tempfile.TemporaryDirectory(prefix="study-abroad-deepseek-") as root:
                directory = Path(root)
                (directory / "request.json").write_text(serialized)
                shutil.copyfile(
                    Path(__file__).with_name("deepseek_bridge.js"), directory / "bridge.mjs"
                )
                overlay = {
                    "retry": {
                        "enabled": False,
                        "modelFallback": False,
                        "maxRetries": 0,
                        "usageAwareFallback": False,
                    },
                    "memory": {"backend": "off"},
                    "memories": {"enabled": False},
                    "advisor": {"enabled": False},
                    "compaction": {"enabled": False, "idleEnabled": False},
                    "prewalk": {"enabled": False, "auto": False},
                    "providers": {"cacheWarming": "off"},
                    "telemetry": {"otlpExportEnabled": False},
                }
                (directory / "overlay.json").write_text(json.dumps(overlay))
                if self.operation == "search":
                    (directory / "search-mode").write_text("1")
                if self.operation != "search" and SummaryObserver(ROUTE, "").enabled:
                    (directory / "observe-reasoning").write_text("1")
                raw = self._dispatch(binary, directory, size)
                return raw
        except ProviderError:
            raise
        except (OSError, ValueError, TypeError):
            raise ProviderError("provider_failure", "Native request setup failed.") from None

    def _dispatch(self, binary: str, directory: Path, size: int) -> JsonObject:
        argv = [
            binary,
            "--mode",
            "rpc",
            "--no-ui",
            "--no-session",
            "--no-title",
            "--model",
            "deepseek/deepseek-flash",
            "--thinking",
            "high",
            "--cwd",
            str(directory),
            "--tools",
            "",  # Empty allowlist; --no-tools forbids the required trusted bridge.
            "--no-lsp",
            "--no-pty",
            "--no-skills",
            "--no-rules",
            "--no-context-files",
            "--no-extensions",
            "--trusted-extension",
            str(directory / "bridge.mjs"),
            "--config",
            str(directory / "overlay.json"),
            "--system-prompt",
            "Return the supplied JSON object only.",
        ]
        # Native RPC events/diagnostics remain discarded. Only the trusted bridge's
        # bounded, allowlisted thinking projection is observed when opted in.
        summary = SummaryObserver(ROUTE, "Provider-returned reasoning (not a summary)")
        observing = self.operation != "search" and summary.enabled

        def drain_summary() -> None:
            output = directory / "reasoning.json"
            if not observing or not output.exists():
                return
            try:
                with output.open("rb") as stream:
                    content = stream.read(131073)
                if len(content) > 131072:
                    return
                blocks = json.loads(content)
                if not isinstance(blocks, list) or len(blocks) > 16:
                    return
                for block in blocks:
                    if (
                        isinstance(block, dict)
                        and type(block.get("block")) is int
                        and type(block.get("final")) is bool
                    ):
                        summary.publish(
                            block["block"],
                            block.get("text"),
                            final=block["final"],
                            truncated=block.get("truncated") is True,
                        )
            except (OSError, ValueError, UnicodeError, RecursionError):
                pass  # Observation must not widen provider failures or expose raw errors.

        with tempfile.TemporaryFile() as diagnostics:
            process = subprocess.Popen(
                argv,
                cwd=directory,
                env=_environment(),
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=diagnostics,
                shell=False,
                start_new_session=True,
            )
            reservation = None
            started = time.monotonic()
            try:
                while time.monotonic() - started < self.timeout_seconds:
                    if diagnostics.tell() > MAX_DIAGNOSTIC_BYTES:
                        raise ProviderError(
                            "provider_failure", "DeepSeek diagnostic output exceeded its limit."
                        )
                    drain_summary()
                    if process.poll() is not None:
                        guard = directory / "guard.json"
                        if guard.exists():
                            reason = json.loads(guard.read_text()).get("reason")
                            if reason == "search_response_limit":
                                raise ProviderError(
                                    "invalid_search_output", "Search response exceeded its limit."
                                )
                            if reason in {
                                "unexpected_post_origin",
                                "unexpected_post_path",
                                "unreserved_request",
                                "second_request",
                                "unexpected_payload_model",
                                "unexpected_context_model",
                                "unexpected_active_tools",
                            }:
                                raise ProviderError(
                                    "provider_route_guard", f"DeepSeek guard stopped {reason}."
                                )
                        diagnostics.seek(0)
                        raise _failure(diagnostics.read(MAX_DIAGNOSTIC_BYTES))
                    if reservation is None and (directory / "ready").exists():
                        # Bound input tokens by bytes, with room for framing metadata.
                        maximum = (
                            20_000  # Conservative ¥0.02 allowance; not reported actual cost.
                            if self.operation == "search"
                            else (size + 8192) * INPUT_MICROCNY_PER_TOKEN
                            + MAX_TOKENS * OUTPUT_MICROCNY_PER_TOKEN
                        )
                        reservation = self.budget.reserve(maximum)
                        (directory / "armed").write_text("1")
                        command = {"type": "prompt", "message": "Return the requested JSON object."}
                        assert process.stdin is not None
                        process.stdin.write((json.dumps(command) + "\n").encode())
                        process.stdin.flush()
                    output = directory / "response.json"
                    if output.exists():
                        if output.stat().st_size > MAX_OUTPUT_BYTES:
                            raise ProviderError(
                                "invalid_provider_output", "DeepSeek response exceeded its limit."
                            )
                        raw = json_object(json.loads(output.read_text()))
                        if reservation is None or not (directory / "dispatched").exists():
                            raise _failure(str(raw.get("error", "")).encode())
                        if (
                            raw.get("provider") == "deepseek"
                            and raw.get("model") == MODEL
                            and raw.get("stop_reason") in {"stop", "length"}
                        ):
                            self.budget.settle(reservation, raw.get("usage"))
                        return raw
                    time.sleep(0.02)
                raise ProviderError("provider_timeout", "The selected DeepSeek provider timed out.")
            finally:
                try:
                    drain_summary()
                    if observing:
                        summary.finish()
                finally:
                    _terminate(process)
                    if process.stdin is not None:
                        process.stdin.close()
