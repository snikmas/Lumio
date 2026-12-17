"""Offline workspace archives with validated local storage contracts.

All application clients and workers must be stopped before backup. The launcher
and this module share a lock, but legacy/manual processes do not all use it.
An explicit stopped acknowledgement is therefore required, even when the lock is
free. SQLite snapshots include committed WAL data; cross-database consistency
depends on the stopped-workspace contract, not on pretending copies are atomic.

Archives contain private application/chat data, originals and fixed exports, without encryption.
Credentials, environment files, unregistered inbox files and process locks are
excluded. Unknown application state is refused rather than silently omitted.
"""

from __future__ import annotations

import ctypes
import errno
import fcntl
import hashlib
import json
import os
import re
import sqlite3
import stat
import tempfile
import time
import zipfile
from collections.abc import Iterator
from contextlib import ExitStack, closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import IO, TYPE_CHECKING, Literal, NotRequired, TypedDict
from uuid import UUID

from study_abroad.infrastructure.documents import (
    EXPORT_FORMATS,
    export_document_id,
    export_filename,
    registration_metadata,
)
from study_abroad.infrastructure.documents import (
    MAX_BYTES as MAX_DOCUMENT_BYTES,
)

if TYPE_CHECKING:
    from pydantic import JsonValue

    from study_abroad.domain.json_data import JsonObject
    from study_abroad.domain.workflow import Document

type ArchiveKind = Literal["sqlite", "original", "export", "registration", "public_evidence"]


class FileDigest(TypedDict):
    size: int
    sha256: str


class ArchiveEntry(FileDigest):
    kind: ArchiveKind


class ArchiveReceipt(TypedDict):
    files: int
    bytes: int
    consistency: NotRequired[str]


FORMAT = "lumio-offline-workspace-v1"
MANIFEST = "manifest.json"
LOCK = ".lumio-workspace.lock"
MAX_FILES = 10_000
MAX_BYTES = 4 * 1024**3
MAX_MEMBER_BYTES = 1024**3
DATABASES = frozenset(
    {
        "applications.sqlite3",
        "browser-actions.sqlite3",
        "preparation-checkpoints.sqlite3",
        "ai-settings.sqlite3",
        "writing.sqlite3",
        "assessments.sqlite3",
        "chats/sessions.sqlite3",
        "chats/checkpoints.sqlite3",
        "chats/terminal-activity.sqlite3",
    }
)
ORIGINAL = re.compile(r"originals/[a-fA-F0-9-]{36}\.(?:pdf|docx|jpg|jpeg|png)\Z")
EXPORT = re.compile(r"exports/[a-f0-9-]{36}\.(?:docx|pdf|txt)\Z")
RECOVERY = re.compile(r"\.registration-recovery/[a-fA-F0-9-]{36}\.json\Z")
CACHE = re.compile(r"programme-evidence/[a-f0-9]{64}\.json\Z")


class ArchiveError(ValueError):
    """A safe recovery precondition failed; no existing destination is replaced."""


def safe_path(path: Path | str) -> Path:
    """Reject symlink components without resolving through them."""
    path = Path(os.path.abspath(path))
    for part in (path, *path.parents):
        if part.is_symlink():
            raise ArchiveError("Symlink paths are not accepted.")
    return path


def _name(value: object) -> str:
    if not isinstance(value, str) or "\\" in value or "\x00" in value:
        raise ArchiveError("Invalid archive path.")
    parts = value.split("/")
    if not value or any(part in {"", ".", ".."} for part in parts):
        raise ArchiveError("Invalid archive path.")
    if PurePosixPath(value).is_absolute():
        raise ArchiveError("Invalid archive path.")
    return value


def _kind(name: str) -> ArchiveKind:
    _name(name)
    if name in DATABASES:
        return "sqlite"
    if ORIGINAL.fullmatch(name):
        return "original"
    if EXPORT.fullmatch(name):
        return "export"
    if RECOVERY.fullmatch(name):
        return "registration"
    if CACHE.fullmatch(name):
        return "public_evidence"
    raise ArchiveError("Unsupported workspace state; credentials and unrelated files are excluded.")


@contextmanager
def workspace_lock(workspace: Path | str, *, create: bool = False) -> Iterator[Path]:
    workspace = safe_path(workspace)
    if create:
        workspace.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not workspace.is_dir():
        raise ArchiveError("Select an existing workspace directory.")
    if workspace in {Path("/"), Path.home()} or (workspace / "pyproject.toml").exists():
        raise ArchiveError("Select a dedicated application workspace.")
    path = safe_path(workspace / LOCK)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        os.fchmod(fd, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ArchiveError(
                "Workspace is in use by the launcher or another recovery command."
            ) from None
        yield workspace
    finally:
        os.close(fd)


@contextmanager
def _legacy_locks(workspace: Path) -> Iterator[None]:
    """Also reject observed active manual workers/turns, without claiming completeness."""
    paths = [workspace / "research-worker.lock", workspace / ".gmail-connection.lock"]
    for directory in (
        workspace / "chats/locks",
        workspace / ".browser-action-locks",
        workspace / ".gmail-access",
        workspace / ".assessment-locks",
    ):
        safe_path(directory)
        if directory.is_dir():
            paths.extend(directory.glob("*.lock"))
    with ExitStack() as stack:
        for path in paths:
            safe_path(path)
            if not path.exists():
                continue
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            stack.callback(os.close, fd)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ArchiveError(
                    "A manual worker or chat turn still owns the workspace."
                ) from None
        yield


def _files(workspace: Path) -> list[tuple[str, Path, ArchiveKind]]:
    result: list[tuple[str, Path, ArchiveKind]] = []
    ignored = {
        LOCK,
        "research-worker.lock",
        ".gmail-installation",
        ".gmail-connection.lock",
        ".gmail-access",
        "inbox",
        "exports/.staging",
        ".registration-recovery/.staging",
        "chats/locks",
        ".browser-action-locks",
        ".assessment-locks",
        ".git",
        ".codex",
        ".aws",
        ".ssh",
        "auth.json",
        "credentials.json",
        "secrets",
    }
    directories = {"chats", "originals", "exports", ".registration-recovery", "programme-evidence"}

    def visit(directory: Path) -> None:
        for path in sorted(directory.iterdir()):
            name = path.relative_to(workspace).as_posix()
            # Do not open/stat credential files, even when someone put one here.
            if name in ignored or any(
                part.startswith(".env") for part in path.relative_to(workspace).parts
            ):
                continue
            if any(
                name == db + suffix for db in DATABASES for suffix in ("-wal", "-shm", "-journal")
            ):
                safe_path(path)
                if not path.is_file():
                    raise ArchiveError("SQLite sidecars must be regular files.")
                continue  # SQLite backup reads committed WAL itself.
            safe_path(path)
            if name in directories and path.is_dir():
                visit(path)
                continue
            if not path.is_file() or not stat.S_ISREG(path.stat().st_mode):
                raise ArchiveError("Workspace includes an unsupported file or directory.")
            kind = _kind(name)
            if path.stat().st_size > MAX_MEMBER_BYTES:
                raise ArchiveError("Workspace member exceeds the archive size limit.")
            result.append((name, path, kind))

    visit(workspace)
    if not result or len(result) > MAX_FILES:
        raise ArchiveError("Workspace is empty or exceeds the archive file-count limit.")
    return result


def _digest(path: Path) -> FileDigest:
    digest, size = hashlib.sha256(), 0
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            size += len(block)
            if size > MAX_MEMBER_BYTES:
                raise ArchiveError("Workspace member exceeds the archive size limit.")
            digest.update(block)
    return {"size": size, "sha256": digest.hexdigest()}


def _connect(path: Path, *, immutable: bool = False) -> sqlite3.Connection:
    options = "?mode=ro&immutable=1" if immutable else "?mode=ro"
    return sqlite3.connect(path.as_uri() + options, uri=True, timeout=2)


def _check_database(path: Path) -> None:
    try:
        with closing(_connect(path, immutable=True)) as db:
            if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise ArchiveError("Workspace database integrity check failed.")
            if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise ArchiveError("Workspace database has broken version or record references.")
    except sqlite3.Error:
        raise ArchiveError("Workspace database cannot be read as SQLite.") from None


def _validate_database(path: Path, name: str) -> None:
    from study_abroad.application.workspace_validation import InvalidRecord, validate_database

    try:
        validate_database(path, name)
    except InvalidRecord as error:
        raise ArchiveError(
            f"Workspace database {name} has invalid saved records ({error})."
        ) from None
    except (ValueError, sqlite3.Error):
        raise ArchiveError(
            f"Workspace database {name} has an unsupported schema or invalid saved records; "
            "repair the original workspace before recovery."
        ) from None


def _snapshot_database(source: Path, destination: Path) -> None:
    deadline = time.monotonic() + 30

    def progress(status: int, remaining: int, total: int) -> None:
        if time.monotonic() > deadline:
            raise ArchiveError("Database snapshot timed out; stop all clients and workers.")

    try:
        with closing(_connect(source)) as db, closing(sqlite3.connect(destination)) as target:
            db.backup(target, pages=256, progress=progress, sleep=0.1)
            if source.parent.name == "chats" and source.name in {
                "checkpoints.sqlite3",
                "sessions.sqlite3",
            }:
                # Older chat stores can already have stale text in unused space.
                # Rebuild only the offline copy so no free pages reach the archive.
                target.execute("VACUUM")
    except sqlite3.Error:
        raise ArchiveError(
            "Workspace database snapshot failed; stop all clients and workers."
        ) from None
    os.chmod(destination, 0o600)
    _check_database(destination)


def _copy_file(source: Path, destination: Path) -> None:
    fd = os.open(source, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "rb") as incoming:
        before = os.fstat(incoming.fileno())
        if not stat.S_ISREG(before.st_mode):
            raise ArchiveError("Only regular workspace files can be archived.")
        with destination.open("xb") as outgoing:
            os.chmod(destination, 0o600)
            _copy_stream(incoming, outgoing, min(before.st_size, MAX_MEMBER_BYTES))
        after = os.fstat(incoming.fileno())
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise ArchiveError(
                "Workspace files changed during backup; stop all clients and workers."
            )


def _copy_stream(incoming: IO[bytes], outgoing: IO[bytes], limit: int) -> None:
    copied = 0
    while block := incoming.read(min(1024 * 1024, limit - copied + 1)):
        copied += len(block)
        if copied > limit:
            raise ArchiveError("Archive member exceeds its declared size.")
        outgoing.write(block)


def _check_upload(directory: Path, action: UUID, document: Document, registered: bool) -> None:
    from study_abroad.application.document_registration import document_view, upload_payload
    from study_abroad.infrastructure.browser_actions import action_fingerprint

    payload = upload_payload(document.filename, document.kind, document.sha256)
    with closing(_connect(directory / "browser-actions.sqlite3", immutable=True)) as db:
        row = db.execute(
            "SELECT state, result FROM actions WHERE id=? AND scope='documents' "
            "AND operation='upload' AND fingerprint=?",
            (str(action), action_fingerprint(payload)),
        ).fetchone()
    if row is not None:
        state, result = row
        if state == "pending" and result is None:
            return
        if state == "done" and registered and isinstance(result, str):
            if json.loads(result) == {"ok": True, "data": document_view(document)}:
                return
    raise ArchiveError("The original has no matching upload receipt.")


def _document_records(
    directory: Path, manifest: dict[str, ArchiveEntry]
) -> list[tuple[str, JsonValue, bool]]:
    from study_abroad.application.document_registration import verify_same_original
    from study_abroad.domain.workflow import Document

    records: list[tuple[str, JsonValue, bool]] = []
    database = directory / "applications.sqlite3"
    if database.exists():
        with closing(_connect(database, immutable=True)) as db:
            if db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='workflow_records'"
            ).fetchone():
                columns = {row[1] for row in db.execute("PRAGMA table_info(workflow_records)")}
                record_id = "record_id" if "record_id" in columns else "NULL"
                records.extend(
                    (identifier, json.loads(payload), False)
                    for identifier, payload in db.execute(
                        f"SELECT {record_id}, payload FROM workflow_records WHERE kind='document'"
                    )
                )
    registered = {identifier: payload for identifier, payload, _ in records}
    upload_ids: set[UUID] = set()
    for name, entry in manifest.items():
        if entry["kind"] == "registration":
            try:
                document, action = registration_metadata(directory / name)
                key = document.document_id.hex
                if key in registered:
                    verify_same_original(Document.model_validate(registered[key]), document)
            except ValueError:
                raise ArchiveError("Invalid document recovery record.") from None
            if action is not None:
                if action in upload_ids or not database.exists():
                    raise ArchiveError("Invalid upload recovery request.")
                upload_ids.add(action)
                _check_upload(directory, action, document, key in registered)
            records.append((PurePosixPath(name).stem, document.model_dump(mode="json"), True))
    return records


def _export_link(identifier: str, record: JsonObject, recovery: bool) -> tuple[str, int]:
    try:
        draft_value = record["draft_id"]
        if not isinstance(draft_value, str):
            raise ValueError
        draft_id = UUID(draft_value)
        version, format = record["draft_version"], record["format"]
        edition = record["renderer_edition"]
        if (
            type(version) is not int
            or not 0 < version <= 2**63 - 1
            or not isinstance(format, str)
            or format not in EXPORT_FORMATS
        ):
            raise ValueError
        expected = export_document_id(draft_id, version, format)
        if (
            recovery
            or UUID(identifier) != expected
            or not isinstance(record["document_id"], str)
            or UUID(record["document_id"]) != expected
            or record["relative_path"] != f"exports/{expected}.{format}"
            or record["filename"] != export_filename(draft_id, version, format)
            or type(record["version"]) is not int
            or record["version"] != 1
            or record["kind"] != "statement"
            or record["mode"] != "local"
            or not isinstance(edition, str)
            or not re.fullmatch(r"[a-z][a-z0-9._-]{0,63}", edition)
        ):
            raise ValueError
    except (AttributeError, KeyError, TypeError, ValueError):
        raise ArchiveError("A generated export has invalid saved revision linkage.") from None
    return str(draft_id), version


def _documents(
    directory: Path, manifest: dict[str, ArchiveEntry], *, allow_unpublished_exports: bool = False
) -> set[str]:
    try:
        records = _document_records(directory, manifest)
    except (sqlite3.Error, json.JSONDecodeError, UnicodeDecodeError):
        raise ArchiveError("Stored document metadata cannot be validated.") from None
    exports: dict[str, tuple[str, int]] = {}
    originals: set[str] = set()
    for identifier, record, recovery in records:
        if not isinstance(record, dict):
            raise ArchiveError("Invalid stored document metadata.")
        metadata_version = record.get("metadata_version", 1)
        display_name = record.get("display_name")
        if (
            type(metadata_version) is not int
            or metadata_version < 1
            or (
                display_name is not None
                and (not isinstance(display_name, str) or not 0 < len(display_name.strip()) <= 200)
            )
        ):
            raise ArchiveError("Invalid stored document display metadata.")
        name = record.get("relative_path")
        export_fields = ("draft_id", "draft_version", "format", "renderer_edition")
        if any(record.get(field) is not None for field in export_fields):
            link = _export_link(identifier, record, recovery)
            if name in exports:
                raise ArchiveError("Duplicate generated export records.")
            assert isinstance(name, str)
            exports[name] = link
            kind = "export"
        elif not isinstance(name, str) or not ORIGINAL.fullmatch(name):
            raise ArchiveError("A document reference has an unsafe original path.")
        else:
            kind = "original"
            originals.add(name)
        entry = manifest.get(name)
        size = record.get("size")
        if (
            not entry
            or entry["kind"] != kind
            or entry["sha256"] != record.get("sha256")
            or type(size) is not int
            or not 0 < size <= MAX_DOCUMENT_BYTES
            or entry["size"] != size
        ):
            raise ArchiveError(f"A registered {kind} is missing or its checksum does not match.")
    orphan_originals = {
        name for name, entry in manifest.items() if entry["kind"] == "original"
    } - originals
    if orphan_originals:
        raise ArchiveError(
            "Unreferenced originals need recovery before backup or restore: "
            + ", ".join(sorted(orphan_originals))
            + ". Original files were preserved."
        )
    if exports:
        if "writing.sqlite3" not in manifest:
            raise ArchiveError("A generated export is missing its writing database.")
        try:
            with closing(_connect(directory / "writing.sqlite3", immutable=True)) as db:
                for link in set(exports.values()):
                    if not db.execute(
                        "SELECT 1 FROM revisions JOIN drafts ON drafts.id=revisions.draft_id "
                        "WHERE draft_id=? AND revisions.version=?",
                        link,
                    ).fetchone():
                        raise ArchiveError("A generated export has no matching saved revision.")
        except sqlite3.Error:
            raise ArchiveError("Generated export links could not be validated.") from None
    export_files = {name for name, entry in manifest.items() if entry["kind"] == "export"}
    unpublished = export_files - exports.keys()
    if unpublished and not allow_unpublished_exports:
        raise ArchiveError("Archive contains a generated file without a committed export row.")
    return unpublished


def backup(workspace: Path | str, archive: Path | str, *, stopped: bool = False) -> ArchiveReceipt:
    if stopped is not True:
        raise ArchiveError(
            "Stop ALL Lumio clients and workers, then pass --stopped to acknowledge offline backup."
        )
    archive = safe_path(archive)
    if archive.exists() or not archive.parent.is_dir():
        raise ArchiveError("Backup requires a new archive path in an existing directory.")
    with workspace_lock(workspace) as workspace, _legacy_locks(workspace):
        if archive.is_relative_to(workspace):
            raise ArchiveError("Store the backup outside its source workspace.")
        files = _files(workspace)
        with tempfile.TemporaryDirectory(prefix="lumio-snapshot-") as temporary:
            snapshot = Path(temporary)
            manifest: dict[str, ArchiveEntry] = {}
            for name, source, kind in files:
                destination = snapshot / name
                destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                if kind == "sqlite":
                    _snapshot_database(source, destination)
                else:
                    _copy_file(source, destination)
                manifest[name] = {**_digest(destination), "kind": kind}
            for name in _documents(snapshot, manifest, allow_unpublished_exports=True):
                # A crash can publish bytes immediately before rolling back the
                # workflow row. Only committed exports belong in the archive.
                del manifest[name]
            for name, entry in manifest.items():
                if entry["kind"] == "sqlite":
                    _validate_database(snapshot / name, name)
            if not manifest:
                raise ArchiveError("Workspace has no committed state to back up.")
            metadata = {
                "format": FORMAT,
                "created_at": datetime.now(UTC).isoformat(),
                "consistency": "offline-user-confirmed",
                "files": manifest,
            }
            metadata_bytes = json.dumps(metadata, sort_keys=True).encode("utf-8")
            if (
                len(metadata_bytes) > min(4 * 1024 * 1024, MAX_MEMBER_BYTES)
                or sum(entry["size"] for entry in manifest.values()) + len(metadata_bytes)
                > MAX_BYTES
            ):
                raise ArchiveError("Workspace and manifest exceed the archive size limit.")
            fd = os.open(
                archive, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600
            )
            try:
                with os.fdopen(fd, "wb") as stream:
                    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as output:
                        output.writestr(MANIFEST, metadata_bytes)
                        for name in manifest:
                            output.write(snapshot / name, name)
                    if stream.tell() > MAX_BYTES:
                        raise ArchiveError("Compressed archive exceeds its size limit.")
                    stream.flush()
                    os.fsync(stream.fileno())
            except BaseException:
                archive.unlink(missing_ok=True)  # Only the archive created by this call.
                raise
    return {
        "files": len(manifest),
        "bytes": sum(item["size"] for item in manifest.values()),
        "consistency": "offline-user-confirmed",
    }


def _manifest(source: zipfile.ZipFile) -> dict[str, ArchiveEntry]:
    infos = source.infolist()
    names = [info.filename for info in infos]
    if len(infos) > MAX_FILES + 1 or len(names) != len(set(names)) or names.count(MANIFEST) != 1:
        raise ArchiveError("Archive has duplicate entries or exceeds the file-count limit.")
    if sum(info.file_size for info in infos) > MAX_BYTES or any(
        info.file_size > MAX_MEMBER_BYTES for info in infos
    ):
        raise ArchiveError("Archive exceeds the uncompressed size limit.")
    for info in infos:
        _name(info.filename)
        kind = stat.S_IFMT(info.external_attr >> 16)
        if info.is_dir() or kind not in {0, stat.S_IFREG} or info.flag_bits & 1:
            raise ArchiveError(
                "Archive directories, links, special files and encryption are not accepted."
            )
    if source.getinfo(MANIFEST).file_size > 4 * 1024 * 1024:
        raise ArchiveError("Archive manifest exceeds its size limit.")
    metadata: JsonValue = json.loads(source.read(MANIFEST))
    if (
        not isinstance(metadata, dict)
        or metadata.get("format") != FORMAT
        or metadata.get("consistency") != "offline-user-confirmed"
    ):
        raise ArchiveError("Unsupported workspace archive format.")
    files = metadata.get("files")
    if not isinstance(files, dict) or not files or set(files) != set(names) - {MANIFEST}:
        raise ArchiveError("Archive members do not match its manifest.")
    result: dict[str, ArchiveEntry] = {}
    for name, entry in files.items():
        if not isinstance(entry, dict):
            raise ArchiveError("Invalid archive member metadata.")
        size, checksum = entry.get("size"), entry.get("sha256")
        if (
            entry.get("kind") != _kind(name)
            or type(size) is not int
            or size < 0
            or size != source.getinfo(name).file_size
            or not isinstance(checksum, str)
            or not re.fullmatch(r"[a-f0-9]{64}", checksum)
        ):
            raise ArchiveError("Invalid archive member metadata.")
        result[name] = {"size": size, "sha256": checksum, "kind": _kind(name)}
    return result


def _publish_restore(staging: Path, destination: Path) -> None:
    """Atomically publish a whole directory, including against a racing creator."""
    unsupported = "Restore needs Linux and a filesystem that supports exclusive rename."
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, "renameat2", None)
    if rename is None:
        raise ArchiveError(unsupported)
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    at_fdcwd, rename_noreplace = -100, 1  # Linux renameat2(2)
    if rename(at_fdcwd, os.fsencode(staging), at_fdcwd, os.fsencode(destination), rename_noreplace):
        error = ctypes.get_errno()
        if error == errno.EEXIST:
            raise ArchiveError("Restore requires a NEW workspace path; destination now exists.")
        if error in {errno.ENOSYS, errno.EINVAL, errno.EOPNOTSUPP}:
            raise ArchiveError(unsupported)
        raise ArchiveError(f"Restore could not publish the workspace: {os.strerror(error)}.")


def restore(archive: Path | str, destination: Path | str) -> ArchiveReceipt:
    archive, destination = safe_path(archive), safe_path(destination)
    if destination.exists() or not destination.parent.is_dir():
        raise ArchiveError(
            "Restore requires a NEW workspace path in an existing directory; "
            "existing directories are never overwritten."
        )
    if not archive.is_file() or archive.stat().st_size > MAX_BYTES:
        raise ArchiveError("Select a bounded workspace archive file.")
    try:
        with (
            zipfile.ZipFile(archive) as source,
            tempfile.TemporaryDirectory(
                prefix=".lumio-restore-", dir=destination.parent
            ) as temporary,
        ):
            files = _manifest(source)
            staging = Path(temporary) / "workspace"
            staging.mkdir(mode=0o700)
            for name, entry in files.items():
                target = staging / name
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                with source.open(name) as incoming, target.open("xb") as outgoing:
                    os.chmod(target, 0o600)
                    _copy_stream(incoming, outgoing, entry["size"])
                    outgoing.flush()
                    os.fsync(outgoing.fileno())
                if _digest(target) != {"size": entry["size"], "sha256": entry["sha256"]}:
                    raise ArchiveError("Archive checksum mismatch; restore was not published.")
                if entry["kind"] == "sqlite":
                    _check_database(target)
            _documents(staging, files)
            for name, entry in files.items():
                if entry["kind"] == "sqlite":
                    _validate_database(staging / name, name)
            _publish_restore(staging, destination)
    except (
        zipfile.BadZipFile,
        json.JSONDecodeError,
        UnicodeDecodeError,
        sqlite3.Error,
        KeyError,
        TypeError,
    ):
        raise ArchiveError(
            "Invalid or damaged workspace archive; no existing workspace was changed."
        ) from None
    return {"files": len(files), "bytes": sum(item["size"] for item in files.values())}
