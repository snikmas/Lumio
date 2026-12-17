"""Synthetic award policies only; no applicant files or external actions."""

from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.funding_rules import (
    check_funding_rules,
    confirm_funding_policy,
    policy_token,
)
from study_abroad.application.runtime import open_workflow
from study_abroad.domain.models import ApplicationDraft

FIXTURES = Path(__file__).parent / "fixtures/programmes"


def synthetic_draft(institution="University A", *, intake="2027", category="international"):
    payload = hit.named_draft("scholarship").model_dump(mode="json")
    payload["target"]["institution"] = institution
    payload["target"]["intake"] = intake
    award = payload["scholarships"][0]
    award["award_key"] = "synthetic-national-award"
    award["applicant_category"] = category
    award["funding_restrictions"] = [
        {
            "award_key": "synthetic-national-award",
            "intake": "2027",
            "applicant_category": "international",
            "action": "applying",
            "scope": "single_university",
            "text": "Synthetic rule: apply at one university.",
            "evidence_ids": award["evidence_ids"],
        }
    ]
    payload["evidence"][0]["excerpt"] = (
        "Synthetic national award; 2027; international. Synthetic rule: apply at one university."
    )
    return ApplicationDraft.model_validate(payload)


@pytest.mark.parametrize(
    "phase,conflicts", [("applying", 1), ("accepting", 0), ("holding", 0), ("inactive", 0)]
)
def test_single_university_rule_only_applies_to_evidenced_action(tmp_path, phase, conflicts):
    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            first = tx.create_application(synthetic_draft())
            confirm_funding_policy(
                tx,
                first.application_id,
                first.version,
                policy_token(first, first.draft.scholarships[0].funding_restrictions[0]),
            )
            other = tx.create_application(synthetic_draft("University B"))
            state = tx.preparation(other.application_id)
            state.lifecycle.award_phase = phase
            tx.put("preparation", other.application_id, state, other.application_id)
            result = check_funding_rules(tx, first.application_id, "applying")
            assert len(result.conflicts) == conflicts
            if conflicts:
                assert result.conflicts[0].application_id == other.application_id
                assert result.conflicts[0].source_urls
            holding = check_funding_rules(tx, first.application_id, "holding")
            assert not holding.conflicts
            assert "No official holding restriction" in holding.unknowns[0]


@pytest.mark.parametrize(
    "institution,intake,category",
    [
        ("University A", "2027", "international"),
        ("University B", "2028", "international"),
        ("University B", "2027", "domestic"),
    ],
)
def test_same_university_other_intake_and_category_do_not_conflict(
    tmp_path, institution, intake, category
):
    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            first = tx.create_application(synthetic_draft())
            confirm_funding_policy(
                tx,
                first.application_id,
                first.version,
                policy_token(first, first.draft.scholarships[0].funding_restrictions[0]),
            )
            other = tx.create_application(
                synthetic_draft(institution, intake=intake, category=category)
            )
            state = tx.preparation(other.application_id)
            state.lifecycle.award_phase = "applying"
            tx.put("preparation", other.application_id, state, other.application_id)
            assert not check_funding_rules(tx, first.application_id, "applying").conflicts


def test_unknown_scope_warns_and_no_rules_are_invented(tmp_path):
    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            app = tx.create_application(synthetic_draft(intake="2028"))
            confirm_funding_policy(
                tx,
                app.application_id,
                app.version,
                policy_token(app, app.draft.scholarships[0].funding_restrictions[0]),
            )
            result = check_funding_rules(tx, app.application_id, "applying")
            assert not result.conflicts
            assert "unconfirmed" in result.unknowns[0]


def test_rule_evidence_must_exist_in_draft():
    payload = synthetic_draft().model_dump(mode="json")
    payload["scholarships"][0]["funding_restrictions"][0]["evidence_ids"] = [str(uuid4())]
    with pytest.raises(ValidationError, match="require evidence"):
        ApplicationDraft.model_validate(payload)


def test_existing_hit_rule_remains_action_specific_with_real_dependency(tmp_path):
    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            hit_app = tx.create_application(hit.named_draft("scholarship"))
            other = tx.create_application(synthetic_draft("University B"))
            state = tx.preparation(other.application_id)
            state.lifecycle.award_phase = "applying"
            tx.put("preparation", other.application_id, state, other.application_id)
            applying = check_funding_rules(tx, hit_app.application_id, "applying")
            assert len(applying.conflicts) == 1
            assert str(applying.source_urls[0]) == hit.GUIDE
            assert applying.dependency.consideration == "separate_application"
            assert applying.dependency.required_application_number is None
            accepting = check_funding_rules(tx, hit_app.application_id, "accepting")
            assert not accepting.conflicts
            assert "No official accepting restriction" in accepting.unknowns[0]


def test_funding_rule_api_is_protected_and_validates_action(tmp_path):
    from fastapi.testclient import TestClient

    from study_abroad.api.browser import create_browser_app
    from study_abroad.application.chat_runtime import create_chat_runtime

    with open_workflow(tmp_path, FIXTURES) as service:
        with service.records.transaction() as tx:
            app = tx.create_application(synthetic_draft())
    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    with TestClient(
        create_browser_app(runtime, origins={"http://127.0.0.1:3000"}),
        base_url="http://127.0.0.1:8769",
    ) as client:
        path = f"/api/applications/{app.application_id}/funding-rules"
        assert client.get(path).status_code == 401
        client.get("/api/bootstrap")
        response = client.get(path)
        assert response.status_code == 200, response.text
        assert response.json()["data"]["rules"][0]["scope"] == "single_university"
        assert client.get(path + "?action=accepting").json()["data"]["unknowns"]
        assert client.get(path + "?action=submitting").status_code == 422


def test_candidate_rule_requires_exact_applicant_review_and_evidence_changes_invalidate(tmp_path):
    from study_abroad.application.errors import WorkflowConflict

    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            first = tx.create_application(synthetic_draft())
            other = tx.create_application(synthetic_draft("University B"))
            state = tx.preparation(other.application_id)
            state.lifecycle.award_phase = "applying"
            tx.put("preparation", other.application_id, state, other.application_id)
            candidate = check_funding_rules(tx, first.application_id, "applying")
            assert not candidate.conflicts
            assert not candidate.reviews[0].reviewed
            with pytest.raises(WorkflowConflict, match="changed"):
                confirm_funding_policy(tx, first.application_id, first.version, "0" * 64)
            reviewed = confirm_funding_policy(
                tx, first.application_id, first.version, candidate.reviews[0].token
            )
            assert len(reviewed.conflicts) == 1
            original = reviewed.reviews[0].token
            rule = first.draft.scholarships[0].funding_restrictions[0]
            first.draft.evidence[0].excerpt += " Synthetic scope update."
            assert policy_token(first, rule) != original


def test_nonpublic_and_credential_urls_are_not_displayed():
    from pydantic import HttpUrl

    from study_abroad.application.funding_rules import public_link

    assert public_link(HttpUrl("https://university.example.invalid/award"))
    for url in (
        "http://example.invalid/",
        "https://localhost/",
        "https://localhost./",
        "https://service.local./",
        "https://service.localhost./",
        "https://127.0.0.1/",
        "https://user:password@example.invalid/",
        "https://192.168.0.1/",
    ):
        assert not public_link(HttpUrl(url))


def test_unrelated_evidence_cannot_promote_a_candidate_rule(tmp_path):
    from study_abroad.application.errors import WorkflowConflict

    draft = synthetic_draft()
    draft.evidence[0].excerpt = "An unrelated university address, with no scholarship restriction."
    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            app = tx.create_application(draft)
            rule = app.draft.scholarships[0].funding_restrictions[0]
            with pytest.raises(WorkflowConflict, match="exact quotation"):
                confirm_funding_policy(tx, app.application_id, app.version, policy_token(app, rule))


@pytest.mark.parametrize("existing", [False, True])
def test_funding_review_preserves_preparation_ownership_and_normal_writes(tmp_path, existing):
    from study_abroad.infrastructure.persistence.models import WorkflowRecordRow

    with open_workflow(tmp_path / "synthetic", FIXTURES) as service:
        with service.records.transaction() as tx:
            app = tx.create_application(synthetic_draft())
            if existing:
                tx.put(
                    "preparation",
                    app.application_id,
                    tx.preparation(app.application_id),
                    app.application_id,
                )
            rule = app.draft.scholarships[0].funding_restrictions[0]
            confirm_funding_policy(tx, app.application_id, app.version, policy_token(app, rule))
        with service.records.transaction() as tx:
            row = tx.session.get(WorkflowRecordRow, ("preparation", app.application_id))
            assert row.application_id == app.application_id
            state = tx.preparation(app.application_id)
            assert state.reviewed_funding_rule_tokens
            state.pause_reason = "Synthetic normal write after rule review"
            tx.put("preparation", app.application_id, state, app.application_id)


def exclusive_draft(action="applying"):
    payload = synthetic_draft().model_dump(mode="json")
    award = payload["scholarships"][0]
    rule = award["funding_restrictions"][0]
    award["name"] = "Exclusive award"
    award["award_key"] = rule["award_key"] = "exclusive-award"
    rule["action"] = action
    rule["scope"] = "all_awards"
    rule["text"] = f"No concurrent awards when {action}."
    for evidence in payload["evidence"]:
        evidence["url"] = "https://example.invalid/exclusive"
        evidence["excerpt"] = rule["text"]
    return ApplicationDraft.model_validate(payload)


@pytest.mark.parametrize(
    "action,phase,intake,reviewed,archived,expected",
    [
        ("applying", "unknown", "2027", True, False, True),
        ("applying", "inactive", "2027", True, False, False),
        ("applying", "applying", "2027", True, True, False),
        ("applying", "applying", "2028", True, False, False),
        ("applying", "applying", "2027", False, False, False),
        ("holding", "applying", "2027", True, False, False),
    ],
)
def test_reviewed_rules_are_checked_from_both_records_after_reopen(
    tmp_path, action, phase, intake, reviewed, archived, expected
):
    from study_abroad.domain.workflow import utcnow

    with open_workflow(tmp_path, FIXTURES) as service:
        with service.records.transaction() as tx:
            owner = tx.create_application(exclusive_draft(action))
            peer = tx.create_application(synthetic_draft("University B", intake=intake))
            for app in (owner, peer):
                if reviewed or app == peer:
                    rule = app.draft.scholarships[0].funding_restrictions[0]
                    confirm_funding_policy(
                        tx, app.application_id, app.version, policy_token(app, rule)
                    )
                state = tx.preparation(app.application_id)
                state.lifecycle.applicant_reported_at = utcnow()
                if app == owner:
                    state.lifecycle.award_phase = phase
                    state.archived = archived
                tx.put("preparation", app.application_id, state, app.application_id)
    with open_workflow(tmp_path, FIXTURES) as service:
        with service.records.transaction(write=False) as tx:
            for current, other in ((owner, peer), (peer, owner)):
                result = check_funding_rules(tx, current.application_id, "applying")
                assert len(result.conflicts) == int(expected)
                if not reviewed:
                    assert result.unknowns
                if expected:
                    conflict = result.conflicts[0]
                    assert conflict.application_id == other.application_id
                    assert conflict.rule_application_id == owner.application_id
                    assert conflict.rule_award == "Exclusive award"
                    assert conflict.rule_institution == "University A"
                    assert conflict.rule == "No concurrent awards when applying."
                    assert list(map(str, conflict.source_urls)) == [
                        "https://example.invalid/exclusive"
                    ]


@pytest.mark.parametrize(
    "owner_cycle,rule_cycle,peer_cycle,conflict,uncertain",
    [
        ("2027", "2027 entry", "2027 admission", True, False),
        ("Sep 2027", "September 2027", "2027 September", True, False),
        ("2027/28", "AY 2027/2028", "2027-2028", True, False),
        ("2027", "2027", "September 2027", False, True),
        ("May 2027", "May 2027", "September 2027", False, False),
        ("2027", "2027", "2028", False, False),
    ],
)
def test_reviewed_awards_compare_the_same_cycle_in_both_directions(
    tmp_path, owner_cycle, rule_cycle, peer_cycle, conflict, uncertain
):
    owner, peer = exclusive_draft(), synthetic_draft("University B", intake=peer_cycle)
    owner.target.intake = owner_cycle
    owner.scholarships[0].funding_restrictions[0].intake = rule_cycle
    peer.scholarships[0].funding_restrictions[0].intake = peer_cycle
    with open_workflow(tmp_path, FIXTURES) as service, service.records.transaction() as tx:
        pair = [tx.create_application(owner), tx.create_application(peer)]
        for app in pair:
            rule = app.draft.scholarships[0].funding_restrictions[0]
            confirm_funding_policy(tx, app.application_id, app.version, policy_token(app, rule))
            state = tx.preparation(app.application_id)
            state.lifecycle.award_phase = "applying"
            tx.put("preparation", app.application_id, state, app.application_id)
        for app in pair:
            view = check_funding_rules(tx, app.application_id, "applying")
            assert len(view.conflicts) == int(conflict)
            assert bool(view.unknowns) is uncertain
            if conflict:
                assert view.conflicts[0].rule_application_id == pair[0].application_id
