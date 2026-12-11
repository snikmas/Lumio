"""Serialized local writing records and deterministic feedback."""

from typing import TypedDict

from study_abroad.domain.json_data import JsonObject


class WritingCounts(TypedDict):
    paragraphs: int
    english_words: int
    han_characters: int


class WritingFeedback(TypedDict):
    method: str
    model_used: bool
    cloud_processing: bool
    counts: WritingCounts
    checks: list[str]
    review_prompts: list[str]
    limitations: str


class WritingRevision(TypedDict):
    version: int
    text: str
    kind: str
    created_at: str
    proposal_id: str | None
    rich_text: JsonObject


class RevisionSummary(TypedDict):
    version: int
    kind: str
    created_at: str
    proposal_id: str | None


class WritingProposal(TypedDict):
    proposal_id: str
    draft_id: str
    base_version: int
    text: str
    feedback: WritingFeedback
    status: str
    created_at: str
    decided_at: str | None
    before: str
    changed: bool
    stale: bool


class WritingView(TypedDict):
    draft_id: str
    title: str
    version: int
    created_at: str
    updated_at: str
    brief: JsonObject | None
    brief_version: int
    text: str
    english_words: int
    rich_text: JsonObject
    original: WritingRevision
    versions: list[RevisionSummary]
    proposal: WritingProposal | None


class WritingSummary(TypedDict):
    draft_id: str
    title: str
    version: int
    updated_at: str
    brief: JsonObject | None
    brief_version: int


class WritingListing(TypedDict):
    entries: list[WritingSummary]
    total_count: int
    next_offset: int | None
