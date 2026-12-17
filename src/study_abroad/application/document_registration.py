"""Recover local originals between filesystem publication and durable receipts."""

from __future__ import annotations

import hashlib
from collections.abc import Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from pydantic import TypeAdapter

from study_abroad.application.errors import (
    ApplicationStorageBusy,
    ApplicationStorageError,
    WorkflowConflict,
)
from study_abroad.application.support_views import DocumentKind, DocumentView
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.workflow import Document
from study_abroad.infrastructure.documents import Upload

if TYPE_CHECKING:
    from study_abroad.application.workflow import WorkflowService
    from study_abroad.infrastructure.browser_actions import BrowserActions


def document_view(document: Document) -> DocumentView:
    excluded = {"relative_path", "sha256"}
    if document.format is None:
        excluded.update({"draft_id", "draft_version", "format", "renderer_edition"})
    return TypeAdapter(DocumentView).validate_python(
        {
            **document.model_dump(mode="json", exclude=excluded),
            "display_name": document.display_name or document.filename,
        }
    )


def upload_payload(filename: str, kind: DocumentKind, digest: str) -> JsonObject:
    return {"filename": filename.strip(), "digest": digest, "kind": kind}


def _register(service: WorkflowService, document: Document) -> JsonObject:
    with service.records.transaction() as tx:
        existing = tx.maybe("document", document.document_id, Document)
        if existing is None:
            tx.put("document", document.document_id, document)
        else:
            verify_same_original(existing, document)
    return json_object({"ok": True, "data": document_view(document)})


def verify_same_original(saved: Document, pending: Document) -> None:
    mutable = {"display_name", "metadata_version"}
    if saved.model_dump(exclude=mutable) != pending.model_dump(exclude=mutable):
        raise WorkflowConflict("Stored document and recovery metadata do not match.")


def _recover(service: WorkflowService, actions: BrowserActions) -> None:
    store = service.documents
    for pending, action in store.pending_registrations():
        with service.records.transaction(write=False) as tx:
            saved = tx.maybe("document", pending.document_id, Document)
        if saved is not None:
            verify_same_original(saved, pending)
        if saved is None and not store.path_for(pending).exists():
            # A stop before atomic publication leaves only the journal. An
            # explicit retry with the same upload ID can supply the missing bytes.
            store.clear_registration_recovery(pending)
            continue
        store.verify(pending)
        if action is not None:
            receipt = actions.lookup(str(action), "documents")
            if (
                receipt is None
                or receipt["operation"] != "upload"
                or (receipt["state"] == "done" and saved is None)
            ):
                raise WorkflowConflict("The original has no matching upload request.")
            result = actions.perform(
                str(action),
                "documents",
                "upload",
                upload_payload(pending.filename, pending.kind, pending.sha256),
                partial(_register, service, pending),
                recover_pending=True,
            )
            if result != json_object({"ok": True, "data": document_view(pending)}):
                raise WorkflowConflict("The saved upload receipt does not match its original.")
        elif saved is None:
            # Legacy and terminal copies have no resumable browser intent.
            store.discard(pending)
        store.clear_registration_recovery(pending)


@contextmanager
def _registration_queue(service: WorkflowService) -> Iterator[BrowserActions]:
    # Serialize recovery, the 100-original limit and registration across processes.
    from study_abroad.infrastructure.browser_actions import BrowserActions

    actions = BrowserActions(service.documents.workspace)
    with actions.claim("document-registration", wait=True):
        _recover(service, actions)
        yield actions


def recover_registrations(service: WorkflowService) -> None:
    if service.documents.recovery.exists():
        with _registration_queue(service):
            return


def register_upload(service: WorkflowService, upload: Upload, kind: DocumentKind) -> JsonObject:
    document: Document | None = None

    def save() -> JsonObject:
        nonlocal document
        document = service.documents.register(upload, kind=kind, mode="local")
        try:
            return _register(service, document)
        except ApplicationStorageBusy:
            # Published bytes are recoverable even if this write was rolled back.
            # A fresh action could create a second original when recovery runs.
            raise ApplicationStorageError(
                "Retry the same upload to recover the original."
            ) from None

    with _registration_queue(service) as actions:
        result = actions.perform(
            str(upload.action_id),
            "documents",
            "upload",
            upload_payload(upload.filename, kind, hashlib.sha256(upload.content).hexdigest()),
            save,
            recover_pending=True,
        )
        if document is not None:
            service.documents.clear_registration_recovery(document)
        return result


def register_document(
    service: WorkflowService,
    path: Path,
    *,
    kind: DocumentKind,
    mode: Literal["fixture", "local"] = "local",
) -> Document:
    """Register an explicitly selected inbox file without parsing or cloud processing."""
    with _registration_queue(service):
        document = service.documents.register(path, kind=kind, mode=mode)
        try:
            _register(service, document)
        except ApplicationStorageError:
            # If even the verification read fails, leave the durable marker intact.
            persisted = None
            try:
                with service.records.transaction(write=False) as tx:
                    persisted = tx.maybe("document", document.document_id, Document) is not None
            finally:
                if persisted is False:
                    service.documents.discard(document)
                    service.documents.clear_registration_recovery(document)
            raise
        service.documents.clear_registration_recovery(document)
        return document
