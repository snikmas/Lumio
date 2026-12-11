"""Manual checklist and local document links for a reviewed scholarship."""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from hashlib import sha256
from typing import TYPE_CHECKING, Literal, Never, NotRequired, TypedDict
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field, HttpUrl, JsonValue, TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.discovery import BOOKMARK_FIELDS, DISPLAY_FIELDS, SNAPSHOT_MAX_AGE
from study_abroad.application.source_dates import ScheduleDate, catalogue_date
from study_abroad.domain.discovery import CatalogueDeadline, CatalogueDetails
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.models import DomainModel, FeeEstimate, Requirement
from study_abroad.domain.workflow import Document, Opportunity
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.discovery import DiscoveryService


class FundingTerms(TypedDict):
    opportunity_id: str
    university_id: str | None
    kind: str
    name: str
    target: JsonObject
    fees: list[JsonObject]
    scholarship: JsonObject
    evidence: dict[str, JsonObject]
    unknowns: list[str]
    mode: str
    catalogue: JsonObject


class RequirementTerms(TypedDict):
    requirement_id: str
    text: str
    evidence_ids: list[str]
    applicable_scope: str
    evidence_state: str
    fulfilment: str
    document_kind: str | None


class FundingChange(TypedDict):
    field: str
    previous: JsonValue
    current: JsonValue


class EvidenceChange(TypedDict):
    previous: JsonObject | None
    current: JsonObject | None


class FundingRefresh(TypedDict):
    review_token: str
    retained_requirement_ids: list[str]
    requirements: list[Requirement]
    requirement_evidence: dict[str, JsonObject]
    changes: list[FundingChange]
    evidence_changes: list[EvidenceChange]


class FundingRead(TypedDict):
    available: bool
    record: FundingPreparation | None
    source_status: str
    handoff_url: HttpUrl | None
    catalogue_present: NotRequired[Literal[False]]
    refresh: NotRequired[FundingRefresh]


class FundingSummary(TypedDict):
    opportunity_id: UUID
    name: str
    intake: str | None
    catalogue_present: bool


class FundingReceipt(TypedDict):
    funding_preparation_id: str
    revision: int


def catalogue(item: Opportunity) -> CatalogueDetails:
    if item.catalogue is None:
        raise ValueError("Funding preparation requires catalogue terms.")
    return item.catalogue


def requirement_terms(terms: FundingTerms) -> list[RequirementTerms]:
    return TypeAdapter(list[RequirementTerms]).validate_python(terms["catalogue"]["requirements"])


CDE_AWARD_ID = UUID("e6df2755-7d2e-5c39-b605-5890b6bf1f32")
RECORD_KIND = "funding_preparation"


def funding_window(item: Opportunity) -> list[CatalogueDeadline]:
    return [
        row
        for row in catalogue(item).deadlines
        if row.event == "funding_application" and row.phase in {"opening", "closing"}
    ]


def supported_funding_date(row: CatalogueDeadline, scope: str | None) -> ScheduleDate | None:
    if row.evidence_state == "supported" and row.applicable_scope == scope and row.evidence_ids:
        return catalogue_date(row)
    return None


def funding_cutoff(item: Opportunity | None) -> ScheduleDate | None:
    if item is None or item.opportunity_id != CDE_AWARD_ID or item.kind != "scholarship":
        return None
    if not item.catalogue:
        return None
    closing = [row for row in funding_window(item) if row.phase == "closing"]
    if len(closing) == 1:
        return supported_funding_date(closing[0], item.catalogue.applicable_scope)
    return None


def preparation_evidence_ids(item: Opportunity) -> set[UUID]:
    details = item.catalogue
    references = (
        set(
            details.application_evidence_ids
            + details.identity_evidence_ids
            + details.funding_evidence_ids
        )
        if details
        else set()
    )
    if details:
        rows: list[Requirement | FeeEstimate | CatalogueDeadline] = [
            *details.requirements,
            *details.costs,
            *funding_window(item),
        ]
        references.update(key for row in rows for key in row.evidence_ids)
    references.update(key for row in item.fees for key in row.evidence_ids)
    if item.scholarship:
        references.update(item.scholarship.evidence_ids)
    return references


def preparation_terms(item: Opportunity) -> FundingTerms:
    """Compare material terms and cited evidence, ignoring display and check metadata."""
    terms = item.model_dump(
        mode="json",
        exclude={
            **dict.fromkeys(BOOKMARK_FIELDS | DISPLAY_FIELDS, True),
            "evidence": True,
            "target": {"target_id"},
            "scholarship": {"scholarship_id"},
            "catalogue": {
                "checked_at",
                "deadlines",
                "deadline",
                "coverage_note",
                "funding_ids",
                "programme_ids",
            },
        },
    )
    details = json_object(terms["catalogue"])
    details["deadlines"] = [row.model_dump(mode="json") for row in funding_window(item)]
    requirements = TypeAdapter(list[RequirementTerms]).validate_python(details["requirements"])
    requirements.sort(key=lambda row: row["requirement_id"])
    for row in requirements:
        row["evidence_ids"].sort()
    details["requirements"] = [json_object(row) for row in requirements]
    terms["catalogue"] = details
    references = preparation_evidence_ids(item)
    terms["evidence"] = {
        str(row.evidence_id): row.model_dump(mode="json", exclude={"checked_at", "source_version"})
        for row in item.evidence
        if row.evidence_id in references
    }
    return TypeAdapter(FundingTerms).validate_python(terms)


def unchanged_requirements(previous: FundingTerms, current: FundingTerms) -> set[str]:
    # A change to who or which cycle the award covers invalidates prior review.
    if (
        previous["target"] != current["target"]
        or previous["catalogue"]["applicable_scope"] != current["catalogue"]["applicable_scope"]
        or previous["scholarship"]["applicable_scope"] != current["scholarship"]["applicable_scope"]
    ):
        return set()
    before = {row["requirement_id"]: row for row in requirement_terms(previous)}
    return {
        row["requirement_id"]
        for row in requirement_terms(current)
        if before.get(row["requirement_id"]) == row
        and all(
            previous["evidence"].get(key) == current["evidence"][key] for key in row["evidence_ids"]
        )
    }


def changed_fields(previous: FundingTerms, current: FundingTerms) -> list[FundingChange]:
    changes: list[FundingChange] = []
    sections: tuple[Literal["target", "scholarship", "catalogue"], ...] = (
        "target",
        "scholarship",
        "catalogue",
    )
    for section in sections:
        for key, value in current[section].items():
            if key != "requirements" and value != previous[section].get(key):
                changes.append(
                    {"field": key, "previous": previous[section].get(key), "current": value}
                )
    keys: tuple[Literal["name", "fees", "unknowns"], ...] = ("name", "fees", "unknowns")
    for key in keys:
        if previous[key] != current[key]:
            changes.append(
                {
                    "field": key,
                    "previous": json_object(previous)[key],
                    "current": json_object(current)[key],
                }
            )
    return changes


class FundingDocumentLink(DomainModel):
    requirement_id: UUID
    document_id: UUID
    document_version: int = Field(ge=1, strict=True)


class FundingSnapshot(DomainModel):
    revision: int = Field(default=1, ge=1)
    snapshot: Opportunity
    handoff_url: HttpUrl
    reviewed_requirement_ids: list[UUID] = Field(default_factory=list)
    document_links: list[FundingDocumentLink] = Field(default_factory=list)


class FundingHistoryEntry(FundingSnapshot):
    action_id: UUID
    review_token: str
    replaced_at: AwareDatetime


class FundingPreparation(FundingSnapshot):
    funding_preparation_id: UUID = Field(default_factory=uuid4)
    history: list[FundingHistoryEntry] = Field(default_factory=list)


def refresh_preview(item: Opportunity, record: FundingPreparation) -> FundingRefresh:
    previous, current = preparation_terms(record.snapshot), preparation_terms(item)
    retained = unchanged_requirements(previous, current)
    before_evidence, after_evidence = previous["evidence"], current["evidence"]
    evidence_changes: list[EvidenceChange] = [
        {"previous": before_evidence.get(key), "current": after_evidence.get(key)}
        for key in sorted(before_evidence.keys() | after_evidence.keys())
        if before_evidence.get(key) != after_evidence.get(key)
    ]
    token = sha256(
        json.dumps(
            [
                str(record.funding_preparation_id),
                record.revision,
                str(record.handoff_url),
                previous,
                current,
            ],
            sort_keys=True,
        ).encode()
    ).hexdigest()
    return {
        "review_token": token,
        "retained_requirement_ids": sorted(retained),
        "requirements": catalogue(item).requirements,
        "requirement_evidence": {
            key: after_evidence[key]
            for key in {
                str(key) for row in catalogue(item).requirements for key in row.evidence_ids
            }
        },
        "changes": changed_fields(previous, current),
        "evidence_changes": evidence_changes,
    }


def reviewed_handoff(item: Opportunity | None) -> HttpUrl | None:
    if (
        item is None
        or item.opportunity_id != CDE_AWARD_ID
        or item.kind != "scholarship"
        or item.mode != "maintained"
        or item.university_id is not None
        or not item.target.intake
        or not item.scholarship
        or item.scholarship.evidence_state != "supported"
        or not item.catalogue
        or item.catalogue.verification_level != "curated_route"
    ):
        return None
    details = item.catalogue
    destination = item.scholarship.application_url
    evidence = {e.evidence_id: e for e in item.evidence if e.mode == "live"}
    if (
        not destination
        or destination.scheme != "https"
        or details.scope != "multi_university"
        or details.provider_category != "consortium"
        or len({row.evidence_id for row in item.evidence}) != len(item.evidence)
        or len({r.requirement_id for r in details.requirements}) != len(details.requirements)
        or not any(
            evidence[key].url == destination
            for key in details.application_evidence_ids
            if key in evidence
        )
        or not any(requirement.document_kind is not None for requirement in details.requirements)
        or not any(requirement.document_kind is None for requirement in details.requirements)
        or any(
            requirement.evidence_state != "supported"
            or not set(requirement.evidence_ids) <= evidence.keys()
            for requirement in details.requirements
        )
    ):
        return None
    return destination


class FundingPreparationService:
    def __init__(self, workspace: BrowserWorkspace, discovery: DiscoveryService) -> None:
        self.workspace = workspace
        self.discovery = discovery

    def read(self, opportunity_id: UUID) -> FundingRead:
        item = self.discovery.catalogue.get(opportunity_id)
        available = reviewed_handoff(item) is not None
        record = None
        if opportunity_id == CDE_AWARD_ID and self.workspace.applications.path.exists():
            with (
                self.workspace.workflow() as workflow,
                workflow.records.transaction(write=False) as tx,
            ):
                record = tx.maybe(RECORD_KIND, opportunity_id, FundingPreparation)
        status = self.source_status(item, record)
        view: FundingRead = {
            "available": available,
            "record": record,
            "source_status": status,
            "handoff_url": record.handoff_url if record and status == "current" else None,
        }
        if record and item is None:
            view["catalogue_present"] = False
        if status == "changed" and item is not None and record is not None:
            view["refresh"] = refresh_preview(item, record)
        return view

    def list_preparations(self) -> list[FundingSummary]:
        if not self.workspace.applications.path.exists():
            return []
        with (
            self.workspace.workflow() as workflow,
            workflow.records.transaction(write=False) as tx,
        ):
            records = tx.list(RECORD_KIND, FundingPreparation)
        return [
            {
                "opportunity_id": record.snapshot.opportunity_id,
                "name": record.snapshot.name,
                "intake": record.snapshot.target.intake,
                "catalogue_present": record.snapshot.opportunity_id in self.discovery.catalogue,
            }
            for record in sorted(records, key=lambda record: record.snapshot.name.casefold())
        ]

    def handoff(
        self,
        opportunity_id: UUID,
        *,
        funding_preparation_id: UUID,
        expected_revision: int,
    ) -> str:
        view = self.read(opportunity_id)
        record = view["record"]
        if record is None:
            self.raise_record_missing()
        if (record.funding_preparation_id, record.revision) != (
            funding_preparation_id,
            expected_revision,
        ):
            self.raise_conflict()
        if view["handoff_url"] is None:
            self.raise_source_unavailable()
        return str(view["handoff_url"])

    def source_status(
        self,
        item: Opportunity | None,
        record: FundingPreparation | None = None,
    ) -> str:
        now = self.discovery.clock()
        cutoff = funding_cutoff(item)
        cutoff_passed = cutoff is not None and cutoff.reached(now)
        saved_cutoff = funding_cutoff(record.snapshot) if record else None
        last_known_closed = cutoff_passed or (
            saved_cutoff is not None and saved_cutoff.reached(now)
        )
        unavailable_status = "stale_last_known_closed" if last_known_closed else "unavailable"
        destination = reviewed_handoff(item)
        if destination is None or cutoff is None or item is None:
            return unavailable_status
        openings = [
            supported_funding_date(row, catalogue(item).applicable_scope)
            for row in funding_window(item)
            if row.phase == "opening"
        ]
        if any(date is None for date in openings):
            return unavailable_status
        references = preparation_evidence_ids(item)
        evidence = {row.evidence_id: row for row in item.evidence if row.mode == "live"}
        if not references <= evidence.keys():
            return unavailable_status
        stale_evidence = any(
            not timedelta(0) <= now - evidence[key].checked_at <= SNAPSHOT_MAX_AGE
            for key in references
        )
        if self.discovery.stale(item) or stale_evidence:
            return "stale_last_known_closed" if last_known_closed else "stale"
        if any(date is not None and not date.reached(now, opening=True) for date in openings):
            return unavailable_status
        if cutoff_passed:
            return "closed"
        if record and (
            record.handoff_url != destination
            or preparation_terms(record.snapshot) != preparation_terms(item)
        ):
            return "changed"
        return "current"

    def start(self, opportunity_id: UUID) -> FundingPreparation:
        self.require_supported_award(opportunity_id)
        item = self.discovery.catalogue.get(opportunity_id)
        destination = reviewed_handoff(item)
        if destination is None and not self.workspace.applications.path.exists():
            self.raise_source_unavailable()
        with (
            self.workspace.workflow(initialize=destination is not None) as workflow,
            workflow.records.transaction() as tx,
        ):
            existing = tx.maybe(RECORD_KIND, opportunity_id, FundingPreparation)
            if existing is not None:
                return existing
            if destination is None or item is None:
                self.raise_source_unavailable()
            if self.source_status(item) != "current":
                self.raise_source_unavailable()
            record = FundingPreparation(
                snapshot=item.model_copy(deep=True), handoff_url=destination
            )
            tx.put(RECORD_KIND, opportunity_id, record)
            return record

    def refresh(
        self,
        opportunity_id: UUID,
        *,
        action_id: UUID,
        funding_preparation_id: UUID,
        expected_revision: int,
        review_token: str,
    ) -> FundingReceipt:
        with self._stored_record(opportunity_id) as (tx, record):
            if record.funding_preparation_id != funding_preparation_id:
                self.raise_conflict()
            for entry in record.history:
                if entry.action_id == action_id:
                    if (entry.revision, entry.review_token) != (expected_revision, review_token):
                        raise ChatError("action_conflict", "Action ID belongs to another request.")
                    return self.refresh_receipt(record, entry.revision + 1)
            if record.revision != expected_revision:
                self.raise_conflict()
            item = self.discovery.catalogue.get(opportunity_id)
            destination = reviewed_handoff(item)
            if item is None or destination is None or self.source_status(item, record) != "changed":
                self.raise_source_unavailable()
            preview = refresh_preview(item, record)
            if preview["review_token"] != review_token:
                self.raise_conflict()
            retained = set(preview["retained_requirement_ids"])
            record.history.append(
                FundingHistoryEntry(
                    revision=record.revision,
                    snapshot=record.snapshot,
                    handoff_url=record.handoff_url,
                    reviewed_requirement_ids=record.reviewed_requirement_ids,
                    document_links=record.document_links,
                    action_id=action_id,
                    review_token=review_token,
                    replaced_at=self.discovery.clock(),
                )
            )
            record.snapshot = item.model_copy(deep=True)
            record.handoff_url = destination
            record.reviewed_requirement_ids = [
                key for key in record.reviewed_requirement_ids if str(key) in retained
            ]
            record.document_links = [
                link for link in record.document_links if str(link.requirement_id) in retained
            ]
            record.revision += 1
            tx.put(RECORD_KIND, opportunity_id, record)
            return self.refresh_receipt(record, record.revision)

    @staticmethod
    def refresh_receipt(record: FundingPreparation, revision: int) -> FundingReceipt:
        return {"funding_preparation_id": str(record.funding_preparation_id), "revision": revision}

    def review(
        self,
        opportunity_id: UUID,
        requirement_id: UUID,
        *,
        reviewed: bool,
        expected_revision: int,
    ) -> FundingPreparation:
        with self._edit(opportunity_id, expected_revision) as (tx, record):
            requirements = catalogue(record.snapshot).requirements
            keys = [item.requirement_id for item in requirements]
            if requirement_id not in keys:
                raise ChatError(
                    "funding_requirement_not_found", "This item is outside the checklist."
                )
            previous = set(record.reviewed_requirement_ids)
            if (requirement_id in previous) == reviewed:
                return record
            if reviewed:
                previous.add(requirement_id)
            else:
                previous.remove(requirement_id)
            record.reviewed_requirement_ids = [key for key in keys if key in previous]
            record.revision += 1
            tx.put(RECORD_KIND, opportunity_id, record)
            return record

    def link_document(
        self,
        opportunity_id: UUID,
        requirement_id: UUID,
        document_id: UUID,
        *,
        funding_preparation_id: UUID,
        expected_revision: int,
        expected_document_version: int,
    ) -> FundingPreparation:
        with self._edit(opportunity_id, expected_revision) as (tx, record):
            if record.funding_preparation_id != funding_preparation_id:
                raise ChatError("funding_conflict", "The funding preparation changed. Reload it.")
            requirement = next(
                (
                    item
                    for item in catalogue(record.snapshot).requirements
                    if item.requirement_id == requirement_id and item.document_kind is not None
                ),
                None,
            )
            if requirement is None:
                raise ChatError(
                    "funding_requirement_not_found",
                    "Select a document requirement in this checklist.",
                )
            document = tx.get("document", document_id, Document)
            if document.version != expected_document_version:
                raise ChatError(
                    "funding_document_conflict", "The original changed. Select it again."
                )
            if document.mode != "local" or document.format is not None:
                raise ChatError(
                    "funding_document_invalid", "Select an original in the local library."
                )
            if document.kind != requirement.document_kind:
                raise ChatError(
                    "funding_document_invalid",
                    "The original's category does not match this requirement.",
                )
            link = FundingDocumentLink(
                requirement_id=requirement_id,
                document_id=document_id,
                document_version=document.version,
            )
            if link in record.document_links:
                return record
            record.document_links = [
                old
                for old in record.document_links
                if (old.requirement_id, old.document_id) != (requirement_id, document_id)
            ] + [link]
            record.revision += 1
            tx.put(RECORD_KIND, opportunity_id, record)
            return record

    @contextmanager
    def _stored_record(
        self,
        opportunity_id: UUID,
    ) -> Iterator[tuple[WorkflowTransaction, FundingPreparation]]:
        self.require_supported_award(opportunity_id)
        if not self.workspace.applications.path.exists():
            self.raise_record_missing()
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            record = tx.maybe(RECORD_KIND, opportunity_id, FundingPreparation)
            if record is None:
                self.raise_record_missing()
            yield tx, record

    @contextmanager
    def _edit(
        self,
        opportunity_id: UUID,
        expected_revision: int,
    ) -> Iterator[tuple[WorkflowTransaction, FundingPreparation]]:
        with self._stored_record(opportunity_id) as (tx, record):
            if record.revision != expected_revision:
                self.raise_conflict()
            if (
                self.source_status(self.discovery.catalogue.get(opportunity_id), record)
                != "current"
            ):
                raise ChatError(
                    "funding_source_changed",
                    "Saved progress is historical. Review the current official funding sources.",
                )
            yield tx, record

    @staticmethod
    def raise_conflict() -> Never:
        raise ChatError("funding_conflict", "The funding preparation changed. Reload it.")

    @staticmethod
    def require_supported_award(opportunity_id: UUID) -> None:
        if opportunity_id != CDE_AWARD_ID:
            raise ChatError("funding_not_found", "No supported funding preparation for this award.")

    @staticmethod
    def raise_source_unavailable() -> Never:
        raise ChatError("funding_source_unavailable", "The reviewed funding route is unavailable.")

    @staticmethod
    def raise_record_missing() -> Never:
        raise ChatError(
            "funding_not_found", "Start a funding preparation before editing its checklist."
        )
