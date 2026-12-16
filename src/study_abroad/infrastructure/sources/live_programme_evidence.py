"""Exact passages and complete conditions at the public extraction boundary."""

import re
import unicodedata
from typing import Protocol

from study_abroad.application.programme_inspection import ResearchFailure, RetrievedPage


class CitationReference(Protocol):
    page_index: int
    excerpt: str | None
    line_start: int | None
    line_end: int | None


def exact_excerpt(citation: CitationReference, pages: list[RetrievedPage]) -> str:
    if citation.page_index >= len(pages):
        raise ResearchFailure("unsupported_evidence", "Citation references an unavailable page.")
    page = pages[citation.page_index]
    if citation.excerpt is not None:
        excerpt = citation.excerpt  # Compatibility with preserved exact-excerpt artifacts.
    else:
        lines = page.text.splitlines(keepends=True)
        start, end = citation.line_start, citation.line_end
        if start is None or end is None or end > len(lines) or end - start >= 40:
            raise ResearchFailure(
                "unsupported_evidence", "Citation references unavailable source lines."
            )
        excerpt = "".join(lines[start - 1 : end]).rstrip("\r\n")
    if not excerpt or len(excerpt) > 2000 or excerpt not in page.text:
        raise ResearchFailure(
            "unsupported_evidence", "Citation does not match a bounded source passage."
        )
    return excerpt


def text_supported(value: str, excerpt: str) -> bool:
    def normalized(text: str) -> str:
        return " ".join(unicodedata.normalize("NFKC", text).casefold().split())

    return normalized(value) in normalized(excerpt)


def condition_excerpt(citation: CitationReference, pages: list[RetrievedPage]) -> str:
    """Retain the full line and adjacent alternatives rather than a selected clause."""
    excerpt = exact_excerpt(citation, pages)
    text = pages[citation.page_index].text
    if text.count(excerpt) != 1:
        raise ResearchFailure("unsupported_evidence", "The condition passage is ambiguous.")
    start = text.index(excerpt)
    end = start + len(excerpt)
    left = text.rfind("\n", 0, start) + 1
    right = text.find("\n", end)
    if right < 0:
        right = len(text)
    continuation = re.compile(
        r"\b(?:or|alternatively|unless|except|however|waiver|exempt|ielts|toefl"
        r"|bachelor|master|phd|secondary|applicants?|age|minimum|maximum)\b"
        r"|或者|或|除外|豁免|但|否则",
        re.IGNORECASE,
    )
    # A selected second branch has to carry the preceding tests and their header too.
    while left > 0:
        previous_end = left - 1
        previous_start = text.rfind("\n", 0, previous_end) + 1
        previous = text[previous_start:previous_end].strip()
        if not (
            continuation.search(previous)
            or previous.endswith((":", "："))
            or re.search(
                r"\b(?:either|one of|any of|following tests|alternative)\b"
                r"|以下.*(?:之一|任一|择一)|任选|二选一",
                previous,
                re.IGNORECASE,
            )
        ):
            break
        left = previous_start
    while right < len(text):
        following_end = text.find("\n", right + 1)
        if following_end < 0:
            following_end = len(text)
        if not continuation.search(text[right + 1 : following_end].strip()):
            break
        right = following_end
    # A clipped condition must never be treated as a complete comparison rule.
    context = text[left:right].strip()
    if not context or len(context) > 2000:
        raise ResearchFailure("unsupported_evidence", "A complete bounded condition is required.")
    return context


def identity_supported(field: str, value: str, excerpt: str) -> bool:
    """Conservative identity grounding; this does not prove semantic applicability."""

    def normalized(text: str) -> str:
        return " ".join(unicodedata.normalize("NFKC", text).casefold().split())

    if field != "qualification":
        return normalized(value) in normalized(excerpt)
    tokens = re.sub(r"[^\w\s]", "", normalized(excerpt))
    labels = {
        "bachelor": ("bachelor", "bachelors", "bsc", "beng", "ba"),
        "master": ("master", "masters", "msc", "meng", "ma", "mba", "mcomp"),
        "phd": ("phd", "doctor", "doctoral", "doctorate"),
    }
    return any(re.search(rf"\b{label}\b", tokens) for label in labels.get(value, ()))
