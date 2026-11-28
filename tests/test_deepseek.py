"""Offline budget, bridge and product-contract checks; no paid model calls."""

import io
import json
import shutil
import sqlite3
import subprocess
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier, Event

import pytest

from study_abroad.infrastructure.local_activity import observe_activity
from study_abroad.infrastructure.providers import deepseek
from study_abroad.infrastructure.providers.deepseek import DeepSeekClient, DevelopmentBudget
from study_abroad.infrastructure.providers.errors import ProviderError


def rows(path):
    with closing(sqlite3.connect(path)) as connection:
        return connection.execute("SELECT reserved, charged, state FROM deepseek_costs").fetchall()


def test_concurrent_reservations_never_overspend_shared_daily_cap(tmp_path):
    path = tmp_path / "ledger.sqlite3"
    start = Barrier(2)

    def reserve():
        start.wait()
        try:
            DevelopmentBudget(path).reserve(3_000_000)
            return "reserved"
        except ProviderError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(lambda _: reserve(), range(2)))
    assert sorted(results) == ["development_budget_exceeded", "reserved"]
    assert rows(path) == [(3_000_000, None, "reserved")]


def test_unknown_usage_keeps_reservation_and_reported_usage_releases_only_safe_difference(tmp_path):
    path = tmp_path / "ledger.sqlite3"
    budget = DevelopmentBudget(path)
    identifier = budget.reserve(4_900_000)
    for usage in (None, {}, {"input": True, "output": 1, "cacheRead": 0, "cacheWrite": 0}):
        budget.settle(identifier, usage)
        assert rows(path) == [(4_900_000, None, "reserved")]
    with pytest.raises(ProviderError, match="allowance"):
        budget.reserve(200_000)
    budget.settle(identifier, {"input": 100, "output": 20, "cacheRead": 50, "cacheWrite": 0})
    assert rows(path) == [(4_900_000, 460, "reported")]
    budget.reserve(4_999_000)


def test_previous_shanghai_day_does_not_consume_today_but_unknown_today_does(tmp_path):
    path = tmp_path / "ledger.sqlite3"
    budget = DevelopmentBudget(path)
    budget.reserve(5_000_000)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("UPDATE deepseek_costs SET day='2000-01-01'")
    budget.reserve(5_000_000)
    with pytest.raises(ProviderError) as error:
        budget.reserve(1)
    assert error.value.code == "development_budget_exceeded"


@pytest.mark.parametrize(
    "payload,schema,search",
    [({"x": float("nan")}, {}, False), ({"x": object()}, {}, False), ({}, {}, True)],
)
def test_invalid_input_or_search_never_starts_native_process(
    tmp_path, monkeypatch, payload, schema, search
):
    def forbidden(*args, **kwargs):
        pytest.fail("Invalid request dispatched a subprocess")

    monkeypatch.setattr(deepseek.subprocess, "Popen", forbidden)
    with pytest.raises(ProviderError):
        DeepSeekClient(ledger_path=tmp_path / "costs").complete(
            system_prompt="Return JSON.", payload=payload, schema=schema, web_search=search
        )
    assert not (tmp_path / "costs").exists()


def test_request_contract_is_exact_bounded_and_context_is_explicit(tmp_path, monkeypatch):
    monkeypatch.setattr(deepseek.shutil, "which", lambda _: "/synthetic/omp")
    requests = []

    def dispatch(self, binary, directory, size):
        requests.append(json.loads((directory / "request.json").read_text()))
        assert binary == "/synthetic/omp"
        assert size <= deepseek.MAX_INPUT_BYTES
        assert (directory / "bridge.mjs").is_file()
        overlay = json.loads((directory / "overlay.json").read_text())
        assert overlay["retry"]["enabled"] is False
        assert overlay["retry"]["modelFallback"] is False
        assert overlay["providers"]["cacheWarming"] == "off"
        assert overlay["memory"]["backend"] == "off"
        return {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "stop",
            "content": '{"ok":true}',
            "usage": {},
        }

    monkeypatch.setattr(DeepSeekClient, "_dispatch", dispatch)
    client = DeepSeekClient(ledger_path=tmp_path / "costs", context_scope="chat")
    assert client.complete(
        system_prompt="Use supplied tools.", payload={"synthetic": True}, schema={}
    ) == {"ok": True}
    request = requests[0]
    assert request["model"] == "deepseek-flash"
    assert request["reasoning_effort"] == "high"
    assert request["thinking"] == {"type": "enabled"}
    assert request["max_tokens"] == deepseek.MAX_TOKENS
    assert request["response_format"] == {"type": "json_object"}
    assert "tools" not in request
    assert "current chat" in request["messages"][0]["content"]
    assert json.loads(request["messages"][1]["content"]) == {"synthetic": True}


@pytest.mark.parametrize(
    "raw,code",
    [
        ({"provider": "other"}, "invalid_provider_output"),
        ({"content": "[]"}, "invalid_provider_output"),
        ({"content": '{"x":NaN}'}, "invalid_provider_output"),
        ({"stop_reason": "length"}, "provider_output_limit"),
        (
            {"stop_reason": "error", "error": "private: 402 Insufficient Balance"},
            "provider_insufficient_funds",
        ),
    ],
)
def test_bad_outputs_or_funds_failure_are_safe_and_do_not_fallback(
    tmp_path, monkeypatch, raw, code
):
    monkeypatch.setattr(deepseek.shutil, "which", lambda _: "/synthetic/omp")
    calls = []

    def dispatch(*args):
        calls.append(1)
        return {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "stop",
            "content": '{"ok":true}',
            **raw,
        }

    monkeypatch.setattr(DeepSeekClient, "_dispatch", dispatch)
    with pytest.raises(ProviderError) as error:
        DeepSeekClient(ledger_path=tmp_path / "costs").complete(
            system_prompt="JSON.", payload={}, schema={}
        )
    assert error.value.code == code
    assert "private" not in str(error.value)
    assert len(calls) == 1


def run_bridge(tmp_path, script):
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node is required to exercise the trusted bridge without OMP/auth")
    shutil.copyfile(
        Path(deepseek.__file__).with_name("deepseek_bridge.js"), tmp_path / "bridge.mjs"
    )
    request = {
        "model": "deepseek-flash",
        "reasoning_effort": "high",
        "max_tokens": deepseek.MAX_TOKENS,
        "messages": [],
    }
    (tmp_path / "request.json").write_text(json.dumps(request))
    (tmp_path / "test.mjs").write_text(script)
    return subprocess.run(
        [node, str(tmp_path / "test.mjs")], capture_output=True, text=True, timeout=10
    )


def test_bridge_blocks_startup_egress_and_second_paid_request_before_network(tmp_path):
    result = run_bridge(
        tmp_path,
        """
import fs from 'node:fs';
import bridge from './bridge.mjs';
const handlers = {};
const expected = JSON.parse(fs.readFileSync(new URL('./request.json', import.meta.url)));
let networkCalls = 0;
globalThis.fetch = async (_url, init) => {
  networkCalls++;
  const body = JSON.parse(init.body);
  if (body.model !== 'deepseek-flash' || body.reasoning_effort !== 'high' ||
      body.max_tokens !== expected.max_tokens || 'tools' in body) process.exit(9);
  return new Response('{}');
};
bridge({setActiveTools: async () => {}, getActiveTools: () => [],
  on: (name, handler) => {handlers[name] = handler;}});
const blocked = await fetch('https://unapproved.invalid/startup', {method:'POST',body:'{}'});
if (blocked.status !== 403 || networkCalls !== 0) process.exit(10);
await handlers.session_start();
fs.writeFileSync(new URL('./armed', import.meta.url), '1');
await fetch('https://api.deepseek.com/chat/completions', {
  method:'POST',body:JSON.stringify({model:'deepseek-flash',tools:[{name:'unsafe'}]})
});
if (networkCalls !== 1) process.exit(11);
await fetch('https://api.deepseek.com/chat/completions', {
  method:'POST',body:JSON.stringify({model:'deepseek-flash'})
});
process.exit(12);
""",
    )
    assert result.returncode == 76, result.stderr
    assert json.loads((tmp_path / "guard.json").read_text())["reason"] == "second_request"
    assert (tmp_path / "dispatched").exists()


def test_bridge_does_not_dispatch_unreserved_or_alternate_model_requests(tmp_path):
    result = run_bridge(
        tmp_path,
        """
import bridge from './bridge.mjs';
globalThis.fetch = async () => process.exit(9);
bridge({on: () => {}});
await fetch('https://api.deepseek.com/chat/completions', {
  method:'POST',body:JSON.stringify({model:'deepseek-flash'})
});
process.exit(10);
""",
    )
    assert result.returncode == 76, result.stderr
    assert json.loads((tmp_path / "guard.json").read_text())["reason"] == "unreserved_request"
    assert not (tmp_path / "dispatched").exists()


def test_rpc_dispatch_reserves_before_prompt_and_discards_incremental_events(tmp_path, monkeypatch):
    ledger = tmp_path / "ledger.sqlite3"
    monkeypatch.setattr(deepseek.shutil, "which", lambda _: "/synthetic/omp")
    processes = []
    stopped = []

    def spawn(argv, **kwargs):
        directory = Path(kwargs["cwd"])
        assert kwargs["stdout"] == subprocess.DEVNULL
        assert kwargs["shell"] is False
        assert kwargs["start_new_session"] is True
        assert argv[argv.index("--model") + 1] == "deepseek/deepseek-flash"
        assert argv[argv.index("--thinking") + 1] == "high"
        for argument in ("--tools", "--no-session", "--no-context-files", "--trusted-extension"):
            assert argument in argv
        assert argv[argv.index("--tools") + 1] == ""
        assert "--no-tools" not in argv
        assert not {"OPENAI_API_KEY", "DEEPSEEK_API_KEY"} & kwargs["env"].keys()
        assert not ledger.exists()  # Startup handshake has not reserved or dispatched.

        class Input(io.BytesIO):
            def write(self, value):
                assert json.loads(value)["type"] == "prompt"
                assert (directory / "armed").exists()
                assert rows(ledger)[0][2] == "reserved"
                (directory / "dispatched").write_text("1")
                (directory / "response.json").write_text(
                    json.dumps(
                        {
                            "provider": "deepseek",
                            "model": "deepseek-flash",
                            "stop_reason": "stop",
                            "content": '{"ok":true}',
                            "usage": {"input": 100, "output": 20, "cacheRead": 50, "cacheWrite": 0},
                        }
                    )
                )
                return super().write(value)

        class Process:
            stdin = Input()

            def poll(self):
                return None

        (directory / "ready").write_text("1")
        process = Process()
        processes.append(process)
        return process

    monkeypatch.setattr(deepseek.subprocess, "Popen", spawn)
    monkeypatch.setattr(deepseek, "_terminate", lambda process: stopped.append(process))
    client = DeepSeekClient(ledger_path=ledger)
    assert client.complete(system_prompt="JSON.", payload={}, schema={}) == {"ok": True}
    assert stopped == processes
    assert processes[0].stdin.closed
    assert rows(ledger)[0][1:] == (460, "reported")
    assert client.last_stop_reason == "stop"


def test_incomplete_response_exposes_safe_reason_and_usage(tmp_path, monkeypatch):
    monkeypatch.setattr(deepseek.shutil, "which", lambda _: "/synthetic/omp")
    usage = {"input": 5, "output": deepseek.MAX_TOKENS, "cacheRead": 0, "cacheWrite": 0}
    monkeypatch.setattr(
        DeepSeekClient,
        "_dispatch",
        lambda *args: {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "length",
            "content": "synthetic truncated response",
            "usage": usage,
        },
    )
    client = DeepSeekClient(ledger_path=tmp_path / "ledger")
    with pytest.raises(ProviderError) as error:
        client.complete(system_prompt="JSON.", payload={}, schema={})
    assert error.value.code == "provider_output_limit"
    assert client.last_stop_reason == "length"
    assert client.last_usage == usage
    assert "truncated response" not in str(error.value)


@pytest.mark.parametrize("status", [200, 401, 402, 429])
def test_search_bridge_includes_native_payload_hook_and_never_sends_model_call(tmp_path, status):
    # This exercises the actual hook→native-payload→wrapped-fetch sequence.
    (tmp_path / "search-mode").write_text("1")
    result = run_bridge(
        tmp_path,
        f"""
import fs from 'node:fs';
import bridge from './bridge.mjs';
fs.writeFileSync(new URL('./request.json', import.meta.url), JSON.stringify({{
  query: 'public programme site:example.edu', count: 3, need_content: false
}}));
const handlers = {{}};
let calls = 0;
const headers = {{'authorization': 'Bearer SYNTHETIC'}};
globalThis.fetch = async (url, init) => {{
  calls++;
  if (url !== 'https://api.deepseek.com/v1/tools/search' || init.headers !== headers ||
      init.redirect !== 'error') process.exit(9);
  const body = JSON.parse(init.body);
  if ('model' in body || body.count !== 3 || body.need_content !== false) process.exit(10);
  return new Response(JSON.stringify({{results: [{{url:'https://example.edu/entry',
    title:'Admission', snippet:'UNTRUSTED SNIPPET', summary:'SECRET'}}]}}), {{status:{status}}});
}};
bridge({{setActiveTools: async () => {{}}, getActiveTools: () => [],
  on: (name, handler) => {{handlers[name] = handler;}}}});
await handlers.session_start();
fs.writeFileSync(new URL('./armed', import.meta.url), '1');
const context = {{model:{{provider:'deepseek',id:'deepseek-flash'}}}};
const replaced = handlers.before_provider_request({{}}, context);
await fetch('https://api.deepseek.com/chat/completions', {{
  method:'POST', headers, body:JSON.stringify(replaced ?? {{model:'deepseek-flash'}})
}});
if (calls !== 1) process.exit(11);
handlers.message_end({{message:{{role:'assistant'}}}});
const output = JSON.parse(fs.readFileSync(new URL('./response.json', import.meta.url)));
if (output.search_status !== {status} || JSON.stringify(output).includes('SECRET') ||
    JSON.stringify(output).includes('SNIPPET')) process.exit(12);
await fetch('https://api.deepseek.com/chat/completions', {{
  method:'POST', body:'{{"model":"deepseek-flash"}}'
}});
process.exit(13);
""",
    )
    assert result.returncode == 76, result.stderr
    assert json.loads((tmp_path / "guard.json").read_text())["reason"] == "second_request"
    response = json.loads((tmp_path / "response.json").read_text())
    assert response["search_status"] == status
    if status == 200:
        assert response["search"] == [{"url": "https://example.edu/entry", "title": "Admission"}]
    else:
        assert response["search"] is None


def test_bridge_rejects_active_tools_before_ready_or_dispatch(tmp_path):
    result = run_bridge(
        tmp_path,
        """
import bridge from './bridge.mjs';
const handlers = {};
globalThis.fetch = async () => process.exit(9);
bridge({setActiveTools: async () => {}, getActiveTools: () => ['bash'],
  on: (name, handler) => {handlers[name] = handler;}});
await handlers.session_start();
process.exit(10);
""",
    )
    assert result.returncode == 76, result.stderr
    assert json.loads((tmp_path / "guard.json").read_text())["reason"] == "unexpected_active_tools"
    assert not (tmp_path / "ready").exists()
    assert not (tmp_path / "dispatched").exists()


def test_bridge_projects_only_public_thinking_and_authoritative_end(tmp_path):
    (tmp_path / "observe-reasoning").write_text("1")
    (tmp_path / "dispatched").write_text("1")
    result = run_bridge(
        tmp_path,
        """
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import bridge from "./bridge.mjs";
const dir = path.dirname(fileURLToPath(import.meta.url));
const handlers = new Map();
bridge({on: (name, handler) => {
  handlers.set(name, [...(handlers.get(name) ?? []), handler]);
}});
const message = {role:"assistant", provider:"deepseek", model:"deepseek-flash",
  content: [{type:"text",text:"NATIVE-PAYLOAD"}]};
const emit = (type, delta, contentIndex = 0, route = message) => {
  for (const fn of handlers.get("message_update") ?? []) fn({
    message: route,
    assistantMessageEvent: {type, delta, content:delta, contentIndex,
      partial:{errorMessage:"RAW-ERROR",content:"RAW-PARTIAL"}},
  });
};
emit("text_delta", "FINAL-TEXT");
emit("error", "RAW-ERROR");
emit("thinking_delta", "WRONG-ROUTE", 0, {...message, model:"other"});
emit("thinking_delta", "Provisional public reasoning\\n");
const first = JSON.parse(fs.readFileSync(path.join(dir,"reasoning.json")));
if (first[0].text !== "Provisional public reasoning\\n" || first[0].final) process.exit(91);
emit("thinking_end", "Authoritative public reasoning");
emit("thinking_delta", "LATE-DUPLICATE");
emit("thinking_end", "x".repeat(50000), 1);
for (let i = 2; i < 40; i++) emit("thinking_end", "bounded", i);
""",
    )
    assert result.returncode == 0, result.stderr
    raw = (tmp_path / "reasoning.json").read_text()
    blocks = json.loads(raw)
    assert blocks[0]["text"] == "Authoritative public reasoning" and blocks[0]["final"]
    assert blocks[1]["truncated"] and len(blocks[1]["text"]) == 8000
    assert len(blocks) == 16 and sum(len(b["text"]) for b in blocks) <= 16000
    assert len(raw.encode()) <= 131072
    for secret in (
        "RAW-ERROR",
        "RAW-PARTIAL",
        "NATIVE-PAYLOAD",
        "FINAL-TEXT",
        "WRONG-ROUTE",
        "LATE-DUPLICATE",
        "Provisional",
    ):
        assert secret not in raw
    assert (tmp_path / "reasoning.json").stat().st_mode & 0o777 == 0o600


def test_bridge_disabled_does_not_register_or_capture_thinking(tmp_path):
    result = run_bridge(
        tmp_path,
        """
import bridge from "./bridge.mjs";
const names = [];
bridge({on: name => names.push(name)});
if (names.includes("message_update") || names.includes("message_start")) process.exit(92);
""",
    )
    assert result.returncode == 0, result.stderr
    assert not (tmp_path / "reasoning.json").exists()


def test_deepseek_reasoning_arrives_while_fake_provider_is_running(tmp_path, monkeypatch):
    ledger = tmp_path / "ledger.sqlite3"
    arrived, release = Event(), Event()
    observed = []
    monkeypatch.setattr(deepseek.shutil, "which", lambda _: "/synthetic/omp")
    monkeypatch.setattr(deepseek, "_terminate", lambda process: None)

    def spawn(argv, **kwargs):
        directory = Path(kwargs["cwd"])
        assert (directory / "observe-reasoning").exists()
        assert kwargs["stdout"] == subprocess.DEVNULL

        def reasoning(text, final):
            (directory / "reasoning.json").write_text(
                json.dumps([{"block": 0, "text": text, "final": final}])
            )

        class Input(io.BytesIO):
            def write(self, value):
                assert (directory / "armed").exists() and rows(ledger)[0][2] == "reserved"
                (directory / "dispatched").write_text("1")
                reasoning("Public provider line\npassword=synthetic-secret", False)
                return super().write(value)

        class Process:
            stdin = Input()

            def poll(self):
                if release.is_set() and (directory / "dispatched").exists():
                    reasoning("Authoritative public reasoning\npassword=synthetic-secret", True)
                    (directory / "response.json").write_text(
                        json.dumps(
                            {
                                "provider": "deepseek",
                                "model": "deepseek-flash",
                                "stop_reason": "stop",
                                "content": '{"ok":true}',
                                "usage": {},
                            }
                        )
                    )
                return None

        (directory / "ready").write_text("1")
        return Process()

    def receive(event):
        if event.get("kind") == "reasoning":
            observed.append(event)
            arrived.set()

    def run():
        with observe_activity(receive, summaries=True):
            return DeepSeekClient(ledger_path=ledger).complete(
                system_prompt="JSON.", payload={}, schema={}
            )

    monkeypatch.setattr(deepseek.subprocess, "Popen", spawn)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(run)
        try:
            assert arrived.wait(3)
            assert not pending.done()
            assert observed[0]["phase"] == "update"
            assert observed[0]["text"] == "Public provider line\n"
        finally:
            release.set()
        assert pending.result(timeout=3) == {"ok": True}
    assert observed[-1]["phase"] == "finish"
    assert observed[-1]["text"].startswith("Authoritative")
    assert "synthetic-secret" not in json.dumps(observed)
    assert "not a summary" in observed[-1]["label"]
