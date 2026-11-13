"""Candidate-only search contracts; source authority comes from fetched evidence."""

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


def discovery_query(source_url: str, intake: str | None) -> SearchRequest:
    """Seek a supporting university policy without sending applicant/chat facts.

    An institutional language policy may be undated. Intake and programme scope
    stay in extraction/validation, rather than biasing search to other dated courses.
    URL paths, query parameters, fragments and arbitrary intake prose are omitted.
    """
    host = urlsplit(source_url).hostname or ""
    prefix = f"site:{host} "
    if len(prefix) > 70:
        raise ValueError("Source hostname exceeds the discovery query limit.")
    return SearchRequest(query=prefix + '"English language requirements" international admissions')
