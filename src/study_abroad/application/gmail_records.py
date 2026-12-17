"""Typed mail journal records and provider response boundaries."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Literal, NotRequired, Protocol, TypedDict

from study_abroad.domain.json_data import JsonObject

if TYPE_CHECKING:
    from study_abroad.application.gmail import MailTx
    from study_abroad.application.workflow import WorkflowService


class MailConnection(TypedDict, total=False):
    state: str
    account: str | None
    binding: str
    generation: str
    revocation: str
    local_removal: str | None
    restore_notice: bool
    oauth_error: str | None
    revoke_requested: bool


class PendingOAuth(TypedDict):
    state: str
    verifier: str
    account: str
    expires: float
    binding: str
    epoch: str


class OAuthFlow(TypedDict):
    id: str
    expires_at: float


class OAuthStart(TypedDict):
    authorization_url: str
    flow_id: str
    expires_at: float


class OAuthFeedback(TypedDict):
    epoch: str
    code: str


class OAuthTokens(TypedDict, total=False):
    access_token: str
    refresh_token: str
    expires_in: int
    token_type: str
    scope: str


class MailGrant(TypedDict):
    refresh: str
    access: str
    expires: float
    generation: str


class AttachmentSelection(TypedDict):
    document_id: str
    version: int
    filename: NotRequired[str]
    sha256: NotRequired[str]
    size: NotRequired[int]


class InquiryBody(TypedDict):
    application_version: int
    question: str
    recipient: str
    subject: str
    body: str
    attachments: list[AttachmentSelection]
    expected_revision: NotRequired[int | None]


class MailPackageBinding(TypedDict):
    account: str | None
    generation: str | None


class MailPackage(InquiryBody):
    application_id: str
    target: JsonObject
    account: str | None
    generation: str | None
    application_label: str


class MailDraft(MailPackage):
    draft_id: str
    revision: int
    digest: str
    approved_until: float | None
    created: float
    message_id: str


class DraftReview(TypedDict):
    digest: str
    revision: int


class MailAttempt(TypedDict):
    draft_id: str
    application_id: str
    digest: str
    state: Literal["sent", "not_sent", "outcome_unknown"]
    message_id: str
    signature: str
    account: str | None
    generation: str | None
    at: float
    provider_message_id: NotRequired[str]
    thread_id: NotRequired[str]
    reconciled: NotRequired[bool]
    error_code: NotRequired[str]


class MailAssociation(TypedDict):
    account: str
    thread_id: str
    application_id: str
    revision: int
    application_label: NotRequired[str]
    application_version: NotRequired[int]
    last_message_subject: NotRequired[str | None]


class MailThread(TypedDict):
    thread_id: str
    application_id: str
    account: str
    generation: str
    active: bool
    access_revision: str
    last_attempt: float
    last_failure: NotRequired[float]
    poll_order: int
    last_successful_check: float | None
    cursor: str | None
    corrected: NotRequired[bool]
    error: NotRequired[str | None]
    monitoring: NotRequired[str]
    application_label: NotRequired[str]


class ConnectionScope(TypedDict):
    account: str
    generation: str


class AssociationCorrection(ConnectionScope):
    confirmed: bool
    thread_id: str
    new_application_version: int
    old_application_id: str
    old_application_version: int
    association_revision: int


class MailCorrection(TypedDict):
    old_application_id: str
    new_application_id: str
    old_label: str
    new_label: str
    account: str
    thread_id: str
    at: float
    old_application_version: NotRequired[int]
    new_application_version: NotRequired[int]
    association_revision: NotRequired[int]
    previous_threads: NotRequired[list[MailThread]]


class MailAttachment(TypedDict):
    filename: str
    size: int


MailMessage = TypedDict(
    "MailMessage",
    {
        "id": str,
        "application_id": str,
        "thread_id": str,
        "provider_message_id": str,
        "from": str,
        "subject": str,
        "text": str,
        "attachments": list[MailAttachment],
        "read": bool,
        "received_check": float,
        "provenance": str,
        "next_action": str,
        "account": NotRequired[str],
        "association_history": NotRequired[list[str]],
        "application_label": NotRequired[str],
    },
)


class ProviderPartBody(TypedDict, total=False):
    size: int
    data: str


class ProviderHeader(TypedDict, total=False):
    name: str
    value: str


class ProviderPart(TypedDict, total=False):
    headers: list[ProviderHeader]
    filename: str
    mimeType: str
    body: ProviderPartBody
    parts: list[ProviderPart]


class ProviderMessage(TypedDict, total=False):
    id: str
    threadId: str
    labelIds: list[str]
    raw: str
    payload: ProviderPart


class ProviderInboxMessage(TypedDict):
    id: str
    threadId: str
    labelIds: list[str]
    payload: ProviderPart


class ProviderThread(TypedDict):
    id: str
    messages: list[ProviderInboxMessage]
    historyId: str


class DispatchScope(TypedDict, total=False):
    pending: PendingOAuth | None
    app_id: str | None
    version: int | None
    thread: tuple[str, MailThread] | None
    final: Callable[[MailTx, WorkflowService], object] | None


class MailSecrets(Protocol):
    def available(self) -> None: ...
    def get(self, key: str) -> JsonObject: ...
    def put(self, key: str, value: JsonObject) -> None: ...
    def delete(self, key: str) -> None: ...
