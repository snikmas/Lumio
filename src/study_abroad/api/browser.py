"""Loopback browser API. Fixed routes, bounded requests, and explicit session/CSRF checks."""

import hashlib
import secrets
from collections.abc import Mapping
from datetime import date
from functools import partial
from typing import Annotated, Literal, Self
from urllib.parse import unquote, urlsplit
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import RequestResponseEndpoint

from study_abroad.agent.chat import ChatError
from study_abroad.api.ai_settings import create_settings_router
from study_abroad.api.application_documents import create_application_documents_router
from study_abroad.api.assessments import create_assessments_router
from study_abroad.api.contracts import JsonObject, error_code, supported_document_kind
from study_abroad.api.deadline_notifications import create_deadline_notifications_router
from study_abroad.api.discovery import create_discovery_router
from study_abroad.api.document_library import create_document_library_router
from study_abroad.api.gmail import (
    GmailCallbackRedaction,
    callback_parameters,
    callback_response,
    create_gmail_router,
    create_pilot,
    gmail_lifespan,
)
from study_abroad.api.manual_source_review import create_manual_source_review_router
from study_abroad.api.portal_pilot import create_portal_pilot_router
from study_abroad.api.portal_sandbox import create_portal_sandbox_router
from study_abroad.api.research_jobs import create_research_jobs_router
from study_abroad.api.review_history import create_review_history_router
from study_abroad.api.temporary_review import create_temporary_review_router
from study_abroad.api.writing import create_writing_router
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.chat_reference import CatalogueReference
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    RecordNotFound,
)
from study_abroad.application.file_review import FileReview
from study_abroad.application.home_journey import update_lifecycle
from study_abroad.application.local_changes import LocalReview
from study_abroad.application.sessions import ChatSessions
from study_abroad.domain.academic_display import academic_names
from study_abroad.domain.profile import ProfileFields
from study_abroad.infrastructure import chinese_translation
from study_abroad.infrastructure.documents import MAX_BYTES
from study_abroad.infrastructure.gmail_provider import CALLBACK_PATH, GmailError


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class LifecycleUpdate(Input):
    action_id: UUID
    expected_version: int = Field(ge=1, strict=True)
    operation: Literal[
        "applicant_reported",
        "institution_acknowledged",
        "follow_up",
        "result",
        "award_phase",
        "document_request",
        "waitlist",
        "interview",
        "conditional_offer",
        "complete_event_follow_up",
    ]
    value: Annotated[str, Field(max_length=1000)] | bool | None
    event_follow_up: str | None = None

    @model_validator(mode="after")
    def validate_value(self) -> Self:
        if self.event_follow_up is not None:
            if self.operation not in {"waitlist", "interview", "conditional_offer"}:
                raise ValueError("Only an interim event can carry a follow-up.")
            if date.fromisoformat(self.event_follow_up).isoformat() != self.event_follow_up:
                raise ValueError("Follow-up requires a YYYY-MM-DD date.")
        if self.operation == "complete_event_follow_up":
            if not isinstance(self.value, str) or str(UUID(self.value)) != self.value:
                raise ValueError("Select an event to complete.")
            return self
        if self.operation == "applicant_reported":
            if type(self.value) is not bool:
                raise ValueError("Applicant report requires a boolean.")
            return self
        if self.operation == "award_phase":
            if self.value not in {"unknown", "inactive", "applying", "accepting", "holding"}:
                raise ValueError("Select a valid scholarship phase.")
            return self
        if self.value is None:
            return self
        if not isinstance(self.value, str) or not self.value.strip():
            raise ValueError("Enter text or clear this field.")
        self.value = self.value.strip()
        if self.operation == "follow_up":
            parsed = date.fromisoformat(self.value)
            if parsed.isoformat() != self.value:
                raise ValueError("Follow-up requires a YYYY-MM-DD date.")
        return self


class DisplayTranslation(Input):
    texts: list[Annotated[str, Field(max_length=24000)]] = Field(min_length=1, max_length=8)


class CreateChat(Input):
    action_id: UUID
    title: str = Field(default="新对话", min_length=1, max_length=120)
    reservation: bool = Field(default=False, strict=True)


class ChatAction(Input):
    action_id: UUID
    expected_context: str = Field(pattern=r"^[a-f0-9]{64}$")
    operation: Literal[
        "message",
        "continue",
        "select",
        "preparation",
        "attach",
        "confirm_local_change",
        "dismiss_local_change",
        "confirm_preference",
        "dismiss_preference",
    ]
    message: str | None = Field(default=None, min_length=1, max_length=20000)
    reply_language: Literal["en", "zh-CN"] | None = None
    catalogue_reference: CatalogueReference | None = None
    file_review: FileReview | None = None
    application_id: UUID | None = None
    preparation_operation: (
        Literal["start", "activate", "answer", "retry", "save", "revise", "continue", "refresh"]
        | None
    ) = None
    arguments: JsonObject = Field(default_factory=dict)

    @field_validator("arguments")
    @classmethod
    def validate_review_arguments(cls, value: JsonObject, info: ValidationInfo) -> JsonObject:
        if info.data.get("operation") in {"confirm_local_change", "dismiss_local_change"}:
            return LocalReview.model_validate(value).model_dump(mode="json")
        if info.data.get("operation") in {"confirm_preference", "dismiss_preference"}:
            return PreferenceReview.model_validate(value).model_dump()
        return value


class Consent(Input):
    granted: bool = Field(strict=True)
    action_id: UUID | None = None
    expected_route: str | None = Field(default=None, min_length=1, max_length=120)
    expected_consent_revision: int | None = Field(default=None, ge=0, le=2**63 - 1, strict=True)
    expected_context: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class PreferenceReview(Input):
    token: str = Field(pattern=r"^[a-f0-9]{20}$")
    proposal_message_id: str = Field(min_length=1, max_length=128)


class ConfirmedInput(Input):
    confirmed: bool = Field(strict=True)

    @field_validator("confirmed")
    @classmethod
    def explicit_confirmation(cls, value: bool) -> bool:
        if value is not True:
            raise ValueError("Explicit confirmation is required.")
        return value


class SaveProfile(ConfirmedInput):
    action_id: UUID
    expected_version: int = Field(ge=0, strict=True)
    fields: ProfileFields


class LinkProfileDocument(Input):
    action_id: UUID
    expected_version: int = Field(ge=0, strict=True)
    document_id: UUID
    document_version: int = Field(ge=1, strict=True)


class ApplyProfileSnapshot(ConfirmedInput):
    action_id: UUID
    expected_profile_version: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)


def response(result: Mapping[str, object]) -> JSONResponse:
    code = error_code(result)
    status = (
        503
        if code == "storage_busy"
        else 404
        if code
        in {
            "action_not_found",
            "application_not_found",
            "document_not_found",
            "session_not_found",
            "writing_not_found",
            "writing_version_not_found",
            "job_not_found",
        }
        else 409
        if code
        else 200
    )
    return JSONResponse(jsonable_encoder(result), status_code=status)


def create_browser_app(
    runtime: ChatSessions,
    *,
    origins: set[str],
    api_port: int = 8769,
    runtime_settings: RuntimeSettings | None = None,
) -> FastAPI:
    if not origins or any(
        urlsplit(origin).scheme != "http"
        or urlsplit(origin).hostname not in {"127.0.0.1", "localhost"}
        or urlsplit(origin).path
        for origin in origins
    ):
        raise ValueError("Use exact loopback HTTP browser origins without a path.")
    workspace = BrowserWorkspace(runtime)
    app = FastAPI(
        title="启程 local workspace",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=gmail_lifespan,
    )
    app.state.workspace = workspace
    app.include_router(create_application_documents_router(workspace, response))
    app.state.gmail = create_pilot(workspace, api_port)
    app.include_router(create_gmail_router(app.state.gmail))
    app.include_router(create_document_library_router(workspace, response))
    app.include_router(create_writing_router(workspace, response))
    settings = runtime_settings or RuntimeSettings(runtime)
    app.state.runtime_settings = settings
    app.include_router(create_review_history_router(settings))
    app.include_router(create_temporary_review_router(workspace, settings, response))
    app.include_router(create_assessments_router(workspace, settings, response))
    app.include_router(create_settings_router(settings, workspace, response))
    app.include_router(create_research_jobs_router(settings, workspace, response))
    app.include_router(create_manual_source_review_router(settings, workspace, response))
    app.include_router(create_portal_pilot_router(workspace, response))
    app.include_router(
        create_portal_sandbox_router(response, enabled=runtime.policy.get("mode") == "fixture")
    )

    def chat_workspace(identifier: str) -> BrowserWorkspace:
        return BrowserWorkspace(settings.for_chat(identifier))

    app.include_router(create_discovery_router(runtime))
    app.include_router(create_deadline_notifications_router(workspace))

    @app.get("/api/plan")
    def application_plan() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": workspace.application_plan()}))

    # Ephemeral browser authority is separate from persistent chat IDs. Restart
    # requires a fresh same-origin bootstrap, never replay of a mutation.
    browser_cookie, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    hosts = {urlsplit(origin).netloc for origin in origins} | {
        f"127.0.0.1:{api_port}",
        f"localhost:{api_port}",
    }

    @app.middleware("http")
    async def protect(request: Request, call_next: RequestResponseEndpoint) -> Response:
        def deny(message: str, status: int = 403) -> JSONResponse:
            return JSONResponse(
                {"ok": False, "error": {"code": "browser_access_denied", "message": message}},
                status_code=status,
            )

        if request.headers.get("host") not in hosts:
            return deny("Unrecognized local host.")
        forwarded = request.headers.get("x-forwarded-host")
        if forwarded is not None and forwarded not in hosts:
            return deny("Unrecognized original browser host.")
        origin = request.headers.get("origin")
        if origin is not None and origin not in origins:
            return deny("Cross-origin access is not permitted.")
        callback = request.url.path == CALLBACK_PATH and request.method == "GET"
        if callback:
            # Direct API callback only. One-use state + S256 replaces browser
            # cookie/CSRF authority on this exact route, never on other APIs.
            if (
                request.headers.get("host") != f"127.0.0.1:{api_port}"
                or forwarded is not None
                or not app.state.gmail.valid_callback(
                    callback_parameters(request.scope).get("state")
                )
            ):
                return callback_response(status_code=403)
        if not callback and request.headers.get("sec-fetch-site") not in {
            None,
            "same-origin",
            "none",
        }:
            return deny("Use the local workspace page.")
        bootstrap = request.url.path == "/api/bootstrap" and request.method == "GET"
        if not bootstrap and not callback:
            if not secrets.compare_digest(
                request.cookies.get("study_abroad_browser", ""), browser_cookie
            ):
                return deny("Reload the local page to reconnect.", 401)
            if request.method not in {"GET", "HEAD"}:
                if origin not in origins or not secrets.compare_digest(
                    request.headers.get("x-csrf-token", ""), csrf
                ):
                    return deny("A same-origin action and CSRF proof are required.")
        path = request.url.path
        streamed_upload = request.method == "POST" and (
            path == "/api/documents"
            or (
                path.startswith("/api/chats/")
                and path.count("/") == 4
                and path.endswith("/file-review")
            )
        )
        if request.method in {"POST", "PUT", "PATCH"} and not streamed_upload:
            parent, _, last = path.rpartition("/")
            writing_create = request.method == "POST" and path == "/api/writing"
            writing_revise = request.method == "PUT" and parent == "/api/writing"
            if writing_revise:
                try:
                    UUID(last)
                except ValueError:
                    writing_revise = False
            limit = 128_000
            if writing_create or writing_revise:
                from study_abroad.api.writing import MAX_WRITING_BODY_BYTES

                limit = MAX_WRITING_BODY_BYTES
            # Bound actual received bytes, not only the untrusted Content-Length.
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > limit:
                    return deny("Request is too large.", 413)
                body.extend(chunk)
            request._body = bytes(body)
        result = await call_next(request)
        result.headers["Cache-Control"] = "no-store"
        result.headers["X-Content-Type-Options"] = "nosniff"
        result.headers["Referrer-Policy"] = "no-referrer"
        return result

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, error: RequestValidationError) -> JSONResponse:
        if request.url.path.endswith("/research-jobs") and any(
            item["loc"] == ("body", "request", "intake") for item in error.errors()
        ):
            return JSONResponse(
                {
                    "ok": False,
                    "error": {
                        "code": "invalid_intake",
                        "message": (
                            "请填写一个入学时间，例如 September 2027 或 Round 1 2027。"
                            "其他偏好请写入个人资料。"
                        ),
                    },
                },
                status_code=422,
            )
        return JSONResponse(
            {
                "ok": False,
                "error": {
                    "code": "invalid_request",
                    "message": "Request fields failed validation.",
                },
            },
            status_code=422,
        )

    async def known_error(_request: Request, error: Exception) -> JSONResponse:
        return response(safe_failure(error))

    for error_type in (
        ChatError,
        GmailError,
        ApplicationNotFound,
        ApplicationStorageError,
        RecordNotFound,
        ValueError,
    ):
        app.add_exception_handler(error_type, known_error)

    @app.exception_handler(Exception)
    async def unexpected(_request: Request, _error: Exception) -> JSONResponse:
        return JSONResponse(
            {
                "ok": False,
                "error": {
                    "code": "outcome_unknown",
                    "message": (
                        "Connection failed. Inspect the saved state "
                        "before attempting any new action."
                    ),
                },
            },
            status_code=500,
        )

    @app.get("/api/bootstrap")
    def bootstrap() -> JSONResponse:
        result = JSONResponse(
            {
                "ok": True,
                "data": {
                    "csrf": csrf,
                    "academic_names": academic_names(),
                    "local_translation": chinese_translation.installed(),
                    "route": runtime.route,
                    "mode": "fixture" if runtime.route == "fixture" else "live",
                },
            }
        )
        result.set_cookie(
            "study_abroad_browser", browser_cookie, httponly=True, samesite="strict", path="/api"
        )
        return result

    @app.post("/api/display/chinese")
    def display_chinese(body: DisplayTranslation) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder(
                {"ok": True, "data": chinese_translation.translate_display(body.texts)}
            )
        )

    @app.get("/api/home/journey")
    def home_journey() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": workspace.home_journey()}))

    @app.put("/api/applications/{identifier}/lifecycle")
    def application_lifecycle(identifier: UUID, body: LifecycleUpdate) -> JSONResponse:
        value: str | bool | date | None = body.value
        if body.operation == "follow_up" and isinstance(value, str):
            value = date.fromisoformat(value)
        fields = body.model_dump_json(
            exclude={"event_follow_up"} if body.event_follow_up is None else set()
        )
        fingerprint = hashlib.sha256(fields.encode()).hexdigest()
        with workspace.workflow() as service:
            row = update_lifecycle(
                service,
                identifier,
                str(body.action_id),
                body.expected_version,
                body.operation,
                value,
                fingerprint,
                event_follow_up=date.fromisoformat(body.event_follow_up)
                if body.event_follow_up
                else None,
            )
        return JSONResponse(jsonable_encoder({"ok": True, "data": row}))

    @app.get("/api/applications")
    def applications() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": workspace.application_list()}))

    @app.get("/api/applications/{identifier}")
    def application(identifier: UUID) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder({"ok": True, "data": workspace.application_detail(str(identifier))})
        )

    @app.get("/api/profile")
    def profile() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": workspace.profile.get()}))

    @app.put("/api/profile")
    def save_profile(body: SaveProfile) -> JSONResponse:
        return response(
            workspace.mutate(
                str(body.action_id),
                "profile",
                "save",
                body.model_dump(mode="json"),
                lambda: workspace.profile.save(body.fields, body.expected_version),
            )
        )

    @app.post("/api/profile/documents")
    def link_profile_document(body: LinkProfileDocument) -> JSONResponse:
        return response(
            workspace.mutate(
                str(body.action_id),
                "profile",
                "link_document",
                body.model_dump(mode="json"),
                lambda: workspace.profile.attach(
                    body.document_id,
                    body.document_version,
                    body.expected_version,
                ),
            )
        )

    @app.get("/api/applications/{identifier}/profile-snapshot")
    def profile_snapshot(identifier: UUID) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder({"ok": True, "data": workspace.profile.preview(identifier)})
        )

    @app.post("/api/applications/{identifier}/profile-snapshot")
    def apply_profile_snapshot(identifier: UUID, body: ApplyProfileSnapshot) -> JSONResponse:
        return response(
            workspace.mutate(
                str(body.action_id),
                str(identifier),
                "profile_snapshot",
                body.model_dump(mode="json"),
                lambda: workspace.profile.apply(
                    identifier,
                    body.expected_profile_version,
                    body.expected_application_version,
                ),
            )
        )

    @app.get("/api/chats")
    def chats(application_id: UUID | None = None) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": runtime.browser_summaries(
                        application_id=str(application_id) if application_id is not None else None
                    ),
                }
            )
        )

    @app.post("/api/chats")
    def create_chat(body: CreateChat) -> JSONResponse:
        payload = body.model_dump(mode="json", exclude={"reservation"})
        reservation_id = None
        if body.reservation:
            payload["reservation"] = True
            reservation_id = str(
                uuid5(NAMESPACE_URL, f"study-abroad.local/reservations/{body.action_id}")
            )
        return response(
            workspace.mutate(
                str(body.action_id),
                "chats",
                "create",
                payload,
                lambda: settings.new_chat(body.title, reservation_id=reservation_id),
                recover_pending=body.reservation,
            )
        )

    def chat_action_receipt(action_id: UUID, scope: str) -> JSONResponse:
        receipt = workspace.actions.lookup(str(action_id), scope)
        if receipt is None:
            raise ChatError("action_not_found", "No saved receipt was found for this request.")
        return JSONResponse(jsonable_encoder({"ok": True, "data": receipt}))

    @app.get("/api/chats/actions/{action_id}")
    def create_receipt(action_id: UUID) -> JSONResponse:
        return chat_action_receipt(action_id, "chats")

    @app.get("/api/chats/{identifier}/actions/{action_id}")
    def chat_receipt(identifier: UUID, action_id: UUID) -> JSONResponse:
        return chat_action_receipt(action_id, str(identifier))

    @app.get("/api/chats/{identifier}")
    def chat(identifier: UUID) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder(
                {"ok": True, "data": chat_workspace(str(identifier)).chat_view(str(identifier))}
            )
        )

    @app.post("/api/chats/{identifier}/actions")
    def act(identifier: UUID, body: ChatAction) -> JSONResponse:
        payload = body.model_dump(mode="json")
        operation = body.operation
        payload.pop("operation")
        # Omit the new optional field for unchanged request fingerprints.
        if body.reply_language is None:
            payload.pop("reply_language")
        elif operation != "message":
            raise ChatError("invalid_request", "Only messages carry a reply language.")
        if body.catalogue_reference is None:
            payload.pop("catalogue_reference")
        elif operation != "message":
            raise ChatError("invalid_catalogue_reference", "Only messages carry catalogue context.")
        if body.file_review is None:
            payload.pop("file_review")
        elif operation != "message":
            raise ChatError("invalid_request", "Only messages carry one-question file approval.")
        if operation == "message" and body.message is None:
            raise ChatError("invalid_message", "Supply a message.")
        if operation == "select" and body.application_id is None:
            raise ChatError("invalid_request", "Supply an application ID.")
        if operation == "preparation":
            if body.preparation_operation is None:
                raise ChatError("invalid_request", "Supply a preparation operation.")
            payload["operation"] = body.preparation_operation
        if operation in {"confirm_local_change", "dismiss_local_change"} and (
            not body.arguments or body.message or body.application_id or body.preparation_operation
        ):
            raise ChatError("invalid_request", "Supply only the exact local change proposal.")
        if operation in {"confirm_preference", "dismiss_preference"} and not body.arguments:
            raise ChatError("invalid_request", "Supply the exact preference proposal.")
        return response(
            workspace.mutate(
                str(body.action_id),
                str(identifier),
                operation,
                payload,
                lambda: chat_workspace(str(identifier)).chat_action(
                    str(identifier), operation, payload
                ),
            )
        )

    @app.post("/api/chats/{identifier}/stop")
    def stop(identifier: UUID) -> JSONResponse:
        # Stopping is a repeatable control and must remain reachable during a turn.
        stopped = settings.for_chat(str(identifier)).stop_turn(str(identifier))
        if stopped["status"] != "stopping":
            workspace.actions.interrupt_abandoned(
                str(identifier), operations=("message", "continue")
            )
        return JSONResponse(jsonable_encoder({"ok": True, "data": {"session_id": str(identifier)}}))

    @app.post("/api/chats/{identifier}/cancel-work")
    def cancel_work(identifier: UUID) -> JSONResponse:
        stopped = settings.for_chat(str(identifier)).stop(str(identifier))
        if stopped["status"] != "stopping":
            workspace.actions.interrupt_abandoned(str(identifier))
        return JSONResponse(jsonable_encoder({"ok": True, "data": {"session_id": str(identifier)}}))

    @app.put("/api/chats/{identifier}/consent", response_model=None)
    def consent(identifier: UUID, body: Consent) -> JSONResponse:
        scope = str(identifier)
        if not body.granted:
            settings.for_chat(scope).consent(scope, granted=False)
            return JSONResponse(jsonable_encoder({"ok": True, "data": {"granted": False}}))
        expected_route = body.expected_route
        expected_revision = body.expected_consent_revision
        expected_context = body.expected_context
        if (
            body.action_id is None
            or expected_route is None
            or expected_revision is None
            or expected_context is None
        ):
            raise ChatError(
                "consent_context_required", "Reload the chat before granting cloud consent."
            )
        return response(
            workspace.mutate(
                str(body.action_id),
                scope,
                "consent",
                body.model_dump(mode="json", exclude={"action_id"}),
                lambda: settings.for_chat(scope).grant_consent(
                    scope,
                    expected_route=expected_route,
                    expected_revision=expected_revision,
                    expected_context=expected_context,
                ),
            )
        )

    @app.get("/api/documents")
    def documents() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": workspace.document_list()}))

    @app.post("/api/documents")
    async def upload(request: Request) -> JSONResponse:
        try:
            action_id = str(UUID(request.headers.get("x-action-id", "")))
        except ValueError:
            raise ChatError("invalid_action", "Supply a stable upload action ID.") from None
        kind = request.headers.get("x-document-kind", "other")
        if not supported_document_kind(kind):
            raise ChatError("invalid_document", "Select a supported document kind.")
        content = bytearray()
        async for chunk in request.stream():
            content.extend(chunk)
            if len(content) > MAX_BYTES:
                return JSONResponse(
                    {
                        "ok": False,
                        "error": {
                            "code": "document_too_large",
                            "message": "Document exceeds 20 MiB.",
                        },
                    },
                    status_code=413,
                )
        result = await run_in_threadpool(
            partial(
                workspace.register_upload,
                action_id,
                bytes(content),
                unquote(request.headers.get("x-document-name", "")),
                kind,
            )
        )
        return response(result)

    @app.get("/api/documents/{identifier}/download")
    def download(identifier: UUID) -> FileResponse:
        path, filename = workspace.download(str(identifier))
        return FileResponse(
            path,
            media_type="application/octet-stream",
            filename=filename,
            content_disposition_type="attachment",
        )

    app.add_middleware(GmailCallbackRedaction)
    return app
