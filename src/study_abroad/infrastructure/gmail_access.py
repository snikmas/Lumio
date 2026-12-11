"""Non-waiting cross-process Gmail dispatch gates; never hold a database lock for I/O."""

import fcntl
import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from study_abroad.infrastructure.private_files import private_directory


class GmailAccessBusy(ValueError):
    code = "gmail_access_busy"


@contextmanager
def access_gate(
    workspace: Path, name: str, *, exclusive: bool = False, required: bool = True
) -> Iterator[bool]:
    directory = private_directory(workspace / ".gmail-access")
    descriptor = os.open(
        directory / (name + ".lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600
    )
    acquired = False
    try:
        try:
            fcntl.flock(descriptor, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
            acquired = True
        except BlockingIOError:
            if required:
                raise GmailAccessBusy(
                    "A mail request is finishing. Try this action again shortly."
                ) from None
        yield acquired
    finally:
        os.close(descriptor)
