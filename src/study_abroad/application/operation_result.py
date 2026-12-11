"""Client-facing result envelope with a concrete operation-specific payload."""

from typing import NotRequired, TypedDict

from study_abroad.domain.json_data import JsonObject


class OperationResult[T](TypedDict):
    ok: bool
    data: NotRequired[T]
    error: NotRequired[JsonObject]
    kind: NotRequired[str]
    activated: NotRequired[bool]


def failure[T](code: str, message: str) -> OperationResult[T]:
    return {"ok": False, "error": {"code": code, "message": message}}
