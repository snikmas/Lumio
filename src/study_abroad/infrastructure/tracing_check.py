"""Read back synthetic traces through the current synchronous LangSmith API."""

import os
import time

from langsmith import APIConnectionError, APIStatusError, Langsmith
from langsmith.utils import (
    LangSmithAPIError,
    LangSmithAuthError,
    LangSmithConnectionError,
    LangSmithNotFoundError,
    LangSmithRateLimitError,
    LangSmithRequestTimeout,
)


class _IncompleteTrace(Exception):
    pass


class _VerificationFailure(ValueError):
    pass


def _failure(error):
    """Return a static diagnostic and retry policy, never raw SDK exception text."""
    status = error.status_code if isinstance(error, APIStatusError) else None
    if isinstance(error, LangSmithAuthError) or status in (401, 403):
        return "Access denied; check key permissions and workspace selection.", False
    if isinstance(error, LangSmithNotFoundError) or status == 404:
        return (
            "Project or trace is not visible; check project, region and workspace. "
            "The upload may still have succeeded.",
            True,
        )
    if isinstance(error, _IncompleteTrace):
        return "The uploaded root and child trace are not yet complete and successful.", True
    if isinstance(error, (APIConnectionError, LangSmithConnectionError, LangSmithRequestTimeout)):
        return "Network or proxy connection failed; check connectivity and proxy settings.", True
    if isinstance(error, (LangSmithAPIError, LangSmithRateLimitError)) or (
        status is not None and (status == 429 or status >= 500)
    ):
        return "LangSmith is temporarily unavailable or rate limited; retry later.", True
    if isinstance(error, ImportError):
        return "SDK transport dependencies are unavailable; run uv sync --locked.", False
    return "The SDK returned an unsupported response; check SDK and server compatibility.", False


def verify_trace(client, project, run_id, start_time):
    """Check the exact root and a completed direct child, with five visibility attempts."""
    identifier = str(run_id)
    project_id = None
    try:
        # The SDK resolves its environment credential. No profiles or secret files are read.
        with Langsmith(
            base_url=client.api_url,
            tenant_id=os.environ.get("LANGSMITH_WORKSPACE_ID"),
            timeout=2,
            max_retries=0,
        ) as api:
            for attempt in range(5):
                try:
                    if project_id is None:
                        project_id = str(client.read_project(project_name=project).id)
                    run = api.runs.retrieve(
                        identifier,
                        project_id=project_id,
                        start_time=start_time,
                        selects=["ID", "END_TIME", "STATUS"],
                    )
                    children = api.traces.list_runs(
                        identifier,
                        project_id=project_id,
                        selects=["ID", "END_TIME", "STATUS", "PARENT_RUN_IDS"],
                    )
                    if (
                        run.id != identifier
                        or run.end_time is None
                        or run.status != "SUCCESS"
                        or not any(
                            child.id != identifier
                            and child.parent_run_ids == [identifier]
                            and child.end_time is not None
                            and child.status == "SUCCESS"
                            for child in children.items or []
                        )
                    ):
                        raise _IncompleteTrace
                    url = api.runs.get_url(
                        identifier,
                        project_id=project_id,
                        trace_id=identifier,
                        start_time=start_time.isoformat(),
                    ).url
                    if not url:
                        raise _IncompleteTrace
                    return url
                except Exception as error:
                    message, retry = _failure(error)
                    if not retry or attempt == 4:
                        raise _VerificationFailure(
                            f"LangSmith trace read-back failed: {message}"
                        ) from None
                    time.sleep(1)
    except _VerificationFailure:
        raise
    except Exception as error:
        message, _ = _failure(error)
        raise ValueError(f"LangSmith trace read-back failed: {message}") from None
