"""Gmail browser routes; only the exact validated loopback callback has separate authority."""

import asyncio
import logging
import os
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from urllib.parse import parse_qs
from uuid import UUID

from fastapi import APIRouter, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from starlette.types import ASGIApp, Receive, Scope, Send

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.gmail import GmailPilot
from study_abroad.application.gmail_records import AssociationCorrection, DraftReview, InquiryBody
from study_abroad.infrastructure.gmail_access import GmailAccessBusy
from study_abroad.infrastructure.gmail_provider import CALLBACK_PATH, GmailError, GoogleGmail
from study_abroad.infrastructure.gmail_secrets import LinuxGmailSecrets


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class Connect(Input):
    account: str = Field(min_length=3, max_length=254)


class CancelOAuth(Input):
    flow_id: UUID


class Disconnect(Input):
    revoke_project_grant: bool = Field(default=False, strict=True)


class Attachment(Input):
    document_id: UUID
    version: int = Field(ge=1, strict=True)


class Draft(Input):
    action_id: UUID
    expected_revision: int | None = Field(default=None, ge=1, strict=True)
    application_version: int = Field(ge=1, strict=True)
    question: str = Field(min_length=1, max_length=2000)
    recipient: str = Field(min_length=3, max_length=254)
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20000)
    attachments: list[Attachment] = Field(default_factory=list, max_length=5)


class Review(Input):
    digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    revision: int = Field(ge=1, strict=True)


class SendRequest(Review):
    acknowledged: list[UUID] = Field(default_factory=list)


class ConnectionScope(Input):
    account: str = Field(min_length=1, max_length=320)
    generation: UUID


class Association(ConnectionScope):
    thread_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    application_version: int = Field(ge=1, strict=True)
    confirmed_application: bool = Field(strict=True)


class CorrectAssociation(ConnectionScope):
    thread_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    old_application_id: UUID
    old_application_version: int = Field(ge=1, strict=True)
    new_application_version: int = Field(ge=1, strict=True)
    association_revision: int = Field(ge=1, strict=True)
    confirmed: bool = Field(strict=True)


def callback_parameters(scope: Scope) -> dict[str, str]:
    raw: bytes = scope.get("gmail_callback_query", b"")
    if len(raw) > 8192:
        return {}
    parsed = parse_qs(raw.decode("ascii", "replace"), keep_blank_values=True)
    if any(len(values) != 1 for values in parsed.values()):
        return {}
    return {key: values[0] for key, values in parsed.items()}


class GmailCallbackRedaction:
    """Mutate the original server scope before access logging can read query material."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"] == CALLBACK_PATH:
            scope["gmail_callback_query"] = scope.get("query_string", b"")
            scope["query_string"] = b""
        await self.app(scope, receive, send)


def create_pilot(workspace: BrowserWorkspace, port: int) -> GmailPilot:
    # Configuration names only; no file loading and no connect on boot.
    provider = GoogleGmail(
        os.environ.get("LUMIO_GMAIL_CLIENT_ID", ""), os.environ.get("LUMIO_GMAIL_CLIENT_SECRET", "")
    )
    return GmailPilot(workspace, provider, LinuxGmailSecrets(), api_port=port)


@asynccontextmanager
async def gmail_lifespan(app: FastAPI) -> AsyncIterator[None]:
    workspace: BrowserWorkspace | None = getattr(app.state, "workspace", None)
    if workspace is not None and workspace.chat.policy.get("mode") == "fixture":
        yield
        return
    stop = asyncio.Event()
    pilot: GmailPilot = app.state.gmail

    async def monitor() -> None:
        while not stop.is_set():
            try:
                await asyncio.to_thread(pilot.poll)
            except (GmailAccessBusy, GmailError, OSError) as error:
                category = (
                    "busy"
                    if isinstance(error, GmailAccessBusy)
                    else ("provider" if isinstance(error, GmailError) else "storage")
                )
                pilot.monitor_failure = (category, pilot.clock())
            else:
                pilot.monitor_failure = None
            try:
                await asyncio.wait_for(stop.wait(), timeout=30)
            except TimeoutError:
                continue

    def finished(task: asyncio.Task[None]) -> None:
        if not task.cancelled() and task.exception() is not None:
            # A programming fault stops this worker. Provider exceptions may contain mail text.
            pilot.monitor_failure = ("internal", pilot.clock())
            logging.getLogger(__name__).error(
                "Gmail background monitoring stopped (internal error)"
            )

    task = asyncio.create_task(monitor())
    task.add_done_callback(finished)
    try:
        yield
    finally:
        stop.set()
        await asyncio.wait({task})


def callback_response(
    success: bool = False, *, status_code: int = 200, error_code: str | None = None
) -> HTMLResponse:
    message = (
        "Gmail connected. Return to Settings."
        if success
        else "Gmail connection stopped. Return to Settings and try a fresh connection."
    )
    if error_code == "gmail_account_mismatch":
        message = (
            "Google returned a different account. Return to Settings and start a fresh "
            "connection, choosing the expected Gmail address in Google."
        )
    elif error_code in {"gmail_secure_store_locked", "gmail_secure_store_unavailable"}:
        message = (
            "The Linux password keyring is locked or unavailable. Unlock it, then "
            "return to Settings to remove any incomplete connection before retrying."
        )
    nonce = secrets.token_urlsafe(24)
    return HTMLResponse(
        "<!doctype html><html lang=en><meta charset=utf-8><title>Gmail connection</title>"
        f"<script nonce='{nonce}'>"
        "history.replaceState(null,'','/api/gmail/oauth/callback')</script>"
        f"<p>{message}</p></html>",
        status_code=status_code,
        headers={
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": (
                f"default-src 'none'; script-src 'nonce-{nonce}'; "
                "base-uri 'none'; frame-ancestors 'none'"
            ),
        },
    )


def create_gmail_router(pilot: GmailPilot) -> APIRouter:
    router = APIRouter()

    def ok[T](data: T) -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": data}))

    @router.get("/api/gmail")
    def status() -> JSONResponse:
        return ok(pilot.status())

    @router.post("/api/gmail/connect")
    def connect(body: Connect) -> JSONResponse:
        return ok(pilot.begin(body.account))

    @router.post("/api/gmail/cancel")
    def cancel(body: CancelOAuth) -> JSONResponse:
        return ok(pilot.cancel_flow(str(body.flow_id)))

    @router.post("/api/gmail/disconnect")
    def disconnect(body: Disconnect) -> JSONResponse:
        return ok(pilot.disconnect(body.revoke_project_grant))

    @router.get(CALLBACK_PATH)
    def callback(request: Request) -> HTMLResponse:
        params = callback_parameters(request.scope)
        success = False
        epoch = pilot.callback_epoch(params.get("state", ""))
        error_code = None
        try:
            pilot.complete(params.get("state", ""), params.get("code", ""), "error" in params)
            success = True
        except (GmailError, GmailAccessBusy) as error:
            error_code = error.code
            pilot.oauth_failure(epoch, error_code)
        return callback_response(success, error_code=error_code)

    @router.get("/api/gmail/notifications")
    def notifications() -> JSONResponse:
        return ok(pilot.notifications())

    @router.post("/api/gmail/notifications/{identifier}/read")
    def mark_read(identifier: str) -> JSONResponse:
        if len(identifier) != 64 or any(c not in "0123456789abcdef" for c in identifier):
            raise GmailError("gmail_message_not_found")
        return ok(pilot.mark_read(identifier))

    @router.post("/api/gmail/check")
    def check(body: ConnectionScope) -> JSONResponse:
        pilot.poll({"account": body.account, "generation": str(body.generation)})
        return ok(pilot.status())

    @router.get("/api/applications/{app_id}/gmail")
    def application(app_id: UUID) -> JSONResponse:
        return ok(pilot.application_view(str(app_id)))

    @router.post("/api/applications/{app_id}/gmail/drafts")
    def draft(app_id: UUID, body: Draft) -> JSONResponse:
        payload = TypeAdapter(InquiryBody).validate_python(
            body.model_dump(mode="json", exclude={"action_id"})
        )
        return ok(pilot.save_draft(str(app_id), payload, str(body.action_id)))

    @router.put("/api/applications/{app_id}/gmail/drafts/{identifier}")
    def edit(app_id: UUID, identifier: UUID, body: Draft) -> JSONResponse:
        return ok(
            pilot.save_draft(
                str(app_id),
                TypeAdapter(InquiryBody).validate_python(
                    body.model_dump(mode="json", exclude={"action_id"})
                ),
                str(identifier),
            )
        )

    @router.post("/api/applications/{app_id}/gmail/drafts/{identifier}/review")
    def review_draft(app_id: UUID, identifier: UUID, body: Review) -> JSONResponse:
        return ok(
            pilot.review_draft(
                str(app_id),
                str(identifier),
                TypeAdapter(DraftReview).validate_python(body.model_dump()),
            )
        )

    @router.post("/api/applications/{app_id}/gmail/drafts/{identifier}/approve")
    def approve(app_id: UUID, identifier: UUID, body: Review) -> JSONResponse:
        return ok(
            pilot.approve(
                str(app_id),
                str(identifier),
                TypeAdapter(DraftReview).validate_python(body.model_dump()),
            )
        )

    @router.post("/api/applications/{app_id}/gmail/drafts/{identifier}/revoke")
    def revoke_approval(app_id: UUID, identifier: UUID, body: Review) -> JSONResponse:
        return ok(
            pilot.revoke_approval(
                str(app_id),
                str(identifier),
                TypeAdapter(DraftReview).validate_python(body.model_dump()),
            )
        )

    @router.post("/api/applications/{app_id}/gmail/drafts/{identifier}/send")
    def send(app_id: UUID, identifier: UUID, body: SendRequest) -> JSONResponse:
        return ok(
            pilot.send(
                str(app_id),
                str(identifier),
                {"digest": body.digest, "revision": body.revision},
                acknowledged=tuple(map(str, body.acknowledged)),
            )
        )

    @router.post("/api/applications/{app_id}/gmail/drafts/{identifier}/reconcile")
    def reconcile(app_id: UUID, identifier: UUID, body: ConnectionScope) -> JSONResponse:
        return ok(
            pilot.reconcile(
                str(app_id),
                str(identifier),
                {"account": body.account, "generation": str(body.generation)},
            )
        )

    @router.post("/api/applications/{app_id}/gmail/threads")
    def associate(app_id: UUID, body: Association) -> JSONResponse:
        return ok(
            pilot.authorize_thread(
                str(app_id),
                body.thread_id,
                body.application_version,
                body.confirmed_application,
                {"account": body.account, "generation": str(body.generation)},
            )
        )

    @router.post("/api/applications/{app_id}/gmail/threads/correct")
    def correct_association(app_id: UUID, body: CorrectAssociation) -> JSONResponse:
        return ok(
            pilot.correct_association(
                str(app_id),
                TypeAdapter(AssociationCorrection).validate_python(body.model_dump(mode="json")),
            )
        )

    @router.delete("/api/applications/{app_id}/gmail/threads/{thread_id}")
    def stop_thread(app_id: UUID, thread_id: str) -> JSONResponse:
        return ok(pilot.stop_thread(str(app_id), thread_id))

    return router
