"""The plan reads confirmed workflow dates and current next actions, without guessing."""

from uuid import UUID

from test_browser_profile import application
from test_browser_workspace import client, runtime

from study_abroad.application.browser import BrowserWorkspace


def test_plan_keeps_unknown_dates_and_reads_confirmed_date_source_after_restart(tmp_path):
    rt = runtime(tmp_path)
    identifier = application(rt)
    with client(rt) as c:
        first = c.get("/api/plan").json()["data"]
        assert len(first) == 1
        assert first[0]["deadline"] is None
        assert first[0]["deadline_source"] is None
        assert not first[0]["deadline_needs_review"]
        assert (
            first[0]["next_action"]
            == c.get(f"/api/applications/{identifier}").json()["data"]["status"]["next_action"]
        )
        with BrowserWorkspace(rt).workflow() as service:
            app = service.get_application(identifier)
            source = app.draft.evidence[0]
            service.confirm_application_deadline(
                identifier,
                "2027-01-19T15:00:00+02:00",
                source.evidence_id,
                applicant_confirmed=True,
                expected_version=app.version,
            )
        confirmed = c.get("/api/plan").json()["data"][0]
        assert confirmed["deadline"] == "2027-01-19T15:00:00+02:00"
        assert confirmed["deadline_source"] == str(source.url)
        assert confirmed["version"] == 2
        with BrowserWorkspace(rt).workflow() as service, service.records.transaction() as tx:
            state = tx.preparation(UUID(identifier))
            state.deadline_needs_review = True
            tx.save_preparation(state, 2)
    with client(runtime(tmp_path)) as c:
        reviewed = c.get("/api/plan").json()["data"][0]
        assert reviewed["deadline"] == confirmed["deadline"]
        assert reviewed["deadline_needs_review"]
        assert reviewed["version"] == 3
        assert "sources" not in reviewed and "changes" not in reviewed


def test_plan_for_empty_workspace_does_not_create_application_database(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        assert c.get("/api/plan").json() == {"ok": True, "data": []}
    assert not rt.applications.path.exists()
