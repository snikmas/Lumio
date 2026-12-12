"""Source-backed funding checks for one local applicant, without external actions."""

import hashlib
import json
from ipaddress import ip_address
from typing import Literal
from uuid import UUID

from pydantic import Field, HttpUrl

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.errors import WorkflowConflict
from study_abroad.domain.models import (
    Application,
    DomainModel,
    FundingDependency,
    FundingRestriction,
    ScholarshipOpportunity,
)
from study_abroad.domain.portal_pilot import PortalPreparation
from study_abroad.domain.workflow import AwardPhase
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

FundingAction = Literal["applying", "accepting", "holding"]


class FundingConflict(DomainModel):
    application_id: UUID
    institution: str | None
    phase: AwardPhase
    rule: str
    source_urls: list[HttpUrl]


class FundingRuleReview(DomainModel):
    token: str
    reviewed: bool


class FundingRulesView(DomainModel):
    action: FundingAction
    application_version: int
    reviews: list[FundingRuleReview] = Field(default_factory=list)
    conflicts: list[FundingConflict] = Field(default_factory=list)
    unknowns: list[str] = Field(default_factory=list)
    rules: list[FundingRestriction] = Field(default_factory=list)
    source_urls: list[HttpUrl] = Field(default_factory=list)
    dependency: FundingDependency | None = None
    linked_admission_id: UUID | None = None


def selected_award(app: Application) -> ScholarshipOpportunity | None:
    return next(
        (a for a in app.draft.scholarships if a.scholarship_id == app.draft.scholarship_target_id),
        None,
    )


def source_rules(app: Application, award: ScholarshipOpportunity) -> list[FundingRestriction]:
    if hit.matches_route(app):
        evidence = next(e for e in app.draft.evidence if str(e.url) == hit.GUIDE)
        phases: list[tuple[FundingAction, str]] = [
            ("applying", "No simultaneous scholarship applications."),
            ("holding", "No multiple scholarship benefits."),
        ]
        return [
            FundingRestriction(
                award_key=hit.AWARD,
                intake=hit.INTAKE,
                applicant_category=hit.SCOPE,
                action=phase,
                scope="all_awards",
                text=text,
                evidence_ids=[evidence.evidence_id],
            )
            for phase, text in phases
        ]
    return award.funding_restrictions


def public_link(url: HttpUrl) -> bool:
    host = (url.host or "").rstrip(".")
    if url.scheme != "https" or url.username or url.password:
        return False
    if host == "localhost" or host.endswith((".localhost", ".local")) or "." not in host:
        return False
    try:
        return ip_address(host.strip("[]")).is_global
    except ValueError:
        return True


def check_funding_rules(
    tx: WorkflowTransaction,
    application_id: UUID,
    action: FundingAction,
) -> FundingRulesView:
    app = tx.application(application_id)
    view = FundingRulesView(action=action, application_version=app.version)
    award = selected_award(app)
    if app.draft.application_kind != "scholarship" or award is None:
        view.unknowns.append("Select a separate scholarship application to check award rules.")
        return view
    view.rules = source_rules(app, award)
    evidence = {row.evidence_id: row for row in app.draft.evidence}
    view.source_urls = list(
        dict.fromkeys(
            evidence[key].url
            for rule in view.rules
            for key in rule.evidence_ids
            if public_link(evidence[key].url)
        )
    )
    view.dependency = award.dependency
    portal = tx.maybe("portal_preparation", application_id, PortalPreparation)
    if portal:
        view.linked_admission_id = portal.linked_admission_id
    if hit.matches_route(app):
        guide = next(row for row in app.draft.evidence if str(row.url) == hit.GUIDE)
        view.dependency = FundingDependency(
            consideration="separate_application",
            portal_url=HttpUrl(hit.PORTAL),
            prerequisite=(
                "Select the scholarship programme type on HIT’s portal; "
                "complete admission preparation separately."
            ),
            deadline_text="2027-04-20 · official guide; deadline time and time zone need checking.",
            evidence_ids=[guide.evidence_id],
        )
    if view.dependency:
        view.dependency = view.dependency.model_copy(deep=True)
        if view.dependency.portal_url and not public_link(view.dependency.portal_url):
            view.dependency.portal_url = None
            view.unknowns.append(
                "The recorded portal URL is unsafe or non-public; verify the official destination."
            )
        view.source_urls = list(
            dict.fromkeys(
                [
                    *view.source_urls,
                    *(
                        evidence[key].url
                        for key in view.dependency.evidence_ids
                        if public_link(evidence[key].url)
                    ),
                ]
            )
        )
    tokens = tx.preparation(application_id).reviewed_funding_rule_tokens
    view.reviews = [
        FundingRuleReview(
            token=policy_token(app, rule),
            reviewed=hit.matches_route(app) or policy_token(app, rule) in tokens,
        )
        for rule in view.rules
    ]
    applicable = []
    for rule, review in zip(view.rules, view.reviews, strict=True):
        if rule.action != action:
            continue
        if not review.reviewed:
            view.unknowns.append(
                "A candidate rule needs your official-source and scope review. "
                "It is not an established restriction yet."
            )
            continue
        applicable.append(rule)
    if not applicable:
        view.unknowns.append(
            f"No official {action} restriction is recorded. This is not confirmation that "
            "combining awards is allowed. Research the exact award/intake or prepare "
            "an inquiry for your approval."
        )
    for rule in applicable:
        if rule.intake != app.draft.target.intake or (
            not hit.matches_route(app)
            and (
                rule.award_key != award.award_key
                or rule.applicant_category != award.applicant_category
            )
        ):
            view.unknowns.append(
                "The recorded rule’s award, intake or applicant category is unconfirmed. "
                "Check its official scope before acting."
            )
            continue
        for other in tx.applications():
            if (
                other.application_id == application_id
                or other.draft.application_kind != "scholarship"
            ):
                continue
            state = tx.preparation(other.application_id)
            if state.archived or state.lifecycle.award_phase == "inactive":
                continue
            other_award = selected_award(other)
            if rule.scope == "single_university":
                if other_award is None or other_award.award_key is None:
                    view.unknowns.append(
                        "Another scholarship’s award identity is unconfirmed; "
                        "verify whether the one-university rule covers it."
                    )
                    continue
                if other_award.award_key != rule.award_key:
                    continue
                if other_award.applicant_category is None:
                    view.unknowns.append(
                        "A related award has an unconfirmed applicant category; "
                        "check its official scope."
                    )
                    continue
                if other_award.applicant_category != rule.applicant_category:
                    continue
            if other.draft.target.intake != rule.intake:
                if other.draft.target.intake is None:
                    view.unknowns.append(
                        "Another scholarship has an unknown intake; verify its cycle before acting."
                    )
                continue
            if rule.scope == "single_university":
                if not other.draft.target.institution or not app.draft.target.institution:
                    view.unknowns.append(
                        "A related award has an unknown university; check the one-university rule."
                    )
                    continue
                if other.draft.target.institution == app.draft.target.institution:
                    continue
            phase = state.lifecycle.award_phase
            if phase == "unknown" and state.lifecycle.applicant_reported_at:
                phase = "applying"
            if phase == "unknown":
                view.unknowns.append(
                    "A relevant scholarship phase is unknown. Confirm applying, accepting or "
                    "holding before proceeding."
                )
            elif phase == action:
                view.conflicts.append(
                    FundingConflict(
                        application_id=other.application_id,
                        institution=other.draft.target.institution,
                        phase=phase,
                        rule=rule.text,
                        source_urls=[
                            evidence[key].url
                            for key in rule.evidence_ids
                            if public_link(evidence[key].url)
                        ],
                    )
                )
    view.unknowns = list(dict.fromkeys(view.unknowns))
    return view


def policy_token(app: Application, rule: FundingRestriction) -> str:
    references = set(rule.evidence_ids)
    payload = {
        "rule": rule.model_dump(mode="json"),
        "target": app.draft.target.model_dump(mode="json"),
        "evidence": [
            row.model_dump(mode="json")
            for row in app.draft.evidence
            if row.evidence_id in references
        ],
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def confirm_funding_policy(
    tx: WorkflowTransaction,
    application_id: UUID,
    expected_version: int,
    token: str,
) -> FundingRulesView:
    app = tx.application(application_id)
    award = selected_award(app)
    if app.version != expected_version or award is None:
        raise WorkflowConflict("Award changed; reload its official rules before confirming.")
    rule = next(
        (rule for rule in source_rules(app, award) if policy_token(app, rule) == token), None
    )
    if rule is None:
        raise WorkflowConflict("Rule or evidence changed; reload and review the exact scope.")
    references = [row for row in app.draft.evidence if row.evidence_id in rule.evidence_ids]
    if not all(public_link(row.url) for row in references) or not any(
        rule.text.casefold() in row.excerpt.casefold() for row in references
    ):
        raise WorkflowConflict(
            "Rule requires an exact quotation in its referenced public official source. "
            "Research the source before confirming."
        )
    record = tx.preparation(application_id)
    if token not in record.reviewed_funding_rule_tokens:
        record.reviewed_funding_rule_tokens.append(token)
    tx.put("preparation", application_id, record, application_id)
    return check_funding_rules(tx, application_id, "applying")
