from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from pydantic import ValidationError
from sqlalchemy import MetaData, Table
from sqlalchemy.orm import Session

from study_abroad.domain.models import ApplicationDraft, Money, ScholarshipBenefit
from study_abroad.infrastructure.persistence.database import create_sqlite_engine
from study_abroad.infrastructure.persistence.mapping import draft_to_row, row_to_draft
from study_abroad.infrastructure.persistence.models import ApplicationDraftRow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
UNIVERSITIES = ("hku", "manchester", "melbourne", "nus")


def load_fixture(name: str) -> ApplicationDraft:
    return ApplicationDraft.model_validate_json((FIXTURES / f"{name}.json").read_text())


@pytest.mark.parametrize("name", UNIVERSITIES)
def test_frozen_fixture_survives_migrated_database_reopen(name, tmp_path):
    draft = load_fixture(name)
    assert draft == load_fixture(name)  # Fixed IDs and times, not fresh generated records.
    assert all(item.mode == "fixture" for item in draft.evidence)
    assert "NOT SAVED" not in draft.next_action.reason

    path = tmp_path / "fixture.sqlite3"
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    command.upgrade(config, "head")
    engine = create_sqlite_engine(path)
    try:
        with Session(engine) as session, session.begin():
            session.add(draft_to_row(draft))
    finally:
        engine.dispose()

    reopened = create_sqlite_engine(path)
    try:
        with Session(reopened) as session:
            loaded = row_to_draft(session.get(ApplicationDraftRow, draft.draft_id))
            assert loaded == draft
            assert loaded.fees[0].money.currency == draft.fees[0].money.currency
    finally:
        reopened.dispose()
    command.check(config)


def test_fixture_cases_keep_missing_values_historical_fees_and_funding_conditions():
    manchester = load_fixture("manchester")
    assert manchester.fees[0].money.amount == Decimal("39700")
    assert manchester.scholarships == []

    hku = load_fixture("hku")
    assert hku.fees[0].fee_category == "STEM"
    assert hku.scholarships[0].consideration_state == "needs_review"
    assert hku.scholarships[0].evidence_state == "conflicting"

    melbourne = load_fixture("melbourne")
    assert melbourne.target.intake is None
    assert melbourne.target.major == "Computing and Software Systems"
    assert melbourne.preparation_state == "needs_target_clarification"
    assert melbourne.fees[0].money.amount is None
    assert melbourne.fees[0].money.currency == "AUD"
    assert melbourne.scholarships[0].benefits[0].tuition_percent == Decimal("20")

    nus = load_fixture("nus")
    assert [fee.academic_year for fee in nus.fees] == ["2026/27", "2026/27", "2027/28"]
    assert nus.fees[-1].money.amount is None
    assert all(fee.evidence_state != "supported" for fee in nus.fees)
    scholarship = nus.scholarships[0]
    supporting_excerpts = [
        item.excerpt for item in nus.evidence if item.evidence_id in scholarship.evidence_ids
    ]
    assert scholarship.benefits[0].tuition_percent == Decimal("100")
    assert any(
        "100% coverage of subsidised undergraduate tuition fees" in excerpt
        and "must take up the MOE Tuition Grant" in excerpt
        for excerpt in supporting_excerpts
    )
    assert any("three years" in condition for condition in nus.scholarships[0].conditions)
    assert [benefit.period for benefit in nus.scholarships[0].benefits] == [
        "programme",
        "academic_year",
        "academic_year",
        "once",
    ]


@pytest.mark.parametrize("field", ["fees", "scholarships"])
@pytest.mark.parametrize("problem", ["foreign_evidence", "duplicate_id", "unsupported_claim"])
def test_financial_details_enforce_owned_evidence_and_unique_ids(field, problem):
    data = load_fixture("hku").model_dump()
    if problem == "foreign_evidence":
        data[field][0]["evidence_ids"] = [uuid4()]
    elif problem == "duplicate_id":
        data[field].append(data[field][0])
    else:
        data[field][0]["evidence_state"] = "supported"
        data[field][0]["evidence_ids"] = []
    with pytest.raises(ValidationError):
        ApplicationDraft.model_validate(data)


def test_unknown_fee_cannot_be_promoted_to_supported():
    data = load_fixture("melbourne").model_dump()
    data["fees"][0]["evidence_state"] = "supported"
    data["fees"][0]["evidence_ids"] = [data["evidence"][0]["evidence_id"]]
    with pytest.raises(ValidationError, match="unknown fee"):
        ApplicationDraft.model_validate(data)


@pytest.mark.parametrize("amount", ["-1", "NaN", "Infinity"])
def test_invalid_money_is_rejected(amount):
    with pytest.raises(ValidationError):
        Money(amount=amount, currency="HKD")


def test_money_retains_decimal_precision_and_currency_code_shape():
    money = Money(amount="12345.67", currency="HKD")
    assert Money.model_validate_json(money.model_dump_json()).amount == Decimal("12345.67")
    with pytest.raises(ValidationError):
        Money(amount="10", currency="hk$")


def test_scholarship_benefit_rejects_ambiguous_or_impossible_amount():
    with pytest.raises(ValidationError):
        ScholarshipBenefit(description="Tuition", period="programme", tuition_percent="101")
    with pytest.raises(ValidationError, match="both money and"):
        ScholarshipBenefit(
            description="Tuition",
            period="programme",
            tuition_percent="20",
            money=Money(amount="1000", currency="AUD"),
        )


def test_mapping_revalidates_mutated_scholarship_evidence():
    draft = load_fixture("nus")
    draft.scholarships[0].evidence_ids.append(uuid4())
    with pytest.raises(ValidationError, match="outside this draft"):
        draft_to_row(draft)


def test_upgrade_from_previous_schema_preserves_existing_draft(tmp_path, draft):
    data = draft.model_dump()
    data.update(requirements=[], evidence=[], preparation_state="needs_target_clarification")
    data["target"]["intake"] = None
    legacy = ApplicationDraft.model_validate(data)
    path = tmp_path / "legacy.sqlite3"
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    command.upgrade(config, "0001")
    engine = create_sqlite_engine(path)
    try:
        # Write only the old schema's columns, using its reflected SQL types.
        with engine.begin() as connection:
            metadata = MetaData()
            drafts = Table("application_drafts", metadata, autoload_with=connection)
            targets = Table("programme_targets", metadata, autoload_with=connection)
            actions = Table("next_actions", metadata, autoload_with=connection)
            connection.execute(
                drafts.insert().values(
                    draft_id=legacy.draft_id.hex,
                    created_at=legacy.created_at.replace(tzinfo=None),
                    preparation_state=legacy.preparation_state.value,
                )
            )
            target = legacy.target.model_dump(mode="json", exclude={"major"})
            target.update(target_id=legacy.target.target_id.hex, draft_id=legacy.draft_id.hex)
            connection.execute(targets.insert().values(**target))
            action = legacy.next_action.model_dump(mode="json")
            action.update(action_id=legacy.next_action.action_id.hex, draft_id=legacy.draft_id.hex)
            connection.execute(actions.insert().values(**action))
    finally:
        engine.dispose()

    command.upgrade(config, "head")
    reopened = create_sqlite_engine(path)
    try:
        with Session(reopened) as session:
            loaded = row_to_draft(session.get(ApplicationDraftRow, legacy.draft_id))
            assert loaded == legacy
            assert loaded.fees == loaded.scholarships == []
            assert loaded.target.major is None
    finally:
        reopened.dispose()
    command.check(config)
