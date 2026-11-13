"""Candidate-only search contracts; source authority comes from fetched evidence."""

import re
from typing import Literal, Protocol
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field


class SearchModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, strict=True)


class SearchRequest(SearchModel):
    query: str = Field(min_length=1, max_length=128, pattern=r"\S")
    count: int = Field(default=3, ge=1, le=3)


class SearchCandidate(SearchModel):
    url: str = Field(min_length=1, max_length=4096)
    title: str | None = Field(default=None, max_length=500)


class SearchResponse(SearchModel):
    candidates: list[SearchCandidate] = Field(max_length=3)


class SearchService(Protocol):
    def search(self, request: SearchRequest) -> SearchResponse: ...
    def policy_identity(self) -> str: ...


class CandidateOutcome(SearchModel):
    origin: Literal["search", "link"]
    # Rejected URLs are omitted rather than retaining untrusted credential-bearing data.
    url: str | None = Field(default=None, max_length=4096)
    final_url: str | None = Field(default=None, max_length=4096)
    outcome: Literal["rejected", "duplicate", "fetched", "fetch_failed", "budget"]


class DiscoveryReport(SearchModel):
    integration: str = Field(default="none", max_length=120)
    attempted: bool = False
    outcome: Literal[
        "disabled", "unavailable", "success", "empty", "timeout", "invalid", "failed"
    ] = "disabled"
    candidate_count: int = Field(default=0, ge=0, le=3)
    fetched_count: int = Field(default=0, ge=0, le=4)
    fetch_attempts: int = Field(default=0, ge=0, le=7)
    duration_ms: int = Field(default=0, ge=0)
    candidates: list[CandidateOutcome] = Field(default_factory=list, max_length=33)


def discovery_query(
    source_url: str, intake: str | None, *, source_title: str = ""
) -> SearchRequest:
    """Use a public institution title, falling back to the selected hostname.

    Provider site-operator queries missed useful policy pages in the live trial.
    Search is discovery only: the fetcher still enforces exact configured hosts.
    Never include URL query/fragment data or arbitrary intake/applicant prose.
    """
    brand = source_title.rsplit("|", 1)[-1].strip()
    if not re.search(r"\b(university|college|institute|school)\b", brand, re.I):
        brand = urlsplit(source_url).hostname or ""
    # Public page titles are data, never authority or search operators.
    brand = " ".join(re.findall(r"[\w.-]+", brand))
    suffix = " English language requirements international admissions"
    return SearchRequest(query=brand[: 128 - len(suffix)] + suffix)
