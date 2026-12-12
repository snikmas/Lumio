"""Normalize explicit programme language tags without inferring missing evidence."""

from __future__ import annotations

import re
from collections.abc import Sequence


def filter_values(value: str | None) -> tuple[str, ...]:
    return tuple(part.strip() for part in (value or "").split(",") if part.strip())


_LANGUAGES = {
    "english": r"\benglish\b|\ben\b|英文|英语",
    "chinese": r"\bchinese\b|\bcn\b|中文|汉语",
    "french": r"\bfrench\b|法语",
    "german": r"\bgerman\b|德语",
    "japanese": r"\bjapanese\b|日语",
    "italian": r"\bitalian\b",
    "swedish": r"\bswedish\b",
    "finnish": r"\bfinnish\b",
    "dutch": r"\bdutch\b",
    "spanish": r"\bspanish\b",
    "portuguese": r"\bportuguese\b",
}
_BILINGUAL = {
    "中英双语": ("chinese", "english"),
    "中日双语": ("chinese", "japanese"),
    "中法双语": ("chinese", "french"),
}


def programme_languages(recorded: Sequence[str]) -> set[str]:
    """Only recognize language names in the source's language field."""
    result: set[str] = set()
    for tag in recorded:
        result.update(_BILINGUAL.get(tag, ()))
        result.update(name for name, pattern in _LANGUAGES.items() if re.search(pattern, tag, re.I))
    return result
