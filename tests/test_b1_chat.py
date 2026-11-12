"""B1 intake clarification and explicit scope at the actual offline chat boundary."""

import json
from pathlib import Path

from study_abroad.application.chat_runtime import create_chat_runtime

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"


def result(view):
    return json.loads(
        next(m["data"]["content"] for m in reversed(view["messages"]) if m["type"] == "tool")
    )


def test_missing_intake_clarifies_then_explicit_uncertainty_allows_preview(tmp_path):
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    session = runtime.create()["session_id"]
    clarification = result(runtime.send(session, f"inspect {URL}"))
    assert clarification["kind"] == "clarification"
    assert clarification["data"]["fields"] == ["intake"]
    assert not (tmp_path / "applications.sqlite3").exists()
    preview = result(runtime.send(session, "not sure"))
    assert preview["kind"] == "preview"
    assert preview["data"]["context"]["requested_intake"] is None
    assert preview["data"]["context"]["provisional"] is True
    assert preview["data"]["saved"] is False


def test_new_missing_intake_prevents_old_draft_save(tmp_path):
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    session = runtime.create()["session_id"]
    assert result(runtime.send(session, f"inspect {URL} --provisional"))["ok"]
    runtime.send(session, f"inspect {URL}")
    response = runtime.send(session, "save")
    assert "Inspect a programme" in response["messages"][-1]["data"]["content"]
    assert not (tmp_path / "applications.sqlite3").exists()


def test_independent_inspection_preserves_saved_selection(tmp_path):
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    session = runtime.create()["session_id"]
    runtime.send(session, f"inspect {URL} --provisional")
    selected = runtime.send(session, "save")["selected_application_id"]
    manchester = json.loads((FIXTURES / "manchester.json").read_text())["target"]
    view = runtime.send(
        session, f"inspect {manchester['candidate_url']} --intake '{manchester['intake']}'"
    )
    assert result(view)["kind"] == "preview"
    assert result(view)["data"]["context"]["application_id"] is None
    assert result(view)["data"]["context"]["selected_application_id"] == selected
    assert view["selected_application_id"] == selected


def test_follow_up_intake_is_used_and_saved_scope_recheck_is_explicit(tmp_path):
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    session = runtime.create()["session_id"]
    target = json.loads((FIXTURES / "manchester.json").read_text())["target"]
    runtime.send(session, f"inspect {target['candidate_url']}")
    preview = result(runtime.send(session, target["intake"]))
    assert preview["kind"] == "preview"
    assert preview["data"]["context"]["requested_intake"] == target["intake"]
    selected = runtime.send(session, "save")["selected_application_id"]
    rechecked = result(runtime.send(session, f"inspect --application {selected}"))
    assert rechecked["kind"] == "preview"
    assert rechecked["data"]["context"]["application_id"] == selected
    conflict = result(
        runtime.send(session, f"inspect --application {selected} --intake 'Wrong intake'")
    )
    assert conflict["kind"] == "clarification"


def saved_session(tmp_path):
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    session = runtime.create()["session_id"]
    target = json.loads((FIXTURES / "manchester.json").read_text())["target"]
    runtime.send(session, f"inspect {target['candidate_url']} --intake '{target['intake']}'")
    selected = runtime.send(session, "save")["selected_application_id"]
    return runtime, session, selected, target


def test_conflicting_intake_requires_explicit_recheck_choice(tmp_path):
    runtime, session, selected, target = saved_session(tmp_path)
    conflict = result(
        runtime.send(session, f"inspect --application {selected} --intake 'Wrong intake'")
    )
    assert conflict["data"]["reason"] == "scope_conflict"
    unsure = runtime.send(session, "not sure")
    assert unsure["messages"][-1]["data"]["content"].endswith("'separate inspection'.")
    assert unsure["messages"][-2]["type"] == "human"
    recheck = runtime.send(session, "recheck saved scope")
    assert result(recheck)["kind"] == "preview"
    assert result(recheck)["data"]["context"]["requested_intake"] == target["intake"]
    assert recheck["selected_application_id"] == selected
    assert len(runtime.applications.list()) == 1


def test_conflicting_intake_separate_inspection_requires_url(tmp_path):
    runtime, session, selected, target = saved_session(tmp_path)
    runtime.send(session, f"inspect --application {selected} --intake 'Wrong intake'")
    separate = runtime.send(session, "separate inspection")
    assert result(separate)["kind"] == "clarification"
    assert result(separate)["data"]["reason"] == "missing_scope"
    assert result(separate)["data"]["fields"] == ["source_url"]
    assert result(separate)["data"]["application_id"] is None
    assert separate["selected_application_id"] == selected
    assert len(runtime.applications.list()) == 1


def test_source_url_conflict_separate_inspection_preserves_selection(tmp_path):
    runtime, session, selected, target = saved_session(tmp_path)
    conflict = result(
        runtime.send(session, f"inspect {URL} --application {selected} --provisional")
    )
    assert conflict["data"]["reason"] == "scope_conflict"
    assert conflict["data"]["fields"] == ["source_url"]
    separate = runtime.send(session, "separate inspection")
    preview = result(separate)
    assert preview["kind"] == "preview"
    assert preview["data"]["context"]["source_url"] == URL
    assert preview["data"]["context"]["application_id"] is None
    assert separate["selected_application_id"] == selected
    assert "Selected application remains" in separate["messages"][-1]["data"]["content"]
    assert len(runtime.applications.list()) == 1


def test_help_and_slash_commands_are_not_intake_answers(tmp_path):
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    session = runtime.create()["session_id"]
    runtime.send(session, f"inspect {URL}")
    for command in ("help", "/unknown", "quit"):
        view = runtime.send(session, command)
        assert view["messages"][-2]["type"] == "human"
        assert result(view)["kind"] == "clarification"
    assert result(runtime.send(session, "not sure"))["kind"] == "preview"
