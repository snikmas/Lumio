"""Real settings/session/API persistence with controlled models, no provider calls."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel
from study_abroad.api.browser import create_browser_app
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError

SOL = "codex-subscription:gpt-6.1-sol:high"
LUNA = "codex-subscription:gpt-6-luna:high"
ORIGIN = "http://127.0.0.1:3000"


class NamedModel(FixtureChatModel):
    marker: str
    failure: str | None = None

    def _generate(self, messages, **kwargs):
        if self.failure:
            raise SubscriptionError(self.failure, "Synthetic selected-route failure.")
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=self.marker))])


def live(path, provider="codex-subscription-sol", hosts=None):
    rt = create_chat_runtime(
        workspace=path, provider=provider, source_hosts=hosts or ["example.edu"]
    )
    rt.model = NamedModel(marker=rt.route)
    return rt


def configured(path, monkeypatch):
    monkeypatch.setattr(
        "study_abroad.application.ai_settings.shutil.which", lambda _: "/fake/codex"
    )
    sol, luna = live(path), live(path, "codex-subscription")
    settings = RuntimeSettings(sol, runtime_factory=lambda _: luna)
    return sol, luna, settings


def client(runtime, settings):
    c = TestClient(
        create_browser_app(runtime, origins={ORIGIN}, runtime_settings=settings),
        base_url="http://127.0.0.1:8769",
    )
    c.headers.update(
        {"Origin": ORIGIN, "X-CSRF-Token": c.get("/api/bootstrap").json()["data"]["csrf"]}
    )
    return c


def create(c):
    response = c.post("/api/chats", json={"action_id": str(uuid4()), "title": "Synthetic chat"})
    assert response.status_code == 200, response.text
    return response.json()["data"]["session_id"]


def send(c, identifier, text):
    view = c.get(f"/api/chats/{identifier}").json()["data"]
    return c.post(
        f"/api/chats/{identifier}/actions",
        json={
            "action_id": str(uuid4()),
            "expected_context": view["context_revision"],
            "operation": "message",
            "message": text,
        },
    )


def test_default_persists_but_each_chat_keeps_its_model_history_and_consent(tmp_path, monkeypatch):
    sol, luna, settings = configured(tmp_path, monkeypatch)
    with client(sol, settings) as c:
        old = create(c)
        c.put(f"/api/chats/{old}/consent", json={"granted": True})
        assert send(c, old, "Original-route response").status_code == 200
        old_before = c.get(f"/api/chats/{old}").json()["data"]
        body = {"action_id": str(uuid4()), "expected_version": 0, "route": LUNA}
        saved = c.put("/api/settings/ai", json=body)
        assert saved.status_code == 200, saved.text
        assert c.put("/api/settings/ai", json=body).json() == saved.json()
        new = create(c)
        assert c.get(f"/api/chats/{new}").json()["data"]["route"] == LUNA
        assert not c.get(f"/api/chats/{new}").json()["data"]["cloud_consent"]
        assert send(c, new, "Not authorized").json()["error"]["code"] == "cloud_consent_required"
        c.put(f"/api/chats/{new}/consent", json={"granted": True})
        assert send(c, new, "New route response").status_code == 200
        assert send(c, old, "Continue the original route").status_code == 200
        old_after = c.get(f"/api/chats/{old}").json()["data"]
        assert old_after["route"] == SOL
        assert old_after["messages"][: len(old_before["messages"])] == old_before["messages"]
        assert old_after["messages"][-1]["text"] == SOL
        assert c.get(f"/api/chats/{new}").json()["data"]["messages"][-1]["text"] == LUNA
    restarted = RuntimeSettings(live(tmp_path))
    assert restarted.get()["route"] == LUNA and restarted.get()["version"] == 1
    assert restarted.for_chat(old).route == SOL
    assert restarted.for_chat(new).route == LUNA
    assert restarted.for_chat(old).store.get(old)["cloud_consent"]
    assert Path(tmp_path / "ai-settings.sqlite3").stat().st_mode & 0o777 == 0o600


def test_unavailable_and_unrecognized_routes_never_save_or_fall_back(tmp_path, monkeypatch):
    sol, luna, settings = configured(tmp_path, monkeypatch)
    settings.save(LUNA, 0)
    monkeypatch.setattr("study_abroad.application.ai_settings.shutil.which", lambda _: None)
    assert not next(c for c in settings.get()["choices"] if c["route"] == LUNA)["selectable"]
    for route in (SOL, "openai:invented:low", "fixture"):
        with pytest.raises(ChatError) as error:
            settings.save(route, 1)
        assert error.value.code == "route_unavailable"
    with pytest.raises(ChatError) as error:
        settings.new_chat("Must not fall back")
    assert error.value.code == "route_unavailable"
    assert settings.get()["route"] == LUNA
    assert sol.list() == []


def test_stale_and_concurrent_default_writes_have_one_winner(tmp_path, monkeypatch):
    _, _, settings = configured(tmp_path, monkeypatch)

    def save(route):
        try:
            return settings.save(route, 0)
        except ChatError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, [SOL, LUNA]))
    assert sum(isinstance(result, dict) for result in results) == 1
    assert "settings_conflict" in results
    assert settings.get()["version"] == 1


@pytest.mark.parametrize("code", ["subscription_quota_exceeded", "subscription_model_unavailable"])
def test_selected_route_failure_preserves_work_without_dispatching_other_model(
    tmp_path, monkeypatch, code
):
    sol, luna, settings = configured(tmp_path, monkeypatch)
    settings.save(LUNA, 0)
    luna.model = NamedModel(marker=LUNA, failure=code)
    sol.model = NamedModel(marker=SOL, failure="forbidden_fallback")
    chat = settings.new_chat("Synthetic failing route")["session_id"]
    settings.for_chat(chat).consent(chat, granted=True)
    with pytest.raises(ChatError) as error:
        settings.for_chat(chat).send(chat, "Retain this request")
    assert error.value.code == code
    view = settings.for_chat(chat).view(chat)
    assert view["route"] == LUNA and view["error_code"] == code
    assert view["messages"][0]["data"]["content"] == "Retain this request"
    assert view["pending"] == ["model"]
    assert settings.get()["route"] == LUNA


def test_changed_source_policy_cannot_silently_resume_or_regrant_consent(tmp_path, monkeypatch):
    sol, _, settings = configured(tmp_path, monkeypatch)
    chat = settings.new_chat("Original host scope")["session_id"]
    sol.consent(chat, granted=True)
    before = sol.store.get(chat)
    changed = RuntimeSettings(live(tmp_path, hosts=["different.edu"]))
    with pytest.raises(ChatError) as error:
        changed.for_chat(chat)
    assert error.value.code == "session_mode_mismatch"
    assert sol.store.get(chat) == before


def test_fixture_only_offers_its_configured_adapter(tmp_path):
    rt = create_chat_runtime(
        workspace=tmp_path,
        provider="fixture",
        fixtures=Path(__file__).parent / "fixtures/programmes",
    )
    settings = RuntimeSettings(rt)
    assert [choice["route"] for choice in settings.get()["choices"] if choice["selectable"]] == [
        "fixture"
    ]
    with pytest.raises(ChatError) as error:
        settings.save(SOL, 0)
    assert error.value.code == "route_unavailable"
    assert settings.new_chat("Offline")["route"] == "fixture"


def test_switching_new_default_does_not_change_a_running_original_chat(tmp_path, monkeypatch):
    import threading

    entered, finish = threading.Event(), threading.Event()

    class Blocking(NamedModel):
        def _generate(self, messages, **kwargs):
            entered.set()
            assert finish.wait(10)
            return super()._generate(messages, **kwargs)

    sol, _, settings = configured(tmp_path, monkeypatch)
    sol.model = Blocking(marker=SOL)
    chat = settings.new_chat("Running original model")["session_id"]
    sol.consent(chat, granted=True)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(settings.for_chat(chat).send, chat, "Keep this original route")
        assert entered.wait(10)
        try:
            settings.save(LUNA, 0)
            assert settings.for_chat(chat) is sol
            assert sol.store.get(chat)["route"] == SOL
            assert sol.store.get(chat)["status"] == "running"
            assert settings.new_chat("Different new chat")["route"] == LUNA
        finally:
            finish.set()
        result = pending.result(timeout=10)
    assert result["messages"][-1]["data"]["content"] == SOL
    assert sol.route == SOL


def test_explicit_legacy_startup_adapter_keeps_consent_after_default_change(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "study_abroad.application.ai_settings.shutil.which", lambda _: "/fake/codex"
    )
    legacy = live(tmp_path, "deepseek")
    sol = live(tmp_path)
    settings = RuntimeSettings(legacy, runtime_factory=lambda _: sol)
    old = settings.new_chat("Explicitly configured legacy chat")["session_id"]
    legacy.consent(old, granted=True)
    settings.save(SOL, 0)
    assert settings.for_chat(old) is legacy
    assert settings.for_chat(old).store.get(old)["cloud_consent"]
    assert settings.new_chat("New subscription chat")["route"] == SOL
    assert settings.for_chat(old).send(old, "Continue original adapter")["route"] == legacy.route


def test_damaged_optional_defaults_do_not_block_reconnecting_to_saved_history(
    tmp_path, monkeypatch
):
    sol, _, settings = configured(tmp_path, monkeypatch)
    chat = settings.new_chat("Retained despite settings error")["session_id"]
    settings.path.write_bytes(b"Synthetic invalid SQLite")
    with client(sol, settings) as c:
        assert c.get(f"/api/chats/{chat}").status_code == 200
        assert c.get("/api/applications").status_code == 200
        failure = c.get("/api/settings/ai")
        assert failure.status_code == 409
        assert failure.json()["error"]["code"] == "settings_storage_error"
        create_result = c.post("/api/chats", json={"action_id": str(uuid4())})
        assert create_result.json()["error"]["code"] == "settings_storage_error"
        assert len(sol.list()) == 1
