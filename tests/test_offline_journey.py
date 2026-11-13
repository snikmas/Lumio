"""Whole offline journeys across real process boundaries; no live accounts or files."""

import json
import subprocess
import sys
import textwrap
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

HEADER = """
import json, os, sys
from datetime import UTC, datetime
from pathlib import Path
from study_abroad.application.runtime import open_workflow
workspace, fixtures = Path(sys.argv[1]), Path(sys.argv[2])
data = json.loads(sys.argv[3])
"""
WORKFLOW = (
    HEADER
    + """
with open_workflow(workspace, fixtures, fixture_outcome=data.get('outcome', 'success')) as service:
    service.clock = lambda: datetime(2026, 11, 10, 12, tzinfo=UTC)
"""
)


def child(workspace, fixtures, code, data=None, *, workflow=True, expected=0):
    """Each call has fresh imports, connections and in-memory state."""
    script = (
        WORKFLOW + textwrap.indent(textwrap.dedent(code), "    ") if workflow else HEADER + code
    )
    result = subprocess.run(
        [sys.executable, "-c", script, str(workspace), str(fixtures), json.dumps(data or {})],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == expected, result.stderr + result.stdout
    return json.loads(result.stdout) if result.stdout.strip() else None


@pytest.fixture
def complete_fixture(tmp_path, draft):
    # Invented complete route. The source-derived university fixtures intentionally
    # retain gaps and cannot demonstrate submission readiness.
    draft.requirements_complete = True
    draft.requirements[0].fulfilment = "document"
    draft.requirements[0].document_kind = "transcript"
    draft.requirements[1].fulfilment = "fact"
    directory = tmp_path / "synthetic-source"
    directory.mkdir()
    (directory / "route.json").write_text(draft.model_dump_json(), encoding="utf-8")
    return directory


CREATE = """
draft = service.inspect_programme(
    'https://example.invalid/msc', 'September 2027'
).data.draft
preview = service.preview_preparation(draft)
assert preview == draft and preview is not draft
assert service.list_applications() == []
identifier = service.save_application(preview)
assert service.save_application(preview) == identifier
assert service.get_application(identifier).draft == preview
assert [a.application_id for a in service.list_applications()] == [identifier]
assert service.get_application_status(identifier).source_modes == ['fixture']
assert not service.check_application_readiness(identifier).ready_for_review
print(json.dumps({'application_id': str(identifier)}))
"""

PREPARE = """
identifier = data['application_id']
app = service.get_application(identifier)
service.documents.inbox.mkdir(parents=True, exist_ok=True)
original = service.documents.inbox / 'synthetic-transcript.pdf'
original.write_bytes(b'%PDF-1.4 synthetic qualification original only\\n')
document = service.register_document(original, kind='transcript', mode='fixture')
service.attach_document(identifier, document.document_id, expected_version=app.version)
service.confirm_applicant_facts(identifier, {
    'facts': [{'key': 'current_qualification', 'value': 'Synthetic Bachelor',
               'document_id': str(document.document_id), 'applicant_confirmed': True}],
    'requirements': [
        {'requirement_id': str(r.requirement_id), 'fact_keys': ['current_qualification'],
         'document_ids': [str(document.document_id)], 'applicant_confirmed_suitable': True}
        for r in app.draft.requirements]})
answers = service.prepare_administrative_answers(identifier)
assert [(a.field, a.value) for a in answers] == [('current_qualification', 'Synthetic Bachelor')]
assert service.check_application_readiness(identifier).ready_for_review
print(document.model_dump_json())
"""

REVIEW = """
identifier = data['application_id']
assert service.check_application_readiness(identifier).ready_for_review
package = service.prepare_submission_review(identifier)
assert package.destination == 'https://example.invalid/msc'
assert package.route == 'fixture' and package.human_steps
assert len(package.documents) == len(package.facts) == len(package.answers) == 1
service.documents.verify(package.documents[0])
approval = service.approve_submission(package.package_id, package.package_version)
assert approval.package_digest == package.digest
print(json.dumps({'package_id': str(package.package_id),
                  'approval_id': str(approval.approval_id), 'digest': package.digest}))
"""


@pytest.mark.parametrize(
    "outcome,state",
    [
        ("success", "simulated_success"),
        ("handoff", "human_handoff"),
        ("timeout", "outcome_unknown"),
    ],
)
def test_complete_offline_package_survives_each_process_restart(
    tmp_path, complete_fixture, outcome, state
):
    workspace = tmp_path / "workspace"
    data = child(workspace, complete_fixture, CREATE)
    document = child(workspace, complete_fixture, PREPARE, data)
    data.update(child(workspace, complete_fixture, REVIEW, data), outcome=outcome)
    submitted = child(
        workspace,
        complete_fixture,
        """
        result = service.submit_application(data['package_id'], data['approval_id'])
        assert service.submissions.calls == 1
        print(result.model_dump_json())
        """,
        data,
    )
    assert submitted["state"] == state
    recovered = child(
        workspace,
        complete_fixture,
        """
        result = service.submit_application(data['package_id'], data['approval_id'])
        assert service.submissions.calls == 0
        status = service.get_submission_status(data['application_id'])
        assert len(status.submissions) == 1 and not status.verified_live_submission
        handoff = service.create_submission_handoff(data['application_id'])
        assert handoff.documents and handoff.answers and handoff.steps
        assert not handoff.verified_submitted
        print(json.dumps({'submission': result.model_dump(mode='json'),
                          'document': handoff.documents[0].model_dump(mode='json')}))
        """,
        data,
    )
    assert recovered["submission"] == submitted
    assert recovered["document"] == document
    assert submitted["mode"] == "fixture"
    assert bool(submitted["receipt"]) == (outcome == "success")


def test_process_death_after_submission_intent_never_dispatches_again(tmp_path, complete_fixture):
    workspace = tmp_path / "workspace"
    data = child(workspace, complete_fixture, CREATE)
    child(workspace, complete_fixture, PREPARE, data)
    data.update(child(workspace, complete_fixture, REVIEW, data))
    child(
        workspace,
        complete_fixture,
        """
        from study_abroad.infrastructure.submissions import FixtureSubmissionAdapter
        class DieAfterIntent(FixtureSubmissionAdapter):
            def submit(self, package, operation_id):
                (workspace / 'dispatch-marker').write_text(str(operation_id))
                os._exit(23)
        service.submissions = DieAfterIntent()
        service.submit_application(data['package_id'], data['approval_id'])
        """,
        data,
        expected=23,
    )
    recovered = child(
        workspace,
        complete_fixture,
        """
        from study_abroad.application.errors import WorkflowConflict
        status = service.get_submission_status(data['application_id'])
        assert status.state == 'outcome_unknown' and len(status.submissions) == 1
        replay = service.submit_application(data['package_id'], data['approval_id'])
        assert replay.state == 'dispatching' and service.submissions.calls == 0
        package = service.prepare_submission_review(data['application_id'])
        approval = service.approve_submission(package.package_id, package.package_version)
        try:
            service.submit_application(package.package_id, approval.approval_id)
        except WorkflowConflict as error:
            assert 'Reconcile' in str(error)
        else:
            raise AssertionError('Uncertain submission was dispatched again')
        assert service.submissions.calls == 0
        print(replay.model_dump_json())
        """,
        data,
    )
    assert (workspace / "dispatch-marker").read_text() == recovered["submission_id"]


def test_failed_save_rolls_back_and_fresh_process_retry_is_idempotent(tmp_path, complete_fixture):
    workspace = tmp_path / "workspace"
    child(
        workspace,
        complete_fixture,
        """
        import sqlite3
        from sqlalchemy import event
        from sqlalchemy.exc import OperationalError
        from study_abroad.application.errors import ApplicationStorageError
        draft = service.inspect_programme(
            'https://example.invalid/msc', 'September 2027'
        ).data.draft
        (workspace / 'retry-draft.json').write_text(draft.model_dump_json())
        def disk_full(connection):
            raise OperationalError('COMMIT', {}, sqlite3.OperationalError('synthetic disk full'))
        event.listen(service.applications.engine, 'commit', disk_full)
        try:
            service.save_application(draft)
        except ApplicationStorageError:
            pass
        else:
            raise AssertionError('Failed commit reported success')
        finally:
            event.remove(service.applications.engine, 'commit', disk_full)
        assert service.list_applications() == []
        """,
    )
    saved = child(
        workspace,
        complete_fixture,
        """
        assert service.list_applications() == []
        stored = json.loads((workspace / 'retry-draft.json').read_text())
        draft = service.preview_preparation(stored)
        identifier = service.save_application(draft)
        assert service.save_application(draft) == identifier
        assert len(service.list_applications()) == 1
        print(json.dumps({'application_id': str(identifier)}))
        """,
    )
    recovered = child(
        workspace,
        complete_fixture,
        """
        stored = json.loads((workspace / 'retry-draft.json').read_text())
        draft = service.preview_preparation(stored)
        assert str(service.save_application(draft)) == data['application_id']
        assert len(service.list_applications()) == 1
        print(service.get_application_status(data['application_id']).model_dump_json())
        """,
        saved,
    )
    assert recovered["application_id"] == saved["application_id"]


def test_two_process_updates_have_one_winner_and_explicit_version_conflict(
    tmp_path, complete_fixture
):
    workspace = tmp_path / "workspace"
    data = child(workspace, complete_fixture, CREATE)
    data["version"] = 1
    code = """
    import time
    from study_abroad.application.errors import WorkflowConflict
    (workspace / ('ready-' + data['key'])).touch()
    deadline = time.monotonic() + 10
    while not (workspace / 'go').exists():
        assert time.monotonic() < deadline, 'Parent did not release concurrent updates'
        time.sleep(0.01)
    try:
        service.confirm_applicant_facts(data['application_id'], {'facts': [{
            'key': data['key'], 'value': 'synthetic value', 'applicant_confirmed': True}]},
            expected_version=data['version'])
        result = 'saved'
    except WorkflowConflict:
        result = 'version_conflict'
    print(json.dumps({'key': data['key'], 'result': result}))
    """
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [
            executor.submit(child, workspace, complete_fixture, code, {**data, "key": key})
            for key in ("nationality", "current_qualification")
        ]
        deadline = time.monotonic() + 15
        try:
            while len(list(workspace.glob("ready-*"))) != 2:
                assert time.monotonic() < deadline, "Concurrent children did not start"
                time.sleep(0.01)
        finally:
            (workspace / "go").touch()
        results = [future.result(timeout=30) for future in futures]
    assert sorted(item["result"] for item in results) == ["saved", "version_conflict"]
    winner = next(item["key"] for item in results if item["result"] == "saved")
    stored = child(
        workspace,
        complete_fixture,
        """
        package = service.prepare_submission_review(data['application_id'])
        assert package.application_version == data['version'] + 1
        print(json.dumps([f.key for f in package.facts]))
        """,
        data,
    )
    assert stored == [winner]


def test_chat_provider_failure_commit_crash_and_terminal_controls_recover(
    tmp_path, complete_fixture
):
    workspace = tmp_path / "workspace"
    chat_header = """
from study_abroad.application.chat_runtime import create_chat_runtime
service = create_chat_runtime(workspace=workspace, provider='fixture', fixtures=fixtures)
"""
    data = child(
        workspace,
        complete_fixture,
        chat_header
        + """
from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError
class OfflineUnavailable(FixtureChatModel):
    def _generate(self, *args, **kwargs):
        raise SubscriptionError('subscription_model_unavailable', 'Synthetic unavailable provider')
service.model = OfflineUnavailable()
identifier = service.create()['session_id']
try:
    service.send(identifier, "inspect https://example.invalid/msc --intake 'September 2027'")
except ChatError as error:
    assert error.code == 'subscription_model_unavailable'
else:
    raise AssertionError('Failed provider silently continued')
view = service.view(identifier)
assert view['pending'] == ['model'] and len(view['messages']) == 1
print(json.dumps({'session_id': identifier}))
""",
        workflow=False,
    )
    child(
        workspace,
        complete_fixture,
        chat_header
        + """
from study_abroad.application.preparation_tasks import PreparationTasks
identifier = data['session_id']
assert service.view(identifier)['pending'] == ['model']
done = service.continue_pending(identifier)
assert done['pending'] == []
assert len([m for m in done['messages'] if m['type'] == 'human']) == 1
original = PreparationTasks.perform
def save_then_die(*args, **kwargs):
    result = original(*args, **kwargs)
    if args[2] == "save":
        os._exit(29)
    return result
PreparationTasks.perform = save_then_die
service.send(identifier, 'save')
""",
        data,
        workflow=False,
        expected=29,
    )
    saved = child(
        workspace,
        complete_fixture,
        chat_header
        + """
identifier = data['session_id']
assert len(service.applications.list()) == 1
assert service.view(identifier)['pending'] == ['tools']
done = service.continue_pending(identifier)
assert done['pending'] == [] and len(service.applications.list()) == 1
application_id = done['selected_application_id']
for command in ['preview', 'list', 'get ' + application_id, 'status ' + application_id]:
    assert service.send(identifier, command)['pending'] == []
service.interrupt_after = ['model']
pending = service.send(identifier, "inspect https://example.invalid/msc --intake 'September 2027'")
assert pending['pending'] == ['tools']
print(json.dumps({'application_id': application_id}))
""",
        data,
        workflow=False,
    )
    terminal = subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "chat",
            "--workspace",
            str(workspace),
            "--provider",
            "fixture",
            "--fixtures-dir",
            str(complete_fixture),
            "--session",
            data["session_id"],
        ],
        input=(
            f"/stop\n/new Clean chat\nsave\n/resume {data['session_id']}\n"
            "/history\n/status\n/quit\n"
        ),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert terminal.returncode == 0, terminal.stderr + terminal.stdout
    assert "Inspect a programme in this chat first" in terminal.stdout
    assert saved["application_id"] in terminal.stdout
    recovered = child(
        workspace,
        complete_fixture,
        chat_header
        + """
old = service.view(data['session_id'])
assert old['pending'] == []
assert old['selected_application_id'] == data['application_id']
fresh = next(s for s in service.list() if s['title'] == 'Clean chat')
assert service.view(fresh['session_id'])['selected_application_id'] is None
assert len(service.applications.list()) == 1
assert any(m['type'] == 'tool' and 'cancel' in m['data']['content'].lower()
           for m in old['messages'])
print(json.dumps({'sessions': len(service.list()),
                  'applications': len(service.applications.list())}))
""",
        {**data, **saved},
        workflow=False,
    )
    assert recovered == {"sessions": 2, "applications": 1}
