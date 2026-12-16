"""Context-local permission checks for an owned provider invocation."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from threading import Event

from study_abroad.infrastructure.providers.errors import ProviderError

_shutdown = Event()


def request_shutdown() -> None:
    _shutdown.set()


def reset_shutdown() -> None:
    _shutdown.clear()


_guard: ContextVar[Callable[[], None] | None] = ContextVar("provider_execution_guard", default=None)


@contextmanager
def provider_execution(guard: Callable[[], None]) -> Iterator[None]:
    token = _guard.set(guard)
    try:
        yield
    finally:
        _guard.reset(token)


def check_execution() -> None:
    if _shutdown.is_set():
        raise ProviderError("stopped", "Local shutdown requested; provider result is unconfirmed.")
    guard = _guard.get()
    if guard is not None:
        guard()
