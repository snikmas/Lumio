"""Inbox operations behind the GmailPilot interface."""

from __future__ import annotations

import base64
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter, ValidationError

from study_abroad.application.gmail_connection import confirm_connection
from study_abroad.application.gmail_records import (
    ConnectionScope,
    MailAttachment,
    MailConnection,
    MailMessage,
    MailThread,
    ProviderInboxMessage,
    ProviderPart,
    ProviderThread,
)
from study_abroad.application.gmail_storage import (
    PROVIDER_ID,
    digest,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.gmail_access import GmailAccessBusy
from study_abroad.infrastructure.gmail_provider import GmailError

if TYPE_CHECKING:
    from study_abroad.application import gmail as _module


def notifications(self: _module.GmailPilot) -> list[MailMessage]:
    if not self.workspace.applications.path.exists():
        return []
    with self.transaction(write=False) as (tx, _):
        return [
            self._message_view(tx, r)
            for _, r in tx.records("message:", MailMessage)
            if not r["read"] and not tx.tx.preparation(UUID(r["application_id"])).archived
        ]


def mark_read(self: _module.GmailPilot, identifier: str) -> list[MailMessage]:
    with self.transaction() as (tx, _):
        row = tx.record("message:" + identifier, MailMessage)
        if not row:
            raise GmailError("gmail_message_not_found")
        tx.put("message:" + identifier, {**row, "read": True})
    return self.notifications()


def poll(self: _module.GmailPilot, scope: ConnectionScope | None) -> None:
    if not self.poll_lock.acquire(blocking=False):
        return
    try:
        if not self.workspace.applications.path.exists():
            return
        with self.transaction(write=False) as (tx, _):
            meta = tx.record("connection", MailConnection, {})
            if scope is not None:
                confirm_connection(meta, scope)
            if meta.get("state") != "connected":
                return
            rows = [
                (k, r)
                for k, r in tx.records("thread:", MailThread)
                if r["active"]
                and r["generation"] == meta["generation"]
                and not tx.tx.preparation(UUID(r["application_id"])).archived
            ]
        for key, row in sorted(rows, key=lambda pair: (pair[1].get("poll_order", 0), pair[0]))[:4]:
            self._poll_thread(key, row, meta)
    finally:
        self.poll_lock.release()


def _poll_thread(self: _module.GmailPilot, key: str, row: MailThread, meta: MailConnection) -> None:
    try:
        token = self.token(meta, app_id=row["application_id"], thread=(key, row))
        with self.transaction() as (tx, _):
            self._current(tx, meta)
            self._application(tx, row["application_id"])
            current = self._current_thread(tx, key, row, meta)
            current["last_attempt"] = self.clock()
            sequence = tx.record("poll_sequence", int, 0) + 1
            tx.put("poll_sequence", sequence)
            current["poll_order"] = sequence
            tx.put(key, current)
        if self.provider is None:
            raise GmailError("gmail_reconnect_required")
        payload = self.provider.thread(
            token,
            row["thread_id"],
            dispatch=self._permission(meta, app_id=row["application_id"], thread=(key, row)),
        )
        result = _thread_response(payload)
        if result.get("id") != row["thread_id"]:
            raise GmailError("gmail_wrong_thread")
        with self.transaction() as (tx, _):
            self._current(tx, meta)
            self._application(tx, row["application_id"])
            current = self._current_thread(tx, key, row, meta)
            count = 0
            for message in result["messages"]:
                if message.get("threadId") != row["thread_id"] or not PROVIDER_ID.fullmatch(
                    message.get("id", "")
                ):
                    raise GmailError("gmail_wrong_thread")
                identifier = digest([meta["account"], row["thread_id"], message["id"]])
                if tx.record("message:" + identifier, MailMessage) or {
                    "SENT",
                    "DRAFT",
                }.intersection(message["labelIds"]):
                    continue
                if count == 20:
                    break
                count += 1
                evidence = self._evidence(identifier, row, message)
                tx.put("message:" + identifier, {**evidence, "account": meta["account"]})
            else:
                current["last_successful_check"] = self.clock()
                current["cursor"] = result["historyId"]
                current["error"] = None
            tx.put(key, current)
    except (GmailError, GmailAccessBusy) as error:
        if error.code == "gmail_reconnect_required":
            self._stop(meta)
        with self.transaction() as (tx, _):
            stored = tx.record(key, MailThread)
            if stored and tx.record("connection", MailConnection) == meta:
                tx.put(key, {**stored, "error": error.code, "last_failure": self.clock()})


def _thread_response(payload: JsonObject) -> ProviderThread:
    try:
        response = TypeAdapter(ProviderThread).validate_python(payload)
    except ValidationError:
        raise GmailError("gmail_invalid_response") from None
    if not response["historyId"] or not PROVIDER_ID.fullmatch(response["id"]):
        raise GmailError("gmail_invalid_response")
    return response


def _evidence(
    self: _module.GmailPilot, identifier: str, row: MailThread, message: ProviderInboxMessage
) -> MailMessage:
    payload = message.get("payload", {})
    headers = payload.get("headers", [])

    def field(name: str) -> str:
        values = [h.get("value", "") for h in headers if h.get("name", "").lower() == name]
        return values[0][:500] if len(values) == 1 else "Unverified or ambiguous header"

    plain: list[str] = []
    attachments: list[MailAttachment] = []

    def visit(part: ProviderPart, depth: int = 0) -> None:
        if depth > 10:
            return
        if part.get("filename"):
            attachments.append(
                {
                    "filename": part["filename"][:200],
                    "size": part.get("body", {}).get("size", 0),
                }
            )
        elif part.get("mimeType") == "text/plain":
            encoded = part.get("body", {}).get("data", "")
            if len(encoded) <= 24000:
                try:
                    plain.append(
                        base64.urlsafe_b64decode(encoded + "===").decode("utf-8", "replace")
                    )
                except ValueError:
                    pass
        for child in part.get("parts", [])[:50]:
            visit(child, depth + 1)

    visit(payload)
    return {
        "id": identifier,
        "application_id": row["application_id"],
        "thread_id": row["thread_id"],
        "provider_message_id": message["id"],
        "from": field("from"),
        "subject": field("subject"),
        "text": "\n".join(plain)[:16000],
        "attachments": attachments[:20],
        "read": False,
        "received_check": self.clock(),
        "provenance": "untrusted_mail_evidence",
        "next_action": (
            "Review this message and verify any requested action with the institution. "
            "Mail does not establish application status or authorize actions."
        ),
    }
