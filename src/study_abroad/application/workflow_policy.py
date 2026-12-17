"""Shared workflow policy, integrity hashes, and transaction contracts."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date, datetime, timedelta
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


_DEADLINE_TOPIC = re.compile(
    r"\b(?:deadlines?|closing date|closes?|apply by|applications? (?:due|end)|"
    r"submit(?:ted)? by|last day to apply)\b\s*(?:(?:is|on|by)\s*)?[:：–-]?\s*$"
    r"|(?:截止(?:时间|日期|日)?|申請期限|申请期限)\s*[为為是至于於]?\s*[:：]?\s*$",
    re.IGNORECASE,
)


_CLOSING_DATE = re.compile(
    r"(?<!\d)(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?!\d)"
    r"|\b([a-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b"
    r"|\b(\d{1,2})\s+([a-z]{3,9}),?\s+(\d{4})\b",
    re.IGNORECASE,
)


def deadline_day(source: SourceEvidence) -> date | None:
    """Only an unambiguous closing day can support applicant confirmation."""
    excerpt = source.excerpt
    if re.search(
        r"\b(?:unknown|unconfirmed|not (?:yet )?(?:been )?(?:published|announced|set)|"
        r"to be announced|tba|tbd|no|without|not|tentative|provisional)\b|"
        r"待定|未公布|尚未确定|没有|暂无|无截止|未设|不设|并非|不是|暂定",
        excerpt,
        re.IGNORECASE,
    ):
        return None
    matches = list(_CLOSING_DATE.finditer(excerpt))
    if len(matches) != 1:
        return None
    match = matches[0]
    if not _DEADLINE_TOPIC.search(excerpt[: match.start()]):
        return None
    if match[1]:
        try:
            return date(int(match[1]), int(match[2]), int(match[3]))
        except ValueError:
            return None
    day, month, year = (match[5], match[4], match[6]) if match[4] else match.group(7, 8, 9)
    for pattern in ("%d %B %Y", "%d %b %Y"):
        try:
            return datetime.strptime(f"{day} {month} {year}", pattern).date()
        except ValueError:
            continue
    return None


def deadline_source_needs_review(
    state: PreparationRecord, source: SourceEvidence | None, now: datetime
) -> bool:
    return (
        bool(state.refresh_error)
        or source is None
        or source.mode != SourceMode.LIVE
        or deadline_day(source) is None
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
