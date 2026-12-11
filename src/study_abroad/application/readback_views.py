"""Known fields consumed when rendering retained tool receipts."""

from typing import TypedDict

from study_abroad.domain.academic_display import CatalogueDisplay, DisplayTarget
from study_abroad.domain.json_data import JsonObject


class ReadbackError(TypedDict, total=False):
    message: str
    code: str


class ReadbackDraft(TypedDict, total=False):
    target: DisplayTarget


class ReadbackApplication(TypedDict, total=False):
    draft: ReadbackDraft


class ReadbackContext(TypedDict, total=False):
    requested_intake: str | None
    provisional: bool


class ReadbackProposal(TypedDict):
    patch: JsonObject


class ReadbackDocument(TypedDict):
    kind: str
    document_version: int
    association: str


class ReadbackWorkflow(TypedDict):
    label: str


class ReadbackData(TypedDict, total=False):
    proposal: ReadbackProposal
    application_id: str | None
    state: str
    dispatched_work_may_finish: bool
    application_version: int
    record: CatalogueDisplay
    draft: ReadbackDraft
    application: ReadbackApplication
    context: ReadbackContext
    documents: list[ReadbackDocument]
    total_count: int
    workflows: list[ReadbackWorkflow]
    kind: str
    document_version: int
    association: str
    fields: list[str]
    reason: str
    question: str
    applications: list[JsonObject]
    progress: str
    next_action: JsonObject


class ReadbackReceipt(TypedDict, total=False):
    ok: bool
    kind: str
    error: ReadbackError | None
    data: ReadbackData | None
