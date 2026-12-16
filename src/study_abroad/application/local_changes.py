"""One-use chat proposals for a closed set of reversible workspace edits."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Annotated, Literal
from uuid import UUID, uuid4

from langchain_core.messages import AIMessage
from pydantic import Field, TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.preparation_contracts import ContractModel
from study_abroad.application.saved_preparation import (
    AttachDocumentRequest,
    DocumentMetadata,
    SavedPreparationAccess,
)
from study_abroad.application.session_views import retained_state
from study_abroad.domain.json_data import JsonObject, model_json
from study_abroad.domain.workflow import Document, Opportunity
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.persistence.sessions import session_id
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.workflow import WorkflowService


class DocumentChange(ContractModel):
    operation: Literal["attach", "undo_attach"]
    target: str = Field(min_length=1)
    binding_revision: int = Field(ge=0, strict=True)
    document: DocumentMetadata
    metadata_version: int = Field(ge=1, strict=True)


class BookmarkChange(ContractModel):
    operation: Literal["save", "unsave", "note"]
    opportunity_id: UUID
    revision: int = Field(ge=0, strict=True)
    target: str = Field(min_length=1)
    source: str = Field(min_length=1)
    snapshot_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    previous_note: str | None
    note: str | None = Field(max_length=5000)
    watched: bool


class RestoreBookmark(ContractModel):
    operation: Literal["undo_unsave"]
    opportunity_id: UUID
    undo_id: UUID
    target: str
    source: str
    revision: int
    note: str
    watched: bool
    expires_at: str


type LocalChange = Annotated[
    DocumentChange | BookmarkChange | RestoreBookmark, Field(discriminator="operation")
]
_CHANGE = TypeAdapter(LocalChange)


class LocalReview(ContractModel):
    token: str = Field(pattern=r"^[a-f0-9]{64}$")
    proposal_message_id: UUID


def review_card(identifier: str, message_id: str, change: JsonObject) -> JsonObject:
    data = model_json(_CHANGE.validate_python(change))
    digest = hashlib.sha256(
        json.dumps([identifier, message_id, data], sort_keys=True).encode()
    ).hexdigest()
    return {"token": digest, "proposal_message_id": message_id, "change": data}


def bookmark_change(
    discovery: DiscoveryService,
    opportunity_id: UUID,
    action: Literal["save", "unsave", "note"],
    expected_revision: int,
    note: str | None,
) -> BookmarkChange:
    workspace = discovery.workspace
    existing = None
    if workspace.applications.path.exists():
        with workspace.workflow() as service, service.records.transaction(write=False) as tx:
            existing = tx.maybe("bookmark", opportunity_id, Opportunity)
    discovery.check_revision(existing, expected_revision)
    if action != "save" and existing is None:
        raise ChatError("saved_not_found", "Choose a currently saved option.")
    record = existing or discovery.get(opportunity_id)
    return BookmarkChange(
        operation=action,
        opportunity_id=opportunity_id,
        revision=expected_revision,
        target=record.name,
        source=str(record.target.candidate_url),
        snapshot_digest=hashlib.sha256(record.model_dump_json().encode()).hexdigest(),
        previous_note=existing.bookmark_note if existing else None,
        note=note,
        watched=record.bookmark_watched,
    )


def document_change(
    service: WorkflowService,
    tx: WorkflowTransaction,
    identifier: str,
    request: AttachDocumentRequest,
    binding_revision: int,
    *,
    undo: bool = False,
) -> DocumentChange:
    _, binding = PreparationTransaction(
        tx.session, gmail_gates=tx.gmail_gates, workspace=tx.workspace
    ).binding(UUID(identifier))
    if binding != binding_revision:
        raise ChatError("context_conflict", "The selected application changed.")
    app, state = service._editable(tx, request.application_id, request.expected_application_version)
    # Attaching normally clears generated answers. Such an edit needs the direct editor.
    if state.archived or state.answers:
        raise ChatError("application_conflict", "Review this change in the application editor.")
    metadata = SavedPreparationAccess.document_metadata(tx, app, request.document_id)
    if (metadata.association == "attached") != undo:
        raise ChatError("application_conflict", "This document link already changed.")
    document = tx.get("document", request.document_id, Document)
    target = app.draft.target
    return DocumentChange(
        operation="undo_attach" if undo else "attach",
        target=" · ".join(
            value
            for value in (target.institution, target.programme, target.campus, target.intake)
            if value
        )
        or str(target.candidate_url),
        document=metadata,
        metadata_version=document.metadata_version,
        binding_revision=binding,
    )


def _apply_document(
    workspace: BrowserWorkspace, identifier: str, change: DocumentChange, selected: str | None
) -> DocumentChange | None:
    document = change.document
    if selected != str(document.application_id):
        raise ChatError("context_conflict", "Select the intended application and ask again.")
    request = AttachDocumentRequest(
        application_id=document.application_id,
        expected_application_version=document.application_version,
        document_id=document.document_id,
    )
    undo = change.operation == "undo_attach"
    with workspace.workflow() as service, service.records.transaction() as tx:
        fresh = document_change(
            service, tx, identifier, request, change.binding_revision, undo=undo
        )
        if change != fresh:
            raise ChatError("document_conflict", "The selected file changed. Review it again.")
        if undo:
            state = tx.preparation(document.application_id)
            state.document_ids.remove(document.document_id)
            tx.save_preparation(state, document.application_version)
            return None
        try:
            service._attach_document(
                tx,
                document.application_id,
                document.document_id,
                document.application_version,
                document.document_version,
            )
        except WorkflowConflict:
            raise
        except (OSError, ValueError) as error:
            raise ChatError(
                "document_unavailable", "The registered original is missing or has changed."
            ) from error
        request.expected_application_version = tx.application(document.application_id).version
        return document_change(service, tx, identifier, request, change.binding_revision, undo=True)


def _apply_bookmark(
    discovery: DiscoveryService, change: BookmarkChange | RestoreBookmark
) -> RestoreBookmark | None:
    identifier = change.opportunity_id
    if isinstance(change, RestoreBookmark):
        discovery.undo_unsave(identifier, undo_id=change.undo_id)
        return None
    if change != bookmark_change(
        discovery, identifier, change.operation, change.revision, change.note
    ):
        raise ChatError(
            "saved_conflict", "The saved option or its source changed. Review it again."
        )
    if change.operation == "unsave":
        result = discovery.unsave(identifier, expected_revision=change.revision)
        return RestoreBookmark(
            operation="undo_unsave",
            opportunity_id=identifier,
            undo_id=TypeAdapter(UUID).validate_python(result["undo_id"]),
            target=change.target,
            source=change.source,
            revision=change.revision,
            note=change.previous_note or "",
            watched=change.watched,
            expires_at=TypeAdapter(str).validate_python(result["undo_expires_at"]),
        )
    discovery.save(
        identifier,
        expected_revision=change.revision,
        note=change.note,
        note_only=change.operation == "note",
    )
    return None


def review_local_change(
    workspace: BrowserWorkspace,
    identifier: str,
    review: LocalReview,
    *,
    confirmed: bool,
    expected_context: str,
) -> JsonObject:
    """Only the host can consume the exact last card, never a model or user message."""
    runtime = workspace.chat
    identifier = session_id(identifier)
    with runtime.store.claim(identifier), runtime._graph(identifier) as (graph, config):
        snapshot = graph.get_state(config)
        runtime._check_context(identifier, snapshot, expected_context)
        state = retained_state(snapshot)
        messages = state.get("messages", [])
        pending = state.get("local_change")
        message_id = str(review.proposal_message_id)
        if (
            snapshot.next
            or not pending
            or not messages
            or messages[-1].id != message_id
            or review_card(identifier, message_id, pending)["token"] != review.token
        ):
            raise ChatError("local_change_expired", "This proposal expired. Ask for a new one.")
        change = _CHANGE.validate_python(pending)
        # Spend the card before editing. A crash between the workspace commit and the
        # chat receipt must never leave a second usable confirmation on the checkpoint.
        graph.update_state(config, {"local_change": None}, as_node="model")
        undo: LocalChange | None = None
        if confirmed:
            if isinstance(change, DocumentChange):
                try:
                    undo = _apply_document(
                        workspace, identifier, change, state.get("selected_application_id")
                    )
                except WorkflowConflict as error:
                    raise ChatError(
                        "application_conflict", "The application changed. Review it again."
                    ) from error
            else:
                undo = _apply_bookmark(DiscoveryService(workspace), change)
        outcome, translation = {
            "attach": (
                "Document linked locally. Nothing was sent.",
                "文档已关联到本机申请，未发送任何文件。",
            ),
            "undo_attach": (
                "Document link removed. The original is still in Documents.",
                "已撤销文档关联，原文件仍保留在文档中。",
            ),
            "save": ("Option saved locally.", "已在本机收藏该项目。"),
            "unsave": ("Option removed from Saved.", "已取消收藏该项目。"),
            "undo_unsave": ("Saved option restored.", "已恢复收藏。"),
            "note": ("Saved note updated.", "已更新收藏备注。"),
        }[change.operation]
        if not confirmed:
            if change.operation == "undo_attach":
                outcome, translation = "Document link kept.", "已保留文档关联。"
            elif change.operation == "undo_unsave":
                outcome, translation = "Option remains removed from Saved.", "该项目仍未收藏。"
            else:
                outcome, translation = (
                    "Proposal dismissed. Nothing changed.",
                    "已取消建议，没有更改。",
                )
        graph.update_state(
            config,
            {
                "messages": [
                    AIMessage(
                        id=str(uuid4()),
                        content=outcome,
                        additional_kwargs={
                            "created_at": datetime.now(UTC).isoformat(),
                            "local_change_readback": translation,
                        },
                    )
                ],
                "local_change": model_json(undo) if undo else None,
            },
            as_node="model",
        )
        return {"session_id": identifier}
