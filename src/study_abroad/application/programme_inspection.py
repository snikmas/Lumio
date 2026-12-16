"""Bounded live inspection orchestration, separate from saved applications.

The backend owns public fetching and extraction. This service checks provenance
and internal consistency; matching excerpts cannot establish semantic truth.
Ordinary inspection can reuse evidence for 24 hours. Preparation/review rechecks
must explicitly request ``refresh=True``.
"""

import hashlib
import json
import os
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Protocol, TypedDict
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    TypeAdapter,
    ValidationError,
    model_validator,
)

from study_abroad.application.eligibility_criteria import EligibilityCriterion
from study_abroad.application.inspection_assessment import assess_inspection
from study_abroad.application.preparation import preview_preparation
from study_abroad.application.preparation_contracts import (
    InspectionCoverage,
    intake_evidence_relation,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import ApplicationDraft, NonEmptyText, SourceMode


class ResearchFailureMetadata(TypedDict, total=False):
    previous_evidence_available: bool | None
    cached_evidence_stale: bool | None


class InspectionModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class RetrievedPage(InspectionModel):
    url: HttpUrl
    text: NonEmptyText
    checked_at: AwareDatetime

    @property
    def source_version(self) -> str:
        return hashlib.sha256(self.text.encode("utf-8")).hexdigest()


class ResearchResult(InspectionModel):
    draft: ApplicationDraft
    pages: list[RetrievedPage] = Field(min_length=1)
    warnings: list[NonEmptyText] = Field(default_factory=list)
    eligibility_rules: dict[UUID, EligibilityCriterion] = Field(default_factory=dict)

    @model_validator(mode="after")
    def rules_reference_requirements(self) -> "ResearchResult":
        if not self.eligibility_rules.keys() <= {r.requirement_id for r in self.draft.requirements}:
            raise ValueError("Eligibility rules must reference requirements in this draft.")
        return self


class ResearchBackend(Protocol):
    def research(self, source_url: str, intake: str | None) -> ResearchResult:
        """Fetch bounded public official sources and extract proposed records."""
        ...


class ResearchFailure(RuntimeError):
    """A public, sanitized backend failure with machine-readable metadata.

    Backends raise ``ResearchFailure("source_unavailable", "Official source is
    inaccessible.")`` with a fixed public message; never pass provider exception
    text, request payloads, credentials, or raw retrieved instructions.
    """

    def __init__(
        self, code: str, message: str, *, metadata: ResearchFailureMetadata | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.metadata = metadata or {}


class InspectionResult(InspectionModel):
    draft: ApplicationDraft
    provenance: JsonObject


class LiveProgrammeInspectionService:
    def __init__(
        self,
        backend: ResearchBackend,
        *,
        cache_path: Path | None = None,
        cache_namespace: str = "default",
        max_age: timedelta = timedelta(hours=24),
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        if max_age <= timedelta(0):
            raise ValueError("Evidence maximum age must be positive.")
        self.backend = backend
        self.cache_path = cache_path
        self.cache_namespace = TypeAdapter(NonEmptyText).validate_python(cache_namespace)
        self.max_age = max_age
        self.clock = clock
        self._cache: dict[str, ResearchResult] = {}

    def inspect(
        self,
        source_url: str,
        intake: str | None = None,
        *,
        refresh: bool = False,
        guard: Callable[[], None] | None = None,
    ) -> InspectionResult:
        url = str(TypeAdapter(HttpUrl).validate_python(source_url))
        if intake is not None:
            intake = TypeAdapter(NonEmptyText).validate_python(intake)
        policy = getattr(self.backend, "policy_identity", lambda: "legacy")()
        key = hashlib.sha256(
            json.dumps([self.cache_namespace, policy, url, intake]).encode()
        ).hexdigest()
        previous = self._load(key)
        now = self.clock()
        if previous is not None:
            self._validate(previous, url, intake, now, require_fresh=False)
            if not refresh and self._fresh(previous, now):
                return self._result(previous, intake, reused=True)
        try:
            try:
                if guard:
                    guard()
                guarded = getattr(self.backend, "research_guarded", None)
                candidate = (
                    guarded(url, intake, guard=guard)
                    if guard is not None and callable(guarded)
                    else self.backend.research(url, intake)
                )
                if guard:
                    guard()
                result = ResearchResult.model_validate(candidate)
                self._validate(result, url, intake, self.clock(), require_fresh=True)
            except ValidationError:
                raise ResearchFailure(
                    "invalid_research", "Research returned invalid structured records."
                ) from None
        except ResearchFailure as error:
            raise ResearchFailure(
                error.code,
                str(error),
                metadata={
                    **error.metadata,
                    "previous_evidence_available": previous is not None,
                    "cached_evidence_stale": (
                        not self._fresh(previous, now) if previous is not None else None
                    ),
                },
            ) from None
        self._store(key, result)
        return self._result(result, intake, reused=False)

    def _fresh(self, result: ResearchResult, now: datetime) -> bool:
        return all(timedelta(0) <= now - p.checked_at <= self.max_age for p in result.pages)

    def _validate(
        self,
        result: ResearchResult,
        url: str,
        intake: str | None,
        now: datetime,
        *,
        require_fresh: bool,
    ) -> None:
        draft = preview_preparation(result.draft)
        if str(draft.target.candidate_url) != url:
            raise ResearchFailure(
                "source_scope_mismatch", "Research returned another programme URL."
            )
        pages = {str(page.url): page for page in result.pages}
        if len(pages) != len(result.pages) or url not in pages:
            raise ResearchFailure(
                "missing_source", "Research must include the selected source page."
            )
        if intake_evidence_relation(draft.target.intake, intake) == "conflict":
            raise ResearchFailure(
                "source_intake_mismatch", "Research does not establish the requested intake."
            )
        if not draft.target.has_core_identity and (
            draft.preparation_state != "needs_target_clarification"
        ):
            raise ResearchFailure(
                "missing_scope", "Unknown target identity must remain provisional."
            )
        if not draft.evidence:
            raise ResearchFailure("missing_evidence", "Research returned no supporting evidence.")
        for evidence in draft.evidence:
            page = pages.get(str(evidence.url))
            if evidence.mode != SourceMode.LIVE:
                raise ResearchFailure(
                    "invalid_provenance", "Live research cannot reuse fixture evidence."
                )
            if (
                page is None
                or evidence.excerpt not in page.text
                or evidence.checked_at != page.checked_at
                or evidence.source_version != page.source_version
            ):
                raise ResearchFailure(
                    "unsupported_evidence", "Evidence must match retrieved content and provenance."
                )
        # These checks establish consistent declared scope, not semantic applicability.
        scopes = [e.applicable_scope for e in draft.evidence]
        scopes.extend(item.applicable_scope for item in draft.requirements)
        scopes.extend(item.applicable_scope for item in draft.fees)
        scopes.extend(item.applicable_scope for item in draft.scholarships)
        required = [draft.target.programme, draft.target.intake]
        if any(
            value and value.casefold() not in scope.casefold()
            for scope in scopes
            for value in required
        ):
            raise ResearchFailure(
                "missing_scope", "Evidence needs explicit programme and intake scope."
            )
        if require_fresh and not self._fresh(result, now):
            raise ResearchFailure("stale_evidence", "Retrieved evidence is stale or future-dated.")

    def _result(
        self, result: ResearchResult, intake: str | None, *, reused: bool
    ) -> InspectionResult:
        warnings = result.warnings + (
            ["Requested intake remains unestablished; this draft is provisional."]
            if intake is not None
            and intake_evidence_relation(result.draft.target.intake, intake) == "unestablished"
            else []
        )
        draft = result.draft.model_copy(deep=True)
        draft.source_gaps = list(
            dict.fromkeys(gap.strip() for gap in [*draft.source_gaps, *warnings] if gap.strip())
        )
        assessment = assess_inspection(draft, result.eligibility_rules)
        return InspectionResult(
            draft=preview_preparation(draft),
            provenance={
                "mode": "live",
                "reused": reused,
                "requested_intake": intake,
                "checked_at": min(p.checked_at for p in result.pages).isoformat(),
                "warnings": [value for value in warnings],
                "requirements_exhaustive": False,
                "validation_limit": "Provenance and structure checks do not prove semantic truth.",
                "coverage": InspectionCoverage(
                    scope="source_review",
                    fees=assessment.fee_status,
                    funding=assessment.funding_status,
                    applicant_eligibility="criteria_review_only",
                ).model_dump(mode="json"),
                "assessment": assessment.model_dump(mode="json"),
            },
        )

    def _load(self, key: str) -> ResearchResult | None:
        path = self._cache_file(key)
        if key in self._cache:
            return self._cache[key].model_copy(deep=True)
        if path is None:
            return None
        try:
            if path.stat().st_size > 4_000_000:
                raise ResearchFailure(
                    "cache_invalid", "Public evidence cache entry exceeds its limit."
                )
            result = ResearchResult.model_validate_json(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (ValidationError, UnicodeError):
            raise ResearchFailure(
                "cache_invalid", "Public evidence cache entry is invalid."
            ) from None
        except OSError:
            raise ResearchFailure(
                "cache_unavailable", "Public evidence cache is inaccessible."
            ) from None
        return result

    def _store(self, key: str, result: ResearchResult) -> None:
        try:
            self._write_cache(key, result)
        except OSError:
            raise ResearchFailure(
                "cache_unavailable", "Public evidence cache could not be written."
            ) from None
        self._cache[key] = result.model_copy(deep=True)

    def _write_cache(self, key: str, result: ResearchResult) -> None:
        if self.cache_path is not None:
            path = self._cache_file(key)
            assert path is not None
            self.cache_path.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(dir=self.cache_path, prefix=".evidence-")
            try:
                with os.fdopen(descriptor, "w", encoding="utf-8") as output:
                    output.write(result.model_dump_json())
                os.replace(temporary, path)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)

    def _cache_file(self, key: str) -> Path | None:
        if self.cache_path is None:
            return None
        path = self.cache_path / f"{key}.json"
        if any(part.is_symlink() for part in (path, *path.parents)):
            raise ResearchFailure(
                "cache_invalid", "Public evidence cache cannot use symbolic links."
            )
        return path
