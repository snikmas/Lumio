"""The actual stale/partial saved readback must agree with browser status."""

import json
from uuid import UUID, uuid4

import pytest
from test_persona_cycle_two import register_document
from test_persona_repairs import ScriptedClient, retained, tool_call, two_tasks
from test_preparation_tasks import FIXTURES, control, forbid_source, identity, outcome, runtime

from study_abroad.agent.application_tools import build_application_tools
from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application import preparation
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.runtime import open_workflow


def expected_status(rt, app):
    status = preparation.application_status_view(rt.applications.status(UUID(app)))
    assert status["next_action"]["description"] == (
        "Refresh the source requirements before continuing preparation."
    )
    assert any("partial" in blocker for blocker in status["blockers"])
    assert any("stale" in blocker for blocker in status["blockers"])
    return status


@pytest.mark.parametrize("via", ["activate", "show", "get", "list", "chat_return"])
def test_stale_partial_saved_readback_agrees_with_browser_without_changing_records(tmp_path, via):
    rt, chat, app, first, second = two_tasks(tmp_path)
    before = rt.applications.get(UUID(app))
    tasks_before = retained(rt, chat)
    expected = expected_status(rt, app)
    assert before.draft.next_action.description != expected["next_action"]["description"]
    rt = runtime(tmp_path)  # read/return after reopening the actual durable state
    forbid_source(rt)
    if via == "activate":
        readback = control(rt, chat, "activate", {"selector": identity(first)["workflow_id"]})
    elif via == "show":
        readback = control(rt, chat, "show", {"selector": identity(first)["workflow_id"]})
    elif via == "get":
        done = rt.send(chat, f"get {app}")
        readback = outcome(done)
        assert done["selected_application_id"] == app
        assert done["active_workflow_id"] == identity(first)["workflow_id"]
    elif via == "list":
        readback = outcome(rt.send(chat, "list"))
        summary = readback["data"]["applications"][0]
        assert summary["next_action"] == expected["next_action"]
        assert summary["blockers"] == expected["blockers"]
        assert summary["unknowns"] == expected["unknowns"]
    else:
        script = ScriptedClient(
            [
                tool_call("preparation_workflow", action="list"),
                tool_call(
                    "preparation_workflow",
                    action="activate",
                    selector=identity(first)["workflow_id"],
                ),
                {"message": expected["next_action"]["description"], "tool_call": None},
            ]
        )
        rt.model = SubscriptionChatModel(client=script)
        done = rt.send(chat, "Return to Maths, show its next action and blockers; do not research")
        readback = outcome(done)
        supplied = json.loads(script.calls[-1]["payload"]["messages"][-1]["content"])
        assert supplied["data"]["status"] == expected
        assert done["selected_application_id"] == app
        assert done["active_workflow_id"] == identity(first)["workflow_id"]
        assert len(script.calls) == 3
    if via != "list":
        assert readback["data"]["status"] == expected
        stored = readback["data"] if via == "get" else readback["data"]["application"]
        assert stored["draft"] == before.draft.model_dump(mode="json")
        assert stored["version"] == expected["version"]
    browser_status = BrowserWorkspace(rt).application_detail(app)["status"]
    assert {key: browser_status[key] for key in expected} == expected
    assert rt.applications.get(UUID(app)) == before
    assert retained(rt, chat) == tasks_before
    if via in {"show", "list"}:
        assert rt.view(chat)["active_workflow_id"] == identity(second)["workflow_id"]


def test_completed_task_status_includes_registered_document_readiness_from_same_snapshot(tmp_path):
    rt, chat, app, first, _ = two_tasks(tmp_path)
    document = register_document(tmp_path)
    with open_workflow(tmp_path, FIXTURES) as service:
        service.attach_document(UUID(app), document.document_id)
    before = rt.applications.get(UUID(app))
    tasks_before = retained(rt, chat)
    forbid_source(rt)
    shown = control(rt, chat, "show", {"selector": identity(first)["workflow_id"]})
    assert shown["ok"]
    browser_status = BrowserWorkspace(rt).application_detail(app)["status"]
    assert shown["data"]["status"] == {key: browser_status[key] for key in shown["data"]["status"]}
    assert shown["data"]["status"]["version"] == shown["data"]["application"]["version"] == 2
    assert rt.applications.get(UUID(app)) == before
    assert retained(rt, chat) == tasks_before


@pytest.mark.parametrize("tool_name", ["get_application", "list_applications"])
@pytest.mark.parametrize("mismatch", ["version", "identity"])
def test_saved_readback_rejects_mismatched_status_identity_or_version(
    tmp_path, tool_name, mismatch
):
    rt, _, app, _, _ = two_tasks(tmp_path)
    before = rt.applications.get(UUID(app))
    status = rt.applications.status(UUID(app))
    wrong = status.model_copy(
        update={"version": status.version + 1}
        if mismatch == "version"
        else {"application_id": uuid4()}
    )
    tool = next(
        t
        for t in build_application_tools(repository=rt.applications, status_reader=lambda _: wrong)
        if t.name == tool_name
    )
    args = {"application_id": app} if tool_name == "get_application" else {}
    result = tool.invoke(args)
    assert result["error"]["code"] == "application_conflict"
    assert "data" not in result
    assert rt.applications.get(UUID(app)) == before


@pytest.mark.parametrize("tool_name", ["get_application", "list_applications"])
def test_real_concurrent_version_change_cannot_pair_saved_record_with_newer_status(
    tmp_path, tool_name
):
    rt, _, app, _, _ = two_tasks(tmp_path)
    document = register_document(tmp_path)

    def changed_status(application_id):
        with open_workflow(tmp_path, FIXTURES) as service:
            service.attach_document(application_id, document.document_id)
        return rt.applications.status(application_id)

    tool = next(
        t
        for t in build_application_tools(repository=rt.applications, status_reader=changed_status)
        if t.name == tool_name
    )
    args = {"application_id": app} if tool_name == "get_application" else {}
    result = tool.invoke(args)
    assert result["error"]["code"] == "application_conflict"
    assert "data" not in result
    assert rt.applications.get(UUID(app)).version == 2


@pytest.mark.parametrize("via", ["get", "task", "list"])
def test_ordinary_readback_does_not_export_replaced_fact_values_from_audit_history(tmp_path, via):
    rt, chat, app, first, _ = two_tasks(tmp_path)
    marker = "SYNTHETIC_PREVIOUS_APPLICANT_FACT"
    with open_workflow(tmp_path, FIXTURES) as service:
        service.confirm_applicant_facts(
            UUID(app),
            {
                "facts": [{"key": "synthetic_fact", "value": marker, "applicant_confirmed": True}],
            },
        )
        service.confirm_applicant_facts(
            UUID(app),
            {
                "facts": [
                    {
                        "key": "synthetic_fact",
                        "value": "replacement-synthetic-value",
                        "applicant_confirmed": True,
                        "replace_existing": True,
                    }
                ],
            },
        )
    before = rt.applications.get(UUID(app))
    tasks_before = retained(rt, chat)
    full_status_before = rt.applications.status(UUID(app)).model_dump(mode="json")
    assert marker in json.dumps(full_status_before["changes"])
    assert marker not in before.model_dump_json()
    tools = {tool.name: tool for tool in rt.tools}
    if via == "get":
        result = tools["get_application"].invoke({"application_id": app})
        status = result["data"]["status"]
    elif via == "task":
        result = control(rt, chat, "show", {"selector": identity(first)["workflow_id"]})
        status = result["data"]["status"]
    else:
        result = tools["list_applications"].invoke({})
        summary = result["data"]["applications"][0]
        assert summary["next_action"] == full_status_before["next_action"]
        assert summary["blockers"] == full_status_before["blockers"]
        status = None
    assert result["ok"]
    assert marker not in json.dumps(result)
    assert '"changes"' not in json.dumps(result)
    if status is not None:
        assert status == preparation.application_status_view(rt.applications.status(UUID(app)))
        assert status["application_id"] == app
        assert status["version"] == before.version
        assert "changes" not in status
    # This fix adds no filtering or behavior change to the existing explicit
    # status operation, and never edits the retained audit history.
    explicit = tools["get_application_status"].invoke({"application_id": app})
    assert explicit["data"] == full_status_before
    assert marker in json.dumps(explicit["data"]["changes"])
    assert rt.applications.get(UUID(app)) == before
    assert retained(rt, chat) == tasks_before
