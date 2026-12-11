"""Construct tools with argument errors that do not echo caller payloads."""

import json
from collections.abc import Callable
from typing import Literal

from langchain_core.messages import ToolCall, ToolMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, TypeAdapter

from study_abroad.agent.contracts import JsonObject
from study_abroad.application.preparation_contracts import PreparationFailure
from study_abroad.application.preparation_recovery import safe_error


def _invalid_arguments(_error: Exception) -> str:
    # LangChain's validation-error hook returns text, including for direct invoke.
    # Do not stringify ValidationError: it may contain applicant data or secrets.
    return PreparationFailure(error=safe_error("invalid_arguments")).model_dump_json()


class NormalizedStructuredTool(StructuredTool):
    """Direct callers and graph callers receive the same structured error payload."""

    def _to_args_and_kwargs(
        self, tool_input: str | JsonObject, tool_call_id: str | None
    ) -> tuple[tuple[str, ...], dict[str, object]]:
        schema = self.args_schema
        if isinstance(schema, type) and issubclass(schema, BaseModel) and not schema.model_fields:
            # LangChain skips validation for zero-field models and otherwise discards
            # forbidden arguments. Enforce our declared boundary before that fast path.
            schema.model_validate(tool_input)
        result: tuple[tuple[str, ...], dict[str, object]] = super()._to_args_and_kwargs(
            tool_input, tool_call_id
        )
        return result

    def invoke(
        self,
        input: str | JsonObject | ToolCall,
        config: RunnableConfig | None = None,
        **kwargs: object,
    ) -> JsonObject | ToolMessage:
        result = super().invoke(input, config=config, **kwargs)
        if isinstance(result, ToolMessage):
            return result
        return _RESULT.validate_python(json.loads(result) if isinstance(result, str) else result)

    async def ainvoke(
        self,
        input: str | JsonObject | ToolCall,
        config: RunnableConfig | None = None,
        **kwargs: object,
    ) -> JsonObject | ToolMessage:
        result = await super().ainvoke(input, config=config, **kwargs)
        if isinstance(result, ToolMessage):
            return result
        return _RESULT.validate_python(json.loads(result) if isinstance(result, str) else result)


_RESULT = TypeAdapter(JsonObject)


def make_tool[T](
    *,
    name: str,
    description: str,
    args_schema: type[BaseModel],
    func: Callable[..., T],
    validation_error_handler: Callable[[Exception], str] = _invalid_arguments,
    response_format: Literal["content", "content_and_artifact"] = "content",
) -> StructuredTool:
    """Keep infrastructure dependencies in closures, outside model arguments."""
    return NormalizedStructuredTool.from_function(
        func=func,
        name=name,
        description=description,
        args_schema=args_schema,
        infer_schema=False,
        handle_validation_error=validation_error_handler,
        response_format=response_format,
    )
