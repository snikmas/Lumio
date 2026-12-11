"""Local operator-entered public evidence, separate from automated research history.

No network or provider calls occur here. Previews are deterministic and read-only;
a save and its durable receipt share one immediate database transaction.
"""

from __future__ import annotations

import ipaddress
from datetime import UTC, date, datetime, time
from pathlib import Path
from typing import Annotated, Literal, Never, Self
from urllib.parse import urldefrag, urlsplit
from uuid import UUID, uuid5

from pydantic import (
    AwareDatetime,
    Field,
    HttpUrl,
    StringConstraints,
    TypeAdapter,
    field_validator,
    model_validator,
)

from study_abroad.application.manual_source_review_eligibility import (
    manual_review_available,
    manual_review_edit_block,
)
from study_abroad.application.preparation_contracts import (
    ContractModel,
    intake_identity,
    normalize_intake,
)
from study_abroad.application.preparation_workflows import (
    PreparationWorkflow,
    PreparationWorkflowError,
)
from study_abroad.application.research_jobs import ResearchJob, ResearchJobs, fingerprint
from study_abroad.application.support_views import (
    IdentityField,
    IdentitySource,
    ManualFindingView,
    ManualReviewContext,
    ManualReviewPreview,
    ManualReviewView,
    ReviewedIntakeView,
)
from study_abroad.application.target_resolution import normalized, target_matches
from study_abroad.domain.models import (
    ActionOwner,
    Application,
    ApplicationDraft,
    EvidenceState,
    NextAction,
    PreparationState,
    ProgrammeTarget,
    Qualification,
    Requirement,
    SourceEvidence,
    SourceMode,
)
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction
from study_abroad.infrastructure.sources.public_web import PublicWebError, public_url

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
KIND = "manual_source_review"
WARNINGS = [
    "这是操作人录入的公开来源记录，不代表系统已成功抓取或独立核验大学要求。",
    "这些部分资料不能确认个人资格、材料完整性、提交准备度、截止日期或资助结果。",
    "原研究任务的状态、失败记录和预览历史保持不变。",
]


class ReviewTarget(ContractModel):
    institution: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    programme: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    qualification: Qualification
    intake: str | None = Field(default=None, max_length=100)

    @field_validator("intake")
    @classmethod
    def valid_intake(cls, value: str | None) -> str | None:
        return normalize_intake(value) if value else None


class ManualFinding(ContractModel):
    kind: Literal["requirement", "information", "intake"]
    text: Text
    url: HttpUrl
    excerpt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1200)]
    applicability: Literal[
        "exact_programme_intake", "general_background", "uncertain", "conflicting"
    ]
    applicable_scope: Text
    # Universities also publish commencement windows. Preserve their bounded
    # label verbatim, separately from the applicant's narrower intake choice.
    observed_intake: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
        | None
    ) = None

    @model_validator(mode="after")
    def intake_field(self) -> Self:
        if (self.kind == "intake") != (self.observed_intake is not None):
            raise ValueError("An intake finding requires its official observed intake only.")
        return self


class ManualReviewInput(ContractModel):
    expected_attempt: int = Field(ge=1, le=3, strict=True)
    target_application_id: UUID | None = None
    expected_application_version: int | None = Field(default=None, ge=1, strict=True)
    target: ReviewTarget
    operator_kind: Literal["human", "ai_assisted_operator"]
    checked_on: date
    findings: list[ManualFinding] = Field(min_length=1, max_length=20)
    unknowns: list[Text] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def scope(self) -> Self:
        if (self.target_application_id is None) != (self.expected_application_version is None):
            raise ValueError("Existing targets require their displayed version.")
        if self.checked_on > datetime.now(UTC).date():
            raise ValueError("The checked date cannot be in the future.")
        return self


class ManualReviewSave(ManualReviewInput):
    action_id: UUID
    preview_token: str = Field(pattern=r"^[a-f0-9]{64}$")


class ReviewedIntake(ContractModel):
    intake: str
    applicability: Literal[
        "exact_programme_intake", "general_background", "uncertain", "conflicting"
    ]
    applicable_scope: Text
    evidence_id: UUID
    applicant_intended_intake: str | None
    matches_applicant_intention: bool


class ManualReviewReceipt(ContractModel):
    review_id: UUID
    job_id: UUID
    application_id: UUID
    application_version: int
    operator_kind: Literal["human", "ai_assisted_operator"]
    checked_on: date
    findings: list[ManualFinding]
    unknowns: list[str]
    reviewed_intakes: list[ReviewedIntake]
    target_identity_source: Literal[
        "saved_application",
        "catalogue_selection",
        "retained_research_preview",
        "operator_entered_unverified",
    ]
    operator_target: ReviewTarget
    filled_identity_fields: list[Literal["institution", "programme", "qualification"]]
    saved_at: AwareDatetime
    action_id: UUID
    replayed_action_ids: list[UUID] = Field(default_factory=list)
    request_fingerprint: str
    original_job_state: str
    original_error_code: str | None


def review_view(review: ManualReviewReceipt) -> ManualReviewView:
    return TypeAdapter(ManualReviewView).validate_python(
        review.model_dump(
            mode="json", exclude={"request_fingerprint", "action_id", "replayed_action_ids"}
        )
    )


def application_reviews(
    tx: WorkflowTransaction,
    application_id: UUID,
) -> list[ManualReviewView]:
    return [
        review_view(r)
        for r in sorted(
            tx.list(KIND, ManualReviewReceipt, application_id), key=lambda r: r.saved_at
        )
    ]


def source_identity(url: HttpUrl | str | None) -> str:
    return urldefrag(str(url))[0]


def catalogue_source(
    job: ResearchJob,
    source: HttpUrl | str,
    saved_target: ProgrammeTarget | None = None,
) -> Opportunity | None:
    """Select a course by its retained programme URL or a corroborated departmental source."""
    from study_abroad.infrastructure.sources.maintained_catalogue import entries

    records = [item for item in entries() if item.kind == "programme"]
    url = source_identity(source)
    if job.opportunity_id:
        selected = next(
            (item for item in records if item.opportunity_id == job.opportunity_id), None
        )
        if not selected or source_identity(selected.target.candidate_url) != url:
            error("scope_conflict", "The retained catalogue selection and official URL differ.")
        return selected
    matches = [item for item in records if source_identity(item.target.candidate_url) == url]
    if not matches and saved_target and saved_target.programme and saved_target.institution:
        matches = [
            item
            for item in records
            if normalized(item.target.institution) == normalized(saved_target.institution)
            and normalized(saved_target.programme)
            in {normalized(item.target.programme), normalized(item.target.major)}
            and any(source_identity(e.url) == url for e in item.evidence)
        ]
    return matches[0] if len(matches) == 1 else None


def check_catalogue_identity(
    target: ProgrammeTarget | ReviewTarget,
    catalogue: Opportunity | None,
) -> None:
    if not catalogue:
        return
    known = catalogue.target
    if (
        target.institution
        and normalized(target.institution) != normalized(known.institution)
        or target.programme
        and normalized(target.programme)
        not in {normalized(known.programme), normalized(known.major)}
        or target.qualification
        and normalized(target.qualification) != normalized(known.qualification)
    ):
        error(
            "scope_conflict",
            "Keep the programme and qualification of this retained catalogue source.",
        )


def error(code: str, message: str) -> Never:
    raise PreparationWorkflowError(code, message)


def review_scope(
    tx: WorkflowTransaction,
    job: ResearchJob,
    workflow: PreparationWorkflow,
) -> tuple[Application | None, list[ManualReviewReceipt], Opportunity | None]:
    reviews = [r for r in tx.list(KIND, ManualReviewReceipt) if r.job_id == job.job_id]
    proof = {i for i in (job.request.application_id, workflow.result_application_id) if i}
    proof.update(r.application_id for r in reviews)
    if len(proof) > 1:
        error("scope_conflict", "The retained job has conflicting application ownership.")
    app = tx.application(next(iter(proof))) if proof else None
    bound_catalogue = None
    if app:
        source = job.request.source_url
        if source and source_identity(app.draft.target.candidate_url) != source_identity(source):
            error("scope_conflict", "The saved application now points to another programme page.")
        for event in tx.preparation(app.application_id).history:
            if event.get("kind") == "target_correction":
                try:
                    corrected_at = datetime.fromisoformat(
                        TypeAdapter(str).validate_python(event["at"])
                    )
                    predates_correction = job.created_at <= corrected_at
                except (TypeError, ValueError, KeyError):
                    predates_correction = True
                if predates_correction:
                    error("scope_conflict", "This research predates a saved target correction.")
        bound_catalogue = catalogue_source(
            job, source or app.draft.target.candidate_url, app.draft.target
        )
        check_catalogue_identity(app.draft.target, bound_catalogue)
    return app, reviews, bound_catalogue


class ManualSourceReviews:
    def __init__(self, workspace: Path) -> None:
        self.jobs = ResearchJobs(workspace)

    def _load(
        self,
        tx: PreparationTransaction,
        chat_id: UUID | str,
        job_id: UUID | str,
    ) -> tuple[
        ResearchJob,
        PreparationWorkflow,
        Application | None,
        str,
        list[str],
        list[ManualReviewReceipt],
        Opportunity | None,
    ]:
        job = self.jobs._load(tx, UUID(str(job_id)), UUID(str(chat_id)))
        workflow = tx.load(job.chat_id, job.workflow_id)
        if job.configuration.provider == "fixture":
            error(
                "manual_review_unavailable", "Manual review is for live official-source research."
            )
        if workflow.request_revision != job.request_revision or workflow.request != job.request:
            error(
                "scope_conflict",
                "This retained job belongs to an earlier request; review the current attempt.",
            )
        if tx.active_job(job.workflow_id):
            error("job_conflict", "Wait for the active research attempt before reviewing sources.")
        app, reviews, bound_catalogue = review_scope(tx, job, workflow)
        if not manual_review_available(job, workflow, app):
            error(
                "manual_review_unavailable",
                "This job has no blocked or saved provisional review path.",
            )
        if app and (blocked := manual_review_edit_block(tx, app.application_id)):
            error("application_conflict", blocked)
        source = str(job.request.source_url or (app.draft.target.candidate_url if app else ""))
        host = (urlsplit(source).hostname or "").lower()

        catalogue = bound_catalogue if app else catalogue_source(job, source)
        official_hosts = {host}
        if catalogue:
            official_hosts.update(
                hostname
                for e in catalogue.evidence
                if (hostname := urlsplit(str(e.url)).hostname) is not None
            )
            if hostname := urlsplit(str(catalogue.target.candidate_url)).hostname:
                official_hosts.add(hostname)
        allowed = set(job.configuration.source_hosts) & official_hosts
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            error(
                "source_url_blocked", "Only institution public HTTPS source names can be reviewed."
            )
        if host in {"localhost", ""} or "." not in host or host.endswith((".local", ".localhost")):
            error("source_url_blocked", "An official institution source URL is required.")
        try:
            public_url(source, frozenset(allowed))
        except PublicWebError:
            error(
                "source_url_blocked", "The job source is outside its captured official-host policy."
            )
        return job, workflow, app, source, sorted(allowed), reviews, catalogue

    def _context(
        self,
        tx: PreparationTransaction,
        chat_id: UUID | str,
        job_id: UUID | str,
    ) -> ManualReviewContext:
        job, workflow, app, source, allowed, reviews, catalogue = self._load(tx, chat_id, job_id)
        target = app.draft.target if app else None
        identity_source: IdentitySource = (
            "saved_application" if app else "operator_entered_unverified"
        )
        if catalogue:
            if target is None:
                target = catalogue.target.model_copy(update={"intake": job.request.intake})
                identity_source = "catalogue_selection"
            else:
                target = target.model_copy(
                    update={
                        k: getattr(catalogue.target, k)
                        for k in ("institution", "programme", "qualification")
                        if not getattr(target, k)
                    }
                )
        if target is None and workflow.artifact_ref:
            target = tx.artifact(workflow).preview.draft.target
            identity_source = "retained_research_preview"
        return {
            "job_id": str(job.job_id),
            "expected_attempt": job.attempts,
            "job_state": job.state,
            "error_code": job.error_code,
            "request": job.request.model_dump(mode="json"),
            "target": target.model_dump(mode="json") if target else None,
            "source_url": source,
            "target_identity_source": identity_source,
            "target_application_id": str(app.application_id) if app else None,
            "target_application_version": app.version if app else None,
            "allowed_source_hosts": allowed,
            "manual_reviews": [review_view(r) for r in reviews],
            "warnings": WARNINGS,
        }

    def context(self, chat_id: UUID | str, job_id: UUID | str) -> ManualReviewContext:
        with self.jobs.repository.transaction(write=False) as tx:
            return self._context(tx, chat_id, job_id)

    def _preview(
        self,
        tx: PreparationTransaction,
        chat_id: UUID | str,
        job_id: UUID | str,
        request: ManualReviewInput,
    ) -> tuple[ManualReviewPreview, ApplicationDraft, str]:
        job, workflow, app, source, allowed, _reviews, catalogue = self._load(tx, chat_id, job_id)
        if request.expected_attempt != job.attempts:
            error("job_conflict", "The research attempt changed; reload the review context.")
        if request.target_application_id != (app.application_id if app else None):
            error("scope_conflict", "Only the exact application proved by this job may be updated.")
        if app and request.expected_application_version != app.version:
            error(
                "application_conflict", "The saved application changed; reload and preview again."
            )
        values = request.model_dump(mode="json")
        digest = fingerprint({"job_id": str(job.job_id), "request": values})
        review_id = uuid5(job.job_id, digest)
        checked = datetime.combine(request.checked_on, time.min, tzinfo=UTC)
        supplied = request.target
        check_catalogue_identity(supplied, catalogue)
        filled_identity_fields: list[IdentityField] = []
        if app:
            draft = app.draft.model_copy(deep=True)
            fields: tuple[IdentityField | Literal["intake"], ...] = (
                "institution",
                "programme",
                "qualification",
                "intake",
            )
            for key in fields:
                old, new = getattr(app.draft.target, key), getattr(supplied, key)
                if old is None and key != "intake":
                    setattr(draft.target, key, new)
                    filled_identity_fields.append(key)
                    continue
                if (intake_identity(old) if key == "intake" else normalized(old)) != (
                    intake_identity(new) if key == "intake" else normalized(new)
                ):
                    error(
                        "scope_conflict",
                        "Existing course and intake identity cannot be replaced by a review.",
                    )
        else:
            trusted_target = (
                catalogue.target.model_copy(update={"intake": job.request.intake})
                if catalogue
                else None
            )
            if job.request.intake and intake_identity(supplied.intake) != intake_identity(
                job.request.intake
            ):
                error("scope_conflict", "Keep the job's applicant-intended intake unchanged.")
            if job.request.intake is None and supplied.intake is not None:
                error(
                    "scope_conflict",
                    "Keep a provisional target; record official intake in an intake finding.",
                )
            draft = ApplicationDraft(
                draft_id=uuid5(review_id, "draft"),
                created_at=checked,
                target=(
                    trusted_target.model_copy(update={"target_id": uuid5(review_id, "target")})
                    if trusted_target
                    else ProgrammeTarget(
                        target_id=uuid5(review_id, "target"),
                        candidate_url=HttpUrl(source),
                        **supplied.model_dump(),
                    )
                ),
                preparation_state=PreparationState.NEEDS_EVIDENCE_REVIEW,
                next_action=NextAction(
                    action_id=uuid5(review_id, "next"),
                    owner=ActionOwner.APPLICANT,
                    description="Review the partial official-source findings and remaining gaps.",
                    reason="Manual public evidence does not establish application readiness.",
                ),
            )
            if target_matches(draft, tx.applications()):
                error(
                    "duplicate_application",
                    "A matching saved application exists; this unlinked job cannot silently "
                    "select or duplicate it.",
                )
        intended_intake = job.request.intake
        reviewed_intakes: list[ReviewedIntakeView] = []
        applicability_gaps = []
        typed_exact_intake = bool(intended_intake) and any(
            item.kind == "intake"
            and item.applicability == "exact_programme_intake"
            and intake_identity(item.observed_intake) == intake_identity(intended_intake)
            for item in request.findings
        )
        for index, finding in enumerate(request.findings):
            try:
                public_url(str(finding.url), frozenset(allowed))
            except PublicWebError:
                error(
                    "source_url_blocked",
                    "Use only this institution's captured official HTTPS source hosts.",
                )
            if (
                finding.kind == "intake"
                and intended_intake
                and finding.observed_intake is not None
                and intake_identity(finding.observed_intake) != intake_identity(intended_intake)
            ):
                applicability_gaps.append(
                    "Observed official intake "
                    + finding.observed_intake
                    + " does not confirm the applicant-intended intake "
                    + intended_intake
                    + "."
                )
            if finding.applicability != "exact_programme_intake":
                applicability_gaps.append(f"{finding.applicability}: {finding.text}")
            evidence_id = uuid5(review_id, f"evidence:{index}")
            draft.evidence.append(
                SourceEvidence(
                    evidence_id=evidence_id,
                    url=finding.url,
                    excerpt=finding.excerpt,
                    checked_at=checked,
                    applicable_scope=finding.applicable_scope,
                    source_version=f"operator-review:{review_id}:{request.operator_kind}",
                    mode=SourceMode.MANUAL,
                )
            )
            if finding.kind == "requirement":
                state = (
                    EvidenceState.CONFLICTING
                    if finding.applicability == "conflicting"
                    else (
                        EvidenceState.SUPPORTED
                        if finding.applicability == "exact_programme_intake" and typed_exact_intake
                        else EvidenceState.UNCERTAIN
                    )
                )
                draft.requirements.append(
                    Requirement(
                        requirement_id=uuid5(review_id, f"requirement:{index}"),
                        text=finding.text,
                        evidence_ids=[evidence_id],
                        applicable_scope=finding.applicable_scope,
                        evidence_state=state,
                    )
                )
            if finding.kind == "intake" and finding.observed_intake is not None:
                reviewed_intakes.append(
                    {
                        "intake": finding.observed_intake,
                        "applicability": finding.applicability,
                        "applicable_scope": finding.applicable_scope,
                        "evidence_id": str(evidence_id),
                        "applicant_intended_intake": intended_intake,
                        "matches_applicant_intention": bool(intended_intake)
                        and intake_identity(intended_intake)
                        == intake_identity(finding.observed_intake),
                    }
                )
        if any(f.kind == "requirement" for f in request.findings) and not typed_exact_intake:
            applicability_gaps.append(
                "Requirement applicability lacks typed evidence for the exact intended intake."
            )
        gaps = (
            list(request.unknowns)
            + applicability_gaps
            + [
                "Manual review is partial; completeness, eligibility, deadlines and funding "
                "remain unassessed."
            ]
        )
        draft.source_gaps = list(dict.fromkeys([*draft.source_gaps, *gaps]))
        draft.requirements_complete = False
        draft.preparation_state = PreparationState.NEEDS_EVIDENCE_REVIEW
        draft = ApplicationDraft.model_validate(draft.model_dump())
        token = fingerprint(
            {
                "job": job.model_dump(mode="json"),
                "workflow_revision": workflow.workflow_revision,
                "application_version": app.version if app else None,
                "request": values,
                "draft": draft.model_dump(mode="json"),
            }
        )
        return (
            {
                **self._context(tx, chat_id, job_id),
                "preview_token": token,
                "review_id": str(review_id),
                "draft": draft.model_dump(mode="json"),
                "findings": [
                    TypeAdapter(ManualFindingView).validate_python(f.model_dump(mode="json"))
                    for f in request.findings
                ],
                "unknowns": gaps,
                "reviewed_intakes": reviewed_intakes,
                "filled_identity_fields": filled_identity_fields,
            },
            draft,
            digest,
        )

    def preview(
        self,
        chat_id: UUID | str,
        job_id: UUID | str,
        request: ManualReviewInput,
    ) -> ManualReviewPreview:
        with self.jobs.repository.transaction(write=False) as tx:
            return self._preview(tx, chat_id, job_id, request)[0]

    def save(
        self,
        chat_id: UUID | str,
        job_id: UUID | str,
        body: ManualReviewSave,
    ) -> ManualReviewView:
        request = ManualReviewInput.model_validate(
            body.model_dump(exclude={"action_id", "preview_token"})
        )
        with self.jobs.repository.transaction() as tx:
            # Authorize the origin chat even on replay, without requiring current preview/version.
            job = self.jobs._load(tx, UUID(str(job_id)), UUID(str(chat_id)))
            digest = fingerprint(
                {"job_id": str(job.job_id), "request": request.model_dump(mode="json")}
            )
            all_reviews = tx.list(KIND, ManualReviewReceipt)
            for review in all_reviews:
                if (
                    review.action_id == body.action_id
                    or body.action_id in review.replayed_action_ids
                ):
                    if review.job_id != job.job_id or review.request_fingerprint != digest:
                        error(
                            "action_conflict",
                            "This action identity belongs to a different source review.",
                        )
                    return review_view(review)
            for review in all_reviews:
                if review.job_id == job.job_id and review.request_fingerprint == digest:
                    review.replayed_action_ids.append(body.action_id)
                    tx.put(KIND, review.review_id, review, review.application_id)
                    return review_view(review)
            preview, draft, _digest = self._preview(tx, chat_id, job_id, request)
            if preview["preview_token"] != body.preview_token:
                error(
                    "preview_conflict",
                    "The displayed preview changed; preview again before saving.",
                )
            if request.target_application_id:
                app = tx.application(request.target_application_id)
                state = tx.preparation(app.application_id)
                state.history.append(
                    {
                        "operation": KIND,
                        "review_id": preview["review_id"],
                        "actor": request.operator_kind,
                        "at": datetime.now(UTC).isoformat(),
                    }
                )
                version = tx.save_preparation(state, app.version, draft)
                application_id = app.application_id
            else:
                app = tx.create_application(draft)
                application_id, version = app.application_id, app.version
                state = tx.preparation(application_id)
                state.history.append(
                    {
                        "operation": KIND,
                        "review_id": preview["review_id"],
                        "actor": request.operator_kind,
                        "at": datetime.now(UTC).isoformat(),
                    }
                )
                tx.put("preparation", application_id, state, application_id)
            receipt = ManualReviewReceipt(
                review_id=UUID(preview["review_id"]),
                job_id=job.job_id,
                application_id=application_id,
                application_version=version,
                operator_kind=request.operator_kind,
                checked_on=request.checked_on,
                findings=request.findings,
                unknowns=preview["unknowns"],
                reviewed_intakes=[
                    ReviewedIntake.model_validate(item) for item in preview["reviewed_intakes"]
                ],
                target_identity_source=preview["target_identity_source"],
                operator_target=request.target,
                filled_identity_fields=preview["filled_identity_fields"],
                saved_at=datetime.now(UTC),
                action_id=body.action_id,
                request_fingerprint=digest,
                original_job_state=job.state,
                original_error_code=job.error_code,
            )
            tx.put(KIND, receipt.review_id, receipt, application_id)
            return review_view(receipt)
