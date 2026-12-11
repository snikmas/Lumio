"""Current profile and reusable preference projections."""

from typing import TypedDict

from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Qualification


class PreferencesView(TypedDict):
    version: int
    fields: JsonObject
    confirmed_at: str | None
    provenance: dict[str, str]


class CataloguePreferences(TypedDict):
    countries: list[str]
    qualification: Qualification | None
    subject: str | None
    intake: str | None


class ProfileView(TypedDict):
    version: int
    fields: JsonObject
    documents: list[JsonObject]
    confirmed_at: str | None
    extraction: JsonObject
