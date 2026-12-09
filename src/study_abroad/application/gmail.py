"""One-account, exact-approval mail. Stored mail is inert evidence, never agent input."""

import base64
import fcntl
import hashlib
import json
import os
import re
import secrets
import threading
import time
from contextlib import ExitStack, contextmanager
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import formatdate
from uuid import UUID, uuid4

from sqlalchemy import text

from study_abroad.domain.workflow import Document
from study_abroad.infrastructure.gmail_access import GmailAccessBusy, access_gate
from study_abroad.infrastructure.gmail_provider import CALLBACK_PATH, SCOPES, GmailError
from study_abroad.infrastructure.private_files import private_directory

ADDRESS = re.compile(
    r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}\Z"
)
PROVIDER_ID = re.compile(r"[a-zA-Z0-9_-]{1,128}\Z")


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def address(value):
    if not isinstance(value, str) or len(value) > 254 or not ADDRESS.fullmatch(value):
        raise GmailError("gmail_single_address_required")
    return value.lower()


def header(value):
    if not value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise GmailError("gmail_invalid_header")
    return value


class MailTx:
    def __init__(self, tx):
        self.tx = tx

    def get(self, key, default=None):
        value = self.tx.session.execute(
            text("SELECT CAST(payload AS TEXT) FROM gmail_pilot WHERE key=:key"), {"key": key}
        ).scalar()
        return json.loads(value) if value is not None else default

    def put(self, key, value):
        self.tx.session.execute(
            text(
                "INSERT INTO gmail_pilot(key,payload) VALUES (:key,:payload) "
                "ON CONFLICT(key) DO UPDATE SET payload=excluded.payload"
            ),
            {"key": key, "payload": json.dumps(value)},
        )

    def items(self, prefix):
        return [
            (key, json.loads(value))
            for key, value in self.tx.session.execute(
                text(
                    "SELECT key,CAST(payload AS TEXT) FROM gmail_pilot "
                    "WHERE key LIKE :prefix ORDER BY key"
                ),
                {"prefix": prefix + "%"},
            )
        ]


class GmailPilot:
    def __init__(self, workspace, provider, secure_store, *, api_port=8769, clock=time.time):
        self.workspace, self.provider, self.secrets = workspace, provider, secure_store
        self.redirect = f"http://127.0.0.1:{api_port}{CALLBACK_PATH}"
        self.clock = clock
        self.pending = None
        self.oauth_lock = threading.Lock()
        self.poll_lock = threading.Lock()

    @contextmanager
    def transaction(self, *, write=True):
        with self.workspace.workflow(initialize=True) as service:
            with service.records.transaction(write=write) as tx:
                yield MailTx(tx), service

    def binding(self, *, create=False):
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

    @staticmethod
    def _key(meta):
        return digest([meta["binding"], meta["account"], meta["generation"]])

    def _owned(self, meta):
        try:
            return bool(meta.get("generation") and meta.get("binding") == self.binding())
        except GmailError:
            return False

    @staticmethod
    def _thread_gate(account, thread_id):
        return "thread-" + digest([account, thread_id])

    @contextmanager
    def _dispatch(
        self, meta=None, *, pending=None, app_id=None, version=None, thread=None, final=None
    ):
        # Admission spans validation AND a single HTTP request, not a DB transaction.
        # Disconnect fences pending work immediately, but cannot report completion
        # until every admitted request releases this cross-process shared gate.
        with ExitStack() as gates:
            gates.enter_context(access_gate(self.workspace.workspace, "connection"))
            if app_id:
                gates.enter_context(access_gate(self.workspace.workspace, "app-" + app_id))
            if thread:
                gates.enter_context(
                    access_gate(
                        self.workspace.workspace,
                        self._thread_gate(meta["account"], thread[1]["thread_id"]),
                    )
                )
            with self.transaction(write=False) as (tx, service):
                if pending:
                    if (
                        tx.get("oauth_epoch") != pending["epoch"]
                        or pending["binding"] != self.binding()
                        or pending["expires"] <= self.clock()
                    ):
                        raise GmailError("gmail_connection_changed")
                else:
                    self._current(tx, meta)
                if app_id:
                    self._application(tx, app_id, version)
                if thread:
                    self._current_thread(tx, thread[0], thread[1], meta)
                if final:
                    final(tx, service)
            yield

    def _permission(self, meta=None, **scope):
        return lambda: self._dispatch(meta, **scope)

    def status(self):
        if not self.workspace.applications.path.exists():
            return {"state": "disconnected", "account": None, "last_successful_check": None}
        with self.transaction(write=False) as (tx, _):
            meta = self._connection_view(tx)
            threads = [self._thread_view(tx, row, meta) for _, row in tx.items("thread:")]
        monitored = [row for row in threads if row["monitoring"] == "monitoring"]
        checks = [row.get("last_successful_check") for row in monitored]
        return {
            **{
                key: meta.get(key)
                for key in (
                    "state",
                    "account",
                    "revocation",
                    "local_removal",
                    "restore_notice",
                    "oauth_error",
                )
            },
            "last_successful_check": min(checks) if checks and all(checks) else None,
            "scopes": sorted(SCOPES),
            "threads": monitored,
            "oauth_flow": self.oauth_flow(),
        }

    def _connection_view(self, tx):
        meta = tx.get("connection", {"state": "disconnected", "account": None})
        feedback = tx.get("oauth_feedback")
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

    def oauth_flow(self):
        with self.oauth_lock:
            if self.pending and self.pending["expires"] > self.clock():
                return {"id": self.pending["epoch"], "expires_at": self.pending["expires"]}
        return None

    def cancel_flow(self, identifier):
        with self.oauth_lock:
            if self.pending and self.pending["epoch"] == identifier:
                self.pending = None
        with self.transaction() as (tx, _):
            if (
                tx.get("oauth_epoch") == identifier
                and tx.get("connection", {}).get("state") != "connected"
            ):
                tx.put("oauth_epoch", str(uuid4()))
        return self.status()

    def callback_epoch(self, state):
        with self.oauth_lock:
            if self.pending and secrets.compare_digest(self.pending["state"], state):
                return self.pending["epoch"]
        return None

    def oauth_failure(self, epoch, code):
        with self.transaction() as (tx, _):
            if epoch and tx.get("oauth_epoch") == epoch:
                tx.put("oauth_feedback", {"epoch": epoch, "code": code})

    def begin(self, account):
        account = address(account)
        if not self.provider.client_id:
            raise GmailError("gmail_client_not_configured")
        self.secrets.available()
        with access_gate(self.workspace.workspace, "connection", exclusive=True):
            with self.transaction() as (tx, _):
                meta = tx.get("connection", {})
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
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        return {
            "authorization_url": self.provider.authorization_url(self.redirect, state, challenge),
            "flow_id": epoch,
            "expires_at": expires,
        }

    def valid_callback(self, state):
        with self.oauth_lock:
            return bool(
                self.pending
                and isinstance(state, str)
                and self.pending["expires"] > self.clock()
                and secrets.compare_digest(self.pending["state"], state)
            )

    @staticmethod
    def _tokens(tokens, *, fresh=False):
        if not isinstance(tokens, dict) or type(tokens.get("expires_in")) is not int:
            raise GmailError("gmail_scope_or_grant_mismatch")
        if (
            tokens.get("token_type", "").lower() != "bearer"
            or set(tokens.get("scope", "").split()) != SCOPES
            or not tokens.get("access_token")
            or not 0 < int(tokens.get("expires_in", 0)) <= 86400
            or (fresh and not tokens.get("refresh_token"))
        ):
            raise GmailError("gmail_scope_or_grant_mismatch")

    def complete(self, state, code, denied=False):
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
        permission = self._permission(pending=pending)
        tokens = self.provider.exchange(
            code, pending["verifier"], self.redirect, dispatch=permission
        )
        self._tokens(tokens, fresh=True)
        account = address(self.provider.profile(tokens["access_token"], dispatch=permission))
        if account != pending["account"] or pending["binding"] != self.binding():
            raise GmailError("gmail_account_mismatch")
        meta = {
            "state": "connected",
            "account": account,
            "binding": pending["binding"],
            "generation": str(uuid4()),
            "revocation": "not_requested",
            "local_removal": None,
        }
        grant = {
            "refresh": tokens["refresh_token"],
            "access": tokens["access_token"],
            "expires": self.clock() + int(tokens["expires_in"]),
            "generation": meta["generation"],
        }
        provisioning = {**meta, "state": "connecting"}
        with self.transaction() as (tx, _):
            old = tx.get("connection", {})
            if tx.get("oauth_epoch") != pending["epoch"]:
                raise GmailError("gmail_connection_changed")
            if old.get("state") in {"connected", "connecting", "disconnecting"}:
                raise GmailError("gmail_disconnect_first")
            # Journal the non-secret store slot first. A crash or failed DB
            # commit after Secret Service writes remains explicitly disconnectable.
            tx.put("connection", provisioning)
        with self.transaction() as (tx, _):
            if (
                tx.get("connection") != provisioning
                or tx.get("oauth_epoch") != pending["epoch"]
                or not self._owned(provisioning)
            ):
                raise GmailError("gmail_connection_changed")
            self.secrets.put(self._key(meta), grant)
            tx.put("connection", meta)
        return self.status()

    def _grant(self, meta):
        if meta.get("state") != "connected" or meta.get("binding") != self.binding():
            raise GmailError("gmail_reconnect_required")
        grant = self.secrets.get(self._key(meta))
        if grant.get("generation") != meta["generation"]:
            raise GmailError("gmail_reconnect_required")
        return grant

    def _current(self, tx, meta):
        if tx.get("connection") != meta:
            raise GmailError("gmail_connection_changed")
        self._grant(meta)

    def token(self, meta, *, app_id=None, version=None, thread=None):
        grant = self._grant(meta)
        permission = self._permission(meta, app_id=app_id, version=version, thread=thread)
        if grant["expires"] <= self.clock() + 30:
            try:
                tokens = self.provider.refresh(grant["refresh"], dispatch=permission)
                self._tokens(tokens)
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
                    self.secrets.put(self._key(meta), grant)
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

    def _stop(self, meta):
        with self.transaction() as (tx, _):
            if tx.get("connection") == meta:
                tx.put("connection", {**meta, "state": "gmail_reconnect_required"})

    def disconnect(self, revoke=False):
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

    def _disconnect(self, revoke):
        with self.oauth_lock:
            self.pending = None
        with self.transaction() as (tx, _):
            tx.put("oauth_epoch", str(uuid4()))
            meta = tx.get("connection", {})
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
                stopped = {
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
                return {**self.status(), "state": "disconnecting", "local_removal": "pending"}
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
            try:
                grant = self.secrets.get(self._key(meta))
            except GmailError:
                pass
            try:
                self.secrets.delete(self._key(meta))
            except GmailError:
                removal = "failed"
            if revoke:
                revoked = "failed"
                if grant:
                    try:
                        self.provider.revoke(
                            grant["refresh"], dispatch=lambda: self._revocation_permission(stopped)
                        )
                        revoked = "revoked"
                    except GmailError:
                        pass
            with self.transaction() as (tx, _):
                if tx.get("connection") == stopped:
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

    @contextmanager
    def _revocation_permission(self, stopped):
        # Caller holds exclusive connection admission, throughout project revocation.
        with self.transaction(write=False) as (tx, _):
            if tx.get("connection") != stopped or not self._owned(stopped):
                raise GmailError("gmail_connection_changed")
        yield

    @staticmethod
    def _application(tx, identifier, version=None):
        app = tx.tx.application(UUID(identifier))
        state = tx.tx.preparation(app.application_id)
        if state.archived or (version is not None and app.version != version):
            raise GmailError("gmail_stale_application")
        if not app.draft.target.has_core_identity:
            raise GmailError("gmail_application_identity_required")
        return app, state

    @classmethod
    def _package(cls, tx, service, app_id, body, meta):
        app, state = cls._application(tx, app_id, body["application_version"])
        files, content = [], []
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
        if sum(f["size"] for f in files) > 5 * 1024 * 1024:
            raise GmailError("gmail_attachment_limit")
        package = {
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

    def save_draft(self, app_id, body, draft_id=None):
        with self.transaction() as (tx, service):
            return self.save_local_draft(
                tx, service, app_id, body, draft_id or str(uuid4()), clock=self.clock
            )

    @classmethod
    def save_local_draft(
        cls, tx, service, app_id, body, identifier, *, clock=time.time, permission_check=None
    ):
        # Drafting is local writing, not mailbox authority. Only a direct review
        # can bind a verified account/generation before a separate approval.
        package, _ = cls._package(tx, service, app_id, body, None)
        old = tx.get("draft:" + identifier)
        if permission_check:
            permission_check()
        if old and body.get("expected_revision") is None and old["digest"] == digest(package):
            return old
        if old and (old["application_id"] != app_id or tx.get("attempt:" + identifier)):
            raise GmailError("gmail_draft_already_attempted")
        if old and body.get("expected_revision") != old["revision"]:
            raise GmailError("gmail_stale_draft")
        row = {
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

    def review_draft(self, app_id, identifier, expected):
        with self.transaction() as (tx, service):
            row = tx.get("draft:" + identifier)
            if (
                not row
                or row["application_id"] != app_id
                or row["digest"] != expected["digest"]
                or row["revision"] != expected["revision"]
                or tx.get("attempt:" + identifier)
            ):
                raise GmailError("gmail_stale_approval")
            meta = tx.get("connection", {})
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
            package = {**previous, "account": meta["account"], "generation": meta["generation"]}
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

    def approve(self, app_id, identifier, expected):
        with self.transaction() as (tx, service):
            row = tx.get("draft:" + identifier)
            self._review(tx, service, app_id, row, expected)
            if tx.get("attempt:" + identifier):
                raise GmailError("gmail_draft_already_attempted")
            row["approved_until"] = self.clock() + 900
            tx.put("draft:" + identifier, row)
            return row

    def revoke_approval(self, app_id, identifier, expected):
        with self.transaction() as (tx, _):
            row = tx.get("draft:" + identifier)
            if (
                not row
                or row["application_id"] != app_id
                or row["digest"] != expected["digest"]
                or row["revision"] != expected["revision"]
                or tx.get("attempt:" + identifier)
            ):
                raise GmailError("gmail_stale_approval")
            row["approved_until"] = None
            tx.put("draft:" + identifier, row)
            return row

    def _review(self, tx, service, app_id, row, expected):
        if (
            not row
            or row["application_id"] != app_id
            or row["digest"] != expected["digest"]
            or row["revision"] != expected["revision"]
        ):
            raise GmailError("gmail_stale_approval")
        meta = tx.get("connection", {})
        self._grant(meta)
        package, content = self._package(tx, service, app_id, row, meta)
        if digest(package) != row["digest"]:
            raise GmailError("gmail_stale_approval")
        return meta, content

    @staticmethod
    def _raw(row, contents):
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

    def send(self, app_id, identifier, expected):
        with self.transaction() as (tx, service):
            previous = tx.get("attempt:" + identifier)
            if previous:
                if previous["application_id"] != app_id or previous["digest"] != expected["digest"]:
                    raise GmailError("gmail_stale_approval")
                return previous
            row = tx.get("draft:" + identifier)
            meta, contents = self._review(tx, service, app_id, row, expected)
            if not row["approved_until"] or row["approved_until"] <= self.clock():
                raise GmailError("gmail_approval_required")
            raw = self._raw(row, contents)
            attempt = {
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
            tx.put(
                "attempt:" + identifier, attempt
            )  # durable single-use reservation before network
            row["approved_until"] = None
            tx.put("draft:" + identifier, row)
        try:
            token = self.token(meta, app_id=app_id, version=row["application_version"])
            result = self.provider.send(
                token,
                raw,
                dispatch=self._permission(
                    meta,
                    app_id=app_id,
                    version=row["application_version"],
                    final=lambda tx, service: self._review(tx, service, app_id, row, expected),
                ),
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
                if tx.get("connection") == meta and not tx.tx.preparation(UUID(app_id)).archived:
                    self._authorize_sent(tx, app_id, result["threadId"], meta)
        except (GmailError, GmailAccessBusy) as error:
            if error.code == "gmail_reconnect_required":
                self._stop(meta)
        return attempt

    @staticmethod
    def _signature(raw):
        msg = BytesParser(policy=policy.default).parsebytes(raw)
        if any(len(msg.get_all(k, [])) != 1 for k in ["From", "To", "Subject", "Message-ID"]):
            raise GmailError("gmail_evidence_mismatch")
        if any(msg.get(k) is not None for k in ["Bcc", "Cc", "Reply-To", "Resent-To"]):
            raise GmailError("gmail_evidence_mismatch")
        parts = [
            (
                p.get_content_type(),
                p.get_filename(),
                hashlib.sha256(p.get_payload(decode=True) or b"").hexdigest(),
            )
            for p in msg.walk()
            if not p.is_multipart()
        ]
        return digest([[str(msg[k]) for k in ["From", "To", "Subject", "Message-ID"]], parts])

    def reconcile(self, app_id, identifier):
        with self.transaction(write=False) as (tx, _):
            attempt = tx.get("attempt:" + identifier)
            if not attempt or attempt["application_id"] != app_id:
                raise GmailError("gmail_attempt_not_found")
            self._application(tx, app_id)
            meta = tx.get("connection", {})
            if attempt["account"] != meta.get("account"):
                raise GmailError("gmail_account_mismatch")
        if attempt["state"] == "sent":
            return attempt
        try:
            candidates = self.provider.sent_candidates(
                self.token(meta, app_id=app_id),
                attempt["message_id"],
                dispatch=self._permission(meta, app_id=app_id),
            )
            if len(candidates) == 1:
                item = candidates[0]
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

    @staticmethod
    def _label(tx, app_id):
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

    @staticmethod
    def _association_key(account, thread_id):
        return "association:" + digest([account, thread_id])

    def _authorize_sent(self, tx, app_id, thread_id, meta, *, reactivate=False):
        association_key = self._association_key(meta["account"], thread_id)
        association = tx.get(association_key)
        if association and association["application_id"] != app_id:
            return
        if not association:
            association = {
                "account": meta["account"],
                "thread_id": thread_id,
                "application_id": app_id,
                "revision": 1,
            }
            tx.put(association_key, association)
        key = "thread:" + meta["generation"] + ":" + thread_id
        old = tx.get(key)
        if old:
            if reactivate:
                tx.put(key, {**old, "active": True, "access_revision": str(uuid4())})
            return
        tx.put(
            key,
            {
                "thread_id": thread_id,
                "application_id": app_id,
                "account": meta["account"],
                "generation": meta["generation"],
                "active": True,
                "access_revision": str(uuid4()),
                "last_attempt": 0,
                "poll_order": 0,
                "last_successful_check": None,
                "cursor": None,
            },
        )

    def _current_thread(self, tx, key, row, meta):
        current = tx.get(key)
        association = tx.get(self._association_key(meta["account"], row["thread_id"]))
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

    def authorize_thread(self, app_id, thread_id, version, confirmed):
        if not confirmed or not PROVIDER_ID.fullmatch(thread_id):
            raise GmailError("gmail_association_confirmation_required")
        with self.transaction() as (tx, _):
            self._application(tx, app_id, version)
            meta = tx.get("connection", {})
            self._grant(meta)
            association = tx.get(self._association_key(meta["account"], thread_id))
            if association and association["application_id"] != app_id:
                raise GmailError("gmail_ambiguous_association")
            rows = [
                r
                for _, r in tx.items("thread:")
                if r["generation"] == meta["generation"] and r["active"]
            ]
            if len(rows) >= 32 and not any(r["thread_id"] == thread_id for r in rows):
                raise GmailError("gmail_thread_limit")
            self._authorize_sent(tx, app_id, thread_id, meta, reactivate=True)
        return self.application_view(app_id)

    def correct_association(self, app_id, body):
        if not body["confirmed"]:
            raise GmailError("gmail_association_confirmation_required")
        with self.transaction(write=False) as (tx, _):
            meta = tx.get("connection", {})
            self._grant(meta)
        with access_gate(
            self.workspace.workspace,
            self._thread_gate(meta["account"], body["thread_id"]),
            exclusive=True,
        ):
            with self.transaction() as (tx, _):
                self._current(tx, meta)
                self._application(tx, app_id, body["new_application_version"])
                old_app = tx.tx.application(UUID(body["old_application_id"]))
                key = self._association_key(meta["account"], body["thread_id"])
                association = tx.get(key)
                if (
                    not association
                    or association["application_id"] != str(old_app.application_id)
                    or old_app.version != body["old_application_version"]
                    or association["revision"] != body["association_revision"]
                    or association["application_id"] == app_id
                ):
                    raise GmailError("gmail_association_changed")
                change = {
                    "old_application_id": association["application_id"],
                    "new_application_id": app_id,
                    "old_label": self._label(tx, association["application_id"]),
                    "new_label": self._label(tx, app_id),
                    "account": meta["account"],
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
                            for _, r in tx.items("thread:")
                            if r.get("account") == meta["account"]
                            and r["thread_id"] == body["thread_id"]
                        ],
                    }
                )
                tx.put("correction:" + change_id, change)
                for thread_key, row in tx.items("thread:"):
                    if (
                        row.get("account") == meta["account"]
                        and row["thread_id"] == body["thread_id"]
                    ):
                        tx.put(
                            thread_key,
                            {
                                **row,
                                "active": False,
                                "corrected": True,
                                "access_revision": str(uuid4()),
                            },
                        )
                for message_key, row in tx.items("message:"):
                    if (
                        row.get("account") == meta["account"]
                        and row["thread_id"] == body["thread_id"]
                    ):
                        tx.put(
                            message_key,
                            {
                                **row,
                                "application_id": app_id,
                                "association_history": [
                                    *row.get("association_history", []),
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
                current_key = "thread:" + meta["generation"] + ":" + body["thread_id"]
                tx.put(
                    current_key,
                    {
                        "thread_id": body["thread_id"],
                        "application_id": app_id,
                        "account": meta["account"],
                        "generation": meta["generation"],
                        "active": True,
                        "access_revision": str(uuid4()),
                        "last_attempt": 0,
                        "poll_order": 0,
                        "last_successful_check": None,
                        "cursor": None,
                    },
                )
        return self.application_view(app_id)

    def stop_thread(self, app_id, thread_id):
        with self.transaction() as (tx, _):
            tx.tx.application(UUID(app_id))
            meta = tx.get("connection", {})
            for key, row in tx.items("thread:"):
                if (
                    row["application_id"] == app_id
                    and row["thread_id"] == thread_id
                    and row.get("account") == meta.get("account")
                ):
                    tx.put(key, {**row, "active": False, "access_revision": str(uuid4())})
        return self.application_view(app_id)

    def _thread_view(self, tx, row, meta):
        current = row["generation"] == meta.get("generation") and row.get("account") == meta.get(
            "account"
        )
        replacement = (
            tx.get("thread:" + meta["generation"] + ":" + row["thread_id"])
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

    def _message_view(self, tx, row):
        return {**row, "application_label": self._label(tx, row["application_id"])}

    def application_view(self, app_id):
        with self.transaction(write=False) as (tx, _):
            tx.tx.application(UUID(app_id))
            meta = self._connection_view(tx)
            associations = []
            for _, row in tx.items("association:"):
                if row["account"] == meta.get("account"):
                    app = tx.tx.application(UUID(row["application_id"]))
                    associations.append(
                        {
                            **row,
                            "application_label": self._label(tx, row["application_id"]),
                            "application_version": app.version,
                        }
                    )
            return {
                "drafts": [r for _, r in tx.items("draft:") if r["application_id"] == app_id],
                "attempts": [r for _, r in tx.items("attempt:") if r["application_id"] == app_id],
                "threads": [
                    self._thread_view(tx, r, meta)
                    for _, r in tx.items("thread:")
                    if r["application_id"] == app_id
                ],
                "messages": [
                    self._message_view(tx, r)
                    for _, r in tx.items("message:")
                    if r["application_id"] == app_id
                ],
                "associations": associations,
                "corrections": [
                    r
                    for _, r in tx.items("correction:")
                    if app_id in {r["old_application_id"], r["new_application_id"]}
                ],
            }

    def notifications(self):
        if not self.workspace.applications.path.exists():
            return []
        with self.transaction(write=False) as (tx, _):
            return [
                self._message_view(tx, r)
                for _, r in tx.items("message:")
                if not r["read"] and not tx.tx.preparation(UUID(r["application_id"])).archived
            ]

    def mark_read(self, identifier):
        with self.transaction() as (tx, _):
            row = tx.get("message:" + identifier)
            if not row:
                raise GmailError("gmail_message_not_found")
            tx.put("message:" + identifier, {**row, "read": True})
        return self.notifications()

    def poll(self):
        if not self.poll_lock.acquire(blocking=False):
            return
        try:
            if not self.workspace.applications.path.exists():
                return
            with self.transaction(write=False) as (tx, _):
                meta = tx.get("connection", {})
                if meta.get("state") != "connected":
                    return
                rows = [
                    (k, r)
                    for k, r in tx.items("thread:")
                    if r["active"]
                    and r["generation"] == meta["generation"]
                    and not tx.tx.preparation(UUID(r["application_id"])).archived
                ]
            for key, row in sorted(rows, key=lambda pair: (pair[1].get("poll_order", 0), pair[0]))[
                :4
            ]:
                self._poll_thread(key, row, meta)
        finally:
            self.poll_lock.release()

    def _poll_thread(self, key, row, meta):
        try:
            token = self.token(meta, app_id=row["application_id"], thread=(key, row))
            with self.transaction() as (tx, _):
                self._current(tx, meta)
                self._application(tx, row["application_id"])
                current = self._current_thread(tx, key, row, meta)
                current["last_attempt"] = self.clock()
                sequence = tx.get("poll_sequence", 0) + 1
                tx.put("poll_sequence", sequence)
                current["poll_order"] = sequence
                tx.put(key, current)
            result = self.provider.thread(
                token,
                row["thread_id"],
                dispatch=self._permission(meta, app_id=row["application_id"], thread=(key, row)),
            )
            if result.get("id") != row["thread_id"]:
                raise GmailError("gmail_wrong_thread")
            with self.transaction() as (tx, _):
                self._current(tx, meta)
                self._application(tx, row["application_id"])
                current = self._current_thread(tx, key, row, meta)
                count = 0
                for message in result.get("messages", []):
                    if message.get("threadId") != row["thread_id"] or not PROVIDER_ID.fullmatch(
                        message.get("id", "")
                    ):
                        raise GmailError("gmail_wrong_thread")
                    identifier = digest([meta["account"], row["thread_id"], message["id"]])
                    if tx.get("message:" + identifier) or "SENT" in message.get("labelIds", []):
                        continue
                    if count == 20:
                        break
                    count += 1
                    evidence = self._evidence(identifier, row, message)
                    tx.put("message:" + identifier, {**evidence, "account": meta["account"]})
                else:
                    current["last_successful_check"] = self.clock()
                    current["cursor"] = result.get("historyId")
                current["error"] = None
                tx.put(key, current)
        except (GmailError, GmailAccessBusy) as error:
            if error.code == "gmail_reconnect_required":
                self._stop(meta)
            with self.transaction() as (tx, _):
                current = tx.get(key)
                if current and tx.get("connection") == meta:
                    tx.put(key, {**current, "error": error.code})

    def _evidence(self, identifier, row, message):
        payload = message.get("payload", {})
        headers = payload.get("headers", [])

        def field(name):
            values = [h.get("value", "") for h in headers if h.get("name", "").lower() == name]
            return values[0][:500] if len(values) == 1 else "Unverified or ambiguous header"

        plain, attachments = [], []

        def visit(part, depth=0):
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
