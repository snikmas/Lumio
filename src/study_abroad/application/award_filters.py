"""Filter awards using explicit provider facts before page selection."""

import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from functools import lru_cache
from typing import Literal

from study_abroad.domain.models import EvidenceState
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources.scholarship_details import ScholarshipDetail

type SavedAwardSource = tuple[str, str, str, str]

type Process = Literal["automatic", "application", "included", "unknown"]


@dataclass(frozen=True)
class AwardFilters:
    methods: frozenset[str] = frozenset()
    levels: frozenset[str] = frozenset()
    days: int | None = None
    known_level: bool = False
    stated_amount: bool = False
    international: bool = False
    saved: frozenset[str] | None = None
    saved_sources: frozenset[SavedAwardSource] | None = None
    sort: Literal["name", "deadline", "amount"] | None = None


def process(detail: ScholarshipDetail | None, method: str | None) -> Process:
    route = detail.reviewed_facts.get("application_route") if detail else None
    value = (route if isinstance(route, str) and route.strip() else method or "").strip().lower()
    if (
        "select the erasmus mundus scholarship category within the programme admission application."
        in value
        or value.startswith("declare prior undergraduate study in the admission form;")
        or value.startswith(
            "complete nankai admission application; no separate scholarship application."
        )
    ):
        return "included"
    if value.startswith("submit admission and scholarship applications "):
        return "application"
    if value in {
        "automatic",
        "application required: no",
        "no application required",
        "no application required. candidates are automatically considered.",
    }:
        return "automatic"
    if value in {
        "application required: yes",
        "application required: yes, apply",
        "an application is required for this scholarship.",
        "separate application",
    }:
        return "application"
    if value in {"included in admission application", "included in the admissions application"}:
        return "included"
    return "unknown"


@lru_cache(maxsize=32768)
def title_level(title: str) -> str | None:
    postgraduate = re.search(
        r"\b(master|msc|mba|mres|mphil|phd|doctor|doctoral|postgraduate|graduate)\b", title, re.I
    )
    bachelor = re.search(r"\b(bachelor|undergraduate|bsc|beng|ba|hons)\b", title, re.I)
    if bool(postgraduate) == bool(bachelor):
        return None
    return "postgraduate" if postgraduate else "bachelor"


def curated_levels(item: Opportunity) -> frozenset[str]:
    """Degree scope belongs to the award, independent of applicant eligibility."""
    award = item.scholarship
    if not award or award.evidence_state != EvidenceState.SUPPORTED:
        return frozenset()
    qualification = award.qualification or item.target.qualification
    if qualification:
        return frozenset({"bachelor" if qualification == "bachelor" else "postgraduate"})
    scope = award.applicable_scope.casefold()
    if re.search(r"\b(except|excluded?|excluding|ineligible|not|only for)\b", scope):
        return frozenset()
    levels: set[str] = set()
    if re.search(r"\b(bachelor|undergraduate)\b", scope):
        levels.add("bachelor")
    if re.search(r"\b(master|phd|doctoral|postgraduate|graduate)\b", scope):
        levels.add("postgraduate")
    return frozenset(levels)


def curated_deadline(item: Opportunity, today: date) -> date | None:
    if not item.catalogue:
        return None
    dates = [
        row.date
        for row in item.catalogue.deadlines
        if row.date
        and row.event in {"application", "funding_application"}
        and row.phase != "opening"
    ]
    return min((d for d in dates if d >= today), default=max(dates, default=None))


def stated_benefit(item: Opportunity) -> tuple[str, str, Decimal] | None:
    award = item.scholarship
    if not award or award.evidence_state != EvidenceState.SUPPORTED or len(award.benefits) != 1:
        return None
    benefit = award.benefits[0]
    if benefit.money and benefit.money.amount is not None and benefit.period:
        return benefit.money.currency, benefit.period, benefit.money.amount
    return None
