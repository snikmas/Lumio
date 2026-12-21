import json
import stat
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel, SubscriptionChatModel
from study_abroad.application.chat_display import chinese_readback
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"
PRIVATE_PROGRESS_CANARY = "private-progress-canary /synthetic/private/file"


class ProgressModel(FixtureChatModel):
    """Deterministic provider boundary failures; never invokes a provider."""

    timeout_at: str | None = None
    tool_name: str = "search_catalogue"
    tool_args: dict = Field(default_factory=lambda: {"q": PRIVATE_PROGRESS_CANARY})
    calls: list = Field(default_factory=list, exclude=True)

    def _generate(self, messages, **kwargs):
        self.calls.append(1)
        after_tool = isinstance(messages[-1], ToolMessage)
        if self.timeout_at == "immediate" or (after_tool and self.timeout_at == "followup"):
            raise SubscriptionError("subscription_timeout", PRIVATE_PROGRESS_CANARY)
        reply = (
            AIMessage(content="Retained reply.")
            if after_tool
            else AIMessage(content="", tool_calls=[{
                "name": self.tool_name, "args": self.tool_args, "id": str(uuid4()),
            }])
        )
        return ChatResult(generations=[ChatGeneration(message=reply)])


def runtime(path):
    return create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)


def test_chat_messages_selection_and_tool_results_survive_reopen(tmp_path):
    first = runtime(tmp_path)
    identifier = first.create("My preparation")["session_id"]
    inspected = first.send(identifier, f"inspect {URL} --provisional")
    assert [m["type"] for m in inspected["messages"]] == ["human", "ai", "tool", "ai"]
    assert inspected["selected_application_id"] is None
    assert runtime(tmp_path).applications.list() == []
    first.send(identifier, "preview")
    saved = first.send(identifier, "save")
    application_id = saved["selected_application_id"]
    assert application_id
    reopened = runtime(tmp_path)
    assert reopened.view(identifier)["messages"] == saved["messages"]
    status = reopened.send(identifier, "status")
    tool = status["messages"][-2]["data"]
    assert tool["name"] == "get_application_status"
    assert json.loads(tool["content"])["data"]["application_id"] == application_id
    listed = reopened.send(identifier, "list")
    assert json.loads(listed["messages"][-2]["data"]["content"])["data"]["total_count"] == 1
    loaded = reopened.send(identifier, f"get {application_id}")
    assert loaded["messages"][-2]["data"]["name"] == "get_application"


def test_new_chat_has_no_messages_selection_or_inherited_draft(tmp_path):
    service = runtime(tmp_path)
    old = service.create()["session_id"]
    service.send(old, f"inspect {URL} --provisional")
    saved = service.send(old, "save")
    fresh = service.create()["session_id"]
    assert fresh != old
    assert service.view(fresh)["messages"] == []
    assert service.view(fresh)["selected_application_id"] is None
    response = service.send(fresh, "save")
    assert "Inspect a programme" in response["messages"][-1]["data"]["content"]
    assert len(service.applications.list()) == 1
    assert service.view(old)["selected_application_id"] == saved["selected_application_id"]
    selected = service.select(fresh, saved["selected_application_id"])
    assert selected["selected_application_id"] == saved["selected_application_id"]


def test_equivalent_session_ids_share_checkpoint_selection_and_consent(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    alias = identifier.replace("-", "").upper()
    service.send(alias, f"inspect {URL} --provisional")
    saved = service.send(alias, "save")
    application_id = saved["selected_application_id"]
    assert service.select(alias, application_id)["selected_application_id"] == application_id
    service.consent(alias, granted=True)
    assert service.store.get(identifier)["cloud_consent"] == 1
    service.consent(alias, granted=False)
    assert service.store.get(identifier)["cloud_consent"] == 0
    assert service.stop(alias)["session_id"] == identifier
    assert service.store.get(identifier)["status"] == "stopped"
    assert service.view(alias) == service.view(identifier)


def test_pending_tool_is_not_replayed_by_view_or_new_message(tmp_path):
    service = runtime(tmp_path)
    service.interrupt_after = ["model"]
    identifier = service.create()["session_id"]
    pending = service.send(identifier, f"inspect {URL} --provisional")
    assert pending["pending"] == ["tools"]
    reopened = runtime(tmp_path)
    assert reopened.view(identifier)["messages"] == pending["messages"]
    with pytest.raises(ChatError) as error:
        reopened.send(identifier, "save")
    assert error.value.code == "pending_turn"
    assert len(reopened.view(identifier)["messages"]) == 2
    done = reopened.continue_pending(identifier)
    assert done["pending"] == []
    assert done["messages"][-2]["data"]["name"] == "inspect_programme"


def test_stop_discards_pending_call_and_allows_next_turn(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    service.send(identifier, f"inspect {URL} --provisional")
    service.interrupt_after = ["model"]
    assert service.send(identifier, "save")["pending"] == ["tools"]
    stopped = runtime(tmp_path).stop(identifier)
    assert stopped["pending"] == []
    assert stopped["status"] == "stopped"
    assert stopped["selected_application_id"] is None
    assert runtime(tmp_path).applications.list() == []
    assert runtime(tmp_path).send(identifier, "help")["status"] == "idle"


def test_provider_failure_preserves_input_for_explicit_retry(tmp_path):
    class Unavailable(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            raise SubscriptionError("subscription_model_unavailable", "Selected model unavailable.")

    service = runtime(tmp_path)
    service.model = Unavailable()
    identifier = service.create()["session_id"]
    with pytest.raises(ChatError) as error:
        service.send(identifier, f"inspect {URL} --provisional")
    assert error.value.code == "subscription_model_unavailable"
    pending = runtime(tmp_path).view(identifier)
    assert pending["pending"] == ["model"]
    assert len(pending["messages"]) == 1
    assert pending["messages"][0]["data"]["content"] == f"inspect {URL} --provisional"
    done = runtime(tmp_path).continue_pending(identifier)
    assert done["pending"] == []
    assert len([m for m in done["messages"] if m["type"] == "human"]) == 1


def test_immutable_session_route_and_policy(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    changed = runtime(tmp_path)
    changed.route = "codex-subscription:gpt-6-luna:high"
    with pytest.raises(ChatError, match="original model"):
        changed.view(identifier)
    changed.route = "fixture"
    changed.policy = {"different": True}
    with pytest.raises(ChatError, match="original model"):
        changed.send(identifier, "help")


def test_cloud_context_consent_is_session_scoped_and_rechecked_before_tools(tmp_path):
    class Revoke(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            result = super()._generate(*args, **kwargs)
            service.consent(identifier, granted=False)
            return result

    service = runtime(tmp_path)
    service.route = "codex-subscription:gpt-6-luna:high"
    service.model = Revoke()
    identifier = service.create()["session_id"]
    with pytest.raises(ChatError) as error:
        service.send(identifier, f"inspect {URL} --provisional")
    assert error.value.code == "cloud_consent_required"
    assert service.view(identifier)["messages"] == []
    service.consent(identifier, granted=True)
    with pytest.raises(ChatError) as error:
        service.send(identifier, f"inspect {URL} --provisional")
    assert error.value.code == "cloud_consent_required"
    # A decision returned after revocation never reaches the tool checkpoint.
    assert service.view(identifier)["pending"] == []
    assert not any(m["type"] == "tool" for m in service.view(identifier)["messages"])
    fresh = service.create()["session_id"]
    assert not service.store.get(fresh)["cloud_consent"]


def test_session_lock_prevents_concurrent_turns_without_appending_messages(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    with service.store.claim(identifier), pytest.raises(ChatError) as error:
        runtime(tmp_path).send(identifier, "help")
    assert error.value.code == "session_busy"
    assert service.view(identifier)["messages"] == []


def test_checkpoint_files_and_sidecars_are_private(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    service.send(identifier, f"inspect {URL} --provisional")
    for path in (tmp_path / "chats").rglob("*"):
        expected = 0o700 if path.is_dir() else 0o600
        assert stat.S_IMODE(path.stat().st_mode) == expected, path


def test_missing_and_invalid_sessions_and_symlink_storage_fail_safely(tmp_path):
    service = runtime(tmp_path)
    with pytest.raises(ChatError) as error:
        service.view("../../escape")
    assert error.value.code == "invalid_session"
    assert service.list() == []
    other = tmp_path / "other"
    other.mkdir()
    (tmp_path / "chats").symlink_to(other, target_is_directory=True)
    with pytest.raises(ChatError) as error:
        service.create()
    assert error.value.code == "session_storage_error"
    assert list(other.iterdir()) == []


def test_invalid_model_tool_never_dispatches(tmp_path):
    class Bad(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            from langchain_core.outputs import ChatGeneration, ChatResult

            return ChatResult(
                generations=[
                    ChatGeneration(
                        message=AIMessage(
                            content="", tool_calls=[{"name": "send_email", "args": {}, "id": "bad"}]
                        )
                    )
                ]
            )

    service = runtime(tmp_path)
    service.model = Bad()
    identifier = service.create()["session_id"]
    with pytest.raises(ChatError) as error:
        service.send(identifier, "do something")
    assert error.value.code == "invalid_model_response"
    assert len(service.view(identifier)["messages"]) == 1


def test_commit_before_checkpoint_crash_replays_save_without_duplicate(tmp_path):
    script = r"""
import os, sys
from pathlib import Path
from study_abroad.application.chat_display import chinese_readback
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_tasks import PreparationTasks
service=create_chat_runtime(
    workspace=Path(sys.argv[1]), provider='fixture', fixtures=Path(sys.argv[2]))
identifier=service.create()['session_id']
service.send(identifier, 'inspect https://www.comp.nus.edu.sg/programmes/ug/cs/ --provisional')
print(identifier, flush=True)
original=PreparationTasks.perform
def save_then_die(*args, **kwargs):
    result=original(*args, **kwargs)
    if args[2] == "save":
        os._exit(17)
    return result
PreparationTasks.perform=save_then_die
service.send(identifier, 'save')
"""
    child = subprocess.run(
        [sys.executable, "-c", script, str(tmp_path), str(FIXTURES)],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert child.returncode == 17, child.stderr
    identifier = child.stdout.strip()
    reopened = runtime(tmp_path)
    assert len(reopened.applications.list()) == 1
    assert reopened.view(identifier)["pending"] == ["tools"]
    done = reopened.continue_pending(identifier)
    records = reopened.applications.list()
    assert len(records) == 1
    assert done["selected_application_id"] == str(records[0].application_id)
    assert done["pending"] == []


def test_subscription_chat_decisions_use_bound_tools_without_native_tool_execution(tmp_path):
    class Client:
        def __init__(self):
            self.calls = []

        def complete(self, **kwargs):
            self.calls.append(kwargs)
            if kwargs["payload"]["messages"][-1]["role"] == "human":
                return {
                    "message": "",
                    "tool_call": {
                        "name": "inspect_programme",
                        "arguments_json": json.dumps({"source_url": URL, "intake": "AY2027/28"}),
                    },
                }
            return {"message": "Initial requirements retrieved; not saved.", "tool_call": None}

    client = Client()
    service = runtime(tmp_path)
    service.model = SubscriptionChatModel(client=client)
    identifier = service.create()["session_id"]
    done = service.send(identifier, "Please inspect this programme for AY2027/28")
    assert len(client.calls) == 2
    assert {tool["function"]["name"] for tool in client.calls[0]["payload"]["tools"]} == {
        "inspect_programme",
        "check_applicant_eligibility",
        "preview_preparation",
        "save_application",
        "preparation_workflow",
        "get_application",
        "list_applications",
        "get_application_status",
        "get_portal_review",
        "prepare_inquiry_draft",
        "list_application_documents",
        "get_document_metadata",
        "attach_application_document",
        "refresh_saved_requirements",
        "search_catalogue",
        "explore_catalogue",
        "get_directory_detail",
        "catalogue_universities",
        "research_job",
        "get_catalogue_detail",
        "compare_catalogue",
        "get_funding_progress",
        "list_saved_catalogue",
        "catalogue_bookmark",
        "get_preferences",
        "update_preferences",
        "forget_preferences",
    }
    observed = next(item["data"] for item in done["messages"] if item["type"] == "tool")
    assert observed["name"] == "inspect_programme"
    assert service.applications.list() == []
    assert client.calls[1]["payload"]["messages"][-1]["role"] == "tool"
    assert done["messages"][-1]["data"]["content"] == "Initial requirements retrieved; not saved."


def test_stop_request_during_turn_setup_is_not_lost(tmp_path, monkeypatch):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    update = service.store.update

    def race(identifier, **kwargs):
        if kwargs["status"] == "running":
            # Another client stopped this chat after the owner acquired its lock.
            update(identifier, status="stopping", stop_requested=True)
        return update(identifier, **kwargs)

    monkeypatch.setattr(service.store, "update", race)
    result = service.send(identifier, f"inspect {URL} --provisional")
    assert result["status"] == "stopped"
    assert not any(m["type"] == "tool" for m in result["messages"])


def test_chat_context_tracing_disabled_even_if_environment_requests_it(tmp_path, monkeypatch):
    from langsmith import Client

    monkeypatch.setenv("LANGSMITH_TRACING", "true")
    monkeypatch.setenv("LANGCHAIN_TRACING_V2", "true")

    def forbidden(*args, **kwargs):
        pytest.fail("Chat attempted to export a trace")

    monkeypatch.setattr(Client, "create_run", forbidden)
    monkeypatch.setattr(Client, "update_run", forbidden)
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    assert service.send(identifier, f"inspect {URL} --provisional")["status"] == "idle"


def test_failed_checkpoint_prevents_model_dispatch_and_does_not_claim_saved_input(
    tmp_path, monkeypatch
):
    import sqlite3

    from langgraph.checkpoint.sqlite import SqliteSaver

    class Never(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            pytest.fail("Model ran before the input checkpoint was saved")

    def disk_failure(*args, **kwargs):
        raise sqlite3.OperationalError("synthetic disk failure")

    service = runtime(tmp_path)
    service.model = Never()
    identifier = service.create()["session_id"]
    monkeypatch.setattr(SqliteSaver, "put", disk_failure)
    with pytest.raises(ChatError) as error:
        service.send(identifier, "help")
    assert error.value.code == "session_storage_error"
    assert "inspect saved history" in str(error.value)
    assert service.view(identifier)["messages"] == []


def test_repeated_model_tool_requests_stop_at_turn_limit(tmp_path):
    from uuid import uuid4

    from langchain_core.outputs import ChatGeneration, ChatResult

    class Loop(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            return ChatResult(
                generations=[
                    ChatGeneration(
                        message=AIMessage(
                            content="",
                            tool_calls=[
                                {"name": "list_applications", "args": {}, "id": str(uuid4())}
                            ],
                        )
                    )
                ]
            )

    service = runtime(tmp_path)
    service.model = Loop()
    identifier = service.create()["session_id"]
    with pytest.raises(ChatError) as error:
        service.send(identifier, "list")
    assert error.value.code == "turn_limit"
    snapshot = service.view(identifier)
    assert len([m for m in snapshot["messages"] if m["type"] == "tool"]) == 8
    with pytest.raises(ChatError) as error:
        service.continue_pending(identifier)
    assert error.value.code == "turn_limit"
    assert service.stop(identifier)["pending"] == []


def test_failed_inspection_does_not_reuse_an_older_fixture_draft(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    service.send(identifier, f"inspect {URL} --provisional")
    failed = service.send(identifier, "inspect https://example.edu/missing --provisional")
    assert "source or request could not be used" in failed["messages"][-1]["data"]["content"]
    for request in ("preview", "save"):
        result = runtime(tmp_path).send(identifier, request)
        assert "Inspect a programme" in result["messages"][-1]["data"]["content"]
    assert runtime(tmp_path).applications.list() == []


def test_stop_request_survives_a_failing_model_call_and_restart(tmp_path):
    class StopThenFail(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            assert runtime(tmp_path).stop(identifier)["status"] == "stopping"
            raise SubscriptionError("provider_network_error", "Synthetic failure.")

    service = runtime(tmp_path)
    service.model = StopThenFail()
    identifier = service.create()["session_id"]
    with pytest.raises(ChatError):
        service.send(identifier, f"inspect {URL} --provisional")
    resumed = runtime(tmp_path).continue_pending(identifier)
    assert resumed["status"] == "stopped"
    assert resumed["pending"] == []
    assert not any(message["type"] == "tool" for message in resumed["messages"])


@pytest.mark.parametrize("greeting", ["hi", "你好", "如何开始准备申请？", "I want help"])
def test_offline_greeting_explains_limits_and_starting_flow_without_actions(tmp_path, greeting):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    view = service.send(identifier, greeting)
    assert [message["type"] for message in view["messages"]] == ["human", "ai"]
    reply = view["messages"][-1]["data"]["content"]
    assert "离线体验" in reply
    assert "查看已保存的申请" in reply
    assert "探索页面" in reply
    assert "不会调用云端模型或查询最新招生信息" in reply
    assert "Commands:" not in reply and "[fixture]" not in reply
    assert view["selected_application_id"] is None
    assert service.applications.list() == []


def test_offline_first_time_planning_question_offers_local_next_steps(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    greeting = service.send(identifier, "hi")["messages"][-1]["data"]["content"]
    view = service.send(identifier, "我第一次准备申请国外硕士，还没选国家，应该先做什么？")
    assert [message["type"] for message in view["messages"]] == ["human", "ai", "human", "ai"]
    reply = view["messages"][-1]["data"]["content"]
    assert reply != greeting
    assert "离线演示" in reply and "暂时不用选国家" in reply
    assert "你想学什么专业？" in reply
    assert "打开「大学」" in reply
    assert "按目标学位和学科筛选本地项目" in reply
    assert service.applications.list() == []


def test_chinese_offline_starters_use_existing_tools_and_preserve_selection(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    empty = service.send(identifier, "查看已保存的申请")
    assert empty["messages"][-2]["data"]["name"] == "list_applications"
    assert "还没有保存的申请" in empty["messages"][-1]["data"]["content"]
    service.send(identifier, f"inspect {URL} --provisional")
    saved = service.send(identifier, "确认保存申请")
    application_id = saved["selected_application_id"]
    assert application_id
    assert "已保存申请" in saved["messages"][-1]["data"]["content"]
    listed = service.send(identifier, "查看已保存的申请")
    assert listed["selected_application_id"] == application_id
    rows = json.loads(listed["messages"][-2]["data"]["content"])["data"]["applications"]
    assert [row["application_id"] for row in rows] == [application_id]
    answer = listed["messages"][-1]["data"]["content"]
    assert rows[0]["programme_zh"] in answer
    assert rows[0]["target"]["programme"] not in answer
    assert rows[0]["institution_zh"] == "新加坡国立大学"
    assert "新加坡国立大学" in answer
    status = service.send(identifier, "查看当前申请进度")
    assert status["messages"][-2]["data"]["name"] == "get_application_status"
    assert status["selected_application_id"] == application_id
    assert len(service.applications.list()) == 1


def test_historical_saved_list_uses_its_own_receipt():
    rows = [
        {"target": json.loads((FIXTURES / f"{school}.json").read_text())["target"]}
        for school in ("manchester", "nus")
    ]
    data = {"total_count": 2, "applications": rows}
    receipt = {
        "type": "tool",
        "data": {"name": "list_applications", "content": json.dumps({"ok": True, "data": data})},
    }
    old_answer = "本机已保存 2 份申请。"
    translated = chinese_readback(old_answer, receipt, fixture=True)
    assert "曼彻斯特大学" in translated
    assert "计算机科学与数学理学学士" in translated
    assert "Manchester" not in translated and "BSc" not in translated
    assert "2027年9月" in translated and "2027/28 学年" in translated
    assert "新加坡国立大学" in translated
    assert chinese_readback(old_answer, receipt, fixture=False) is None
    assert chinese_readback(old_answer, {"type": "tool"}, fixture=True) is None
    assert chinese_readback(old_answer, {}, fixture=True) is None


def test_reply_language_applies_to_one_turn_and_preserves_message_text(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    english = service.send(identifier, "hello", reply_language="en")["messages"]
    assert english[0]["data"]["content"] == "hello"
    assert english[0]["data"]["additional_kwargs"]["reply_language"] == "en"
    assert "Hi, I’m Lumio" in english[-1]["data"]["content"]
    listed = service.send(identifier, "View saved applications", reply_language="en")["messages"]
    assert listed[-2]["data"]["name"] == "list_applications"
    assert "No saved applications yet" in listed[-1]["data"]["content"]
    chinese = service.send(identifier, "hello")["messages"]
    assert "你好" in chinese[-1]["data"]["content"]
    assert chinese[: len(english)] == english


def test_supplied_message_identity_is_checkpointed_and_cannot_overwrite(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    message_id = "a72f42bc-8735-4f74-862e-9cb1ca4ae9f4"
    view = service.send(identifier, "list", message_id=message_id.replace("-", "").upper())
    assert view["messages"][0]["data"]["id"] == message_id
    with pytest.raises(ChatError) as error:
        service.send(identifier, "Changed text", message_id=message_id)
    assert error.value.code == "duplicate_message_id"
    assert service.view(identifier)["messages"] == view["messages"]


@pytest.mark.parametrize("message_id", ["", "not-a-uuid", {}, 1])
def test_invalid_message_identity_is_rejected_before_admission(tmp_path, message_id):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    with pytest.raises(ChatError) as error:
        service.send(identifier, "Not accepted", message_id=message_id)
    assert error.value.code == "invalid_message_id"
    assert service.view(identifier)["messages"] == []


@pytest.mark.parametrize("phase,successful", [("immediate", 0), ("followup", 1)])
def test_turn_progress_retains_timeout_stage_after_reopen_without_private_data(
    tmp_path, phase, successful
):
    service = runtime(tmp_path)
    service.model = ProgressModel(timeout_at=phase)
    identifier = service.create()["session_id"]
    assert "turn_progress" not in service.view(identifier)
    with pytest.raises(ChatError) as error:
        service.send(identifier, "Read synthetic catalogue facts")
    assert error.value.code == "subscription_timeout"
    retained = service.view(identifier)
    progress = retained["turn_progress"]
    assert progress == {
        "current_human_message_id": retained["messages"][0]["data"]["id"],
        "pending_stage": "model", "successful_tool_results": successful,
        "failed_tool_results": 0, "unknown_tool_results": 0,
        "last_tool": {"name": "search_catalogue", "outcome": "success"} if successful else None,
        "final_answer_retained": False,
    }
    reopened = runtime(tmp_path)
    reopened.model = ProgressModel(timeout_at="immediate")
    assert reopened.view(identifier)["turn_progress"] == progress
    assert PRIVATE_PROGRESS_CANARY not in json.dumps(progress)
    assert reopened.model.calls == []
    assert reopened.applications.list() == []
    assert reopened.store.get(identifier)["cloud_consent"] == 0


def test_turn_progress_resets_at_human_turn_and_counts_failed_and_cancelled_tools(tmp_path):
    service = runtime(tmp_path)
    service.model = ProgressModel()
    identifier = service.create()["session_id"]
    completed = service.send(identifier, "Read catalogue")
    assert completed["turn_progress"]["successful_tool_results"] == 1
    assert completed["turn_progress"]["final_answer_retained"]
    service.model = ProgressModel(timeout_at="immediate")
    with pytest.raises(ChatError):
        service.send(identifier, "New turn")
    fresh = runtime(tmp_path).view(identifier)["turn_progress"]
    assert fresh["successful_tool_results"] == 0 and fresh["last_tool"] is None
    assert not fresh["final_answer_retained"]
    service.stop_turn(identifier)

    service.model = ProgressModel(
        timeout_at="followup", tool_name="get_catalogue_detail",
        tool_args={"opportunity_id": str(uuid4())},
    )
    with pytest.raises(ChatError):
        service.send(identifier, "Read missing curated record")
    failed = runtime(tmp_path).view(identifier)["turn_progress"]
    assert failed["successful_tool_results"] == 0 and failed["failed_tool_results"] == 1
    assert failed["last_tool"] == {"name": "get_catalogue_detail", "outcome": "failed"}
    assert failed["pending_stage"] == "model" and not failed["final_answer_retained"]
    service.stop_turn(identifier)
    service.model = ProgressModel()
    service.interrupt_after = ["model"]
    pending = service.send(identifier, "Read with explicit stop before tool")
    assert pending["turn_progress"]["pending_stage"] == "tool"
    stopped = service.stop_turn(identifier)["turn_progress"]
    assert stopped["successful_tool_results"] == 0 and stopped["failed_tool_results"] == 1
    assert stopped["last_tool"] == {"name": "search_catalogue", "outcome": "cancelled"}
    assert stopped["pending_stage"] == "none" and stopped["final_answer_retained"]
    assert runtime(tmp_path).view(identifier)["turn_progress"] == stopped
    assert service.applications.list() == []


@pytest.mark.parametrize("content", [
    PRIVATE_PROGRESS_CANARY, "[]", '{"ok":"true"}', '{"data":{"value":"synthetic"}}',
])
def test_turn_progress_treats_unclassified_historical_results_as_unknown(tmp_path, content):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    with service._graph(identifier) as (graph, config):
        graph.update_state(config, {"messages": [
            HumanMessage(content="Synthetic historical read"),
            ToolMessage(
                content=content, name=PRIVATE_PROGRESS_CANARY, tool_call_id="historical",
            ),
        ]}, as_node="model")
    progress = runtime(tmp_path).view(identifier)["turn_progress"]
    assert progress["successful_tool_results"] == progress["failed_tool_results"] == 0
    assert progress["unknown_tool_results"] == 1
    assert progress["last_tool"] == {"name": None, "outcome": "unknown"}
    assert PRIVATE_PROGRESS_CANARY not in json.dumps(progress)


def test_turn_progress_does_not_guess_a_retained_local_report_stage(tmp_path):
    service = runtime(tmp_path)
    service.model = ProgressModel(tool_name="catalogue_bookmark", tool_args={
        "opportunity_id": str(uuid4()), "action": "save", "expected_revision": 0,
    })
    service.interrupt_after = ["tools"]
    identifier = service.create()["session_id"]
    retained = service.send(identifier, "Do not save any record")
    assert retained["pending"] == ["report_workspace_result"]
    progress = retained["turn_progress"]
    assert progress["pending_stage"] == "unknown"
    assert progress["successful_tool_results"] == 0 and progress["failed_tool_results"] == 1
    assert progress["last_tool"] == {"name": "catalogue_bookmark", "outcome": "failed"}
    assert not progress["final_answer_retained"]
    assert runtime(tmp_path).view(identifier)["turn_progress"] == progress
    assert service.applications.list() == []


def test_programming_failure_keeps_private_message_out_of_diagnostics(tmp_path, caplog):
    class Broken(FixtureChatModel):
        def _generate(self, messages, **kwargs):
            raise TypeError("SYNTHETIC-PRIVATE-APPLICANT")

    service = runtime(tmp_path)
    service.model = Broken()
    identifier = service.create("Synthetic diagnostics")["session_id"]
    with pytest.raises(ChatError) as failure:
        service.send(identifier, "hello")
    assert failure.value.code == "turn_failed"
    assert "chat_turn" in caplog.text
    assert "TypeError" in caplog.text
    assert "_generate:" in caplog.text
    assert "SYNTHETIC-PRIVATE-APPLICANT" not in caplog.text
    assert "SYNTHETIC-PRIVATE-APPLICANT" not in str(failure.value)
    assert service.view(identifier)["error_code"] == "turn_failed"
