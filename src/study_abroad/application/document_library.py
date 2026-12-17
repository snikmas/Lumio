"""Local document metadata, safe previews and fixed saved writing exports."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter

from study_abroad.application.support_views import (
    DocumentListing,
    DocumentMutation,
    DocumentRow,
    ExportFormat,
    LibraryDraft,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.workflow import WorkflowService

import hashlib
import json
import sqlite3
from pathlib import Path

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import safe_failure
from study_abroad.application.document_preview import preview_document
from study_abroad.application.errors import ApplicationStorageError, RecordNotFound
from study_abroad.application.writing import Writing
from study_abroad.application.writing_render import render_revision
from study_abroad.domain.workflow import Document
from study_abroad.infrastructure.documents import (
    MAX_BYTES,
    export_document_id,
    export_filename,
)

RENDERER_EDITION = "lumio-writing-v1"


class DocumentLibrary:
    def __init__(self, workspace: BrowserWorkspace) -> None:
        self.workspace = workspace
        self.writing = Writing(workspace.workspace)

    def listing(self) -> DocumentListing:
        entries: list[DocumentRow | LibraryDraft] = []
        if self.writing.path.exists():
            with self.writing.database() as db:
                entries.extend(
                    TypeAdapter(LibraryDraft).validate_python({**dict(row), "entry_type": "draft"})
                    for row in db.execute(
                        "SELECT id AS draft_id,title,version,updated_at FROM drafts "
                        "ORDER BY updated_at DESC,id"
                    )
                )
        entries.extend(
            {**row, "entry_type": "export" if row.get("format") else "original"}
            for row in self.workspace.document_list(include_exports=True)
        )
        return {"entries": entries, "total_count": len(entries)}

    def preview(self, identifier: UUID, page: int) -> tuple[bytes, str, int] | None:
        document, store = self.workspace.local_document(identifier)
        try:
            content = store.read(document)
        except ValueError:
            raise ChatError(
                "document_unverifiable", "The stored file could not be verified."
            ) from None
        return preview_document(content, Path(document.relative_path).suffix, page)

    def rename(
        self,
        identifier: UUID,
        action_id: UUID,
        display_name: str,
        expected_version: int,
    ) -> DocumentMutation:
        def edit(_service: WorkflowService, tx: WorkflowTransaction) -> DocumentRow:
            document = tx.get("document", identifier, Document)
            if document.metadata_version != expected_version:
                raise ChatError(
                    "document_metadata_conflict", "The document name changed. Reload it first."
                )
            if display_name != (document.display_name or document.filename):
                document = document.model_copy(
                    update={"display_name": display_name, "metadata_version": expected_version + 1}
                )
                tx.put("document", identifier, document)
            return self.workspace.document_rows(tx, [document])[0]

        return self._mutation(
            action_id,
            f"documents:{identifier}",
            "display_name",
            {"display_name": display_name, "expected_metadata_version": expected_version},
            lambda: self._apply(str(action_id), edit),
        )

    def save_export(
        self,
        draft_id: UUID,
        action_id: UUID,
        version: int,
        format: ExportFormat,
    ) -> DocumentMutation:
        identifier = export_document_id(draft_id, version, format)

        def prepare_and_save() -> DocumentMutation:
            # Independent requests for the same immutable rendition share one render.
            # The action lock stays nonblocking for duplicate requests from the same tab.
            with self.workspace.actions.claim(f"export:{identifier}", wait=True):
                with (
                    self.workspace.workflow(initialize=True) as service,
                    service.records.transaction(write=False) as tx,
                ):
                    existing = tx.maybe("document", identifier, Document)
                content = None
                if existing is None:
                    if not self.writing.path.exists():
                        raise ChatError("writing_not_found", "This saved draft was not found.")
                    saved = self.writing.version(draft_id, version)
                    content = render_revision(saved, format)
                    if not isinstance(content, bytes) or not 0 < len(content) <= MAX_BYTES:
                        raise ValueError("The generated export is empty or exceeds the file limit.")
                return self._apply(str(action_id), lambda service, tx: save(service, tx, content))

        def save(
            service: WorkflowService, tx: WorkflowTransaction, content: bytes | None
        ) -> DocumentRow:
            document = tx.maybe("document", identifier, Document)
            if document is not None:
                if (document.draft_id, document.draft_version, document.format) != (
                    draft_id,
                    version,
                    format,
                ):
                    raise ValueError("The fixed export identity does not match the saved record.")
                service.documents.verify(document)
            else:
                if content is None:
                    raise ApplicationStorageError("The saved export disappeared. Reload it first.")
                document = Document(
                    document_id=identifier,
                    filename=export_filename(draft_id, version, format),
                    relative_path=f"exports/{identifier}.{format}",
                    sha256=hashlib.sha256(content).hexdigest(),
                    size=len(content),
                    kind="statement",
                    mode="local",
                    draft_id=draft_id,
                    draft_version=version,
                    format=format,
                    renderer_edition=RENDERER_EDITION,
                )
                service.documents.publish_export(document, content)
                tx.put("document", identifier, document)
            return {**self.workspace.document_rows(tx, [document])[0], "entry_type": "export"}

        return self._mutation(
            action_id,
            f"writing:{draft_id}",
            "save_export",
            {"version": version, "format": format},
            prepare_and_save,
        )

    def _mutation(
        self,
        action_id: UUID | str,
        scope: str,
        operation: str,
        payload: JsonObject,
        execute: Callable[[], DocumentMutation],
    ) -> DocumentMutation:
        """Resume a pending browser action whose document write is safe to replay."""
        action_id = str(action_id)

        def run() -> JsonObject:
            try:
                return json_object(execute())
            except ChatError as error:
                if error.code in {"writing_storage_error", "writing_export_unavailable"}:
                    raise  # The same intent can resume after the local failure is resolved.
                return safe_failure(error)
            except (RecordNotFound, ValueError) as error:
                return safe_failure(error)

        try:
            return TypeAdapter(DocumentMutation).validate_python(
                self.workspace.actions.perform(
                    action_id, scope, operation, payload, run, recover_pending=True
                )
            )
        except (OSError, sqlite3.Error):
            raise ApplicationStorageError("Document outcome is uncertain.") from None

    def _apply(
        self,
        action_id: str,
        execute: Callable[[WorkflowService, WorkflowTransaction], DocumentRow],
    ) -> DocumentMutation:
        if not self.workspace.applications.path.exists():
            raise RecordNotFound("The document was not found.")
        with (
            self.workspace.workflow() as service,
            service.records.transaction() as tx,
        ):
            db = tx.session.connection()
            # A second receipt closes the crash window between the authoritative
            # workflow commit and the global browser action receipt above.
            db.exec_driver_sql(
                "CREATE TABLE IF NOT EXISTS document_action_receipts "
                "(id TEXT PRIMARY KEY, result TEXT NOT NULL)"
            )
            previous = db.exec_driver_sql(
                "SELECT result FROM document_action_receipts WHERE id=?", (action_id,)
            ).scalar_one_or_none()
            if previous is not None:
                return TypeAdapter(DocumentMutation).validate_python(json.loads(previous))
            result: DocumentMutation = {"ok": True, "data": execute(service, tx)}
            db.exec_driver_sql(
                "INSERT INTO document_action_receipts(id,result) VALUES(?,?)",
                (action_id, json.dumps(result, ensure_ascii=False)),
            )
            return result
