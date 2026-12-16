"""Run with .venv/bin/pytest -q tests/test_portal_execution.py; all data stays synthetic."""

from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from portal_execution_harness import SyntheticPortal
from test_portal_pilot import NOW, approved, original, review, save, start
from test_portal_pilot import pilot as pilot

from study_abroad.api.browser import create_browser_app
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_execution import PortalExecutor
from study_abroad.domain.portal_execution import ExecutionCommand, ExecutionReceipt
from study_abroad.infrastructure.portal_execution import SyntheticPortalHttpAdapter


def setup_execution(pilot, *, documents=False):
    app, _ = start(pilot)
    if documents:
        doc = original(pilot, app)
        save(pilot, app, documents={"passport": [{"document_id": doc.document_id, "version": 1}]})
        review(pilot, app)
        review(pilot, app, "approve")
    else:
        approved(pilot, app)
    review(pilot, app, "handoff")
    handoff = UUID(pilot.view(app)["record"]["handoff_id"])
    portal = SyntheticPortal()
    executor = PortalExecutor(pilot, SyntheticPortalHttpAdapter(httpx.MockTransport(portal)))
    return app, handoff, portal, executor


def act(executor, app, handoff, action, **overrides):
    current = executor.view(app, handoff)
    request = ExecutionCommand(
        action_id=uuid4(),
        handoff_id=handoff,
        action=action,
        expected_revision=current.revision if current else 0,
        plan_digest=current.plan.digest if current else None,
        **overrides,
    )
    return executor.command(app, request), request


def ready(executor, app, handoff, portal):
    act(executor, app, handoff, "create")
    act(executor, app, handoff, "authorize_preparation", confirmed_exact_package=True)
    prepared, _ = act(executor, app, handoff, "prepare")
    assert prepared.state == "human_pause"
    portal.human_completed.add(prepared.plan.operation_id)
    act(
        executor,
        app,
        handoff,
        "approve_dispatch",
        confirmed_exact_package=True,
        human_steps_completed=True,
    )


def test_form_upload_human_pause_single_use_dispatch_receipt_and_restart(pilot):
    app, handoff, portal, executor = setup_execution(pilot, documents=True)
    ready(executor, app, handoff, portal)
    plan = executor.view(app, handoff).plan
    assert portal.plans[plan.operation_id].fields["legal_name"] == "Synthetic Applicant"
    assert len(portal.uploads[plan.operation_id]) == 1
    assert portal.dispatches == 0
    result, request = act(executor, app, handoff, "dispatch")
    assert result.state == "received"
    assert result.receipt.institution_confirmed is False
    assert result.receipt.receipt_id.startswith("SYNTHETIC-")
    reopened = PortalExecutor(pilot, executor.adapter)
    assert reopened.view(app, handoff) == result
    assert reopened.command(app, request) == result
    assert portal.dispatches == 1
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "dispatch")
    with pytest.raises(WorkflowConflict, match="execution"):
        save(pilot, app)
    assert pilot.workflow.get_submission_status(app).state == "not_submitted"


def test_disclosure_authorization_and_human_approval_are_separate(pilot):
    app, handoff, portal, executor = setup_execution(pilot)
    act(executor, app, handoff, "create")
    for action in ("prepare", "dispatch", "approve_dispatch", "authorize_preparation"):
        with pytest.raises(WorkflowConflict):
            act(executor, app, handoff, action)
    assert portal.requests == []
    act(executor, app, handoff, "authorize_preparation", confirmed_exact_package=True)
    act(executor, app, handoff, "prepare")
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "approve_dispatch", confirmed_exact_package=True)
    assert portal.dispatches == 0


@pytest.mark.parametrize("accepted", [True, False])
def test_uncertain_dispatch_must_reconcile_and_retry_needs_fresh_approval(pilot, accepted):
    app, handoff, portal, executor = setup_execution(pilot)
    ready(executor, app, handoff, portal)
    portal.drop_after_submit = accepted
    portal.drop_before_submit = not accepted
    result, request = act(executor, app, handoff, "dispatch")
    assert result.state == "outcome_unknown" and result.approval_consumed_at
    assert executor.command(app, request).state == "outcome_unknown"
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "dispatch")
    reconciled, _ = act(executor, app, handoff, "reconcile")
    assert reconciled.state == ("received" if accepted else "not_received")
    if not accepted:
        portal.drop_before_submit = False
        with pytest.raises(WorkflowConflict):
            act(executor, app, handoff, "dispatch")
        act(
            executor,
            app,
            handoff,
            "approve_dispatch",
            confirmed_exact_package=True,
            human_steps_completed=True,
        )
        assert act(executor, app, handoff, "dispatch")[0].state == "received"
    assert portal.dispatches == 1


def test_partial_upload_reconciles_before_same_operation_retry(pilot):
    app, handoff, portal, executor = setup_execution(pilot, documents=True)
    act(executor, app, handoff, "create")
    act(executor, app, handoff, "authorize_preparation", confirmed_exact_package=True)
    portal.fail_upload = True
    result, _ = act(executor, app, handoff, "prepare")
    assert result.state == "preparation_unknown"
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "prepare")
    assert act(executor, app, handoff, "reconcile")[0].state == "authorized"
    portal.fail_upload = False
    retried, _ = act(executor, app, handoff, "prepare")
    assert retried.state == "human_pause"
    assert len(portal.plans) == 1


def test_current_package_expiry_and_cross_application_guards(pilot):
    app, handoff, portal, executor = setup_execution(pilot)
    ready(executor, app, handoff, portal)
    other, _ = start(pilot)
    with pytest.raises(WorkflowConflict):
        executor.view(other, handoff)
    pilot.clock = lambda: NOW + timedelta(days=2)
    with pytest.raises(WorkflowConflict, match="expired"):
        act(executor, app, handoff, "dispatch")
    assert portal.dispatches == 0


def test_invalid_receipt_cannot_confirm_submission(pilot):
    app, handoff, portal, executor = setup_execution(pilot)
    ready(executor, app, handoff, portal)
    portal.invalid_status = True
    assert act(executor, app, handoff, "dispatch")[0].state == "outcome_unknown"
    portal.invalid_status = False
    assert act(executor, app, handoff, "reconcile")[0].state == "received"
    assert portal.dispatches == 1


@pytest.mark.parametrize("mode", ["fixture", "live"])
def test_applicant_api_has_no_execution_endpoint_or_adapter_injection(tmp_path, mode):
    from inspect import signature
    from pathlib import Path

    runtime = create_chat_runtime(
        workspace=tmp_path,
        provider="fixture",
        fixtures=Path(__file__).parent / "fixtures/programmes",
    )
    runtime.policy["mode"] = mode
    assert "portal_execution_adapter" not in signature(create_browser_app).parameters
    app = create_browser_app(runtime, origins={"http://127.0.0.1:3000"})
    with TestClient(app, base_url="http://127.0.0.1:8769") as client:
        path = f"/api/applications/{uuid4()}/portal-execution"
        body = ExecutionCommand(
            action_id=uuid4(), handoff_id=uuid4(), action="create", expected_revision=0
        ).model_dump(mode="json")
        assert client.post(path, json=body).status_code == 401
        token = client.get("/api/bootstrap").json()["data"]["csrf"]
        assert client.post(path, json=body).status_code == 403
        client.headers.update({"Origin": "http://127.0.0.1:3000", "X-CSRF-Token": token})
        assert client.post(path, json=body).status_code == 404
        assert client.get(path + "/" + str(uuid4())).status_code == 404
        assert client.get("/api/applications").json()["data"] == []


def test_changed_package_revocation_and_foreign_action_reuse_are_blocked(pilot):
    app, handoff, portal, executor = setup_execution(pilot)
    created, request = act(executor, app, handoff, "create")
    with pytest.raises(WorkflowConflict, match="different request"):
        executor.command(app, request.model_copy(update={"action": "prepare"}))
    act(executor, app, handoff, "authorize_preparation", confirmed_exact_package=True)
    act(executor, app, handoff, "revoke")
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "prepare")
    assert not portal.requests
    save(pilot, app, name="Changed Synthetic Applicant")
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "authorize_preparation", confirmed_exact_package=True)
    assert created.plan.fields["legal_name"] == "Synthetic Applicant"


def test_wrong_operation_receipt_does_not_enable_retry(pilot):
    app, handoff, portal, executor = setup_execution(pilot)
    ready(executor, app, handoff, portal)

    class WrongReceipt:
        def dispatch(self, plan):
            return ExecutionReceipt(
                operation_id=uuid4(),
                plan_digest=plan.digest,
                status="received",
                receipt_id="forged",
            )

    executor.adapter.dispatch = WrongReceipt().dispatch
    assert act(executor, app, handoff, "dispatch")[0].state == "outcome_unknown"
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "dispatch")


def test_dedicated_sandbox_api_executes_full_flow_without_a_server(tmp_path, monkeypatch):
    from pathlib import Path

    from study_abroad.application import portal_sandbox

    portal = SyntheticPortal()
    monkeypatch.setattr(portal_sandbox, "SyntheticPortal", lambda: portal)
    runtime = create_chat_runtime(
        workspace=tmp_path,
        provider="fixture",
        fixtures=Path(__file__).parent / "fixtures/programmes",
    )
    application = create_browser_app(runtime, origins={"http://127.0.0.1:3000"})
    with TestClient(application, base_url="http://127.0.0.1:8769") as client:
        csrf = client.get("/api/bootstrap").json()["data"]["csrf"]
        client.headers.update({"Origin": "http://127.0.0.1:3000", "X-CSRF-Token": csrf})
        identity = client.post(
            "/api/portal-sandbox/start",
            json={
                "confirmed_synthetic_only": True,
            },
        ).json()["data"]
        handoff = identity["handoff_id"]
        path = "/api/portal-sandbox"
        execution = None
        for action in (
            "create",
            "authorize_preparation",
            "prepare",
            "approve_dispatch",
            "dispatch",
        ):
            body = {
                "action_id": str(uuid4()),
                "handoff_id": handoff,
                "action": action,
                "expected_revision": execution["revision"] if execution else 0,
                "plan_digest": execution["plan"]["digest"] if execution else None,
                "confirmed_exact_package": True,
                "human_steps_completed": True,
            }
            result = client.post(path, json=body)
            assert result.status_code == 200, result.text
            execution = result.json()["data"]
            if action == "create":
                assert portal.requests == []
            if action == "prepare":
                assert execution["state"] == "human_pause"
                operation = UUID(execution["plan"]["operation_id"])
                assert portal.plans[operation].fields["legal_name"] == "Synthetic Applicant"
                assert len(portal.uploads[operation]) == 1
                assert portal.dispatches == 0
        view = client.get(path + "/" + handoff).json()["data"]
        assert view["available"] and view["mode"] == "synthetic_execution"
        assert view["execution"]["state"] == "received"
        assert view["execution"]["receipt"]["institution_confirmed"] is False
        assert client.post(path, json=body).json() == result.json()
        assert portal.dispatches == 1
        assert client.get("/api/applications").json()["data"] == []


def test_concurrent_reconciliation_cannot_overtake_dispatch(pilot):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from study_abroad.agent.chat import ChatError

    app, handoff, portal, executor = setup_execution(pilot)
    ready(executor, app, handoff, portal)
    entered, release = Event(), Event()
    original_dispatch = executor.adapter.dispatch

    def dispatch(plan):
        entered.set()
        assert release.wait(timeout=5)
        return original_dispatch(plan)

    executor.adapter.dispatch = dispatch
    with ThreadPoolExecutor(max_workers=1) as pool:
        job = pool.submit(act, executor, app, handoff, "dispatch")
        assert entered.wait(timeout=5)
        try:
            with pytest.raises(ChatError, match="still executing"):
                act(executor, app, handoff, "reconcile")
        finally:
            release.set()
        assert job.result()[0].state == "received"
    assert portal.dispatches == 1


def test_crash_after_durable_dispatch_reservation_reconciles_without_resending(pilot):
    app, handoff, portal, executor = setup_execution(pilot)
    ready(executor, app, handoff, portal)

    def crashed(plan):
        raise RuntimeError("Synthetic programming error, deliberately not hidden")

    executor.adapter.dispatch = crashed
    with pytest.raises(RuntimeError):
        act(executor, app, handoff, "dispatch")
    assert executor.view(app, handoff).state == "dispatching"
    with pytest.raises(WorkflowConflict):
        act(executor, app, handoff, "dispatch")
    assert act(executor, app, handoff, "reconcile")[0].state == "not_received"
    assert portal.dispatches == 0


@pytest.mark.parametrize("mode", ["fixture", "live"])
def test_isolated_sandbox_uses_fixed_inputs_and_is_unavailable_outside_fixture(tmp_path, mode):
    from pathlib import Path

    runtime = create_chat_runtime(
        workspace=tmp_path,
        provider="fixture",
        fixtures=Path(__file__).parent / "fixtures/programmes",
    )
    runtime.policy["mode"] = mode
    application = create_browser_app(runtime, origins={"http://127.0.0.1:3000"})
    with TestClient(application, base_url="http://127.0.0.1:8769") as client:
        assert (
            client.post(
                "/api/portal-sandbox/start", json={"confirmed_synthetic_only": True}
            ).status_code
            == 401
        )
        token = client.get("/api/bootstrap").json()["data"]["csrf"]
        assert (
            client.post(
                "/api/portal-sandbox/start", json={"confirmed_synthetic_only": True}
            ).status_code
            == 403
        )
        client.headers.update({"Origin": "http://127.0.0.1:3000", "X-CSRF-Token": token})
        assert client.get("/api/portal-sandbox/status").json()["data"]["available"] is (
            mode == "fixture"
        )
        for injected in ("facts", "documents", "workspace", "destination", "password"):
            assert (
                client.post(
                    "/api/portal-sandbox/start",
                    json={"confirmed_synthetic_only": True, injected: "untrusted"},
                ).status_code
                == 422
            )
        started = client.post("/api/portal-sandbox/start", json={"confirmed_synthetic_only": True})
        if mode == "live":
            assert started.json()["ok"] is False
            return
        identity = started.json()["data"]
        assert (
            client.post(
                "/api/portal-sandbox/start", json={"confirmed_synthetic_only": True}
            ).json()["data"]
            == identity
        )
        execution = None
        for action in (
            "create",
            "authorize_preparation",
            "prepare",
            "approve_dispatch",
            "dispatch",
        ):
            response = client.post(
                "/api/portal-sandbox",
                json={
                    "action_id": str(uuid4()),
                    "handoff_id": identity["handoff_id"],
                    "action": action,
                    "expected_revision": execution["revision"] if execution else 0,
                    "plan_digest": execution["plan"]["digest"] if execution else None,
                    "confirmed_exact_package": True,
                    "human_steps_completed": True,
                },
            )
            assert response.status_code == 200, response.text
            execution = response.json()["data"]
        assert execution["state"] == "received"
        assert execution["plan"]["fields"]["legal_name"] == "Synthetic Applicant"
        assert execution["plan"]["documents"][0]["filename"] == "SYNTHETIC-passport.pdf"
        assert execution["receipt"]["institution_confirmed"] is False
        assert client.get("/api/applications").json()["data"] == []
        assert not list(tmp_path.rglob("SYNTHETIC-passport.pdf"))


@pytest.fixture
def sandbox_session():
    from study_abroad.application.portal_sandbox import PortalSandbox

    sandbox = PortalSandbox()
    sandbox.start()
    try:
        yield sandbox
    finally:
        sandbox.close()


def sandbox_act(sandbox, action):
    handoff = sandbox.handoff_id
    current = sandbox.view(handoff)
    return sandbox.command(
        ExecutionCommand(
            action_id=uuid4(),
            handoff_id=handoff,
            action=action,
            expected_revision=current.revision if current else 0,
            plan_digest=current.plan.digest if current else None,
            confirmed_exact_package=True,
            human_steps_completed=True,
        )
    )


def advance_sandbox(sandbox, target):
    if target == "not_started":
        return
    sandbox_act(sandbox, "create")
    if target == "review":
        return
    sandbox_act(sandbox, "authorize_preparation")
    if target == "authorized":
        return

    def crashed(plan, documents=None):
        raise RuntimeError("Synthetic process interruption")

    if target == "preparing":
        sandbox.executor.adapter.prepare = crashed
        with pytest.raises(RuntimeError):
            sandbox_act(sandbox, "prepare")
        return
    if target == "preparation_unknown":
        sandbox.portal.fail_upload = True
    sandbox_act(sandbox, "prepare")
    if target in {"human_pause", "preparation_unknown"}:
        return
    sandbox_act(sandbox, "approve_dispatch")
    if target == "approved":
        return
    if target == "dispatching":
        sandbox.executor.adapter.dispatch = crashed
        with pytest.raises(RuntimeError):
            sandbox_act(sandbox, "dispatch")
        return
    if target == "outcome_unknown":
        sandbox.portal.drop_after_submit = True
    elif target == "not_received":
        sandbox.portal.drop_before_submit = True
    sandbox_act(sandbox, "dispatch")
    if target == "not_received":
        sandbox_act(sandbox, "reconcile")


@pytest.mark.parametrize("terminal", ["received", "revoked", "expired"])
def test_explicit_start_rotates_terminal_sandbox_and_removes_old_temporary_state(
    sandbox_session, terminal
):
    sandbox = sandbox_session
    previous_identity = sandbox.start()
    old_workspace = sandbox.executor.pilot.workflow.documents.workspace
    old_portal = sandbox.portal
    if terminal == "received":
        advance_sandbox(sandbox, "received")
    else:
        advance_sandbox(sandbox, "review")
        if terminal == "revoked":
            sandbox_act(sandbox, "revoke")
        else:
            now = sandbox.executor.pilot.clock()
            sandbox.executor.pilot.clock = lambda: now + timedelta(days=2)
    before = sandbox.view(previous_identity[1])
    assert before is not None
    if terminal == "received":
        assert before.receipt is not None and before.receipt.receipt_id
    assert sandbox.view(previous_identity[1]) == before
    assert old_workspace.exists()

    replacement = sandbox.start()
    assert replacement[0] != previous_identity[0]
    assert replacement[1] != previous_identity[1]
    assert not old_workspace.exists()
    assert sandbox.executor.pilot.workflow.documents.workspace.exists()
    assert sandbox.portal is not old_portal
    assert sandbox.portal.requests == [] and sandbox.portal.receipts == {}
    assert sandbox.view(replacement[1]) is None
    with pytest.raises(WorkflowConflict, match="Start this isolated"):
        sandbox.view(previous_identity[1])
    assert sandbox.start() == replacement
    assert sandbox_act(sandbox, "create").state == "review"


@pytest.mark.parametrize(
    "state",
    [
        "not_started",
        "review",
        "authorized",
        "human_pause",
        "approved",
        "not_received",
        "preparing",
        "preparation_unknown",
        "dispatching",
        "outcome_unknown",
    ],
)
def test_start_preserves_active_and_interrupted_sandbox_identity(sandbox_session, state):
    sandbox = sandbox_session
    identity = sandbox.start()
    advance_sandbox(sandbox, state)
    before = sandbox.view(identity[1])
    assert (before.state if before else "not_started") == state
    workspace = sandbox.executor.pilot.workflow.documents.workspace
    portal = sandbox.portal
    if state in {"preparing", "preparation_unknown", "dispatching", "outcome_unknown"}:
        now = sandbox.executor.pilot.clock()
        sandbox.executor.pilot.clock = lambda: now + timedelta(days=2)
    assert sandbox.start() == identity
    assert sandbox.view(identity[1]) == before
    assert workspace.exists() and sandbox.portal is portal


def test_failed_terminal_rotation_preserves_receipt_and_old_workspace(sandbox_session, monkeypatch):
    sandbox = sandbox_session
    identity = sandbox.start()
    advance_sandbox(sandbox, "received")
    receipt = sandbox.view(identity[1])
    workspace = sandbox.executor.pilot.workflow.documents.workspace

    def fail_start(self, request):
        raise WorkflowConflict("Synthetic replacement initialization failed")

    from study_abroad.application.portal_pilot import PortalPilot

    monkeypatch.setattr(PortalPilot, "start", fail_start)
    with pytest.raises(WorkflowConflict, match="replacement initialization failed"):
        sandbox.start()
    assert sandbox.view(identity[1]) == receipt
    assert workspace.exists()


@pytest.mark.parametrize(
    "state",
    [
        "not_started",
        "review",
        "authorized",
        "human_pause",
        "approved",
        "not_received",
    ],
)
def test_explicit_start_rotates_expired_idle_sandbox(sandbox_session, state):
    sandbox = sandbox_session
    identity = sandbox.start()
    advance_sandbox(sandbox, state)
    workspace = sandbox.executor.pilot.workflow.documents.workspace
    now = sandbox.executor.pilot.clock()
    sandbox.executor.pilot.clock = lambda: now + timedelta(days=2)
    replacement = sandbox.start()
    assert replacement[0] != identity[0] and replacement[1] != identity[1]
    assert sandbox.view(replacement[1]) is None
    assert not workspace.exists()


def test_sandbox_api_keeps_receipt_until_new_start_then_runs_another_exercise(tmp_path):
    from pathlib import Path

    runtime = create_chat_runtime(
        workspace=tmp_path,
        provider="fixture",
        fixtures=Path(__file__).parent / "fixtures/programmes",
    )
    application = create_browser_app(runtime, origins={"http://127.0.0.1:3000"})
    with TestClient(application, base_url="http://127.0.0.1:8769") as client:
        token = client.get("/api/bootstrap").json()["data"]["csrf"]
        client.headers.update({"Origin": "http://127.0.0.1:3000", "X-CSRF-Token": token})
        previous = None
        operation_ids = set()
        for _ in range(2):
            started = client.post(
                "/api/portal-sandbox/start", json={"confirmed_synthetic_only": True}
            )
            assert started.status_code == 200, started.text
            identity = started.json()["data"]
            if previous:
                assert identity != previous
                assert (
                    client.get("/api/portal-sandbox/" + previous["handoff_id"]).status_code == 409
                )
            execution = None
            for action in (
                "create",
                "authorize_preparation",
                "prepare",
                "approve_dispatch",
                "dispatch",
            ):
                result = client.post(
                    "/api/portal-sandbox",
                    json={
                        "action_id": str(uuid4()),
                        "handoff_id": identity["handoff_id"],
                        "action": action,
                        "expected_revision": execution["revision"] if execution else 0,
                        "plan_digest": execution["plan"]["digest"] if execution else None,
                        "confirmed_exact_package": True,
                        "human_steps_completed": True,
                    },
                )
                assert result.status_code == 200, result.text
                execution = result.json()["data"]
            assert execution["state"] == "received"
            assert execution["receipt"]["receipt_id"]
            assert execution["receipt"]["institution_confirmed"] is False
            view = "/api/portal-sandbox/" + identity["handoff_id"]
            assert client.get(view).json()["data"]["execution"] == execution
            assert client.get(view).json()["data"]["execution"] == execution
            operation_ids.add(execution["plan"]["operation_id"])
            previous = identity
        assert len(operation_ids) == 2
        assert client.get("/api/applications").json()["data"] == []
