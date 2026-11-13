"""Construct tools with argument errors that do not echo caller payloads."""

import json
from collections.abc import Callable
from typing import Any

from langchain_core.tools import StructuredTool
from pydantic import BaseModel

from study_abroad.application.preparation_contracts import PreparationError, PreparationFailure


def _invalid_arguments(_error: Exception) -> str:
    # LangChain's validation-error hook returns text, including for direct invoke.
    # Do not stringify ValidationError: it may contain applicant data or secrets.
    return PreparationFailure(
        error=PreparationError(
            code="invalid_arguments",
            message="Arguments do not match the input schema.",
        )
    ).model_dump_json()


class NormalizedStructuredTool(StructuredTool):
    """Direct callers and graph callers receive the same structured error payload."""

    def invoke(self, input, config=None, **kwargs):
        result = super().invoke(input, config=config, **kwargs)
        return json.loads(result) if isinstance(result, str) else result

    async def ainvoke(self, input, config=None, **kwargs):
        result = await super().ainvoke(input, config=config, **kwargs)
        return json.loads(result) if isinstance(result, str) else result


def make_tool(
    *,
    name: str,
    description: str,
    args_schema: type[BaseModel],
    func: Callable[..., Any],
) -> StructuredTool:
    """Keep infrastructure dependencies in closures, outside model arguments."""
    return NormalizedStructuredTool.from_function(
        func=func,
        name=name,
        description=description,
        args_schema=args_schema,
        infer_schema=False,
        handle_validation_error=_invalid_arguments,
    )
