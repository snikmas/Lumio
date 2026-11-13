"""Owner-only permissions for application-owned local storage on POSIX."""

import os
import stat
import tempfile
from pathlib import Path

DIRECTORY_MODE = 0o700
FILE_MODE = 0o600

_SIDECAR_SUFFIXES = ("-journal", "-wal", "-shm")


def _reject_symlink(path: Path) -> None:
    absolute = path.absolute()
    if any(part.is_symlink() for part in (absolute, *absolute.parents)):
        raise ValueError("Symlink private storage paths are not accepted.")


def _unrelated_ancestor(path: Path) -> bool:
    resolved = path.resolve()
    return (
        resolved in {Path("/"), Path.home().resolve(), Path(tempfile.gettempdir()).resolve()}
        or Path.cwd().resolve().is_relative_to(resolved)
        or (resolved / "pyproject.toml").is_file()
        or (resolved / ".git").exists()
    )


def private_directory(path: Path) -> Path:
    """Create or tighten an explicit application-owned directory to 0700."""
    path = Path(path)
    _reject_symlink(path)
    if path.exists():
        if not path.is_dir():
            raise ValueError("A private storage directory path is not a directory.")
    else:
        missing = []
        current = path
        while not current.exists():
            missing.append(current)
            current = current.parent
        for directory in reversed(missing):
            directory.mkdir(exist_ok=True, mode=DIRECTORY_MODE)
            _reject_symlink(directory)
            os.chmod(directory, DIRECTORY_MODE)
    _reject_symlink(path)
    if not _unrelated_ancestor(path):
        os.chmod(path, DIRECTORY_MODE)
    return path


def private_file(path: Path) -> Path:
    """Create an explicit application-owned file, or tighten it, to 0600."""
    path = Path(path)
    _reject_symlink(path)
    if path.exists():
        if not path.is_file():
            raise ValueError("A private storage file path is not a regular file.")
    else:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        if hasattr(os, "O_NOFOLLOW"):
            flags |= os.O_NOFOLLOW
        try:
            descriptor = os.open(path, flags, FILE_MODE)
        except FileExistsError:
            # Another opener may have created the same application database.
            private_existing_file(path)
            return path
        try:
            os.fchmod(descriptor, FILE_MODE)
        finally:
            os.close(descriptor)
    private_existing_file(path)
    return path


def private_existing_file(path: Path) -> None:
    """Tighten an existing private file without following a symlink."""
    path = Path(path)
    _reject_symlink(path)
    # Closing any ordinary descriptor for a database inode releases the
    # process's POSIX locks, including locks owned by open SQLite connections.
    # Tighten permissions without opening another descriptor for that inode.
    try:
        if not stat.S_ISREG(path.stat(follow_symlinks=False).st_mode):
            raise ValueError("A private storage file path is not a regular file.")
        os.chmod(path, FILE_MODE, follow_symlinks=False)
    except FileNotFoundError:
        return  # SQLite can remove a transient sidecar between observations.


def private_sidecars(database: Path) -> None:
    """Keep transient SQLite journal/WAL files owner-only while they exist."""
    for suffix in _SIDECAR_SUFFIXES:
        private_existing_file(Path(f"{database}{suffix}"))
