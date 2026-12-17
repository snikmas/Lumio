"""Threads operations behind the GmailPilot interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from study_abroad.application.gmail_connection import confirm_connection
from study_abroad.application.gmail_records import (
    AssociationCorrection,
    ConnectionScope,
    MailAssociation,
    MailAttempt,
    MailConnection,
    MailCorrection,
    MailDraft,
    MailMessage,
    MailThread,
)
from study_abroad.application.gmail_storage import (
    PROVIDER_ID,
    MailTx,
    address,
    digest,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.gmail_access import access_gate
from study_abroad.infrastructure.gmail_provider import GmailError

if TYPE_CHECKING:
    from study_abroad.application import gmail as _module


def _label(tx: MailTx, app_id: str) -> str:
    app = tx.tx.application(UUID(app_id))
    target = app.draft.target
    award = next(
        (
            s.name
            for s in app.draft.scholarships
            if s.scholarship_id == app.draft.scholarship_target_id
        ),
        None,
    )
    return " · ".join(
        str(value)
        for value in (target.institution, target.programme, target.intake, award or "Admission")
        if value
    )


def _association_key(account: str, thread_id: str) -> str:
    return "association:" + digest([account, thread_id])


def _authorize_sent(
    self: _module.GmailPilot,
    tx: MailTx,
    app_id: str,
    thread_id: str,
    meta: MailConnection,
    *,
    reactivate: bool = False,
) -> None:
    association_key = self._association_key(address(meta["account"]), thread_id)
    association = tx.record(association_key, MailAssociation)
    if association and association["application_id"] != app_id:
        return
    if not association:
        association = {
            "account": address(meta["account"]),
            "thread_id": thread_id,
            "application_id": app_id,
            "revision": 1,
        }
        tx.put(association_key, association)
    key = "thread:" + meta["generation"] + ":" + thread_id
    old = tx.record(key, MailThread)
    if old:
        if reactivate:
            tx.put(key, {**old, "active": True, "access_revision": str(uuid4())})
        return
    tx.put(
        key,
        {
            "thread_id": thread_id,
            "application_id": app_id,
            "account": address(meta["account"]),
            "generation": meta["generation"],
            "active": True,
            "access_revision": str(uuid4()),
            "last_attempt": 0,
            "poll_order": 0,
            "last_successful_check": None,
            "cursor": None,
        },
    )


def _current_thread(
    self: _module.GmailPilot, tx: MailTx, key: str, row: MailThread, meta: MailConnection
) -> MailThread:
    current = tx.record(key, MailThread)
    association = tx.record(
        self._association_key(address(meta["account"]), row["thread_id"]), MailAssociation
    )
    if (
        not current
        or not current["active"]
        or current["access_revision"] != row["access_revision"]
        or current["generation"] != meta["generation"]
        or current["application_id"] != row["application_id"]
        or not association
        or association["application_id"] != row["application_id"]
    ):
        raise GmailError("gmail_association_changed")
    return current


def authorize_thread(
    self: _module.GmailPilot,
    app_id: str,
    thread_id: str,
    version: int,
    confirmed: bool,
    scope: ConnectionScope,
) -> JsonObject:
    if not confirmed or not PROVIDER_ID.fullmatch(thread_id):
        raise GmailError("gmail_association_confirmation_required")
    with self.transaction() as (tx, _):
        self._application(tx, app_id, version)
        meta = tx.record("connection", MailConnection, {})
        confirm_connection(meta, scope)
        self._grant(meta)
        association = tx.record(
            self._association_key(address(meta["account"]), thread_id), MailAssociation
        )
        if association and association["application_id"] != app_id:
            raise GmailError("gmail_ambiguous_association")
        rows = [
            r
            for _, r in tx.records("thread:", MailThread)
            if r["generation"] == meta["generation"] and r["active"]
        ]
        if len(rows) >= 32 and not any(r["thread_id"] == thread_id for r in rows):
            raise GmailError("gmail_thread_limit")
        self._authorize_sent(tx, app_id, thread_id, meta, reactivate=True)
    return self.application_view(app_id)


def correct_association(
    self: _module.GmailPilot, app_id: str, body: AssociationCorrection
) -> JsonObject:
    if not body["confirmed"]:
        raise GmailError("gmail_association_confirmation_required")
    with self.transaction(write=False) as (tx, _):
        meta = tx.record("connection", MailConnection, {})
        confirm_connection(meta, body)
        self._grant(meta)
    with access_gate(
        self.workspace.workspace,
        self._thread_gate(address(meta["account"]), body["thread_id"]),
        exclusive=True,
    ):
        with self.transaction() as (tx, _):
            self._current(tx, meta)
            self._application(tx, app_id, body["new_application_version"])
            old_app = tx.tx.application(UUID(body["old_application_id"]))
            key = self._association_key(address(meta["account"]), body["thread_id"])
            association = tx.record(key, MailAssociation)
            if (
                not association
                or association["application_id"] != str(old_app.application_id)
                or old_app.version != body["old_application_version"]
                or association["revision"] != body["association_revision"]
                or association["application_id"] == app_id
            ):
                raise GmailError("gmail_association_changed")
            change: MailCorrection = {
                "old_application_id": association["application_id"],
                "new_application_id": app_id,
                "old_label": self._label(tx, association["application_id"]),
                "new_label": self._label(tx, app_id),
                "account": address(meta["account"]),
                "thread_id": body["thread_id"],
                "at": self.clock(),
            }
            change_id = str(uuid4())
            change.update(
                {
                    "old_application_version": old_app.version,
                    "new_application_version": body["new_application_version"],
                    "association_revision": association["revision"],
                    "previous_threads": [
                        r
                        for _, r in tx.records("thread:", MailThread)
                        if r.get("account") == meta["account"]
                        and r["thread_id"] == body["thread_id"]
                    ],
                }
            )
            current_key = "thread:" + meta["generation"] + ":" + body["thread_id"]
            current_thread = tx.record(current_key, MailThread)
            was_active = bool(current_thread and current_thread["active"])
            tx.put("correction:" + change_id, change)
            for thread_key, row in tx.records("thread:", MailThread):
                if row.get("account") == meta["account"] and row["thread_id"] == body["thread_id"]:
                    tx.put(
                        thread_key,
                        {
                            **row,
                            "active": False,
                            "corrected": True,
                            "access_revision": str(uuid4()),
                        },
                    )
            for message_key, message_row in tx.records("message:", MailMessage):
                if (
                    message_row.get("account") == meta["account"]
                    and message_row["thread_id"] == body["thread_id"]
                ):
                    tx.put(
                        message_key,
                        {
                            **message_row,
                            "application_id": app_id,
                            "association_history": [
                                *message_row.get("association_history", []),
                                change_id,
                            ],
                        },
                    )
            tx.put(
                key,
                {
                    **association,
                    "application_id": app_id,
                    "revision": association["revision"] + 1,
                },
            )
            tx.put(
                current_key,
                {
                    "thread_id": body["thread_id"],
                    "application_id": app_id,
                    "account": address(meta["account"]),
                    "generation": meta["generation"],
                    "active": was_active,
                    "access_revision": str(uuid4()),
                    "last_attempt": 0,
                    "poll_order": 0,
                    "last_successful_check": None,
                    "cursor": None,
                },
            )
    return self.application_view(app_id)


def stop_thread(self: _module.GmailPilot, app_id: str, thread_id: str) -> JsonObject:
    with self.transaction() as (tx, _):
        tx.tx.application(UUID(app_id))
        meta = tx.record("connection", MailConnection, {})
        for key, row in tx.records("thread:", MailThread):
            if (
                row["application_id"] == app_id
                and row["thread_id"] == thread_id
                and row.get("account") == meta.get("account")
            ):
                tx.put(key, {**row, "active": False, "access_revision": str(uuid4())})
    return self.application_view(app_id)


def _thread_view(
    self: _module.GmailPilot, tx: MailTx, row: MailThread, meta: MailConnection
) -> MailThread:
    current = row["generation"] == meta.get("generation") and row.get("account") == meta.get(
        "account"
    )
    replacement = (
        tx.record("thread:" + meta["generation"] + ":" + row["thread_id"], MailThread)
        if not current and meta.get("generation") and row.get("account") == meta.get("account")
        else None
    )
    if row.get("corrected"):
        monitoring = "corrected"
    elif tx.tx.preparation(UUID(row["application_id"])).archived:
        monitoring = "archived"
    elif replacement and replacement["application_id"] == row["application_id"]:
        monitoring = "historical"
    elif current and not row["active"]:
        with access_gate(
            self.workspace.workspace,
            self._thread_gate(row["account"], row["thread_id"]),
            exclusive=True,
            required=False,
        ) as idle:
            monitoring = "stopped" if idle else "stopping"
    elif current and row["active"] and meta["state"] == "connected":
        monitoring = "monitoring"
    else:
        monitoring = "needs_reauthorization"
    return {
        **row,
        "active": monitoring == "monitoring",
        "monitoring": monitoring,
        "application_label": self._label(tx, row["application_id"]),
    }


def _message_view(self: _module.GmailPilot, tx: MailTx, row: MailMessage) -> MailMessage:
    return {**row, "application_label": self._label(tx, row["application_id"])}


def application_view(self: _module.GmailPilot, app_id: str) -> JsonObject:
    with self.transaction(write=False) as (tx, _):
        tx.tx.application(UUID(app_id))
        meta = self._connection_view(tx)
        associations = []
        messages = [row for _, row in tx.records("message:", MailMessage)]
        for _, row in tx.records("association:", MailAssociation):
            if row["account"] == meta.get("account"):
                app = tx.tx.application(UUID(row["application_id"]))
                latest = max(
                    (
                        message
                        for message in messages
                        if message["account"] == row["account"]
                        and message["thread_id"] == row["thread_id"]
                    ),
                    key=lambda message: message["received_check"],
                    default=None,
                )
                associations.append(
                    {
                        **row,
                        "application_label": self._label(tx, row["application_id"]),
                        "application_version": app.version,
                        "last_message_subject": latest["subject"] if latest else None,
                    }
                )
        return json_object(
            {
                "drafts": [
                    r for _, r in tx.records("draft:", MailDraft) if r["application_id"] == app_id
                ],
                "attempts": [
                    r
                    for _, r in tx.records("attempt:", MailAttempt)
                    if r["application_id"] == app_id
                ],
                "threads": [
                    self._thread_view(tx, r, meta)
                    for _, r in tx.records("thread:", MailThread)
                    if r["application_id"] == app_id
                ],
                "messages": [
                    self._message_view(tx, r)
                    for _, r in tx.records("message:", MailMessage)
                    if r["application_id"] == app_id
                ],
                "associations": associations,
                "corrections": [
                    r
                    for _, r in tx.records("correction:", MailCorrection)
                    if app_id in {r["old_application_id"], r["new_application_id"]}
                ],
            }
        )
