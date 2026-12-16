"""One approved question and its temporary files share one request and action receipt."""

from hashlib import sha256
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from study_abroad.agent.chat import ChatError
from study_abroad.api.contracts import JsonObject, Respond
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.file_review import FileReview, TemporaryCopy, TemporaryReview
from study_abroad.infrastructure.documents import MAX_BYTES

MAX_HEADER = 128_000
MAX_REQUEST = MAX_HEADER + 1 + 3 * MAX_BYTES


class Attachment(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    document_id: UUID
    suffix: Literal[".pdf", ".docx"]
    size: int = Field(ge=1, le=MAX_BYTES, strict=True)


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID
    expected_context: str = Field(pattern=r"^[a-f0-9]{64}$")
    operation: Literal["message"]
    message: str = Field(min_length=1, max_length=20_000)
    reply_language: Literal["en", "zh-CN"] | None = None
    file_review: FileReview
    attachments: list[Attachment] = Field(min_length=1, max_length=3)


def parse_question(body: bytearray) -> tuple[Question, TemporaryReview]:
    """A single JSON line sizes each following binary part. No multipart disk spool."""
    end = body.find(b"\n", 0, MAX_HEADER + 1)
    if end < 0:
        raise ValueError("Missing question metadata.")
    question = Question.model_validate_json(body[:end])
    offset = end + 1
    copies = {}
    for file in question.attachments:
        if file.document_id in copies or offset + file.size > len(body):
            raise ValueError("Duplicate or incomplete attachment.")
        copies[file.document_id] = TemporaryCopy(
            suffix=file.suffix,
            content=bytes(memoryview(body)[offset : offset + file.size]),
        )
        offset += file.size
    if offset != len(body):
        raise ValueError("Unexpected attachment data.")
    approval = question.file_review
    review = TemporaryReview(
        documents=approval.documents,
        approved_once=approval.approved_once,
        route=approval.route,
        copies=copies,
    )
    return question, review


def create_temporary_review_router(
    workspace: BrowserWorkspace, settings: RuntimeSettings, respond: Respond
) -> APIRouter:
    router = APIRouter()

    def dispatch(identifier: str, body: bytearray) -> JSONResponse:
        try:
            question, review = parse_question(body)
        except (ValidationError, ValueError):
            raise ChatError("invalid_request", "Check the question and selected files.") from None
        fingerprint = sha256(body).hexdigest()
        body.clear()

        def send() -> JsonObject:
            settings.for_chat(identifier).send(
                identifier,
                question.message,
                expected_context=question.expected_context,
                reply_language=question.reply_language,
                file_review=review,
            )
            return {"session_id": identifier}

        return respond(
            workspace.mutate(
                str(question.action_id), identifier, "message", {"use_once": fingerprint}, send
            )
        )

    @router.post("/api/chats/{identifier}/file-review")
    async def temporary_review(identifier: UUID, request: Request) -> JSONResponse:
        if request.headers.get("content-type") != "application/octet-stream":
            raise ChatError("invalid_request", "A one-use file review requires a binary upload.")
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_REQUEST:
                return JSONResponse(
                    {
                        "ok": False,
                        "error": {"code": "invalid_request", "message": "Files too large."},
                    },
                    status_code=413,
                )
            body.extend(chunk)
        return await run_in_threadpool(dispatch, str(identifier), body)

    return router
