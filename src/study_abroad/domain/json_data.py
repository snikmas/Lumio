"""Validated JSON boundaries for persisted and provider-owned wire data."""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, HttpUrl, JsonValue, TypeAdapter

type JsonObject = dict[str, JsonValue]
# Python-mode model snapshots retain UUIDs, URLs, decimals and timestamps.
type ModelValue = (
    None
    | bool
    | int
    | float
    | str
    | UUID
    | date
    | datetime
    | Decimal
    | HttpUrl
    | list[ModelValue]
    | dict[str, ModelValue]
)
type ModelData = dict[str, ModelValue]
_json_object = TypeAdapter(JsonObject)
_json_value = TypeAdapter(JsonValue)


def json_object(value: object) -> JsonObject:
    return _json_object.validate_python(value)


def json_value(value: object) -> JsonValue:
    return _json_value.validate_python(value)


def model_json(value: BaseModel) -> JsonObject:
    return json_object(value.model_dump(mode="json"))
