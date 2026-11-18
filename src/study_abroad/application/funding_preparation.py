"""Manual checklist and local document links for a reviewed scholarship."""

from contextlib import contextmanager
from uuid import UUID, uuid4

from pydantic import Field, HttpUrl

from study_abroad.agent.chat import ChatError
from study_abroad.application.discovery import BOOKMARK_FIELDS, SNAPSHOT_MAX_AGE
from study_abroad.domain.models import DomainModel
from study_abroad.domain.workflow import Document, Opportunity

CDE_AWARD_ID = UUID("e6df2755-7d2e-5c39-b605-5890b6bf1f32")
RECORD_KIND = "funding_preparation"


def preparation_evidence_ids(item: Opportunity):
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
        references.update(key for row in details.requirements for key in row.evidence_ids)
    if item.scholarship:
        references.update(item.scholarship.evidence_ids)
    return references


def preparation_terms(item: Opportunity):
    """Compare saved decisions, not check timestamps or unrelated date notifications."""
    terms = item.model_dump(
        exclude={
            **dict.fromkeys(BOOKMARK_FIELDS, True),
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
        }
    )
    references = preparation_evidence_ids(item)
    terms["evidence"] = {
        row.evidence_id: row.model_dump(exclude={"checked_at", "source_version"})
        for row in item.evidence
        if row.evidence_id in references
    }
    return terms


class FundingDocumentLink(DomainModel):
    requirement_id: UUID
    document_id: UUID
    document_version: int = Field(ge=1, strict=True)


class FundingPreparation(DomainModel):
    funding_preparation_id: UUID = Field(default_factory=uuid4)
    revision: int = Field(default=1, ge=1)
    snapshot: Opportunity
    handoff_url: HttpUrl
    reviewed_requirement_ids: list[UUID] = Field(default_factory=list)
    document_links: list[FundingDocumentLink] = Field(default_factory=list)


def reviewed_handoff(item: Opportunity | None) -> HttpUrl | None:
    if (
        item is None
        or item.opportunity_id != CDE_AWARD_ID
        or item.kind != "scholarship"
        or item.mode != "maintained"
        or item.university_id is not None
        or not item.target.intake
        or not item.scholarship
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
    def __init__(self, workspace, discovery):
        self.workspace = workspace
        self.discovery = discovery

    def read(self, opportunity_id):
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
        return {
            "available": available,
            "record": record,
            "source_status": status,
            "handoff_url": record.handoff_url if record and status == "current" else None,
        }

    def source_status(self, item, record=None):
        if reviewed_handoff(item) is None:
            return "unavailable"
        if record and (
            record.handoff_url != reviewed_handoff(item)
            or preparation_terms(record.snapshot) != preparation_terms(item)
        ):
            return "changed"
        references = preparation_evidence_ids(item)
        evidence = {row.evidence_id: row for row in item.evidence}
        if not references <= evidence.keys():
            return "unavailable"
        now = self.discovery.clock()
        stale_evidence = any(
            not 0
            <= (now - evidence[key].checked_at).total_seconds()
            <= SNAPSHOT_MAX_AGE.total_seconds()
            for key in references
        )
        return "stale" if self.discovery.stale(item) or stale_evidence else "current"

    def start(self, opportunity_id):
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

    def review(self, opportunity_id, requirement_id, *, reviewed, expected_revision):
        with self._edit(opportunity_id, expected_revision) as (tx, record):
            requirements = record.snapshot.catalogue.requirements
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
        opportunity_id,
        requirement_id,
        document_id,
        *,
        funding_preparation_id,
        expected_revision,
        expected_document_version,
    ):
        with self._edit(opportunity_id, expected_revision) as (tx, record):
            if record.funding_preparation_id != funding_preparation_id:
                raise ChatError("funding_conflict", "The funding preparation changed. Reload it.")
            requirement = next(
                (
                    item
                    for item in record.snapshot.catalogue.requirements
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
    def _edit(self, opportunity_id, expected_revision):
        self.require_supported_award(opportunity_id)
        if not self.workspace.applications.path.exists():
            self.raise_record_missing()
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            record = tx.maybe(RECORD_KIND, opportunity_id, FundingPreparation)
            if record is None:
                self.raise_record_missing()
            if record.revision != expected_revision:
                raise ChatError("funding_conflict", "The funding preparation changed. Reload it.")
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
    def require_supported_award(opportunity_id):
        if opportunity_id != CDE_AWARD_ID:
            raise ChatError("funding_not_found", "No supported funding preparation for this award.")

    @staticmethod
    def raise_source_unavailable():
        raise ChatError("funding_source_unavailable", "The reviewed funding route is unavailable.")

    @staticmethod
    def raise_record_missing():
        raise ChatError(
            "funding_not_found", "Start a funding preparation before editing its checklist."
        )
