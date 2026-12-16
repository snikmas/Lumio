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


_LANGUAGE_TEST = re.compile(r"\b(?:ielts|toefl|pte|duolingo)\b|雅思|托福", re.I)
_CONDITION_HEADER = re.compile(
    r"\b(?:either|one of|any of|following tests|alternatives?)\b"
    r"|以下.*(?:之一|任一|择一)|任选|二选一|[:：]$",
    re.I,
)
_CONNECTOR = re.compile(
    r"^(?:[-*•]|\d+[.)])?\s*(?:or\b|alternatively\b|unless\b|except\b|however\b"
    r"|waivers?\b|exempt(?:ion)?\b|或者|或|除外|豁免|但|否则)",
    re.I,
)
_TRAILING_OR = re.compile(r"(?:\bor|或者|或)\s*[,，：:]?$", re.I)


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
    # Keep empty lines inside lists. An independent age or degree rule beside
    # a language score must not turn a supported score into an ambiguous one.
    language = _LANGUAGE_TEST.search(text[left:right]) is not None
    while left > 0:
        previous_end = len(text[:left].rstrip())
        if not previous_end:
            break
        previous_start = text.rfind("\n", 0, previous_end) + 1
        previous = text[previous_start:previous_end].strip()
        if _CONDITION_HEADER.search(previous):
            left = previous_start
            break
        if not (
            _CONNECTOR.search(text[left:right].lstrip())
            or _TRAILING_OR.search(previous)
            or (language and _LANGUAGE_TEST.search(previous))
        ):
            break
        left = previous_start
    while right < len(text):
        next_start = len(text) - len(text[right:].lstrip())
        if next_start == len(text):
            break
        following_end = text.find("\n", next_start)
        if following_end < 0:
            following_end = len(text)
        following = text[next_start:following_end]
        if not (
            _CONNECTOR.search(following)
            or _TRAILING_OR.search(text[left:right].rstrip())
            or (language and _LANGUAGE_TEST.search(following))
        ):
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
