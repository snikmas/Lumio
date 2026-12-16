"""Resume a named HIT preparation without changing its data or creating a duplicate."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.hit_portal_route import WARNINGS
from study_abroad.application.portal_pilot import PortalPilot, StartPreparation
from study_abroad.application.runtime import open_workflow

FIXTURES = Path(__file__).parent / "fixtures/programmes"


def request(*, admission=None, language="English", resume=True):
    return StartPreparation(
        action_id=uuid4(),
        application_kind="scholarship" if admission else "admission",
        instruction_language=language,
        linked_admission_id=admission,
        confirmed_exact_route=True,
        resume_existing=resume,
    )


def test_reopen_exact_target_across_restart_and_keep_linked_award_separate(tmp_path):
    with open_workflow(tmp_path, FIXTURES) as workflow:
        pilot = PortalPilot(workflow)
        first = pilot.start(request(resume=False))
        admission = UUID(first["application_id"])
        award = pilot.start(request(admission=admission))
        assert award != first
    with open_workflow(tmp_path, FIXTURES) as workflow:
        pilot = PortalPilot(workflow)
        assert pilot.start(request()) == first
        assert pilot.start(request(admission=admission)) == award
        assert len(workflow.list_applications()) == 2
        assert pilot.start(request(language="Chinese")) != first
        assert len(workflow.list_applications()) == 3


def test_resume_never_guesses_between_older_records(tmp_path):
    with open_workflow(tmp_path, FIXTURES) as workflow:
        pilot = PortalPilot(workflow)
        for _ in range(2):
            pilot.start(request(resume=False))
        with pytest.raises(WorkflowConflict, match="Several saved"):
            pilot.start(request())
        assert len(workflow.list_applications()) == 2


def test_two_new_browser_actions_share_one_record_and_keep_receipts(tmp_path):
    with open_workflow(tmp_path, FIXTURES) as workflow:
        pilot = PortalPilot(workflow)
        starts = [request(), request()]
        with ThreadPoolExecutor(max_workers=2) as pool:
            records = list(pool.map(pilot.start, starts))
        assert records[0] == records[1]
        assert len(workflow.list_applications()) == 1
        assert all(pilot.start(start) == records[0] for start in starts)


def test_hit_notices_separate_scholarship_restrictions_from_offer_advice() -> None:
    notice = next(item for item in WARNINGS if "simultaneous scholarship" in item)
    assert "prohibits simultaneous scholarship applications" in notice
    assert "receiving multiple scholarships" in notice
    assert "Duplicate applications cancel admission" in notice
    assert "Check with HIT before accepting another offer" in notice
