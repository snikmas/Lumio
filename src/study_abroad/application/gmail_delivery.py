"""Delivery operations behind the GmailPilot interface."""

from __future__ import annotations

import base64
import hashlib
from email import policy
from email.parser import BytesParser
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter

from study_abroad.application.gmail_records import (
    DraftReview,
    MailAttempt,
    MailConnection,
    MailDraft,
    ProviderMessage,
)
from study_abroad.application.gmail_storage import (
    PROVIDER_ID,
    digest,
)
from study_abroad.infrastructure.gmail_access import GmailAccessBusy
from study_abroad.infrastructure.gmail_provider import GmailError

if TYPE_CHECKING:
    from study_abroad.application import gmail as _module


def send(
    self: _module.GmailPilot, app_id: str, identifier: str, expected: DraftReview
) -> MailAttempt:
    with self.transaction() as (tx, service):
        previous = tx.record("attempt:" + identifier, MailAttempt)
        if previous:
            if previous["application_id"] != app_id or previous["digest"] != expected["digest"]:
                raise GmailError("gmail_stale_approval")
            return previous
        row = tx.record("draft:" + identifier, MailDraft)
        meta, contents = self._review(tx, service, app_id, row, expected)
        assert row is not None
        if not row["approved_until"] or row["approved_until"] <= self.clock():
            raise GmailError("gmail_approval_required")
        raw = self._raw(row, contents)
        attempt: MailAttempt = {
            "draft_id": identifier,
            "application_id": app_id,
            "digest": row["digest"],
            "state": "outcome_unknown",
            "message_id": row["message_id"],
            "signature": self._signature(raw),
            "account": row["account"],
            "generation": row["generation"],
            "at": self.clock(),
        }
        tx.put("attempt:" + identifier, attempt)  # durable single-use reservation before network
        row["approved_until"] = None
        tx.put("draft:" + identifier, row)
    try:
        token = self.token(meta, app_id=app_id, version=row["application_version"])
        if self.provider is None:
            raise GmailError("gmail_reconnect_required")
        result = TypeAdapter(ProviderMessage).validate_python(
            self.provider.send(
                token,
                raw,
                dispatch=self._permission(
                    meta,
                    app_id=app_id,
                    version=row["application_version"],
                    final=lambda tx, service: self._review(tx, service, app_id, row, expected),
                ),
            )
        )
        if not PROVIDER_ID.fullmatch(result.get("id", "")) or not PROVIDER_ID.fullmatch(
            result.get("threadId", "")
        ):
            raise GmailError()
        attempt = {
            **attempt,
            "state": "sent",
            "provider_message_id": result["id"],
            "thread_id": result["threadId"],
        }
        with self.transaction() as (tx, _):
            tx.put("attempt:" + identifier, attempt)
            if (
                tx.record("connection", MailConnection) == meta
                and not tx.tx.preparation(UUID(app_id)).archived
            ):
                self._authorize_sent(tx, app_id, result["threadId"], meta)
    except (GmailError, GmailAccessBusy) as error:
        if error.code == "gmail_reconnect_required":
            self._stop(meta)
    return attempt


def _signature(raw: bytes) -> str:
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    if any(len(msg.get_all(k, [])) != 1 for k in ["From", "To", "Subject", "Message-ID"]):
        raise GmailError("gmail_evidence_mismatch")
    if any(msg.get(k) is not None for k in ["Bcc", "Cc", "Reply-To", "Resent-To"]):
        raise GmailError("gmail_evidence_mismatch")
    parts: list[tuple[str, str | None, str]] = []
    for part in msg.walk():
        if part.is_multipart():
            continue
        payload = part.get_payload(decode=True)
        if not isinstance(payload, bytes):
            payload = b""
        parts.append(
            (part.get_content_type(), part.get_filename(), hashlib.sha256(payload).hexdigest())
        )
    return digest([[str(msg[k]) for k in ["From", "To", "Subject", "Message-ID"]], parts])


def reconcile(self: _module.GmailPilot, app_id: str, identifier: str) -> MailAttempt:
    with self.transaction(write=False) as (tx, _):
        attempt = tx.record("attempt:" + identifier, MailAttempt)
        if not attempt or attempt["application_id"] != app_id:
            raise GmailError("gmail_attempt_not_found")
        self._application(tx, app_id)
        meta = tx.record("connection", MailConnection, {})
        if attempt["account"] != meta.get("account"):
            raise GmailError("gmail_account_mismatch")
    if attempt["state"] == "sent":
        return attempt
    try:
        token = self.token(meta, app_id=app_id)
        if self.provider is None:
            raise GmailError("gmail_reconnect_required")
        candidates = self.provider.sent_candidates(
            token,
            attempt["message_id"],
            dispatch=self._permission(meta, app_id=app_id),
        )
        if len(candidates) == 1:
            item = TypeAdapter(ProviderMessage).validate_python(candidates[0])
            raw = base64.urlsafe_b64decode(item["raw"] + "===")
            if (
                "SENT" in item.get("labelIds", [])
                and self._signature(raw) == attempt["signature"]
                and PROVIDER_ID.fullmatch(item.get("threadId", ""))
                and PROVIDER_ID.fullmatch(item.get("id", ""))
            ):
                with self.transaction() as (tx, _):
                    self._current(tx, meta)
                    self._application(tx, app_id)
                    attempt = {
                        **attempt,
                        "state": "sent",
                        "provider_message_id": item["id"],
                        "thread_id": item["threadId"],
                        "reconciled": True,
                    }
                    tx.put("attempt:" + identifier, attempt)
                    self._authorize_sent(tx, app_id, item["threadId"], meta)
    except (GmailError, ValueError, KeyError):
        pass  # Absence, malformed evidence and timeout never establish non-delivery.
    return attempt
