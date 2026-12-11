"""JSON envelope types shared by the protected browser route adapters."""

from collections.abc import Callable, Mapping
from typing import Literal, TypeGuard

from fastapi.responses import JSONResponse

from study_abroad.domain.json_data import JsonObject as JsonObject

type Respond = Callable[[Mapping[str, object]], JSONResponse]


def error_code(result: Mapping[str, object]) -> str | None:
    if result.get("ok"):
        return None
    error = result.get("error")
    if not isinstance(error, dict):
        return None
    code = error.get("code")
    return code if isinstance(code, str) else None


type DocumentKind = Literal["transcript", "language_test", "identity", "statement", "cv", "other"]


def supported_document_kind(value: str) -> TypeGuard[DocumentKind]:
    return value in {"transcript", "language_test", "identity", "statement", "cv", "other"}
