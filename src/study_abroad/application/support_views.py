"""Concrete serialized projections at browser support service boundaries."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict

from pydantic import JsonValue

from study_abroad.application.operation_result import OperationResult
from study_abroad.domain.json_data import JsonObject

if TYPE_CHECKING:
    from study_abroad.application.preparation_views import PreparationControlResult, WorkflowSummary
    from study_abroad.application.session_views import TurnProgress
    from study_abroad.domain.chat_records import ActionReceipt


type DocumentKind = Literal["transcript", "language_test", "identity", "statement", "cv", "other"]
type ExportFormat = Literal["docx", "pdf", "txt"]


class DocumentView(TypedDict):
    uploaded_at: NotRequired[str]
    document_id: str
    version: int
    filename: str
    size: int
    kind: DocumentKind
    mode: Literal["fixture", "local"]
    display_name: str
    metadata_version: int
    draft_id: NotRequired[str | None]
    draft_version: NotRequired[int | None]
    format: NotRequired[ExportFormat | None]
    renderer_edition: NotRequired[str | None]


class DocumentRow(DocumentView):
    application_ids: list[str]
    profile_associated: bool
    entry_type: NotRequired[Literal["original", "export"]]


class LibraryDraft(TypedDict):
    draft_id: str
    title: str
    version: int
    updated_at: str
    entry_type: Literal["draft"]


class DocumentListing(TypedDict):
    entries: list[DocumentRow | LibraryDraft]
    total_count: int


class AttachmentReceipt(TypedDict):
    application_id: str
    document_id: str
    application_version: int


class ApplicationPlan(TypedDict):
    application_id: str
    version: int
    target: JsonObject
    application_kind: Literal["admission", "scholarship"]
    scholarship_name: str | None
    journey: JsonObject
    deadline: str | None
    provisional_date: str | None
    deadline_timezone: str | None
    deadline_passed: bool
    deadline_needs_review: bool
    deadline_source_needs_review: bool
    deadline_source: str | None
    next_action: JsonObject
    blocker_count: int


class ApplicationDetail(TypedDict):
    application: JsonObject
    show_hit_portal: bool
    hit_admission_language: str | None
    linked_application_id: str | None
    status: JsonObject
    journey: JsonObject
    documents: list[DocumentView]
    manual_reviews: list[ManualReviewView]
    profile_snapshot: JsonObject | None


class PreferenceReview(TypedDict):
    proposal_message_id: str
    status: str


class PortalReference(TypedDict):
    application_id: str
    application_version: int
    preparation_revision: int
    package_id: str | None


class ApplicationForm(TypedDict):
    application_id: str
    kind: Literal["deadline", "inquiry"]


class BrowserMessageMetadata(TypedDict, total=False):
    local_change_readback: str
    preference_review: PreferenceReview
    file_review: JsonObject
    review_receipt: JsonObject
    review_content_only: bool
    file_review_once: bool
    file_review_question_id: str
    created_at: str
    citations: JsonValue
    application_form: ApplicationForm
    portal_review_result: bool
    portal_review: PortalReference
    research_job_id: str


class BrowserMessageData(TypedDict, total=False):
    content: str | list[JsonValue] | None
    additional_kwargs: BrowserMessageMetadata
    tool_calls: list[JsonObject]
    id: str | None
    name: str | None


class BrowserChatMessage(TypedDict):
    local_change: NotRequired[JsonObject]
    file_review: NotRequired[JsonObject]
    review_history: NotRequired[Literal["content", "receipt"]]
    file_review_reply_retained: NotRequired[bool]
    role: str
    text: str
    id: str | None
    name: NotRequired[str | None]
    created_at: NotRequired[str]
    display_text: NotRequired[str]
    citations: NotRequired[JsonValue]
    application_form: NotRequired[ApplicationForm]
    portal_review: NotRequired[PortalReference]
    research_job_id: NotRequired[str]
    preference_reply: NotRequired[str]
    preference_review_status: NotRequired[str]


class BrowserChatView(TypedDict):
    session_id: str
    title: str
    route: str
    status: str
    error_code: str | None
    pending: list[str]
    selected_application_id: str | None
    context_revision: str
    cloud_consent: bool
    consent_revision: int
    reservation: bool
    active_workflow_id: str | None
    workflow_binding_revision: int | None
    workflow_summary: WorkflowSummary | None
    workflow_selection_required: bool
    messages: list[BrowserChatMessage]
    actions: list[ActionReceipt]
    workflows: list[WorkflowSummary]
    preparation: PreparationControlResult | None
    turn_progress: NotRequired[TurnProgress]


class BrowserChatAction(TypedDict):
    expected_context: str
    arguments: NotRequired[JsonObject]
    message: NotRequired[str | None]
    catalogue_reference: NotRequired[JsonObject | None]
    file_review: NotRequired[JsonObject | None]
    reply_language: NotRequired[Literal["zh-CN", "en"] | None]
    application_id: NotRequired[str | None]
    operation: NotRequired[str | None]
    action_id: NotRequired[str | None]


class PreferenceReceiptData(TypedDict, total=False):
    proposal: JsonObject
    saved: bool
    operation: str
    message: str
    cancelled: bool


type DocumentMutation = OperationResult[DocumentRow]


class InquiryReceipt(TypedDict):
    application_id: str
    application_version: int
    draft_id: str
    revision: int
    saved: bool
    approval_required: bool
    account_bound: bool
    message: str


class InquiryAction(TypedDict):
    fingerprint: str
    result: OperationResult[InquiryReceipt]


class PortalReviewData(TypedDict):
    state: str
    package: str
    facts: NotRequired[str]
    approval: NotRequired[str]
    handoff: NotRequired[str]
    application_kind: NotRequired[Literal["admission", "scholarship"]]
    instruction_language: NotRequired[str | None]
    selected_originals: NotRequired[int]
    eligibility: NotRequired[str]
    live_execution: NotRequired[str]
    institution_confirmed: NotRequired[bool]


type PortalReviewResult = OperationResult[PortalReviewData]


class ReviewedFeesView(TypedDict):
    annual_insurance_cny: list[int]
    application_cny: int
    self_funded_application_cny: int
    annual_triple_room_cny: NotRequired[int]
    monthly_room_cny: NotRequired[list[int]]
    refundable_deposit_cny: NotRequired[int]


class TuitionWaiverView(TypedDict):
    """One published, conditional tuition tier for this four-year degree."""

    annual_tuition_cny: int
    fees: ReviewedFeesView
    admission_close: str
    admission_batches: list[str]
    time_zone: Literal["Asia/Shanghai"] | None
    award: str
    award_zh: str
    award_url: str
    award_close: str
    next_check: str
    next_check_zh: str
    terms: str
    terms_zh: str


class ProgrammeView(TypedDict):
    tuition_waiver: NotRequired[TuitionWaiverView]
    intake: NotRequired[str]
    preparation_route: NotRequired[str]
    name: str
    name_en: str | None
    name_zh: str | None
    levels: list[str]
    campus: NotRequired[str | None]
    campus_aliases: NotRequired[list[str]]
    unit: NotRequired[str | None]
    languages: NotRequired[list[str]]
    url: str | None
    source_key: str | None
    source_url: str
    applicant_scope: str | None
    admissions_note: str | None
    opportunity_id: str | None
    checked_on: NotRequired[str]
    source_scope: NotRequired[str]


class ExploreUniversity(TypedDict):
    university: JsonObject | None
    country: str | None
    programme_contributed_match: bool
    matching_opportunity_ids: NotRequired[list[str]]
    restricted_opportunity_ids: NotRequired[list[str]]
    indexed_campus_aliases: NotRequired[dict[str, list[str]]]
    matching_programme_offset: int
    matching_programmes: list[ProgrammeView]
    matching_programme_count: int


class ExploreAward(TypedDict):
    id: str
    title: str
    title_en: str | None
    title_zh: str | None
    url: str
    source_url: str
    university_id: str | None
    university_name: str | None
    country: str | None
    listing_country: str | None
    scope_note: str | None
    call_status: str | None
    destination_is_external: bool
    applicant_scope: str | None
    not_expected_for_new_entrants_in: str | None
    closes_on: str | None
    application_process: str
    indexed_amount: bool
    award_level: str | None
    scope_levels: list[str]
    opportunity_id: str | None
    checked_on: str | None
    details: JsonObject | None
    details_status: str


class ExploreFacets(TypedDict):
    indexed_amount_count: NotRequired[int]
    degrees: list[str]
    subjects: list[str]
    languages: list[str]


class CatalogueSourceFailure(TypedDict):
    university_id: str
    university_name: str
    directory: Literal["programmes", "scholarships"]


class CatalogueCoverage(TypedDict):
    complete: bool
    unavailable_sources: list[CatalogueSourceFailure]


class ExploreFilters(ExploreFacets):
    countries: list[str]


class ExploreResult(TypedDict):
    items: list[ExploreUniversity] | list[ExploreAward]
    total: int
    offset: int
    limit: int
    facets: ExploreFilters
    coverage: CatalogueCoverage


type IdentityField = Literal["institution", "programme", "qualification"]
type IdentitySource = Literal[
    "saved_application",
    "catalogue_selection",
    "retained_research_preview",
    "operator_entered_unverified",
]
type FindingApplicability = Literal[
    "exact_programme_intake",
    "general_background",
    "uncertain",
    "conflicting",
]


class ReviewedIntakeView(TypedDict):
    intake: str
    applicability: FindingApplicability
    applicable_scope: str
    evidence_id: str
    applicant_intended_intake: str | None
    matches_applicant_intention: bool


class ManualFindingView(TypedDict):
    kind: Literal["requirement", "information", "intake"]
    text: str
    url: str
    excerpt: str
    applicability: FindingApplicability
    applicable_scope: str
    observed_intake: str | None


class ManualReviewView(TypedDict):
    review_id: str
    job_id: str
    application_id: str
    application_version: int
    operator_kind: Literal["human", "ai_assisted_operator"]
    checked_on: str
    findings: list[ManualFindingView]
    unknowns: list[str]
    reviewed_intakes: list[ReviewedIntakeView]
    target_identity_source: IdentitySource
    operator_target: JsonObject
    filled_identity_fields: list[IdentityField]
    saved_at: str
    original_job_state: str
    original_error_code: str | None


class ManualReviewContext(TypedDict):
    job_id: str
    expected_attempt: int
    job_state: str
    error_code: str | None
    request: JsonObject
    target: JsonObject | None
    source_url: str
    target_identity_source: IdentitySource
    target_application_id: str | None
    target_application_version: int | None
    allowed_source_hosts: list[str]
    manual_reviews: list[ManualReviewView]
    warnings: list[str]


class ManualReviewPreview(ManualReviewContext):
    preview_token: str
    review_id: str
    draft: JsonObject
    findings: list[ManualFindingView]
    unknowns: list[str]
    reviewed_intakes: list[ReviewedIntakeView]
    filled_identity_fields: list[IdentityField]


class AssessmentWriting(TypedDict):
    draft_id: str
    version: int
    brief_version: int
    title: str
    text: str
    brief: JsonObject


class AssessmentProfile(TypedDict):
    version: int
    fields: JsonObject


class AssessmentSource(TypedDict):
    id: str
    name: str
    kind: str
    target: NotRequired[JsonObject]
    fees: NotRequired[list[JsonObject]]
    evidence: list[JsonObject]
    unknowns: list[str]
    mode: NotRequired[str]
    scholarship: NotRequired[JsonObject | None]
    catalogue: NotRequired[JsonObject | None]


class AssessmentPayload(TypedDict):
    kind: Literal["matches", "profile_review", "writing_review", "writing_outline"]
    profile: AssessmentProfile
    opportunities: list[AssessmentSource]
    writing: AssessmentWriting | None
    allowed_source_refs: dict[str, JsonObject]


class AssessmentSelection(TypedDict):
    id: str
    label: str


class AssessmentInputs(TypedDict):
    profile_version: int
    draft_id: str | None
    draft_version: int | None
    brief_version: int | None
    opportunities: list[AssessmentSelection]
    data: AssessmentPayload


class AssessmentVersions(TypedDict):
    profile: int
    draft: int | None
    brief: int | None
    opportunities: dict[str, str]


class ReaderRun(TypedDict):
    perspective: Literal["balanced", "sceptical", "opportunity", "fit_story"]
    status: Literal["succeeded", "sample", "failed", "invalid"]
    usage: dict[str, int | dict[str, int]] | None


class AssessmentRecord(TypedDict):
    review_mode: NotRequired[Literal["independent_v1"]]
    reader_runs: NotRequired[list[ReaderRun]]
    assessment_id: str
    kind: Literal["matches", "profile_review", "writing_review", "writing_outline"]
    status: Literal["preview", "running", "cancelled", "succeeded", "failed", "interrupted"]
    dispatch_count: NotRequired[int]
    route: str
    fingerprint: str
    inputs: AssessmentInputs
    source_versions: AssessmentVersions
    created_at: str
    started_at: str | None
    completed_at: str | None
    result: JsonObject | None
    error: JsonObject | None
    usage: dict[str, int | dict[str, int]] | None
    fixture: bool
    stale: NotRequired[bool]


class AssessmentListing(TypedDict):
    entries: list[AssessmentRecord]
    total_count: int
    next_offset: int | None
