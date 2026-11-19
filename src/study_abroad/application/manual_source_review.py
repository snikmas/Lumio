"""Local operator-entered public evidence, separate from automated research history.

No network or provider calls occur here. Previews are deterministic and read-only;
a save and its durable receipt share one immediate database transaction.
"""

import ipaddress
from datetime import UTC, date, datetime, time
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid5

from pydantic import (
    AwareDatetime,
    Field,
    HttpUrl,
    StringConstraints,
    field_validator,
    model_validator,
)

from study_abroad.application.preparation_contracts import (
    ContractModel,
    intake_identity,
    normalize_intake,
)
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.research_jobs import ResearchJobs, fingerprint
from study_abroad.application.target_resolution import normalized, target_matches
from study_abroad.domain.models import (
    ActionOwner,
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
from study_abroad.domain.workflow import Submission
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
    def valid_intake(cls, value):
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
    observed_intake: str | None = Field(default=None, max_length=100)

    @field_validator("observed_intake")
    @classmethod
    def valid_intake(cls, value):
        return normalize_intake(value) if value else None

    @model_validator(mode="after")
    def intake_field(self):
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
    def scope(self):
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
    request_fingerprint: str
    original_job_state: str
    original_error_code: str | None


def review_view(review):
    return review.model_dump(mode="json", exclude={"request_fingerprint", "action_id"})


def application_reviews(tx, application_id):
    return [
        review_view(r)
        for r in sorted(
            tx.list(KIND, ManualReviewReceipt, application_id), key=lambda r: r.saved_at
        )
    ]


def catalogue_target(job, source):
    """Reuse only an exact local catalogue selection or unique programme URL."""
    from study_abroad.infrastructure.sources.maintained_catalogue import entries

    records = [item for item in entries() if item.kind == "programme"]
    if job.opportunity_id:
        matches = [item for item in records if item.opportunity_id == job.opportunity_id]
        if len(matches) != 1 or str(matches[0].target.candidate_url) != source:
            error("scope_conflict", "The retained catalogue selection and official URL differ.")
    else:
        matches = [item for item in records if str(item.target.candidate_url) == source]
    if len(matches) != 1:
        return None
    target = matches[0].target.model_copy(deep=True)
    target.intake = job.request.intake
    return target


def error(code, message):
    raise PreparationWorkflowError(code, message)


class ManualSourceReviews:
    def __init__(self, workspace):
        self.jobs = ResearchJobs(workspace)

    def _load(self, tx, chat_id, job_id):
        job = self.jobs._load(tx, UUID(str(job_id)), UUID(str(chat_id)))
        workflow = tx.load(job.chat_id, job.workflow_id)
        if job.configuration.provider == "fixture":
            error(
                "manual_review_unavailable", "Manual review is for live official-source research."
            )
        eligible_failure = job.state in {"failed", "interrupted"} and job.error_code in {
            "source_access_denied",
            "source_timeout",
            "provider_timeout",
            "subscription_timeout",
            "source_network_error",
            "source_unavailable",
            "fetch_failed",
            "source_not_found",
        }
        provisional_saved = job.state == "completed" and workflow.result_application_id is not None
        if not eligible_failure and not provisional_saved:
            error(
                "manual_review_unavailable",
                "This job has no blocked or saved provisional review path.",
            )
        if workflow.request_revision != job.request_revision or workflow.request != job.request:
            error(
                "scope_conflict",
                "This retained job belongs to an earlier request; review the current attempt.",
            )
        if tx.active_job(job.workflow_id):
            error("job_conflict", "Wait for the active research attempt before reviewing sources.")
        reviews = [r for r in tx.list(KIND, ManualReviewReceipt) if r.job_id == job.job_id]
        proof = {i for i in (job.request.application_id, workflow.result_application_id) if i}
        proof.update(r.application_id for r in reviews)
        if len(proof) > 1:
            error("scope_conflict", "The retained job has conflicting application ownership.")
        app = tx.application(next(iter(proof))) if proof else None
        if (
            provisional_saved
            and app
            and app.draft.target.intake is not None
            and app.draft.requirements_complete
        ):
            error(
                "manual_review_unavailable",
                "This saved preparation does not need the provisional fallback.",
            )
        source = str(job.request.source_url or (app.draft.target.candidate_url if app else ""))
        host = (urlsplit(source).hostname or "").lower()

        def family(value):
            parts = value.split(".")
            width = (
                3
                if len(parts) >= 3
                and len(parts[-1]) == 2
                and parts[-2] in {"ac", "edu", "co", "com", "org", "net", "gov", "sch"}
                else 2
            )
            return ".".join(parts[-width:])

        allowed = {h for h in job.configuration.source_hosts if family(h) == family(host)}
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
        return job, workflow, app, source, sorted(allowed), reviews

    def _context(self, tx, chat_id, job_id):
        job, workflow, app, source, allowed, reviews = self._load(tx, chat_id, job_id)
        target = app.draft.target if app else None
        identity_source = "saved_application" if app else "operator_entered_unverified"
        if target is None:
            target = catalogue_target(job, source)
            if target:
                identity_source = "catalogue_selection"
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

    def context(self, chat_id, job_id):
        with self.jobs.repository.transaction(write=False) as tx:
            return self._context(tx, chat_id, job_id)

    def _preview(self, tx, chat_id, job_id, request):
        job, workflow, app, source, allowed, _reviews = self._load(tx, chat_id, job_id)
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
        filled_identity_fields = []
        if app:
            draft = app.draft.model_copy(deep=True)
            for key in ("institution", "programme", "qualification", "intake"):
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
            state = tx.preparation(app.application_id)
            submissions = tx.list("submission", Submission, app.application_id)
            if state.paused or any(
                s.state in {"dispatching", "outcome_unknown", "simulated_success"}
                for s in submissions
            ):
                error(
                    "application_conflict",
                    "Resume or reconcile the saved application before editing it.",
                )
            if state.archived or tx.pending_saved_refresh(app.application_id):
                error(
                    "application_conflict",
                    "The application is archived or has an unresolved saved refresh.",
                )
        else:
            trusted_target = catalogue_target(job, source)
            if trusted_target:
                for key in ("institution", "programme", "qualification"):
                    if normalized(getattr(trusted_target, key)) != normalized(
                        getattr(supplied, key)
                    ):
                        error(
                            "scope_conflict", "Keep the exact retained catalogue course identity."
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
                        candidate_url=source,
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
        reviewed_intakes = []
        applicability_gaps = []
        typed_exact_intake = bool(supplied.intake) and any(
            item.kind == "intake"
            and item.applicability == "exact_programme_intake"
            and intake_identity(item.observed_intake) == intake_identity(supplied.intake)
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
                and supplied.intake
                and intake_identity(finding.observed_intake) != intake_identity(supplied.intake)
            ):
                applicability_gaps.append(
                    "Observed official intake "
                    + finding.observed_intake
                    + " does not confirm the applicant-intended intake "
                    + supplied.intake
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
            if finding.kind == "intake":
                reviewed_intakes.append(
                    {
                        "intake": finding.observed_intake,
                        "applicability": finding.applicability,
                        "applicable_scope": finding.applicable_scope,
                        "evidence_id": str(evidence_id),
                        "applicant_intended_intake": supplied.intake,
                        "matches_applicant_intention": bool(supplied.intake)
                        and intake_identity(supplied.intake)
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
                "findings": [f.model_dump(mode="json") for f in request.findings],
                "unknowns": gaps,
                "reviewed_intakes": reviewed_intakes,
                "filled_identity_fields": filled_identity_fields,
            },
            draft,
            digest,
        )

    def preview(self, chat_id, job_id, request):
        with self.jobs.repository.transaction(write=False) as tx:
            return self._preview(tx, chat_id, job_id, request)[0]

    def save(self, chat_id, job_id, body):
        request = ManualReviewInput.model_validate(
            body.model_dump(exclude={"action_id", "preview_token"})
        )
        digest = fingerprint({"job_id": str(job_id), "request": request.model_dump(mode="json")})
        with self.jobs.repository.transaction() as tx:
            # Authorize the origin chat even on replay, without requiring current preview/version.
            job = self.jobs._load(tx, UUID(str(job_id)), UUID(str(chat_id)))
            all_reviews = tx.list(KIND, ManualReviewReceipt)
            for review in all_reviews:
                if review.action_id == body.action_id:
                    if review.job_id != job.job_id or review.request_fingerprint != digest:
                        error(
                            "action_conflict",
                            "This action identity belongs to a different source review.",
                        )
                    return review_view(review)
            for review in all_reviews:
                if review.job_id == job.job_id and review.request_fingerprint == digest:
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
                version = tx.save_preparation(state, request.expected_application_version, draft)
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
                reviewed_intakes=preview["reviewed_intakes"],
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
