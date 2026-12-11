"""Context-local permission checks for an owned provider invocation."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar

_guard: ContextVar[Callable[[], None] | None] = ContextVar("provider_execution_guard", default=None)


@contextmanager
def provider_execution(guard: Callable[[], None]) -> Iterator[None]:
    token = _guard.set(guard)
    try:
        yield
    finally:
        _guard.reset(token)


def check_execution() -> None:
    guard = _guard.get()
    if guard is not None:
        guard()
