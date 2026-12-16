"""Real fixture workspace recovery, including assessment history and draft linkage."""

import fcntl
import zipfile
from types import SimpleNamespace
from uuid import UUID

import pytest
from test_chat_sessions import FIXTURES

from study_abroad.application.assessments import Assessments
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.domain.models import ApplicationDraft


def services(path):
    runtime = create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)
    browser = BrowserWorkspace(runtime)
    assessments = Assessments(browser, SimpleNamespace(get=lambda: {"route": "fixture"}))
    return runtime, browser, assessments


@pytest.mark.parametrize("scenario", ["chat", "preview", "completed", "writing"])
def test_assessment_workspaces_restore_and_reopen(tmp_path, scenario):
    source = tmp_path / "source"
    runtime, browser, assessments = services(source)
    app = runtime.applications.save(
        ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    )
    browser.profile.save({"education": "Synthetic BSc"}, 0)
    session = runtime.create()["session_id"]
    runtime.send(session, "help")
    draft = None
    record = None
    if scenario == "writing":
        draft = assessments.writing.create(
            "Synthetic draft",
            "I built a synthetic project.",
            brief={"kind": "custom", "target_label": "Synthetic", "prompt": "Explain work."},
        )
        record = assessments.preview("writing_review", draft_id=draft["draft_id"])
    elif scenario != "chat":
        record = assessments.preview("profile_review")
    if scenario in {"completed", "writing"}:
        record = assessments.run(record["assessment_id"], record["fingerprint"], True)
        assert record["status"] == "succeeded"
    before = browser.application_detail(str(app))
    archive = tmp_path / "backup.zip"
    backup(source, archive, stopped=True)
    restored = tmp_path / "restored"
    restore(archive, restored)
    reopened, browser_after, assessment_after = services(restored)
    assert browser_after.application_detail(str(app)) == before
    assert reopened.view(session)["messages"] == runtime.view(session)["messages"]
    if record:
        assert assessment_after.detail(record["assessment_id"]) == record
        assert assessment_after.listing()["total_count"] == 1
    if draft:
        assert assessment_after.writing.detail(UUID(draft["draft_id"])) == draft
        assert record["inputs"]["draft_id"] == draft["draft_id"]
    with zipfile.ZipFile(archive) as saved:
        assert not any(".assessment-locks" in name for name in saved.namelist())
        assert ("assessments.sqlite3" in saved.namelist()) == (record is not None)


def test_active_assessment_refuses_backup_then_released_owner_allows_restore(tmp_path):
    source = tmp_path / "source"
    _, _, assessments = services(source)
    preview = assessments.preview("profile_review")
    archive = tmp_path / "backup.zip"
    with assessments._run_owner(preview["assessment_id"]) as acquired:
        assert acquired
        with pytest.raises(ArchiveError, match="manual worker"):
            backup(source, archive, stopped=True)
    assert not archive.exists()
    backup(source, archive, stopped=True)
    restore(archive, tmp_path / "restored")
    assert not (tmp_path / "restored/.assessment-locks").exists()


def test_backup_holds_assessment_owner_lock_during_snapshot(tmp_path, monkeypatch):
    source = tmp_path / "source"
    _, _, assessments = services(source)
    preview = assessments.preview("profile_review")
    with assessments._run_owner(preview["assessment_id"]):
        pass
    from study_abroad.application import workspace_archive

    snapshot = workspace_archive._snapshot_database
    checks = []

    def check_owner(source_path, destination):
        with assessments._owner_path(preview["assessment_id"]).open("rb") as handle:
            with pytest.raises(BlockingIOError):
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        checks.append(True)
        snapshot(source_path, destination)

    monkeypatch.setattr(workspace_archive, "_snapshot_database", check_owner)
    backup(source, tmp_path / "backup.zip", stopped=True)
    assert checks
