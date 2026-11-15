"""Construct tools with argument errors that do not echo caller payloads."""

import json
from collections.abc import Callable
from typing import Any

from langchain_core.tools import StructuredTool
from pydantic import BaseModel

from study_abroad.application.preparation_contracts import PreparationFailure
from study_abroad.application.preparation_recovery import safe_error


def _invalid_arguments(_error: Exception) -> str:
    # LangChain's validation-error hook returns text, including for direct invoke.
    # Do not stringify ValidationError: it may contain applicant data or secrets.
    return PreparationFailure(error=safe_error("invalid_arguments")).model_dump_json()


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
    validation_error_handler: Callable[[Exception], str] = _invalid_arguments,
) -> StructuredTool:
    """Keep infrastructure dependencies in closures, outside model arguments."""
    return NormalizedStructuredTool.from_function(
        func=func,
        name=name,
        description=description,
        args_schema=args_schema,
        infer_schema=False,
        handle_validation_error=validation_error_handler,
    )
