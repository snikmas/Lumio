"""Local failure locations without exception messages, locals or applicant values."""

import logging
from types import TracebackType

logger = logging.getLogger(__name__)


def report_unexpected(operation: str, error: Exception) -> None:
    frames: list[str] = []
    trace: TracebackType | None = error.__traceback__
    while trace is not None:
        code = trace.tb_frame.f_code
        frames.append(f"{code.co_name}:{trace.tb_lineno}")
        trace = trace.tb_next
    logger.error(
        "Unexpected %s failure (%s); frames=%s",
        operation,
        type(error).__name__,
        " > ".join(frames),
    )
