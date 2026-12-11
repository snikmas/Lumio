"""Shared workflow policy, integrity hashes, and transaction contracts."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta
from typing import Protocol
from uuid import UUID

from study_abroad.domain.models import (
    EvidenceState,
    SourceEvidence,
    SourceMode,
)
from study_abroad.domain.workflow import (
    Document,
    PreparationRecord,
    ReviewPackage,
)
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

type DocumentIntegrity = dict[UUID, tuple[Document | None, str | None]]
type EvidenceSignature = tuple[str, str, str, SourceMode]
type RuleSignature = tuple[
    tuple[str, str, EvidenceState, str, str | None], tuple[EvidenceSignature, ...]
]


class RefreshCallback(Protocol):
    def __call__(self, tx: WorkflowTransaction, code: str | None = None) -> None: ...


# Explicit administrative field allowlist. Applicant-written statements and
# cover letters are never generated, rewritten or translated here.
ADMINISTRATIVE_FIELDS = {
    "legal_name",
    "email",
    "nationality",
    "current_qualification",
    "graduation_date",
    "grade",
    "grading_scale",
    "language_test",
    "admission_reference",
}
HUMAN_STEPS = [
    "Applicant completes declarations of truth, signatures, payments and CAPTCHA when required.",
    "Applicant supplies their own personal statement or cover letter when required.",
]
SOURCE_MAX_AGE = timedelta(hours=24)


def deadline_source_needs_review(
    state: PreparationRecord, source: SourceEvidence | None, now: datetime
) -> bool:
    return (
        bool(state.refresh_error)
        or source is None
        or source.mode != SourceMode.LIVE
        or not timedelta(0) <= now - source.checked_at <= SOURCE_MAX_AGE
    )


def package_digest(package: ReviewPackage) -> str:
    content = package.model_dump(mode="json", exclude={"digest"})
    # Preserve hashes of stored packages from before source-gap metadata existed.
    # Nonempty gaps remain bound to the reviewed content.
    if not content["draft"]["source_gaps"]:
        content["draft"].pop("source_gaps")
    return hashlib.sha256(
        json.dumps(content, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
