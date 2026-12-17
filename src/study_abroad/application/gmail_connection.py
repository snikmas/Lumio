"""Connection operations behind the GmailPilot interface."""

from __future__ import annotations

import base64
import hashlib
import os
import secrets
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, ExitStack
from typing import TYPE_CHECKING, Unpack
from uuid import UUID, uuid4

from pydantic import TypeAdapter, ValidationError

from study_abroad.application.gmail_records import (
    ConnectionScope,
    DispatchScope,
    MailConnection,
    MailGrant,
    MailThread,
    OAuthFeedback,
    OAuthFlow,
    OAuthStart,
    OAuthTokens,
    PendingOAuth,
)
from study_abroad.application.gmail_storage import (
    MailTx,
    address,
    digest,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.gmail_access import access_gate
from study_abroad.infrastructure.gmail_provider import SCOPES, GmailError
from study_abroad.infrastructure.private_files import private_directory

if TYPE_CHECKING:
    from study_abroad.application.workflow import WorkflowService


if TYPE_CHECKING:
    from study_abroad.application import gmail as _module


def binding(self: _module.GmailPilot, *, create: bool = False) -> str:
    # Non-secret installation marker excluded from archives. Path + inode fences
    # raw copies too. No reusable grant is ever written in the workspace.
    root = self.workspace.workspace
    marker = root / ".gmail-installation"
    if create:
        private_directory(root)
        try:
            fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        except FileExistsError:
            pass
        else:
            with os.fdopen(fd, "w") as stream:
                stream.write(str(uuid4()))
    if marker.is_symlink() or not marker.is_file():
        raise GmailError("gmail_reconnect_required")
    nonce = str(UUID(marker.read_text()))
    info = root.stat()
    return digest([str(root.resolve()), info.st_dev, info.st_ino, nonce])


def _key(meta: MailConnection) -> str:
    return digest([meta["binding"], meta["account"], meta["generation"]])


def _owned(self: _module.GmailPilot, meta: MailConnection) -> bool:
    try:
        return bool(meta.get("generation") and meta.get("binding") == self.binding())
    except GmailError:
        return False


def _thread_gate(account: str, thread_id: str) -> str:
    return "thread-" + digest([account, thread_id])


def _dispatch(
    self: _module.GmailPilot,
    meta: MailConnection | None = None,
    *,
    pending: PendingOAuth | None = None,
    app_id: str | None = None,
    version: int | None = None,
    thread: tuple[str, MailThread] | None = None,
    final: Callable[[MailTx, WorkflowService], object] | None = None,
) -> Iterator[None]:
    # Admission spans validation AND a single HTTP request, not a DB transaction.
    # Disconnect fences pending work immediately, but cannot report completion
    # until every admitted request releases this cross-process shared gate.
    with ExitStack() as gates:
        gates.enter_context(access_gate(self.workspace.workspace, "connection"))
        if app_id:
            gates.enter_context(access_gate(self.workspace.workspace, "app-" + app_id))
        if thread:
            assert meta is not None
            gates.enter_context(
                access_gate(
                    self.workspace.workspace,
                    self._thread_gate(address(meta["account"]), thread[1]["thread_id"]),
                )
            )
        with self.transaction(write=final is not None) as (tx, service):
            if pending:
                if (
                    tx.get("oauth_epoch") != pending["epoch"]
                    or pending["binding"] != self.binding()
                    or pending["expires"] <= self.clock()
                ):
                    raise GmailError("gmail_connection_changed")
            else:
                assert meta is not None
                self._current(tx, meta)
            if app_id:
                self._application(tx, app_id, version)
            if thread:
                assert meta is not None
                self._current_thread(tx, thread[0], thread[1], meta)
            if final:
                final(tx, service)
        yield


def _permission(
    self: _module.GmailPilot, meta: MailConnection | None = None, **scope: Unpack[DispatchScope]
) -> Callable[[], AbstractContextManager[None]]:
    return lambda: self._dispatch(meta, **scope)


def confirm_connection(meta: MailConnection, scope: ConnectionScope) -> None:
    if (
        meta.get("account") != scope["account"]
        or meta.get("generation") != scope["generation"]
        or meta.get("state") != "connected"
    ):
        raise GmailError("gmail_connection_changed")


def status(self: _module.GmailPilot) -> JsonObject:
    if not self.workspace.applications.path.exists():
        return json_object(
            {"state": "disconnected", "account": None, "last_successful_check": None}
        )
    with self.transaction(write=False) as (tx, _):
        meta = self._connection_view(tx)
        threads = [self._thread_view(tx, row, meta) for _, row in tx.records("thread:", MailThread)]
    monitored = [row for row in threads if row["monitoring"] == "monitoring"]
    checks = [row.get("last_successful_check") for row in monitored]
    failure = self.monitor_failure if meta.get("state") == "connected" else None
    failed_checks = [row for row in monitored if row.get("error")]
    if failed_checks and not failure:
        failure = (
            "provider",
            max(row.get("last_failure", row["last_attempt"]) for row in failed_checks),
        )
    return json_object(
        {
            **{
                key: meta.get(key)
                for key in (
                    "state",
                    "account",
                    "generation",
                    "revocation",
                    "local_removal",
                    "restore_notice",
                    "oauth_error",
                )
            },
            "last_successful_check": min(check for check in checks if check is not None)
            if checks and all(checks)
            else None,
            "scopes": sorted(SCOPES),
            "threads": monitored,
            "monitoring_problem": failure[0] if failure else None,
            "monitoring_failed_at": failure[1] if failure else None,
            "oauth_flow": self.oauth_flow(),
        }
    )


def _connection_view(self: _module.GmailPilot, tx: MailTx) -> MailConnection:
    meta = tx.record("connection", MailConnection, {"state": "disconnected", "account": None})
    feedback = tx.record("oauth_feedback", OAuthFeedback)
    oauth_error = (
        feedback["code"] if feedback and feedback["epoch"] == tx.get("oauth_epoch") else None
    )
    if meta.get("generation") and not self._owned(meta):
        return {
            **meta,
            "state": "gmail_reconnect_required",
            "account": None,
            "restore_notice": True,
            "oauth_error": oauth_error,
        }
    if meta["state"] == "connected":
        try:
            self._grant(meta)
        except GmailError as error:
            meta = {**meta, "state": error.code}
    return {**meta, "oauth_error": oauth_error}


def oauth_flow(self: _module.GmailPilot) -> OAuthFlow | None:
    with self.oauth_lock:
        if self.pending and self.pending["expires"] > self.clock():
            return {"id": self.pending["epoch"], "expires_at": self.pending["expires"]}
    return None


def cancel_flow(self: _module.GmailPilot, identifier: str) -> JsonObject:
    with self.oauth_lock:
        if self.pending and self.pending["epoch"] == identifier:
            self.pending = None
    with self.transaction() as (tx, _):
        if (
            tx.get("oauth_epoch") == identifier
            and tx.record("connection", MailConnection, {}).get("state") != "connected"
        ):
            tx.put("oauth_epoch", str(uuid4()))
    return self.status()


def callback_epoch(self: _module.GmailPilot, state: str) -> str | None:
    with self.oauth_lock:
        if self.pending and secrets.compare_digest(self.pending["state"], state):
            return self.pending["epoch"]
    return None


def oauth_failure(self: _module.GmailPilot, epoch: str | None, code: str | None) -> None:
    with self.transaction() as (tx, _):
        if epoch and tx.get("oauth_epoch") == epoch:
            tx.put("oauth_feedback", {"epoch": epoch, "code": code})


def begin(self: _module.GmailPilot, account: str) -> OAuthStart:
    account = address(account)
    if self.provider is None or self.secrets is None or not self.provider.client_id:
        raise GmailError("gmail_client_not_configured")
    self.secrets.available()
    with access_gate(self.workspace.workspace, "connection", exclusive=True):
        with self.transaction() as (tx, _):
            meta = tx.record("connection", MailConnection, {})
            if meta.get("generation") and not self._owned(meta):
                # A restored/copy has no authority over the source's secret slot.
                meta = {"state": "disconnected", "account": None, "restore_notice": True}
                tx.put("connection", meta)
            if meta.get("state") in {"connected", "connecting", "disconnecting"} or (
                meta.get("generation") and meta.get("local_removal") != "removed"
            ):
                raise GmailError("gmail_disconnect_first")
            epoch = str(uuid4())
            tx.put("oauth_epoch", epoch)
            tx.put("oauth_feedback", None)
            binding = self.binding(create=True)
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    expires = self.clock() + 300
    with self.oauth_lock:
        self.pending = {
            "state": state,
            "verifier": verifier,
            "account": account,
            "expires": expires,
            "binding": binding,
            "epoch": epoch,
        }
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    )
    return {
        "authorization_url": self.provider.authorization_url(self.redirect, state, challenge),
        "flow_id": epoch,
        "expires_at": expires,
    }


def valid_callback(self: _module.GmailPilot, state: str) -> bool:
    with self.oauth_lock:
        return bool(
            self.pending
            and isinstance(state, str)
            and self.pending["expires"] > self.clock()
            and secrets.compare_digest(self.pending["state"], state)
        )


_OAUTH_TOKENS = TypeAdapter(OAuthTokens)


def _tokens(value: object, *, fresh: bool = False) -> OAuthTokens:
    try:
        tokens = _OAUTH_TOKENS.validate_python(value, strict=True)
    except ValidationError:
        raise GmailError("gmail_scope_or_grant_mismatch") from None
    if type(tokens.get("expires_in")) is not int:
        raise GmailError("gmail_scope_or_grant_mismatch")
    if (
        tokens.get("token_type", "").lower() != "bearer"
        or set(tokens.get("scope", "").split()) != SCOPES
        or not tokens.get("access_token")
        or not 0 < int(tokens.get("expires_in", 0)) <= 86400
        or (fresh and not tokens.get("refresh_token"))
    ):
        raise GmailError("gmail_scope_or_grant_mismatch")
    return tokens


def complete(
    self: _module.GmailPilot, state: str, code: str | None, denied: bool = False
) -> JsonObject:
    with self.oauth_lock:
        if not (
            self.pending
            and self.pending["expires"] > self.clock()
            and secrets.compare_digest(self.pending["state"], state)
        ):
            raise GmailError("gmail_invalid_oauth_state")
        pending, self.pending = self.pending, None  # consume before exchange, including failure
    if denied or not code or len(code) > 4096:
        raise GmailError("gmail_oauth_denied")
    if self.provider is None or self.secrets is None:
        raise GmailError("gmail_client_not_configured")
    permission = self._permission(pending=pending)
    tokens = self._tokens(
        self.provider.exchange(code, pending["verifier"], self.redirect, dispatch=permission),
        fresh=True,
    )
    account = address(self.provider.profile(tokens["access_token"], dispatch=permission))
    if account != pending["account"] or pending["binding"] != self.binding():
        raise GmailError("gmail_account_mismatch")
    meta: MailConnection = {
        "state": "connected",
        "account": account,
        "binding": pending["binding"],
        "generation": str(uuid4()),
        "revocation": "not_requested",
        "local_removal": None,
    }
    grant: MailGrant = {
        "refresh": tokens["refresh_token"],
        "access": tokens["access_token"],
        "expires": self.clock() + int(tokens["expires_in"]),
        "generation": meta["generation"],
    }
    provisioning: MailConnection = {**meta, "state": "connecting"}
    with self.transaction() as (tx, _):
        old = tx.record("connection", MailConnection, {})
        if tx.get("oauth_epoch") != pending["epoch"]:
            raise GmailError("gmail_connection_changed")
        if old.get("state") in {"connected", "connecting", "disconnecting"}:
            raise GmailError("gmail_disconnect_first")
        # Journal the non-secret store slot first. A crash or failed DB
        # commit after Secret Service writes remains explicitly disconnectable.
        tx.put("connection", provisioning)
    with self.transaction() as (tx, _):
        if (
            tx.record("connection", MailConnection) != provisioning
            or tx.get("oauth_epoch") != pending["epoch"]
            or not self._owned(provisioning)
        ):
            raise GmailError("gmail_connection_changed")
        self.secrets.put(self._key(meta), json_object(grant))
        tx.put("connection", meta)
    return self.status()


def _grant(self: _module.GmailPilot, meta: MailConnection) -> MailGrant:
    if (
        meta.get("state") != "connected"
        or self.secrets is None
        or meta.get("binding") != self.binding()
    ):
        raise GmailError("gmail_reconnect_required")
    grant = TypeAdapter(MailGrant).validate_python(self.secrets.get(self._key(meta)))
    if grant.get("generation") != meta["generation"]:
        raise GmailError("gmail_reconnect_required")
    return grant


def _current(self: _module.GmailPilot, tx: MailTx, meta: MailConnection) -> None:
    if tx.record("connection", MailConnection) != meta:
        raise GmailError("gmail_connection_changed")
    self._grant(meta)


def token(
    self: _module.GmailPilot,
    meta: MailConnection,
    *,
    app_id: str | None = None,
    version: int | None = None,
    thread: tuple[str, MailThread] | None = None,
) -> str:
    grant = self._grant(meta)
    if self.provider is None or self.secrets is None:
        raise GmailError("gmail_reconnect_required")
    permission = self._permission(meta, app_id=app_id, version=version, thread=thread)
    if grant["expires"] <= self.clock() + 30:
        try:
            tokens = self._tokens(self.provider.refresh(grant["refresh"], dispatch=permission))
            if (
                address(self.provider.profile(tokens["access_token"], dispatch=permission))
                != meta["account"]
            ):
                raise GmailError("gmail_account_mismatch")
            grant = {
                **grant,
                "access": tokens["access_token"],
                "expires": self.clock() + int(tokens["expires_in"]),
                "refresh": tokens.get("refresh_token", grant["refresh"]),
            }
            with self.transaction() as (tx, _):
                self._current(tx, meta)
                self.secrets.put(self._key(meta), json_object(grant))
        except GmailError as error:
            if error.code in {
                "gmail_reconnect_required",
                "gmail_unavailable",
                "gmail_scope_or_grant_mismatch",
                "gmail_account_mismatch",
            }:
                self._stop(meta)
            raise
    with self.transaction(write=False) as (tx, _):
        self._current(tx, meta)
    return grant["access"]
