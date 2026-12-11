"""Public catalogue context supplied by an explicit browser opener."""

from __future__ import annotations

from typing import TYPE_CHECKING, TypedDict
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.chat import ChatError
from study_abroad.domain.json_data import JsonObject

if TYPE_CHECKING:
    from study_abroad.application.discovery import DiscoveryService


class CatalogueReferenceView(TypedDict):
    opportunity_id: str
    title: str
    target: JsonObject
    filters: dict[str, str]


class CatalogueFilters(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    query: str = Field(default="", max_length=200)
    country: str = Field(default="", max_length=100)
    degree: str = Field(default="", max_length=100)
    subject: str = Field(default="", max_length=100)
    intake: str = Field(default="", max_length=100)
    funding: str = Field(default="", max_length=100)
    provider: str = Field(default="", max_length=100)
    benefit: str = Field(default="", max_length=100)


class CatalogueReference(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    opportunity_id: UUID
    filters: CatalogueFilters = Field(default_factory=CatalogueFilters)

    def resolve(self, discovery: DiscoveryService) -> CatalogueReferenceView:
        item = discovery.get(self.opportunity_id)
        if item.kind != "programme":
            raise ChatError("invalid_catalogue_reference", "Open the assistant from a programme.")
        return {
            "opportunity_id": str(item.opportunity_id),
            "title": item.name,
            "target": item.target.model_dump(mode="json"),
            "filters": self.filters.model_dump(exclude_defaults=True),
        }
