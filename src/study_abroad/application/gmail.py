"""One-account, exact-approval mail. Stored mail is inert evidence, never agent input."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from typing import TYPE_CHECKING, Unpack

from study_abroad.application import gmail_composition as _drafts
from study_abroad.application import gmail_connection as _connection
from study_abroad.application import gmail_delivery as _delivery
from study_abroad.application import gmail_disconnect as _disconnect
from study_abroad.application import gmail_inbox as _inbox
from study_abroad.application import gmail_threads as _threads
from study_abroad.application.gmail_records import (
    AssociationCorrection,
    ConnectionScope,
    DispatchScope,
    DraftReview,
    InquiryBody,
    MailAttempt,
    MailConnection,
    MailDraft,
    MailGrant,
    MailMessage,
    MailPackage,
    MailPackageBinding,
    MailSecrets,
    MailThread,
    OAuthFlow,
    OAuthStart,
    OAuthTokens,
    PendingOAuth,
    ProviderInboxMessage,
)
from study_abroad.application.gmail_storage import (
    ADDRESS as ADDRESS,
)
from study_abroad.application.gmail_storage import (
    PROVIDER_ID as PROVIDER_ID,
)
from study_abroad.application.gmail_storage import (
    MailTx as MailTx,
)
from study_abroad.application.gmail_storage import (
    address as address,
)
from study_abroad.application.gmail_storage import (
    digest as digest,
)
from study_abroad.application.gmail_storage import (
    header as header,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Application
from study_abroad.domain.workflow import PreparationRecord
from study_abroad.infrastructure.gmail_provider import (
    CALLBACK_PATH,
    GoogleGmail,
)

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.workflow import WorkflowService


class GmailPilot:
    def __init__(
        self,
        workspace: BrowserWorkspace,
        provider: GoogleGmail | None,
        secure_store: MailSecrets | None,
        *,
        api_port: int = 8769,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.workspace, self.provider, self.secrets = workspace, provider, secure_store
        self.redirect = f"http://127.0.0.1:{api_port}{CALLBACK_PATH}"
        self.clock = clock
        self.pending: PendingOAuth | None = None
        self.oauth_lock = threading.Lock()
        self.poll_lock = threading.Lock()
        self.monitor_failure: tuple[str, float] | None = None

    @contextmanager
    def transaction(self, *, write: bool = True) -> Iterator[tuple[MailTx, WorkflowService]]:
        with self.workspace.workflow(initialize=True) as service:
            with service.records.transaction(write=write) as tx:
                yield MailTx(tx), service

    def binding(self, *, create: bool = False) -> str:
        # Non-secret installation marker excluded from archives. Path + inode fences
        # raw copies too. No reusable grant is ever written in the workspace.
        return _connection.binding(self, create=create)

    @staticmethod
    def _key(meta: MailConnection) -> str:
        return _connection._key(meta)

    def _owned(self, meta: MailConnection) -> bool:
        return _connection._owned(self, meta)

    @staticmethod
    def _thread_gate(account: str, thread_id: str) -> str:
        return _connection._thread_gate(account, thread_id)

    @contextmanager
    def _dispatch(
        self,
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
        yield from _connection._dispatch(
            self, meta, pending=pending, app_id=app_id, version=version, thread=thread, final=final
        )

    def _permission(
        self, meta: MailConnection | None = None, **scope: Unpack[DispatchScope]
    ) -> Callable[[], AbstractContextManager[None]]:
        return _connection._permission(self, meta, **scope)

    def status(self) -> JsonObject:
        return _connection.status(self)

    def _connection_view(self, tx: MailTx) -> MailConnection:
        return _connection._connection_view(self, tx)

    def oauth_flow(self) -> OAuthFlow | None:
        return _connection.oauth_flow(self)

    def cancel_flow(self, identifier: str) -> JsonObject:
        return _connection.cancel_flow(self, identifier)

    def callback_epoch(self, state: str) -> str | None:
        return _connection.callback_epoch(self, state)

    def oauth_failure(self, epoch: str | None, code: str | None) -> None:
        return _connection.oauth_failure(self, epoch, code)

    def begin(self, account: str) -> OAuthStart:
        return _connection.begin(self, account)

    def valid_callback(self, state: str) -> bool:
        return _connection.valid_callback(self, state)

    @staticmethod
    def _tokens(tokens: object, *, fresh: bool = False) -> OAuthTokens:
        return _connection._tokens(tokens, fresh=fresh)

    def complete(self, state: str, code: str | None, denied: bool = False) -> JsonObject:
        return _connection.complete(self, state, code, denied)

    def _grant(self, meta: MailConnection) -> MailGrant:
        return _connection._grant(self, meta)

    def _current(self, tx: MailTx, meta: MailConnection) -> None:
        return _connection._current(self, tx, meta)

    def token(
        self,
        meta: MailConnection,
        *,
        app_id: str | None = None,
        version: int | None = None,
        thread: tuple[str, MailThread] | None = None,
    ) -> str:
        return _connection.token(self, meta, app_id=app_id, version=version, thread=thread)

    def _stop(self, meta: MailConnection) -> None:
        return _disconnect._stop(self, meta)

    def disconnect(self, revoke: bool = False) -> JsonObject:
        return _disconnect.disconnect(self, revoke)

    def _disconnect(self, revoke: bool) -> JsonObject:
        return _disconnect._disconnect(self, revoke)

    @contextmanager
    def _revocation_permission(self, stopped: MailConnection) -> Iterator[None]:
        # Caller holds exclusive connection admission, throughout project revocation.
        yield from _disconnect._revocation_permission(self, stopped)

    @staticmethod
    def _application(
        tx: MailTx, identifier: str, version: int | None = None
    ) -> tuple[Application, PreparationRecord]:
        return _drafts._application(tx, identifier, version)

    @classmethod
    def _package(
        cls,
        tx: MailTx,
        service: WorkflowService,
        app_id: str,
        body: InquiryBody,
        meta: MailPackageBinding | None,
    ) -> tuple[MailPackage, list[bytes]]:
        return _drafts._package(cls, tx, service, app_id, body, meta)

    def save_draft(self, app_id: str, body: InquiryBody, draft_id: str | None = None) -> MailDraft:
        return _drafts.save_draft(self, app_id, body, draft_id)

    @classmethod
    def save_local_draft(
        cls,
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
        return _drafts.save_local_draft(
            cls,
            tx,
            service,
            app_id,
            body,
            identifier,
            clock=clock,
            permission_check=permission_check,
        )

    def review_draft(self, app_id: str, identifier: str, expected: DraftReview) -> MailDraft:
        return _drafts.review_draft(self, app_id, identifier, expected)

    def approve(self, app_id: str, identifier: str, expected: DraftReview) -> MailDraft:
        return _drafts.approve(self, app_id, identifier, expected)

    def revoke_approval(self, app_id: str, identifier: str, expected: DraftReview) -> MailDraft:
        return _drafts.revoke_approval(self, app_id, identifier, expected)

    def _review(
        self,
        tx: MailTx,
        service: WorkflowService,
        app_id: str,
        row: MailDraft | None,
        expected: DraftReview,
    ) -> tuple[MailConnection, list[bytes]]:
        return _drafts._review(self, tx, service, app_id, row, expected)

    @staticmethod
    def _raw(row: MailDraft, contents: list[bytes]) -> bytes:
        return _drafts._raw(row, contents)

    def send(
        self,
        app_id: str,
        identifier: str,
        expected: DraftReview,
        *,
        acknowledged: tuple[str, ...] = (),
    ) -> MailAttempt:
        return _delivery.send(self, app_id, identifier, expected, acknowledged)

    @staticmethod
    def _signature(raw: bytes) -> str:
        return _delivery._signature(raw)

    def reconcile(self, app_id: str, identifier: str, scope: ConnectionScope) -> MailAttempt:
        return _delivery.reconcile(self, app_id, identifier, scope)

    @staticmethod
    def _label(tx: MailTx, app_id: str) -> str:
        return _threads._label(tx, app_id)

    @staticmethod
    def _association_key(account: str, thread_id: str) -> str:
        return _threads._association_key(account, thread_id)

    def _authorize_sent(
        self,
        tx: MailTx,
        app_id: str,
        thread_id: str,
        meta: MailConnection,
        *,
        reactivate: bool = False,
    ) -> None:
        return _threads._authorize_sent(self, tx, app_id, thread_id, meta, reactivate=reactivate)

    def _current_thread(
        self, tx: MailTx, key: str, row: MailThread, meta: MailConnection
    ) -> MailThread:
        return _threads._current_thread(self, tx, key, row, meta)

    def authorize_thread(
        self, app_id: str, thread_id: str, version: int, confirmed: bool, scope: ConnectionScope
    ) -> JsonObject:
        return _threads.authorize_thread(self, app_id, thread_id, version, confirmed, scope)

    def correct_association(self, app_id: str, body: AssociationCorrection) -> JsonObject:
        return _threads.correct_association(self, app_id, body)

    def stop_thread(self, app_id: str, thread_id: str) -> JsonObject:
        return _threads.stop_thread(self, app_id, thread_id)

    def _thread_view(self, tx: MailTx, row: MailThread, meta: MailConnection) -> MailThread:
        return _threads._thread_view(self, tx, row, meta)

    def _message_view(self, tx: MailTx, row: MailMessage) -> MailMessage:
        return _threads._message_view(self, tx, row)

    def application_view(self, app_id: str) -> JsonObject:
        return _threads.application_view(self, app_id)

    def notifications(self) -> list[MailMessage]:
        return _inbox.notifications(self)

    def mark_read(self, identifier: str) -> list[MailMessage]:
        return _inbox.mark_read(self, identifier)

    def poll(self, scope: ConnectionScope | None = None) -> None:
        return _inbox.poll(self, scope)

    def _poll_thread(self, key: str, row: MailThread, meta: MailConnection) -> None:
        return _inbox._poll_thread(self, key, row, meta)

    def _evidence(
        self, identifier: str, row: MailThread, message: ProviderInboxMessage
    ) -> MailMessage:
        return _inbox._evidence(self, identifier, row, message)
