"""Narrow execution context for explicitly authorized background preparation."""

from contextlib import contextmanager
from contextvars import ContextVar

_owner = ContextVar("research_job_owner", default=None)


@contextmanager
def background_owner(workflow_id, check):
    token = _owner.set((workflow_id, check))
    try:
        yield
    finally:
        _owner.reset(token)


def background_owned(tx, workflow_id):
    owner = _owner.get()
    if owner is None or owner[0] != workflow_id:
        return False
    owner[1](tx)
    return True
