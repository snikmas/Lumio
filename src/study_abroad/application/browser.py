"""Browser projections and replay-safe adapters over the existing application services."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from typing import TYPE_CHECKING

from pydantic import TypeAdapter

from study_abroad.application.session_views import SerializedMessage
from study_abroad.application.support_views import (
    ApplicationDetail,
    ApplicationPlan,
    AttachmentReceipt,
    BrowserChatAction,
    BrowserChatMessage,
    BrowserChatView,
    BrowserMessageData,
    DocumentKind,
    DocumentRow,
    DocumentView,
    PreferenceReceiptData,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.documents import LocalDocumentStore
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.sessions import ChatSessions
    from study_abroad.application.workflow import DocumentIntegrity, WorkflowService

from contextlib import contextmanager
from pathlib import Path
from uuid import UUID

from study_abroad.agent.chat import ChatError, preference_review_text
from study_abroad.application import document_registration
from study_abroad.application import hit_portal_route as hit
from study_abroad.application.chat_display import chinese_readback
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageBusy,
    ApplicationStorageError,
    RecordNotFound,
    WorkflowConflict,
)
from study_abroad.application.home_journey import application_journey
from study_abroad.application.local_changes import LocalReview, review_card, review_local_change
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.profile import BrowserProfile, read_profile
from study_abroad.application.workflow import deadline_source_needs_review
from study_abroad.domain.portal_pilot import PortalPreparation
from study_abroad.domain.workflow import Document, PreparationRecord, Submission
from study_abroad.infrastructure.browser_actions import BrowserActions
from study_abroad.infrastructure.documents import ALLOWED_SUFFIXES, MAX_BYTES, Upload


def safe_failure(error: Exception) -> JsonObject:
    if isinstance(error, ApplicationStorageBusy):
        return {
            "ok": False,
            "error": {
                "code": "storage_busy",
                "message": "Another change is being saved. Wait a moment and try again.",
            },
        }
    code = getattr(error, "code", None) or {
        ApplicationNotFound: "application_not_found",
        RecordNotFound: "document_not_found",
        WorkflowConflict: "application_conflict",
        ApplicationStorageError: "outcome_unknown",
    }.get(type(error), "invalid_request")
    # Never return SQL diagnostics, filesystem paths or validation input values.
    return {
        "ok": False,
        "error": {
            "code": code,
            "message": (
                str(error)
                if isinstance(error, (ChatError, PreparationWorkflowError))
                else (
                    "The operation could not complete. "
                    "Reload the saved state and check the request."
                )
            ),
        },
    }


def _preference_reply_kind(entry: SerializedMessage, text: str) -> str | None:
    if entry["type"] != "tool":
        return None
    message = entry["data"]
    if message.get("name") not in {"update_preferences", "forget_preferences"}:
        return None
    content = message.get("content", "")
    if not isinstance(content, str):
        return None
    try:
        result = TypeAdapter(JsonObject).validate_json(content)
        if result["ok"] is not True:
            return None
        data = TypeAdapter(PreferenceReceiptData).validate_python(result["data"])
        proposal = data.get("proposal")
        patch = proposal.get("patch") if proposal else None
        if (
            proposal
            and data["saved"] is False
            and proposal["operation"] == message["name"]
            and isinstance(patch, dict)
            and patch
            and text == preference_review_text(patch)
        ):
            return "proposal"
        if text == data.get("message"):
            if data.get("cancelled") is True:
                return "cancelled"
            if data.get("saved") is True and data.get("operation") == message["name"]:
                return "forgotten" if message["name"] == "forget_preferences" else "saved"
    except (AttributeError, KeyError, TypeError, ValueError):
        pass  # Keep malformed or historical receipts available for readback.
    return None


class BrowserWorkspace:
    def __init__(self, runtime: ChatSessions) -> None:
        self.chat = runtime
        self.applications = runtime.applications
        self.workspace = runtime.applications.path.parent
        self.actions = BrowserActions(self.workspace)
        self.profile = BrowserProfile(self)
        try:
            needs_recovery = (
                self.workspace / ".registration-recovery"
            ).exists() and self.applications.path.exists()
        except OSError as error:
            raise ApplicationStorageError("Cannot check pending document uploads.") from error
        if needs_recovery:
            with self.workflow() as service:
                document_registration.recover_registrations(service)

    @contextmanager
    def workflow(self, *, initialize: bool = False) -> Iterator[WorkflowService]:
        with self.applications._open(initialize=initialize) as repository:
            yield self.applications._workflow(repository)

    def mutate(
        self,
        action_id: str,
        scope: str,
        operation: str,
        payload: JsonObject,
        execute: Callable[[], object],
        *,
        recover_pending: bool = False,
    ) -> JsonObject:
        def safe_execute() -> JsonObject:
            try:
                return json_object({"ok": True, "data": execute()})
            except (
                ChatError,
                PreparationWorkflowError,
                ApplicationNotFound,
                ApplicationStorageError,
                RecordNotFound,
                WorkflowConflict,
                ValueError,
            ) as error:
                return safe_failure(error)

        if recover_pending:
            return self.actions.perform(
                action_id, scope, operation, payload, safe_execute, recover_pending=True
            )
        return self.actions.perform(action_id, scope, operation, payload, safe_execute)

    def application_list(self) -> list[JsonObject]:
        return [app.model_dump(mode="json") for app in self.applications.list()]

    def home_journey(self) -> list[JsonObject]:
        if not self.applications.path.exists():
            return []
        with self.workflow() as service, service.records.transaction(write=False) as tx:
            integrity: DocumentIntegrity = {}
            states = tx.preparations()
            attempts: dict[UUID, list[Submission]] = {}
            for attempt in tx.list("submission", Submission):
                attempts.setdefault(attempt.application_id, []).append(attempt)
            return [
                application_journey(
                    service,
                    tx,
                    app,
                    states.get(app.application_id)
                    or PreparationRecord(application_id=app.application_id),
                    integrity=integrity,
                    submissions=attempts.get(app.application_id, []),
                )
                for app in tx.applications()
            ]

    def application_plan(self) -> list[ApplicationPlan]:
        if not self.applications.path.exists():
            return []
        with self.workflow() as service, service.records.transaction(write=False) as tx:
            result: list[ApplicationPlan] = []
            now = service.clock()
            for app in tx.applications():
                state = tx.preparation(app.application_id)
                status = service.application_status(tx, app)
                if status.journey is None:
                    raise ApplicationStorageError("Application journey is unavailable.")
                sources = hit.deadline_sources(app)
                lead = None
                if (
                    state.deadline is None
                    and not state.archived
                    and not status.journey.closed
                    and status.journey.stage not in {"waiting", "result"}
                    and state.lifecycle.award_phase != "inactive"
                ):
                    lead = hit.provisional_date(app)
                source = (
                    sources[0]
                    if lead
                    else next(
                        (e for e in sources if e.evidence_id == state.deadline_evidence_id), None
                    )
                )
                award_name = next(
                    (
                        award.name
                        for award in app.draft.scholarships
                        if award.scholarship_id == app.draft.scholarship_target_id
                    ),
                    None,
                )
                result.append(
                    {
                        "application_id": str(app.application_id),
                        "version": app.version,
                        "target": app.draft.target.model_dump(mode="json"),
                        "application_kind": app.draft.application_kind,
                        "scholarship_name": award_name,
                        "journey": status.journey.model_dump(mode="json"),
                        "deadline": state.deadline.isoformat() if state.deadline else None,
                        "provisional_date": lead,
                        "deadline_timezone": state.deadline_timezone,
                        "deadline_passed": state.deadline is not None and state.deadline <= now,
                        "deadline_needs_review": state.deadline_needs_review,
                        "deadline_source_needs_review": lead is not None
                        or (
                            state.deadline is not None
                            and (
                                state.deadline_recorded_only
                                or deadline_source_needs_review(state, source, now)
                            )
                        ),
                        "deadline_source": str(source.url)
                        if source
                        else (str(state.deadline_link) if state.deadline_link else None),
                        "next_action": status.next_action.model_dump(mode="json"),
                        "blocker_count": len(status.blockers),
                    }
                )
        if any(row["provisional_date"] for row in result):
            result.sort(key=lambda row: row["provisional_date"] or row["deadline"] or "z")
        return result

    def attach_document(
        self,
        identifier: UUID,
        document_id: UUID,
        application_version: int,
        document_version: int,
    ) -> AttachmentReceipt:
        with self.workflow() as service:
            app = service.attach_document(
                identifier,
                document_id,
                expected_version=application_version,
                expected_document_version=document_version,
            )
        return {
            "application_id": str(app.application_id),
            "document_id": str(document_id),
            "application_version": app.version,
        }

    @staticmethod
    def document_view(document: Document) -> DocumentView:
        return document_registration.document_view(document)

    def document_list(self, *, include_exports: bool = False) -> list[DocumentRow]:
        if not self.applications.path.exists():
            return []
        with self.workflow() as service, service.records.transaction(write=False) as tx:
            docs = tx.list("document", Document)
            return self.document_rows(tx, [d for d in docs if include_exports or d.format is None])

    def document_rows(
        self,
        tx: WorkflowTransaction,
        documents: Sequence[Document],
    ) -> list[DocumentRow]:
        associations: dict[UUID, list[str]] = {}
        profile_documents = {link.document_id for link in read_profile(tx).documents}
        for app in tx.applications():
            for identifier in tx.preparation(app.application_id).document_ids:
                associations.setdefault(identifier, []).append(str(app.application_id))
        return [
            TypeAdapter(DocumentRow).validate_python(
                {
                    **self.document_view(document),
                    "application_ids": sorted(associations.get(document.document_id, [])),
                    "profile_associated": document.document_id in profile_documents,
                }
            )
            for document in documents
        ]

    def application_detail(self, identifier: str) -> ApplicationDetail:
        # Status owns the authoritative calculation. Verify its revision matches
        # the detail/document snapshot rather than pairing different versions.
        for _ in range(3):
            with self.workflow() as service:
                status = service.get_application_status(identifier)
                with service.records.transaction(write=False) as tx:
                    app = tx.application(UUID(identifier))
                    state = tx.preparation(app.application_id)
                    from study_abroad.application.manual_source_review import (
                        application_reviews,
                    )

                    manual_reviews = application_reviews(tx, app.application_id)
                    journey = application_journey(service, tx, app, state)
                    # Even after a target change, retained handoffs may need reconciliation.
                    portal = tx.maybe("portal_preparation", app.application_id, PortalPreparation)
                    named_route = hit.matches_route(app)
                    admission_language = None
                    linked = None
                    if (
                        portal
                        and named_route
                        and portal.route_id == hit.ROUTE_ID
                        and portal.actor == service.actor
                        and not state.archived
                    ):
                        if app.draft.application_kind == "admission":
                            admission_language = portal.instruction_language
                            awards = [
                                item
                                for item in tx.list("portal_preparation", PortalPreparation)
                                if item.linked_admission_id == app.application_id
                                and item.actor == portal.actor
                                and item.route_id == portal.route_id
                                and item.instruction_language == portal.instruction_language
                                and not tx.preparation(item.application_id).archived
                                and hit.matches_route(tx.application(item.application_id))
                            ]
                            if len(awards) == 1:
                                linked = awards[0].application_id
                        else:
                            linked = portal.linked_admission_id
                    docs = [
                        self.document_view(tx.get("document", d, Document))
                        for d in state.document_ids
                    ]
                if app.version == status.version:
                    return {
                        "application": app.model_dump(mode="json"),
                        "status": status.model_dump(mode="json"),
                        "journey": journey,
                        "documents": docs,
                        "manual_reviews": manual_reviews,
                        "show_hit_portal": named_route or portal is not None,
                        "hit_admission_language": admission_language,
                        "linked_application_id": str(linked) if linked else None,
                        "profile_snapshot": (
                            state.profile_snapshot.model_dump(mode="json")
                            if state.profile_snapshot
                            else None
                        ),
                    }
        raise ChatError("application_conflict", "Application changed while loading; reload it.")

    def chat_view(self, identifier: str) -> BrowserChatView:
        from study_abroad.agent.preference_tools import PREFERENCE_OPERATIONS

        view = self.chat.view(identifier)
        messages: list[BrowserChatMessage] = []
        reviewed: dict[str | None, str] = {}
        active_proposal: BrowserChatMessage | None = None
        for index, entry in enumerate(view["messages"]):
            data = TypeAdapter(BrowserMessageData).validate_python(entry["data"])
            content = data.get("content")
            if entry["type"] in {"human", "ai"} and isinstance(content, str):
                meta = data.get("additional_kwargs", {})
                preference_reply = None
                if entry["type"] == "human":
                    active_proposal = None
                elif receipt := meta.get("preference_review"):
                    proposal_id, status = receipt["proposal_message_id"], receipt["status"]
                    reviewed[proposal_id] = status
                    if active_proposal and active_proposal["id"] == proposal_id:
                        if status == "dismissed":
                            preference_reply = "cancelled"
                        elif status == "confirmed":
                            preference_reply = (
                                "forgotten"
                                if active_proposal["name"] == "forget_preferences"
                                else "saved"
                            )
                    active_proposal = None
                if content:
                    item: BrowserChatMessage = {
                        "role": entry["type"],
                        "text": content,
                        "id": data.get("id"),
                    }
                    if entry["type"] == "human" and (review := meta.get("file_review")):
                        item["file_review"] = review
                    if entry["type"] == "human" and meta.get("review_receipt"):
                        item["review_history"] = "receipt"
                    if entry["type"] == "human" and meta.get("review_content_only"):
                        item["review_history"] = "content"
                    if isinstance(meta.get("created_at"), str):
                        item["created_at"] = meta["created_at"]
                    if entry["type"] == "ai" and not data.get("tool_calls"):
                        if (
                            meta.get("file_review_once")
                            and messages
                            and messages[-1].get("file_review")
                            and messages[-1]["id"]
                            and meta.get("file_review_question_id") == messages[-1]["id"]
                        ):
                            messages[-1]["file_review_reply_retained"] = True
                        display = meta.get("local_change_readback") or chinese_readback(
                            item["text"],
                            view["messages"][index - 1] if index else {"type": "", "data": {}},
                            fixture=view.get("route") == "fixture",
                        )
                        if display and display != item["text"]:
                            item["display_text"] = display
                        if citations := meta.get("citations"):
                            item["citations"] = citations
                        if filters := meta.get("explore_filters"):
                            item["explore_filters"] = filters
                        if view["route"] == "fixture" and (form := meta.get("application_form")):
                            if form["application_id"] == view.get("selected_application_id"):
                                item["application_form"] = form
                        if meta.get("portal_review_result") and (
                            reference := meta.get("portal_review")
                        ):
                            if reference["application_id"] == view.get("selected_application_id"):
                                item["portal_review"] = reference
                        if job_id := meta.get("research_job_id"):
                            item["research_job_id"] = job_id
                        if preference_reply is None and index:
                            # Recognize adjacent generated replies in older checkpoints too.
                            preference_reply = _preference_reply_kind(
                                view["messages"][index - 1], item["text"]
                            )
                        if preference_reply:
                            item["preference_reply"] = preference_reply
                    messages.append(item)
            elif entry["type"] == "tool":
                # The human-visible transcript gets the tool result, never the
                # graph's raw checkpoint/configuration or model call metadata.
                messages.append(
                    {
                        "role": "tool",
                        "text": str(data.get("content", "")),
                        "name": data.get("name"),
                        "id": data.get("id"),
                    }
                )
                if data.get("name") in PREFERENCE_OPERATIONS:
                    active_proposal = messages[-1]
        if (
            (pending := view.get("local_change"))
            and messages
            and messages[-1]["role"] == "ai"
            and (message_id := messages[-1]["id"])
        ):
            messages[-1]["local_change"] = review_card(identifier, message_id, pending)
        active_proposal_id = active_proposal["id"] if active_proposal else None
        for item in messages:
            if item.get("name") in PREFERENCE_OPERATIONS:
                item["preference_review_status"] = reviewed.get(
                    item["id"], "pending" if item["id"] == active_proposal_id else "expired"
                )
        result: BrowserChatView = {
            "session_id": view["session_id"],
            "title": view["title"],
            "route": view["route"],
            "status": view["status"],
            "error_code": view["error_code"],
            "pending": view["pending"],
            "selected_application_id": view["selected_application_id"],
            "context_revision": view["context_revision"],
            "cloud_consent": view["cloud_consent"],
            "consent_revision": view["consent_revision"],
            "reservation": view["reservation"],
            "active_workflow_id": view.get("active_workflow_id"),
            "workflow_binding_revision": view.get("workflow_binding_revision"),
            "workflow_summary": view.get("workflow_summary"),
            "workflow_selection_required": view["workflow_selection_required"],
            "messages": messages,
            "actions": self.actions.list(identifier),
            "workflows": [],
            "preparation": None,
        }
        if "turn_progress" in view:
            result["turn_progress"] = view["turn_progress"]
        # Summaries and previews are domain projections, not checkpoint storage.
        tasks = self.chat.preparation_tasks
        if tasks is None:
            raise ChatError("preparation_unavailable", "Preparation controls are unavailable.")
        result["workflows"] = tasks.perform(identifier, "list").get("data", {}).get("workflows", [])
        result["preparation"] = (
            tasks.perform(identifier, "show") if view.get("active_workflow_id") else None
        )
        return result

    def chat_action(self, identifier: str, operation: str, payload: JsonObject) -> JsonObject:
        request = TypeAdapter(BrowserChatAction).validate_python(payload)
        expected = request["expected_context"]
        args = request.get("arguments", {})
        if operation == "message":
            self.chat.send(
                identifier,
                TypeAdapter(str).validate_python(request["message"]),
                expected_context=expected,
                catalogue_reference=request.get("catalogue_reference"),
                reply_language=request.get("reply_language"),
                file_review=request.get("file_review"),
            )
        elif operation == "continue":
            self.chat.continue_pending(identifier, expected_context=expected)
        elif operation == "select":
            self.chat.select(
                identifier,
                TypeAdapter(str).validate_python(request["application_id"]),
                expected_context=expected,
            )
        elif operation == "preparation":
            result = self.chat.preparation_control(
                identifier,
                TypeAdapter(str).validate_python(request["operation"]),
                args,
                action_id=request["action_id"],
                expected_context=expected,
            )
            # Clarifications/errors carry preserved domain data and must be shown.
            return json_object({"result": result})
        elif operation == "attach":
            saved_result = self.chat.saved_preparation_control(
                identifier,
                "attach_application_document",
                args,
                action_id=request["action_id"],
                expected_context=expected,
            )
            return {"result": saved_result}
        elif operation in {"confirm_local_change", "dismiss_local_change"}:
            return review_local_change(
                self,
                identifier,
                LocalReview.model_validate(args),
                confirmed=operation == "confirm_local_change",
                expected_context=expected,
            )
        elif operation in {"confirm_preference", "dismiss_preference"}:
            return self.chat.review_preference(
                identifier,
                token=TypeAdapter(str).validate_python(args["token"]),
                proposal_message_id=TypeAdapter(str).validate_python(args["proposal_message_id"]),
                confirmed=operation == "confirm_preference",
                expected_context=expected,
                action_id=request["action_id"],
            )
        return {"session_id": identifier}

    def register_upload(
        self,
        action_id: str,
        content: bytes,
        filename: str,
        kind: DocumentKind,
    ) -> JsonObject:
        suffix = Path(filename).suffix.lower()
        if (
            not filename
            or filename != Path(filename).name
            or "\\" in filename
            or len(filename) > 200
            or any(ord(c) < 32 for c in filename)
            or suffix not in ALLOWED_SUFFIXES
            or not 0 < len(content) <= MAX_BYTES
        ):
            raise ChatError(
                "invalid_document", "Select a nonempty PDF, DOCX, JPEG or PNG up to 20 MiB."
            )
        with self.workflow(initialize=True) as service:
            return document_registration.register_upload(
                service, Upload(UUID(action_id), filename, content), kind
            )

    def download(self, identifier: str) -> tuple[Path, str]:
        document, store = self.local_document(UUID(identifier))
        store.verify(document)
        return store.path_for(document), document.filename

    def local_document(self, identifier: UUID) -> tuple[Document, LocalDocumentStore]:
        if not self.applications.path.exists():
            raise RecordNotFound("The document was not found.")
        with self.workflow() as service:
            with service.records.transaction(write=False) as tx:
                document = tx.get("document", identifier, Document)
            return document, service.documents
