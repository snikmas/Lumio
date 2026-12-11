from datetime import UTC, datetime
from pathlib import Path

import pytest

from study_abroad.application.runtime import open_workflow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


@pytest.fixture
def service(tmp_path):
    with open_workflow(tmp_path / "workspace", FIXTURES) as instance:
        yield instance


@pytest.fixture
def ready(tmp_path, draft):
    # This invented route has a complete two-rule checklist, unlike real-world
    # university fixtures. It proves simulation plumbing, not eligibility.
    draft.requirements_complete = True
    for requirement in draft.requirements:
        requirement.fulfilment = "fact"
    directory = tmp_path / "complete-fixture"
    directory.mkdir()
    (directory / "synthetic.json").write_text(draft.model_dump_json(), encoding="utf-8")
    with open_workflow(tmp_path / "workspace", directory, fixture_outcome="success") as service:
        service.clock = lambda: datetime(2026, 11, 10, 12, tzinfo=UTC)
        application_id = service.save_application(draft)
        service.confirm_applicant_facts(
            application_id,
            {
                "facts": [
                    {
                        "key": "current_qualification",
                        "value": "Synthetic Bachelor",
                        "applicant_confirmed": True,
                    }
                ],
                "requirements": [
                    {
                        "requirement_id": str(r.requirement_id),
                        "fact_keys": ["current_qualification"],
                        "applicant_confirmed_suitable": True,
                    }
                    for r in draft.requirements
                ],
            },
        )
        service.prepare_administrative_answers(application_id)
        yield service, application_id, directory


def register_original(service, name="original.pdf", kind="transcript", mode="fixture"):
    inbox = service.documents.inbox
    inbox.mkdir(parents=True, exist_ok=True)
    path = inbox / name
    path.write_bytes(b"%PDF-1.4 synthetic applicant fixture only\n")
    return service.register_document(path, kind=kind, mode=mode)
