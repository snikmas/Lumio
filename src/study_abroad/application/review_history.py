"""Per-question access to local file-review history, independent of the original files."""

from __future__ import annotations

from hashlib import sha256
from typing import Literal
from uuid import UUID

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, PositiveInt, TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.session_views import retained_state
from study_abroad.infrastructure.persistence.review_history import rewrite_review


class Receipt(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    approved_at: AwareDatetime
    destination: str = Field(min_length=1, max_length=200)
    versions: list[PositiveInt] = Field(min_length=1, max_length=3)
    reply_recorded: bool


class Reference(BaseModel):
    document_id: UUID
    version: PositiveInt


class Approval(BaseModel):
    route: str
    documents: list[Reference] = Field(min_length=1, max_length=3)
    approved_once: Literal[True]


class Dependencies(BaseModel):
    originals: int = 0
    applications: int = 0
    profile: bool = False
    automatic_title: bool = False


class ReviewPreview(BaseModel):
    question_id: str
    question: str | None
    reply: str | None
    receipt: Receipt | None
    dependencies: Dependencies
    revision: str = ""


class Removal(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, strict=True)
    part: Literal["content", "receipt"]
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirmed: bool = Field(strict=True)


def _preview(
    workspace: BrowserWorkspace,
    messages: list[AnyMessage],
    question_id: str,
    title: str,
    automatic: bool,
) -> ReviewPreview:
    question = next(
        (m for m in messages if isinstance(m, HumanMessage) and m.id == question_id), None
    )
    if not question or not isinstance(question.content, str):
        raise ChatError("action_not_found", "This file review is no longer available.")
    meta = question.additional_kwargs
    answer = next(
        (
            m
            for m in messages
            if isinstance(m, AIMessage)
            and m.additional_kwargs.get("file_review_once")
            and m.additional_kwargs.get("file_review_question_id") == question_id
        ),
        None,
    )
    dependencies = Dependencies()
    receipt = None
    text: str | None = question.content
    if meta.get("file_review"):
        approval = Approval.model_validate(meta["file_review"])
        receipt = Receipt(
            approved_at=TypeAdapter(AwareDatetime).validate_python(meta.get("created_at")),
            destination=approval.route,
            versions=[ref.version for ref in approval.documents],
            reply_recorded=answer is not None,
        )
        ids = {str(ref.document_id) for ref in approval.documents}
        docs = [
            doc
            for doc in workspace.document_list(include_exports=True)
            if doc["document_id"] in ids
        ]
        dependencies.originals = len(docs)
        dependencies.applications = len({app for doc in docs for app in doc["application_ids"]})
        dependencies.profile = any(doc["profile_associated"] for doc in docs)
    elif meta.get("review_receipt"):
        receipt = Receipt.model_validate(meta["review_receipt"])
        text = None
    elif not meta.get("review_content_only"):
        raise ChatError("action_not_found", "This is not a retained file review.")
    if text and automatic:
        plain = "".join(c if c.isprintable() else " " for c in text)
        dependencies.automatic_title = title == " ".join(plain.split())[:80].rstrip()
    return ReviewPreview(
        question_id=question_id,
        question=text,
        reply=answer.content if answer and isinstance(answer.content, str) else None,
        receipt=receipt,
        dependencies=dependencies,
    )


def review_history(
    workspace: BrowserWorkspace,
    identifier: str,
    question_id: str,
    removal: Removal | None = None,
) -> ReviewPreview | None:
    chat = workspace.chat
    with chat.store.claim(identifier):
        info = chat._session(identifier)
        with chat._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
            if snapshot.next and removal:
                raise ChatError("pending_turn", "Finish or stop pending work before removal.")
            messages = retained_state(snapshot).get("messages", [])
            preview = _preview(
                workspace, messages, question_id, info["title"], info["title_source"] == "pending"
            )
            fingerprint = [
                identifier,
                snapshot.config["configurable"].get("checkpoint_id"),
                preview.model_dump_json(),
            ]
            preview.revision = sha256(str(fingerprint).encode()).hexdigest()
        if removal is None:
            return preview
        if (
            not removal.confirmed
            or removal.revision != preview.revision
            or (removal.part == "receipt" and not preview.receipt)
            or (removal.part == "content" and preview.question is None)
        ):
            raise ChatError("context_conflict", "Check the current review before confirming.")
        with chat._checkpointer() as saver:
            rewrite_review(
                saver,
                chat.store.database,
                identifier,
                question_id,
                remove_content=removal.part == "content",
                receipt=preview.receipt.model_dump(mode="json") if preview.receipt else None,
                automatic_title=info["title"] if preview.dependencies.automatic_title else None,
            )
        return None
