"""DeepSeek standalone Search API using OMP-owned authentication, no model fallback."""

import json
from pathlib import Path
from typing import NoReturn

from pydantic import JsonValue, ValidationError

from study_abroad.infrastructure.providers.deepseek import DeepSeekClient, _failure
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.sources.search import SearchRequest, SearchResponse
from study_abroad.infrastructure.tracing import trace_step


class DeepSeekSearch(DeepSeekClient):
    operation = "search"

    def __init__(self, *, ledger_path: Path, timeout_seconds: float = 30) -> None:
        if not 0 < timeout_seconds <= 30:
            raise ValueError("Search timeout must be at most 30 seconds.")
        super().__init__(ledger_path=ledger_path, timeout_seconds=timeout_seconds)

    def complete(self, **kwargs: JsonValue) -> NoReturn:
        raise ProviderError("invalid_provider_request", "Search accepts candidate queries only.")

    def policy_identity(self) -> str:
        return f"deepseek-search-v1:count3:bytes200000:allowance20000:timeout{self.timeout_seconds}"

    def search(self, request: SearchRequest) -> SearchResponse:
        request = SearchRequest.model_validate(request.model_dump())
        # No extracted applicant facts, source instructions, tools or model parameters.
        payload = json.dumps(
            {"query": request.query, "count": request.count, "need_content": False},
            ensure_ascii=False,
        )
        with trace_step("source.search", "retriever") as step:
            step.metadata["search_integration"] = "deepseek-search-v1"
            step.metadata["search_attempted"] = True
            raw = self._invoke_request(payload, len(payload.encode()))
            status = raw.get("search_status")
            if status is None:
                raise _failure(str(raw.get("error", "")).encode())
            if status == 402:
                raise ProviderError(
                    "provider_insufficient_funds", "DeepSeek search has insufficient funds."
                )
            if status == 401:
                raise ProviderError(
                    "provider_auth_unavailable", "DeepSeek search authentication failed."
                )
            if status in {408, 504}:
                raise ProviderError("search_timeout", "DeepSeek search timed out.")
            if status != 200:
                raise ProviderError("search_unavailable", "DeepSeek search is unavailable.")
            try:
                result = SearchResponse.model_validate({"candidates": raw.get("search")})
                if len(result.candidates) > request.count:
                    raise ValueError
            except (ValidationError, ValueError):
                raise ProviderError(
                    "invalid_search_output", "Search returned invalid candidates."
                ) from None
            step.outputs.update(
                search_outcome="success" if result.candidates else "empty",
                candidate_count=len(result.candidates),
                # Observed HTTP success, not a claimed monetary charge or cache hit.
                billable_search_requests=int(bool(result.candidates)),
            )
            return result
