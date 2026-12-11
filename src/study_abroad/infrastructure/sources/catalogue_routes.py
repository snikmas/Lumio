"""Apply reviewed public route dossiers without changing catalogue/bookmark identities.

These are bounded source audits, never a report that a browser/application journey
passed. Every consequential fact retains evidence IDs and its source/intake scope.
"""

from collections.abc import Sequence
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from study_abroad.domain.discovery import (
    BenefitType,
    CatalogueDeadline,
    CatalogueDetails,
    FundingState,
    UniversityProfile,
)
from study_abroad.domain.models import (
    DomainModel,
    FeeEstimate,
    NonEmptyText,
    Requirement,
    SourceEvidence,
)
from study_abroad.domain.workflow import Opportunity

ROUTES_PATH = Path(__file__).with_name("data") / "routes.json"


class RouteIdentity(DomainModel):
    intake: NonEmptyText
    campus: NonEmptyText | None = None
    study_mode: NonEmptyText | None = None
    official_programme_id: NonEmptyText | None = None


class RouteSnapshot(DomainModel):
    opportunity_id: UUID
    kind: Literal["programme", "scholarship"]
    checked_at: AwareDatetime
    applicable_scope: NonEmptyText
    identity: RouteIdentity
    identity_evidence_ids: list[UUID] = Field(min_length=1)
    evidence: list[SourceEvidence] = Field(min_length=1)
    costs: list[FeeEstimate] = Field(default_factory=list)
    requirements: list[Requirement] = Field(min_length=1)
    deadlines: list[CatalogueDeadline] = Field(default_factory=list)
    funding_state: FundingState = "information_available"
    benefit_type: BenefitType | None = None
    funding_evidence_ids: list[UUID] = Field(min_length=1)
    funding_note: NonEmptyText
    funding_ids: list[UUID] | None = None
    application_method: NonEmptyText
    application_evidence_ids: list[UUID] = Field(min_length=1)
    coverage_note: NonEmptyText
    unknowns: list[NonEmptyText] = Field(min_length=1)

    @model_validator(mode="after")
    def references_are_internal(self) -> Self:
        evidence_ids = {source.evidence_id for source in self.evidence}
        if len(evidence_ids) != len(self.evidence):
            raise ValueError("Duplicate route evidence identity")
        references = [
            self.identity_evidence_ids,
            self.funding_evidence_ids,
            self.application_evidence_ids,
        ]
        references.extend(detail.evidence_ids for detail in self.costs)
        references.extend(detail.evidence_ids for detail in self.requirements)
        references.extend(detail.evidence_ids for detail in self.deadlines)
        if any(not set(ids) <= evidence_ids for ids in references):
            raise ValueError("Route fact refers to evidence outside its dossier")
        if any(source.checked_at > self.checked_at for source in self.evidence):
            raise ValueError("Route review predates one of its source checks")
        if any(detail.evidence_state != "supported" for detail in self.requirements):
            raise ValueError("Route requirements must be sourced; unknowns belong in gaps")
        if len({detail.fee_id for detail in self.costs}) != len(self.costs):
            raise ValueError("Duplicate route cost identity")
        if len({detail.requirement_id for detail in self.requirements}) != len(self.requirements):
            raise ValueError("Duplicate route requirement identity")
        return self


class RouteDossier(DomainModel):
    schema_version: Literal[1]
    routes: list[RouteSnapshot]


def route_snapshots(path: Path = ROUTES_PATH) -> list[RouteSnapshot]:
    routes = RouteDossier.model_validate_json(Path(path).read_text()).routes
    if len({row.opportunity_id for row in routes}) != len(routes):
        raise ValueError("Duplicate route target identity")
    return routes


def enrich_routes(
    records: Sequence[Opportunity],
    profiles: Sequence[UniversityProfile],
    path: Path = ROUTES_PATH,
) -> list[Opportunity]:
    """Return copies; no database or saved snapshot is ever mutated by re-import."""
    routes = {row.opportunity_id: row for row in route_snapshots(path)}
    known_ids = {item.opportunity_id for item in records}
    if not set(routes) <= known_ids:
        raise ValueError("Route dossier refers to an unavailable catalogue record")
    universities = {profile.university_id: profile for profile in profiles}
    enriched = []
    for record in records:
        route = routes.get(record.opportunity_id)
        if route is None:
            enriched.append(record.model_copy(deep=True))
            continue
        if route.kind != record.kind or record.catalogue is None:
            raise ValueError("Route dossier kind does not match its record")
        university = (
            universities.get(record.university_id) if record.university_id is not None else None
        )
        hosts = (
            university.official_domains
            if university
            else [
                (urlsplit(str(record.catalogue.provider_url)).hostname or "").removeprefix("www.")
            ]
        )
        for source in route.evidence:
            if source.url.scheme != "https" or not any(
                source.url.host == host or (source.url.host or "").endswith("." + host)
                for host in hosts
                if host
            ):
                raise ValueError("Route evidence crosses its official source hosts")
        evidence = {source.evidence_id: source for source in record.evidence}
        for source in route.evidence:
            if source.evidence_id in evidence and evidence[source.evidence_id] != source:
                raise ValueError("Route evidence identity conflicts with retained source")
            evidence[source.evidence_id] = source
        target = record.target.model_copy(update=route.identity.model_dump(exclude_none=True))
        details = CatalogueDetails.model_validate(
            {
                **record.catalogue.model_dump(),
                "checked_at": route.checked_at,
                "applicable_scope": route.applicable_scope,
                "identity_evidence_ids": route.identity_evidence_ids,
                "verification_level": "curated_route",
                "costs": route.costs,
                "requirements": route.requirements,
                "deadlines": route.deadlines,
                "deadline": "; ".join(
                    date.source_text
                    for date in route.deadlines
                    if date.event in {"application", "funding_application"}
                )
                or None,
                "funding_state": route.funding_state,
                "benefit_type": route.benefit_type
                if route.benefit_type is not None
                else record.catalogue.benefit_type,
                "funding_evidence_ids": route.funding_evidence_ids,
                "funding_note": route.funding_note,
                "funding_ids": route.funding_ids
                if route.funding_ids is not None
                else record.catalogue.funding_ids,
                "application_method": route.application_method,
                "application_evidence_ids": route.application_evidence_ids,
                "coverage_note": route.coverage_note,
            }
        )
        enriched.append(
            record.model_copy(
                update={
                    "target": target,
                    "catalogue": details,
                    "fees": [cost for cost in route.costs if cost.money.amount is not None],
                    "evidence": list(evidence.values()),
                    "unknowns": route.unknowns,
                },
                deep=True,
            )
        )
    return enriched
