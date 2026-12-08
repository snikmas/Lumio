"""Browser projections and replay-safe adapters over the existing application services."""

import hashlib
import json
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID, uuid4

from study_abroad.agent.chat import ChatError, preference_review_text
from study_abroad.application.chat_display import chinese_readback
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    RecordNotFound,
    WorkflowConflict,
)
from study_abroad.application.home_journey import application_journey
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.profile import BrowserProfile, read_profile
from study_abroad.application.workflow import deadline_source_needs_review
from study_abroad.domain.workflow import Document
from study_abroad.infrastructure.browser_actions import BrowserActions
from study_abroad.infrastructure.documents import ALLOWED_SUFFIXES, MAX_BYTES
from study_abroad.infrastructure.private_files import private_directory


def safe_failure(error):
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


def _preference_reply_kind(entry, text: str) -> str | None:
    if entry["type"] != "tool":
        return None
    message = entry["data"]
    if message.get("name") not in {"update_preferences", "forget_preferences"}:
        return None
    try:
        result = json.loads(message.get("content", ""))
        data = result["data"]
        if result["ok"] is not True:
            return None
        proposal = data.get("proposal")
        if (
            proposal
            and data["saved"] is False
            and proposal["operation"] == message["name"]
            and isinstance(proposal["patch"], dict)
            and proposal["patch"]
            and text == preference_review_text(proposal["patch"])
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
    def __init__(self, runtime):
        self.chat = runtime
        self.applications = runtime.applications
        self.workspace = runtime.applications.path.parent
        self.actions = BrowserActions(self.workspace)
        self.profile = BrowserProfile(self)

    @contextmanager
    def workflow(self, *, initialize=False):
        with self.applications._open(initialize=initialize) as repository:
            yield self.applications._workflow(repository)

    def mutate(self, action_id, scope, operation, payload, execute, *, recover_pending=False):
        def safe_execute():
            try:
                return {"ok": True, "data": execute()}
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

    def application_list(self):
        return [app.model_dump(mode="json") for app in self.applications.list()]

    def home_journey(self):
        if not self.applications.path.exists():
            return []
        with self.workflow() as service, service.records.transaction(write=False) as tx:
            integrity = {}
            return [
                application_journey(service, tx, app, integrity=integrity)
                for app in tx.applications()
            ]

    def application_plan(self):
        if not self.applications.path.exists():
            return []
        with self.workflow() as service, service.records.transaction(write=False) as tx:
            result = []
            now = service.clock()
            for app in tx.applications():
                state = tx.preparation(app.application_id)
                status = service.application_status(tx, app)
                source = next(
                    (e for e in app.draft.evidence if e.evidence_id == state.deadline_evidence_id),
                    None,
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
                        "deadline_timezone": state.deadline_timezone,
                        "deadline_passed": state.deadline is not None and state.deadline <= now,
                        "deadline_needs_review": state.deadline_needs_review,
                        "deadline_source_needs_review": state.deadline is not None
                        and deadline_source_needs_review(state, source, now),
                        "deadline_source": str(source.url) if source else None,
                        "next_action": status.next_action.model_dump(mode="json"),
                        "blocker_count": len(status.blockers),
                    }
                )
        return result

    def attach_document(self, identifier, document_id, application_version, document_version):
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
    def document_view(document):
        excluded = {"relative_path", "sha256"}
        if document.format is None:
            excluded.update({"draft_id", "draft_version", "format", "renderer_edition"})
        return {
            **document.model_dump(mode="json", exclude=excluded),
            "display_name": document.display_name or document.filename,
        }

    def document_list(self, *, include_exports=False):
        if not self.applications.path.exists():
            return []
        with self.workflow() as service, service.records.transaction(write=False) as tx:
            docs = tx.list("document", Document)
            return self.document_rows(tx, [d for d in docs if include_exports or d.format is None])

    def document_rows(self, tx, documents):
        associations = {}
        profile_documents = {link.document_id for link in read_profile(tx).documents}
        for app in tx.applications():
            for identifier in tx.preparation(app.application_id).document_ids:
                associations.setdefault(identifier, []).append(str(app.application_id))
        return [
            {
                **self.document_view(document),
                "application_ids": sorted(associations.get(document.document_id, [])),
                "profile_associated": document.document_id in profile_documents,
            }
            for document in documents
        ]

    def application_detail(self, identifier):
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
                        "profile_snapshot": (
                            state.profile_snapshot.model_dump(mode="json")
                            if state.profile_snapshot
                            else None
                        ),
                    }
        raise ChatError("application_conflict", "Application changed while loading; reload it.")

    def chat_view(self, identifier):
        from study_abroad.agent.preference_tools import PREFERENCE_OPERATIONS

        view = self.chat.view(identifier)
        messages = []
        reviewed = {}
        active_proposal = None
        for index, entry in enumerate(view["messages"]):
            data = entry["data"]
            if entry["type"] in {"human", "ai"} and isinstance(data.get("content"), str):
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
                if data["content"]:
                    item = {"role": entry["type"], "text": data["content"], "id": data.get("id")}
                    if isinstance(meta.get("created_at"), str):
                        item["created_at"] = meta["created_at"]
                    if entry["type"] == "ai" and not data.get("tool_calls"):
                        display = chinese_readback(
                            item["text"],
                            view["messages"][index - 1] if index else {},
                            fixture=view.get("route") == "fixture",
                        )
                        if display and display != item["text"]:
                            item["display_text"] = display
                        if citations := meta.get("citations"):
                            item["citations"] = citations
                        if (
                            meta.get("portal_review_result")
                            and (reference := meta.get("portal_review"))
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
        active_proposal_id = active_proposal["id"] if active_proposal else None
        for item in messages:
            if item.get("name") in PREFERENCE_OPERATIONS:
                item["preference_review_status"] = reviewed.get(
                    item["id"], "pending" if item["id"] == active_proposal_id else "expired"
                )
        keys = (
            "session_id",
            "title",
            "route",
            "status",
            "error_code",
            "pending",
            "selected_application_id",
            "context_revision",
            "cloud_consent",
            "consent_revision",
            "reservation",
            "active_workflow_id",
            "workflow_binding_revision",
            "workflow_summary",
            "workflow_selection_required",
        )
        result = {key: view.get(key) for key in keys}
        if "turn_progress" in view:
            result["turn_progress"] = view["turn_progress"]
        result["messages"] = messages
        result["actions"] = self.actions.list(identifier)
        # Summaries and previews are domain projections, not checkpoint storage.
        tasks = self.chat.preparation_tasks
        result["workflows"] = tasks.perform(identifier, "list").get("data", {}).get("workflows", [])
        result["preparation"] = (
            tasks.perform(identifier, "show") if view.get("active_workflow_id") else None
        )
        return result

    def chat_action(self, identifier, operation, payload):
        expected = payload["expected_context"]
        args = payload.get("arguments", {})
        if operation == "message":
            self.chat.send(
                identifier,
                payload["message"],
                expected_context=expected,
                catalogue_reference=payload.get("catalogue_reference"),
                reply_language=payload.get("reply_language"),
            )
        elif operation == "continue":
            self.chat.continue_pending(identifier, expected_context=expected)
        elif operation == "select":
            self.chat.select(identifier, payload["application_id"], expected_context=expected)
        elif operation == "preparation":
            result = self.chat.preparation_control(
                identifier,
                payload["operation"],
                args,
                action_id=payload["action_id"],
                expected_context=expected,
            )
            # Clarifications/errors carry preserved domain data and must be shown.
            return {"result": result}
        elif operation == "attach":
            result = self.chat.saved_preparation_control(
                identifier,
                "attach_application_document",
                args,
                action_id=payload["action_id"],
                expected_context=expected,
            )
            return {"result": result}
        elif operation in {"confirm_preference", "dismiss_preference"}:
            return self.chat.review_preference(
                identifier,
                **args,
                confirmed=operation == "confirm_preference",
                expected_context=expected,
                action_id=payload["action_id"],
            )
        return {"session_id": identifier}

    def register_upload(self, action_id, content, filename, kind):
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
        payload = {
            "filename": filename,
            "kind": kind,
            "digest": hashlib.sha256(content).hexdigest(),
        }

        def save():
            inbox = private_directory(self.workspace / "inbox")
            # Never use a client filename as a path; each registration gets its
            # own directory, and only this temporary upload is removed afterward.
            staging = private_directory(inbox / str(uuid4()))
            path = staging / filename
            try:
                with path.open("xb") as stream:
                    path.chmod(0o600)
                    stream.write(content)
                with self.workflow(initialize=True) as service:
                    document = service.register_document(path, kind=kind, mode="local")
                return self.document_view(document)
            finally:
                path.unlink(missing_ok=True)
                staging.rmdir()

        return self.mutate(action_id, "documents", "upload", payload, save)

    def download(self, identifier):
        document, store = self.local_document(UUID(identifier))
        store.verify(document)
        return store.path_for(document), document.filename

    def local_document(self, identifier):
        if not self.applications.path.exists():
            raise RecordNotFound("The document was not found.")
        with self.workflow() as service:
            with service.records.transaction(write=False) as tx:
                document = tx.get("document", identifier, Document)
            return document, service.documents
