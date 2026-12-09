"""Manual checklist and local document links for a reviewed scholarship."""

import json
from contextlib import contextmanager
from datetime import timedelta
from hashlib import sha256
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field, HttpUrl

from study_abroad.agent.chat import ChatError
from study_abroad.application.discovery import BOOKMARK_FIELDS, DISPLAY_FIELDS, SNAPSHOT_MAX_AGE
from study_abroad.application.source_dates import catalogue_date
from study_abroad.domain.models import DomainModel
from study_abroad.domain.workflow import Document, Opportunity

CDE_AWARD_ID = UUID("e6df2755-7d2e-5c39-b605-5890b6bf1f32")
RECORD_KIND = "funding_preparation"


def funding_window(item):
    return [
        row
        for row in item.catalogue.deadlines
        if row.event == "funding_application" and row.phase in {"opening", "closing"}
    ]


def supported_funding_date(row, scope):
    if row.evidence_state == "supported" and row.applicable_scope == scope and row.evidence_ids:
        return catalogue_date(row)
    return None


def funding_cutoff(item):
    if item is None or item.opportunity_id != CDE_AWARD_ID or item.kind != "scholarship":
        return None
    if not item.catalogue:
        return None
    closing = [row for row in funding_window(item) if row.phase == "closing"]
    if len(closing) == 1:
        return supported_funding_date(closing[0], item.catalogue.applicable_scope)
    return None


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
        references.update(
            key
            for row in [*details.requirements, *details.costs, *funding_window(item)]
            for key in row.evidence_ids
        )
    references.update(key for row in item.fees for key in row.evidence_ids)
    if item.scholarship:
        references.update(item.scholarship.evidence_ids)
    return references


def preparation_terms(item: Opportunity):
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
    terms["catalogue"]["deadlines"] = [row.model_dump(mode="json") for row in funding_window(item)]
    requirements = terms["catalogue"]["requirements"]
    requirements.sort(key=lambda row: row["requirement_id"])
    for row in requirements:
        row["evidence_ids"].sort()
    references = preparation_evidence_ids(item)
    terms["evidence"] = {
        str(row.evidence_id): row.model_dump(mode="json", exclude={"checked_at", "source_version"})
        for row in item.evidence
        if row.evidence_id in references
    }
    return terms


def unchanged_requirements(previous, current):
    # A change to who or which cycle the award covers invalidates prior review.
    if (
        previous["target"] != current["target"]
        or previous["catalogue"]["applicable_scope"] != current["catalogue"]["applicable_scope"]
        or previous["scholarship"]["applicable_scope"] != current["scholarship"]["applicable_scope"]
    ):
        return set()
    before = {row["requirement_id"]: row for row in previous["catalogue"]["requirements"]}
    return {
        row["requirement_id"]
        for row in current["catalogue"]["requirements"]
        if before.get(row["requirement_id"]) == row
        and all(
            previous["evidence"].get(key) == current["evidence"][key] for key in row["evidence_ids"]
        )
    }


def changed_fields(previous, current):
    changes = []
    for section in ("target", "scholarship", "catalogue"):
        for key, value in current[section].items():
            if key != "requirements" and value != previous[section].get(key):
                changes.append(
                    {"field": key, "previous": previous[section].get(key), "current": value}
                )
    for key in ("name", "fees", "unknowns"):
        if previous[key] != current[key]:
            changes.append({"field": key, "previous": previous[key], "current": current[key]})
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


def refresh_preview(item, record):
    previous, current = preparation_terms(record.snapshot), preparation_terms(item)
    retained = unchanged_requirements(previous, current)
    before_evidence, after_evidence = previous["evidence"], current["evidence"]
    evidence_changes = [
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
        "requirements": item.catalogue.requirements,
        "requirement_evidence": {
            key: after_evidence[key]
            for key in {str(key) for row in item.catalogue.requirements for key in row.evidence_ids}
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
            **({"catalogue_present": False} if record and item is None else {}),
            **({"refresh": refresh_preview(item, record)} if status == "changed" else {}),
        }

    def list_preparations(self):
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

    def handoff(self, opportunity_id, *, funding_preparation_id, expected_revision):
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

    def source_status(self, item, record=None):
        now = self.discovery.clock()
        cutoff = funding_cutoff(item)
        cutoff_passed = cutoff is not None and cutoff.reached(now)
        saved_cutoff = funding_cutoff(record.snapshot) if record else None
        last_known_closed = cutoff_passed or (
            saved_cutoff is not None and saved_cutoff.reached(now)
        )
        unavailable_status = "stale_last_known_closed" if last_known_closed else "unavailable"
        destination = reviewed_handoff(item)
        if destination is None or cutoff is None:
            return unavailable_status
        openings = [
            supported_funding_date(row, item.catalogue.applicable_scope)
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
        if any(not date.reached(now, opening=True) for date in openings):
            return unavailable_status
        if cutoff_passed:
            return "closed"
        if record and (
            record.handoff_url != destination
            or preparation_terms(record.snapshot) != preparation_terms(item)
        ):
            return "changed"
        return "current"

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

    def refresh(
        self, opportunity_id, *, action_id, funding_preparation_id, expected_revision, review_token
    ):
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
            if self.source_status(item, record) != "changed":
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
            record.handoff_url = reviewed_handoff(item)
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
    def refresh_receipt(record, revision):
        return {"funding_preparation_id": str(record.funding_preparation_id), "revision": revision}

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
    def _stored_record(self, opportunity_id):
        self.require_supported_award(opportunity_id)
        if not self.workspace.applications.path.exists():
            self.raise_record_missing()
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            record = tx.maybe(RECORD_KIND, opportunity_id, FundingPreparation)
            if record is None:
                self.raise_record_missing()
            yield tx, record

    @contextmanager
    def _edit(self, opportunity_id, expected_revision):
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
    def raise_conflict():
        raise ChatError("funding_conflict", "The funding preparation changed. Reload it.")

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
