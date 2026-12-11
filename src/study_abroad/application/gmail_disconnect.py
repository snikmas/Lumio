"""Disconnect operations behind the GmailPilot interface."""

from __future__ import annotations

import fcntl
import os
from collections.abc import Iterator
from typing import TYPE_CHECKING
from uuid import uuid4

from pydantic import TypeAdapter

from study_abroad.application.gmail_records import (
    MailConnection,
    MailGrant,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.gmail_access import access_gate
from study_abroad.infrastructure.gmail_provider import GmailError
from study_abroad.infrastructure.private_files import private_directory

if TYPE_CHECKING:
    from study_abroad.application import gmail as _module


def _stop(self: _module.GmailPilot, meta: MailConnection) -> None:
    with self.transaction() as (tx, _):
        if tx.record("connection", MailConnection) == meta:
            tx.put("connection", {**meta, "state": "gmail_reconnect_required"})


def disconnect(self: _module.GmailPilot, revoke: bool = False) -> JsonObject:
    private_directory(self.workspace.workspace)
    descriptor = os.open(
        self.workspace.workspace / ".gmail-connection.lock",
        os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW,
        0o600,
    )
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise GmailError("gmail_disconnect_in_progress") from None
        return self._disconnect(revoke)
    finally:
        os.close(descriptor)


def _disconnect(self: _module.GmailPilot, revoke: bool) -> JsonObject:
    with self.oauth_lock:
        self.pending = None
    with self.transaction() as (tx, _):
        tx.put("oauth_epoch", str(uuid4()))
        meta = tx.record("connection", MailConnection, {})
        owned = self._owned(meta)
        if not owned:
            tx.put(
                "connection",
                {
                    "state": "disconnecting",
                    "account": None,
                    "local_removal": "pending",
                    "revocation": "not_requested",
                    "restore_notice": bool(meta.get("generation")),
                },
            )
        else:
            revoke = revoke or (
                meta.get("state") == "disconnecting" and meta.get("revoke_requested", False)
            )
            stopped: MailConnection = {
                **meta,
                "state": "disconnecting",
                "local_removal": "pending",
                "revocation": "pending" if revoke else "not_requested",
                "revoke_requested": revoke,
            }
            tx.put("connection", stopped)
    with access_gate(
        self.workspace.workspace, "connection", exclusive=True, required=False
    ) as idle:
        if not idle:
            # Bounded response even if an admitted provider call never returns.
            # The DB fence already rejects every later HTTP step.
            return json_object(
                {**self.status(), "state": "disconnecting", "local_removal": "pending"}
            )
        if not owned:
            with self.transaction() as (tx, _):
                tx.put(
                    "connection",
                    {
                        "state": "disconnected",
                        "account": None,
                        "local_removal": "not_owned",
                        "revocation": "not_requested",
                        "restore_notice": bool(meta.get("generation")),
                    },
                )
            return self.status()
        grant = None
        removal, revoked = "removed", "not_requested"
        if not self._owned(meta):
            raise GmailError("gmail_connection_changed")
        if self.secrets is None:
            removal = "failed"
        else:
            try:
                grant = TypeAdapter(MailGrant).validate_python(self.secrets.get(self._key(meta)))
            except GmailError:
                pass
            try:
                self.secrets.delete(self._key(meta))
            except GmailError:
                removal = "failed"
        if revoke:
            revoked = "failed"
            if grant and self.provider is not None:
                try:
                    self.provider.revoke(
                        grant["refresh"], dispatch=lambda: self._revocation_permission(stopped)
                    )
                    revoked = "revoked"
                except GmailError:
                    pass
        with self.transaction() as (tx, _):
            if tx.record("connection", MailConnection) == stopped:
                tx.put(
                    "connection",
                    {
                        **stopped,
                        "state": "disconnected",
                        "revocation": revoked,
                        "local_removal": removal,
                    },
                )
    return self.status()


def _revocation_permission(self: _module.GmailPilot, stopped: MailConnection) -> Iterator[None]:
    # Caller holds exclusive connection admission, throughout project revocation.
    with self.transaction(write=False) as (tx, _):
        if tx.record("connection", MailConnection) != stopped or not self._owned(stopped):
            raise GmailError("gmail_connection_changed")
    yield
