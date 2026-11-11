"""Construct tools with argument errors that do not echo caller payloads."""

import json
from collections.abc import Callable
from typing import Any

from langchain_core.tools import StructuredTool
from pydantic import BaseModel


def _invalid_arguments(_error: Exception) -> str:
    # LangChain's validation-error hook returns text, including for direct invoke.
    # Do not stringify ValidationError: it may contain applicant data or secrets.
    return json.dumps(
        {
            "ok": False,
            "error": {
                "code": "invalid_arguments",
                "message": "Arguments do not match this tool's input schema.",
            },
        }
    )


def make_tool(
    *,
    name: str,
    description: str,
    args_schema: type[BaseModel],
    func: Callable[..., Any],
) -> StructuredTool:
    """Keep infrastructure dependencies in closures, outside model arguments."""
    return StructuredTool.from_function(
        func=func,
        name=name,
        description=description,
        args_schema=args_schema,
        infer_schema=False,
        handle_validation_error=_invalid_arguments,
    )
