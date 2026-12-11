"""Sanitized text output and access to the wrapped terminal stream."""

from typing import TextIO

from study_abroad.infrastructure.local_activity import safe_text


class SafeOutput:
    """Escape external terminal controls emitted by shared print-based controls."""

    def __init__(self, stream: TextIO) -> None:
        self.stream = stream

    def write(self, text: str) -> int:
        self.stream.write(safe_text(text))
        self.stream.flush()
        return len(text)

    def flush(self) -> None:
        self.stream.flush()


def terminal_stream(stream: TextIO | SafeOutput) -> TextIO:
    while isinstance(stream, SafeOutput):
        stream = stream.stream
    return stream
