"""Drafts operations behind the GmailPilot interface."""

from __future__ import annotations

import time
from collections.abc import Callable
from email import policy
from email.message import EmailMessage
from email.utils import formatdate
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from study_abroad.application.gmail_records import (
    AttachmentSelection,
    DraftReview,
    InquiryBody,
    MailAttempt,
    MailConnection,
    MailDraft,
    MailPackage,
    MailPackageBinding,
)
from study_abroad.application.gmail_storage import (
    MailTx,
    address,
    digest,
    header,
)
from study_abroad.domain.models import Application
from study_abroad.domain.workflow import Document, PreparationRecord
from study_abroad.infrastructure.gmail_provider import GmailError

if TYPE_CHECKING:
    from study_abroad.application.workflow import WorkflowService


if TYPE_CHECKING:
    from study_abroad.application import gmail as _module


def _application(
    tx: MailTx, identifier: str, version: int | None = None
) -> tuple[Application, PreparationRecord]:
    app = tx.tx.application(UUID(identifier))
    state = tx.tx.preparation(app.application_id)
    if state.archived or (version is not None and app.version != version):
        raise GmailError("gmail_stale_application")
    if not app.draft.target.has_core_identity:
        raise GmailError("gmail_application_identity_required")
    return app, state


def _package(
    cls: type[_module.GmailPilot],
    tx: MailTx,
    service: WorkflowService,
    app_id: str,
    body: InquiryBody,
    meta: MailPackageBinding | None,
) -> tuple[MailPackage, list[bytes]]:
    app, state = cls._application(tx, app_id, body["application_version"])
    files: list[AttachmentSelection] = []
    content: list[bytes] = []
    if len(body["attachments"]) > 5:
        raise GmailError("gmail_attachment_limit")
    seen = set()
    for selected in body["attachments"]:
        identifier = UUID(selected["document_id"])
        doc = tx.tx.get("document", identifier, Document)
        if (
            identifier not in state.document_ids
            or identifier in seen
            or selected["version"] != doc.version
        ):
            raise GmailError("gmail_stale_or_foreign_attachment")
        seen.add(identifier)
        data = service.documents.read(doc)
        header(doc.filename)
        files.append(
            {
                "document_id": str(identifier),
                "version": doc.version,
                "filename": doc.filename,
                "sha256": doc.sha256,
                "size": doc.size,
            }
        )
        content.append(data)
    if sum(f.get("size", 0) for f in files) > 5 * 1024 * 1024:
        raise GmailError("gmail_attachment_limit")
    package: MailPackage = {
        "application_id": app_id,
        "application_version": app.version,
        "target": app.draft.target.model_dump(mode="json"),
        "account": meta["account"] if meta is not None else None,
        "generation": meta["generation"] if meta is not None else None,
        "question": body["question"],
        "application_label": cls._label(tx, app_id),
        "recipient": address(body["recipient"]),
        "subject": header(body["subject"]),
        "body": body["body"],
        "attachments": files,
    }
    return package, content


def save_draft(
    self: _module.GmailPilot, app_id: str, body: InquiryBody, draft_id: str | None = None
) -> MailDraft:
    with self.transaction() as (tx, service):
        return self.save_local_draft(
            tx, service, app_id, body, draft_id or str(uuid4()), clock=self.clock
        )


def save_local_draft(
    cls: type[_module.GmailPilot],
    tx: MailTx,
    service: WorkflowService,
    app_id: str,
    body: InquiryBody,
    identifier: str,
    *,
    clock: Callable[[], float] = time.time,
    permission_check: Callable[[], None] | None = None,
) -> MailDraft:
    # Drafting is local writing, not mailbox authority. Only a direct review
    # can bind a verified account/generation before a separate approval.
    package, _ = cls._package(tx, service, app_id, body, None)
    old = tx.record("draft:" + identifier, MailDraft)
    if permission_check:
        permission_check()
    if old and body.get("expected_revision") is None and old["digest"] == digest(package):
        return old
    if old and (old["application_id"] != app_id or tx.record("attempt:" + identifier, MailAttempt)):
        raise GmailError("gmail_draft_already_attempted")
    if old and body.get("expected_revision") != old["revision"]:
        raise GmailError("gmail_stale_draft")
    row: MailDraft = {
        **package,
        "draft_id": identifier,
        "revision": old["revision"] + 1 if old else 1,
        "digest": digest(package),
        "approved_until": None,
        "created": clock(),
        "message_id": f"<{uuid4()}@lumio.invalid>",
    }
    tx.put("draft:" + identifier, row)
    return row


def review_draft(
    self: _module.GmailPilot, app_id: str, identifier: str, expected: DraftReview
) -> MailDraft:
    with self.transaction() as (tx, service):
        row = tx.record("draft:" + identifier, MailDraft)
        if (
            not row
            or row["application_id"] != app_id
            or row["digest"] != expected["digest"]
            or row["revision"] != expected["revision"]
            or tx.record("attempt:" + identifier, MailAttempt) is not None
        ):
            raise GmailError("gmail_stale_approval")
        meta = tx.record("connection", MailConnection, {})
        self._grant(meta)
        previous, _ = self._package(
            tx,
            service,
            app_id,
            row,
            {
                "account": row["account"],
                "generation": row["generation"],
            },
        )
        if digest(previous) != row["digest"]:
            raise GmailError("gmail_stale_approval")
        package: MailPackage = {
            **previous,
            "account": meta["account"],
            "generation": meta["generation"],
        }
        if digest(package) != row["digest"]:
            row = {
                **row,
                **package,
                "revision": row["revision"] + 1,
                "digest": digest(package),
                "approved_until": None,
            }
            tx.put("draft:" + identifier, row)
        return row


def approve(
    self: _module.GmailPilot, app_id: str, identifier: str, expected: DraftReview
) -> MailDraft:
    with self.transaction() as (tx, service):
        row = tx.record("draft:" + identifier, MailDraft)
        self._review(tx, service, app_id, row, expected)
        if tx.record("attempt:" + identifier, MailAttempt):
            raise GmailError("gmail_draft_already_attempted")
        assert row is not None
        row["approved_until"] = self.clock() + 900
        tx.put("draft:" + identifier, row)
        return row


def revoke_approval(
    self: _module.GmailPilot, app_id: str, identifier: str, expected: DraftReview
) -> MailDraft:
    with self.transaction() as (tx, _):
        row = tx.record("draft:" + identifier, MailDraft)
        if (
            not row
            or row["application_id"] != app_id
            or row["digest"] != expected["digest"]
            or row["revision"] != expected["revision"]
            or tx.record("attempt:" + identifier, MailAttempt) is not None
        ):
            raise GmailError("gmail_stale_approval")
        row["approved_until"] = None
        tx.put("draft:" + identifier, row)
        return row


def _review(
    self: _module.GmailPilot,
    tx: MailTx,
    service: WorkflowService,
    app_id: str,
    row: MailDraft | None,
    expected: DraftReview,
) -> tuple[MailConnection, list[bytes]]:
    if (
        not row
        or row["application_id"] != app_id
        or row["digest"] != expected["digest"]
        or row["revision"] != expected["revision"]
    ):
        raise GmailError("gmail_stale_approval")
    meta = tx.record("connection", MailConnection, {})
    self._grant(meta)
    package, content = self._package(
        tx,
        service,
        app_id,
        row,
        {"account": meta.get("account"), "generation": meta.get("generation")},
    )
    if digest(package) != row["digest"]:
        raise GmailError("gmail_stale_approval")
    return meta, content


def _raw(row: MailDraft, contents: list[bytes]) -> bytes:
    msg = EmailMessage(policy=policy.SMTP)
    for key, value in {
        "From": row["account"],
        "To": row["recipient"],
        "Subject": row["subject"],
        "Message-ID": row["message_id"],
        "Date": formatdate(row["created"], usegmt=True),
    }.items():
        msg[key] = value
    msg.set_content(row["body"], charset="utf-8")
    for item, data in zip(row["attachments"], contents, strict=True):
        msg.add_attachment(
            data, maintype="application", subtype="octet-stream", filename=item["filename"]
        )
    if contents:
        msg.set_boundary("lumio-" + row["draft_id"])
    return msg.as_bytes()
