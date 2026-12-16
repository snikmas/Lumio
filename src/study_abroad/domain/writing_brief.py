"""Explicit, local writing requirements; catalogue identity is resolved by the service."""

from typing import Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class WritingBrief(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    opportunity_id: str | None = Field(default=None, max_length=36)
    target_label: str = Field(min_length=1, max_length=200)
    kind: Literal["programme", "scholarship", "custom"]
    prompt: str = Field(min_length=1, max_length=8000)
    word_limit: int | None = Field(default=None, ge=1, le=20000, strict=True)
    limit_unit: Literal["words", "characters"] | None = None
    source_url: str = Field(default="", max_length=2000)

    @field_validator("prompt", "target_label")
    @classmethod
    def nonempty(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Enter the exact prompt and a target label.")
        return value

    @field_validator("source_url")
    @classmethod
    def public_url(cls, value: str) -> str:
        if value:
            parsed = urlsplit(value)
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or any(character.isspace() or ord(character) < 32 for character in value)
                or "\\" in value
            ):
                raise ValueError("Use an HTTP or HTTPS source URL without credentials.")
            _ = parsed.port
        return value

    @model_validator(mode="after")
    def target(self) -> Self:
        if self.opportunity_id is None:
            if self.kind != "custom":
                raise ValueError("Choose a catalogue target or an explicit custom target.")
        else:
            self.opportunity_id = str(UUID(self.opportunity_id))
        return self
