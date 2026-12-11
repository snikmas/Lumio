"""Facts operations behind the WorkflowService interface."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import date, datetime, time
from pathlib import Path
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from pydantic import JsonValue

from study_abroad.application.errors import ApplicationStorageError, WorkflowConflict
from study_abroad.application.source_dates import source_timezone
from study_abroad.application.workflow_policy import (
    ADMINISTRATIVE_FIELDS,
)
from study_abroad.domain.models import Application
from study_abroad.domain.workflow import (
    AdministrativeAnswer,
    Confirmations,
    ConfirmedFact,
    Document,
    FactConfirmation,
    PreparationRecord,
    WorkflowStatus,
)
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import workflow as _module


def register_document(
    self: _module.WorkflowService,
    path: Path,
    *,
    kind: Literal["transcript", "language_test", "identity", "statement", "cv", "other"],
    mode: Literal["fixture", "local"] = "local",
) -> Document:
    """Register an explicitly selected original without parsing or cloud processing."""
    # Resolve earlier uncertain registrations before creating another copy.
    for pending in self.documents.registrations_to_recover():
        with self.records.transaction(write=False) as tx:
            saved = tx.maybe("document", pending.document_id, Document)
        if saved is None:
            self.documents.discard(pending)
        else:
            # An alias can change after registration without invalidating the copy.
            mutable = {"display_name", "metadata_version"}
            if saved.model_dump(exclude=mutable) != pending.model_dump(exclude=mutable):
                raise WorkflowConflict("Stored document and recovery metadata do not match.")
        self.documents.clear_registration_recovery(pending)
    document = self.documents.register(Path(path), kind=kind, mode=mode)
    try:
        with self.records.transaction() as tx:
            tx.put("document", document.document_id, document)
    except BaseException:
        persisted = None
        try:
            with self.records.transaction(write=False) as tx:
                persisted = tx.maybe("document", document.document_id, Document) is not None
        except Exception:
            # Keep a completed read even if closing that read transaction
            # fails. If the read itself failed, the outcome remains unknown.
            pass
        needs_recovery = persisted is None
        if persisted is False:
            try:
                self.documents.discard(document)
            except (OSError, ValueError):
                needs_recovery = True
        if needs_recovery:
            try:
                self.documents.keep_registration_for_recovery(document)
            except (OSError, ValueError):
                raise ApplicationStorageError(
                    "Document outcome could not be checked. Its copy was kept for recovery "
                    f"with ID {document.document_id}; no new save was confirmed."
                ) from None
        raise
    return document


def confirm_application_deadline(
    self: _module.WorkflowService,
    application_id: UUID | str,
    deadline: datetime | str,
    evidence_id: UUID | str,
    *,
    applicant_confirmed: bool,
    expected_version: int | None = None,
    timezone_label: str | None = None,
) -> WorkflowStatus:
    from pydantic import AwareDatetime, TypeAdapter

    if applicant_confirmed is not True:
        raise ValueError("A consequential date/time zone needs explicit applicant confirmation.")
    deadline = TypeAdapter(AwareDatetime).validate_python(deadline)
    evidence_id = UUID(str(evidence_id))
    with self.records.transaction() as tx:
        app, state = self._editable(tx, application_id, expected_version)
        if evidence_id not in {e.evidence_id for e in app.draft.evidence}:
            raise ValueError("The deadline must reference this target's source evidence.")
        state.history.append(
            {
                "kind": "deadline_confirmed",
                "actor": self.actor,
                "at": self.clock().isoformat(),
                "previous_deadline": (state.deadline.isoformat() if state.deadline else None),
                "previous_deadline_timezone": state.deadline_timezone,
            }
        )
        state.deadline, state.deadline_evidence_id = deadline, evidence_id
        state.deadline_timezone = timezone_label
        state.deadline_needs_review = False
        tx.save_preparation(state, app.version)
    return self.get_application_status(application_id)


def confirm_local_application_deadline(
    self: _module.WorkflowService,
    application_id: UUID | str,
    *,
    date_text: str,
    time_text: str,
    timezone: str,
    evidence_id: UUID | str,
    applicant_confirmed: bool,
    expected_version: int,
) -> WorkflowStatus:
    zone = source_timezone(timezone)
    if zone is None:
        raise ValueError("Use an IANA zone or the source's explicit UTC offset.")
    deadline = datetime.combine(date.fromisoformat(date_text), time.fromisoformat(time_text), zone)
    if deadline.utcoffset() != deadline.replace(fold=1).utcoffset():
        raise ValueError("This local time needs an explicit offset from the source.")
    # Preserve the source offset through serialization. Comparing instants across a
    # repeated hour must not use Python's same-ZoneInfo wall-clock comparison.
    deadline = datetime.fromisoformat(deadline.isoformat())
    return self.confirm_application_deadline(
        application_id,
        deadline,
        evidence_id,
        applicant_confirmed=applicant_confirmed,
        expected_version=expected_version,
        timezone_label=timezone,
    )


def attach_document(
    self: _module.WorkflowService,
    application_id: UUID | str,
    document_id: UUID | str,
    *,
    expected_version: int | None = None,
    expected_document_version: int | None = None,
) -> Application:
    with self.records.transaction() as tx:
        self._attach_document(
            tx, application_id, document_id, expected_version, expected_document_version
        )
    return self.get_application(application_id)


def _attach_document(
    self: _module.WorkflowService,
    tx: WorkflowTransaction,
    application_id: UUID | str,
    document_id: UUID | str,
    expected_version: int | None,
    expected_document_version: int | None = None,
) -> None:
    app, state = self._editable(tx, application_id, expected_version)
    document = tx.get("document", UUID(str(document_id)), Document)
    if expected_document_version is not None and document.version != expected_document_version:
        raise WorkflowConflict("The document changed; reload it before attaching.")
    self.documents.verify(document)
    if document.document_id not in state.document_ids:
        state.document_ids.append(document.document_id)
        state.answers = []
        tx.save_preparation(state, app.version)


def _confirm_facts(
    self: _module.WorkflowService, state: PreparationRecord, facts: Iterable[FactConfirmation]
) -> None:
    """Apply the same fact/provenance conflict rules inside an existing transaction."""
    for fact in facts:
        if fact.document_id is not None and fact.document_id not in state.document_ids:
            raise ValueError("A fact's source document must be attached to this application.")
        existing = state.facts.get(fact.key)
        changed = existing and (
            existing.value != fact.value or existing.document_id != fact.document_id
        )
        if existing is not None and changed and not fact.replace_existing:
            state.conflicts[fact.key] = [
                f"{existing.value} (source: {existing.document_id})",
                f"{fact.value} (source: {fact.document_id})",
            ]
            for rid in list(state.confirmations):
                if fact.key in state.confirmations[rid].fact_keys:
                    del state.confirmations[rid]
            continue
        state.facts[fact.key] = ConfirmedFact(
            key=fact.key,
            value=fact.value,
            version=existing.version + 1 if existing else 1,
            confirmed_at=self.clock(),
            document_id=fact.document_id,
        )
        state.conflicts.pop(fact.key, None)
        if changed:
            for rid in list(state.confirmations):
                if fact.key in state.confirmations[rid].fact_keys:
                    del state.confirmations[rid]


def confirm_applicant_facts(
    self: _module.WorkflowService,
    application_id: UUID | str,
    confirmations: Confirmations | Mapping[str, JsonValue],
    *,
    expected_version: int | None = None,
) -> PreparationRecord:
    data = Confirmations.model_validate(
        confirmations.model_dump() if isinstance(confirmations, Confirmations) else confirmations
    )
    with self.records.transaction() as tx:
        app, state = self._editable(tx, application_id, expected_version)
        previous = state.model_dump(mode="json", exclude={"history"})
        self._confirm_facts(state, data.facts)
        requirements = {item.requirement_id for item in app.draft.requirements}
        for item in data.requirements:
            if item.requirement_id not in requirements:
                raise ValueError("A confirmation refers to another application's requirement.")
            if not set(item.fact_keys) <= state.facts.keys():
                raise ValueError("Requirement confirmation refers to unconfirmed facts.")
            if set(item.fact_keys) & state.conflicts.keys():
                raise ValueError("Resolve conflicting facts before confirming their requirements.")
            if not set(item.document_ids) <= set(state.document_ids):
                raise ValueError("Requirement confirmation refers to unattached originals.")
            state.confirmations[str(item.requirement_id)] = item
        state.history.append(
            {
                "kind": "confirmation",
                "actor": self.actor,
                "at": self.clock().isoformat(),
                "previous": previous,
            }
        )
        state.answers = []
        tx.save_preparation(state, app.version)
        return state


def prepare_administrative_answers(
    self: _module.WorkflowService,
    application_id: UUID | str,
    *,
    expected_version: int | None = None,
) -> list[AdministrativeAnswer]:
    with self.records.transaction() as tx:
        app, state = self._editable(tx, application_id, expected_version)
        if state.conflicts:
            raise WorkflowConflict("Resolve conflicting facts before preparing answers.")
        state.answers = [
            AdministrativeAnswer(
                field=key, value=fact.value, fact_key=key, fact_version=fact.version
            )
            for key, fact in sorted(state.facts.items())
            if key in ADMINISTRATIVE_FIELDS
        ]
        tx.save_preparation(state, app.version)
        return state.answers
