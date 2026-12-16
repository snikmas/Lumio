"""Conservative checks for automatically compared rules and quoted financial values.

Only complete, unambiguous expressions are accepted. Unrecognized wording remains
unknown instead of being approximated with a different operator, field or currency.
"""

import re
import unicodedata
from decimal import Decimal

from study_abroad.application.eligibility_criteria import EligibilityCriterion, NumericCriterion
from study_abroad.domain.models import FeeEstimate, Money, ScholarshipBenefit

_NUMBER = r"(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?"
_FIELDS = {
    "ielts_overall": r"ielts(?: academic)? overall(?: score)?",
    "toefl_total": r"toefl(?: ibt)? (?:total|overall)(?: score)?",
    "age": r"(?:applicants? must be aged|age)",
}
_PERIODS = {
    "academic_year": r"\b(?:per (?:academic )?year|annually|annual)\b",
    "semester": r"\bper semester\b",
    "subject": r"\bper subject\b",
    "once": r"\b(?:once|one.time|single payment)\b",
    "programme": r"\b(?:entire|whole|full) (?:programme|program)\b",
}


def _normalized(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).replace("’", "'").split())


def _numeric_rule(excerpt: str) -> NumericCriterion | None:
    text = _normalized(excerpt).lower().rstrip(".").replace("≥", ">=").replace("≤", "<=")
    operator = r"at least|at most|no less than|no more than|>=|<=|minimum(?: of)?|maximum(?: of)?"
    for field, label in _FIELDS.items():
        patterns = (
            rf"{label}\s*(?:of\s+)?(?P<operator>{operator})\s*(?P<value>\d+(?:\.\d+)?)"
            r"(?: years(?: old)?)?(?: is required)?",
            rf"(?:a )?(?P<operator>minimum|maximum) {label}\s*(?:of|:|=)?\s*"
            r"(?P<value>\d+(?:\.\d+)?)(?: is required)?",
        )
        for pattern in patterns:
            match = re.fullmatch(pattern, text)
            if match is None:
                continue
            value = Decimal(match["value"])
            minimum = match["operator"] in {
                "at least",
                "no less than",
                ">=",
                "minimum",
                "minimum of",
            }
            return NumericCriterion.model_validate(
                {
                    "field": field,
                    "minimum": value if minimum else None,
                    "maximum": None if minimum else value,
                }
            )
    return None


def criterion_is_grounded(rule: EligibilityCriterion, excerpt: str) -> bool:
    if rule.kind == "numeric":
        return _numeric_rule(excerpt) == rule
    text = _normalized(excerpt).rstrip(".")
    if rule.field == "prior_qualification":
        match = re.fullmatch(
            r"[Aa] (bachelor|master|phd|secondary)(?:'s)? "
            r"(?:degree|qualification|diploma) is required",
            text,
            re.IGNORECASE,
        )
    else:
        category = "citizens" if rule.field == "nationality" else "residents"
        match = re.fullmatch(rf"Applicants must be {category} of ([A-Z]{{2}})", text)
    return match is not None and rule.accepted_values == [
        match[1].lower() if rule.field == "prior_qualification" else match[1]
    ]


def _money_expressions(excerpt: str) -> set[tuple[str, Decimal]]:
    text = _normalized(excerpt)
    values: set[tuple[str, Decimal]] = set()
    patterns = (
        rf"\b(?P<currency>[A-Z]{{3}})\s*(?P<amount>{_NUMBER})(?![\d,.])",
        rf"(?<![\d,.])(?P<amount>{_NUMBER})\s*(?P<currency>[A-Z]{{3}})\b",
    )
    for pattern in patterns:
        for match in re.finditer(pattern, text):
            values.add((match["currency"], Decimal(match["amount"].replace(",", ""))))
    return values


def _quantified_terms_are_unambiguous(excerpt: str) -> bool:
    return (
        re.search(
            r"\b(?:not|unless|except|between|up to|at least|at most|minimum|maximum)\b"
            r"|\bfrom\s+(?:[A-Z]{3}\s*)?\d",
            excerpt,
            re.IGNORECASE,
        )
        is None
    )


def _has_monetary_range(excerpt: str) -> bool:
    currency = r"(?<![A-Za-z])(?:[A-Z]{3}|[$€£¥])(?![A-Za-z])"
    amount = rf"{_NUMBER}(?:[kKmM])?"
    connector = r"(?:[-‐‑‒–—−~〜～/±…]|\.{2,3}|(?i:to|or|and))"
    patterns = (
        rf"{currency}\s*{amount}(?:\s*{currency})?\s*{connector}\s*"
        rf"(?:{currency}\s*)?{amount}",
        rf"{amount}\s*{currency}\s*{connector}\s*(?:{currency}\s*)?{amount}",
        rf"{amount}\s*{connector}\s*(?:{currency}\s*)?{amount}\s*{currency}",
    )
    return any(re.search(pattern, _normalized(excerpt)) is not None for pattern in patterns)


def _money_is_grounded(money: Money, excerpt: str) -> bool:
    if _has_monetary_range(excerpt) or not _quantified_terms_are_unambiguous(excerpt):
        return False
    expressions = _money_expressions(excerpt)
    if money.amount is None:
        return len(expressions) == 1 and next(iter(expressions))[0] == money.currency
    return expressions == {(money.currency, money.amount)}


def _period_is_grounded(period: str, excerpt: str) -> bool:
    periods = {
        key
        for key, pattern in _PERIODS.items()
        if re.search(pattern, _normalized(excerpt), re.IGNORECASE) is not None
    }
    return periods == {period}


def grounded_fee(fee: FeeEstimate, excerpt: str) -> FeeEstimate | None:
    if not _money_is_grounded(fee.money, excerpt) or not _period_is_grounded(fee.period, excerpt):
        return None
    year = fee.academic_year
    if year is not None and _normalized(year) not in _normalized(excerpt):
        year = None
    description = fee.description
    if _normalized(description).casefold() not in _normalized(excerpt).casefold():
        description = "Fee from the cited source"
    category = fee.student_category
    if _normalized(category).casefold() not in _normalized(excerpt).casefold():
        category = "Student category unknown; verify applicability."
    return fee.model_copy(
        update={
            "academic_year": year,
            "description": description,
            "student_category": category,
            "note": "Quoted amount and period checked; applicability and other costs "
            "remain unverified.",
        }
    )


def grounded_benefit(benefit: ScholarshipBenefit, excerpt: str) -> ScholarshipBenefit:
    supported = True
    if benefit.money is not None:
        supported = (
            _money_is_grounded(benefit.money, excerpt)
            and re.search(
                r"\b(?:stipend|grant|award|scholarship|benefit)\b", excerpt, re.IGNORECASE
            )
            is not None
        )
    elif benefit.tuition_percent is not None:
        percentages: set[Decimal] = set()
        for sentence in re.split(r"(?<=[.!?])\s+", _normalized(excerpt)):
            clause = sentence.rsplit(":", 1)[-1].strip().rstrip(".")
            match = re.fullmatch(
                r"(\d+(?:\.\d+)?)\s*%\s*(?:(?:of|off)\s+)?(?:the\s+)?"
                r"tuition(?: fees?)?(?: (?:discount|waiver|reduction))?",
                clause,
                re.IGNORECASE,
            )
            if match is not None:
                percentages.add(Decimal(match[1]))
        supported = percentages == {benefit.tuition_percent} and _quantified_terms_are_unambiguous(
            excerpt
        )
    elif _normalized(benefit.description).casefold() not in _normalized(excerpt).casefold():
        supported = False
    if not supported:
        return ScholarshipBenefit(
            description="Benefit value remains unknown; review the cited terms.", period=None
        )
    period = benefit.period
    if period is not None and not _period_is_grounded(period, excerpt):
        period = None
    description = benefit.description
    if _normalized(description).casefold() not in _normalized(excerpt).casefold():
        description = (
            "Sourced tuition percentage benefit"
            if benefit.tuition_percent is not None
            else "Sourced monetary benefit"
        )
    return benefit.model_copy(update={"period": period, "description": description})
