"""Immutable local originals and fixed writing exports."""

import hashlib
import json
import os
import stat
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Literal
from uuid import UUID, uuid4, uuid5

from study_abroad.infrastructure.private_files import private_directory

if TYPE_CHECKING:
    from study_abroad.domain.workflow import Document

ALLOWED_SUFFIXES = {".pdf", ".docx", ".jpg", ".jpeg", ".png"}
MAX_BYTES = 20 * 1024 * 1024
EXPORT_FORMATS = {"docx", "pdf", "txt"}


def export_document_id(draft_id: UUID, version: int, format: str) -> UUID:
    return uuid5(draft_id, f"lumio-fixed-export:{version}:{format}")


def export_filename(draft_id: UUID, version: int, format: str) -> str:
    return f"draft-{draft_id}-v{version}.{format}"


@dataclass(frozen=True, repr=False)
class Upload:
    action_id: UUID
    filename: str
    content: bytes


def _sync_directory(directory: Path) -> None:
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _publish(temporary: Path, destination: Path, content: bytes) -> None:
    """Publish a complete file without replacing an existing original or journal."""
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb", closefd=False) as stream:
            os.fchmod(fd, 0o600)
            stream.write(content)
            stream.flush()
            os.fsync(fd)
        os.link(temporary, destination, follow_symlinks=False)
        _sync_directory(destination.parent)
    finally:
        os.close(fd)
        temporary.unlink(missing_ok=True)


def registration_metadata(path: Path) -> tuple["Document", UUID | None]:
    from study_abroad.domain.json_data import json_object
    from study_abroad.domain.workflow import Document

    payload = json_object(json.loads(path.read_bytes()))
    action = payload.pop("upload_action_id", None)
    if action is not None and not isinstance(action, str):
        raise ValueError("Invalid upload action ID.")
    document = Document.model_validate(payload)
    expected = f"originals/{document.document_id}{Path(document.filename).suffix.lower()}"
    if (
        path.stem != str(document.document_id)
        or document.relative_path != expected
        or Path(expected).suffix not in ALLOWED_SUFFIXES
        or document.format is not None
    ):
        raise ValueError("Recovery metadata does not match its original.")
    return document, UUID(action) if action is not None else None


class LocalDocumentStore:
    def __init__(self, workspace: Path) -> None:
        if workspace.is_symlink():
            raise ValueError("Document workspace cannot be a symlink.")
        self.workspace = workspace.resolve()
        self.inbox = self.workspace / "inbox"
        self.originals = self.workspace / "originals"
        self.exports = self.workspace / "exports"
        self.recovery = self.workspace / ".registration-recovery"

    def _safe(self, path: Path, directory: Path) -> Path:
        if directory.is_symlink() or path.is_symlink():
            raise ValueError("Symlink document paths are not accepted.")
        resolved = path.resolve()
        if not resolved.is_relative_to(directory.resolve()):
            raise ValueError("Document path is outside the approved workspace directory.")
        for parent in path.parents:
            if parent == self.workspace:
                break
            if parent.is_symlink():
                raise ValueError("Symlink document directories are not accepted.")
        return resolved

    def register(
        self,
        source: Path | Upload,
        *,
        kind: Literal["transcript", "language_test", "identity", "statement", "cv", "other"],
        mode: Literal["fixture", "local"],
    ) -> "Document":
        from study_abroad.domain.workflow import Document

        private_directory(self.workspace)
        if self.originals.is_symlink():
            raise ValueError("Symlink original directories are not accepted.")
        if isinstance(source, Upload):
            filename, content, action = source.filename, source.content, source.action_id
        else:
            source = self._safe(source, self.inbox)
            if not source.is_file():
                raise ValueError("Select a PDF, DOCX, JPEG or PNG from the workspace inbox.")
            filename, action = source.name, None
            with source.open("rb") as stream:
                content = stream.read(MAX_BYTES + 1)
        suffix = Path(filename).suffix.lower()
        if suffix not in ALLOWED_SUFFIXES or filename != Path(filename).name:
            raise ValueError("Select a PDF, DOCX, JPEG or PNG from the workspace inbox.")
        if self.originals.exists() and len(list(self.originals.iterdir())) >= 100:
            raise ValueError("This workspace has reached its 100-original limit.")
        if not content or len(content) > MAX_BYTES:
            raise ValueError("Document must contain 1 byte to 20 MiB.")
        document_id = uuid4()
        relative = f"originals/{document_id}{suffix}"
        document = Document(
            uploaded_at=datetime.now(UTC),
            document_id=document_id,
            filename=filename,
            relative_path=relative,
            sha256=hashlib.sha256(content).hexdigest(),
            size=len(content),
            kind=kind,
            mode=mode,
        )
        private_directory(self.originals)
        destination = self._safe(self.workspace / relative, self.originals)
        self.keep_registration_for_recovery(document, action)
        _publish(self._temporary(document), destination, content)
        return document

    def publish_export(self, document: "Document", content: bytes) -> None:
        """Run under the workflow write lock, before committing a new export row."""
        path = self.path_for(document)
        private_directory(self.exports)
        staging = private_directory(self.exports / ".staging")
        temporary = self._safe(staging / path.name, staging)
        temporary.unlink(missing_ok=True)
        fd = os.open(
            temporary,
            os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW,
            0o600,
        )
        try:
            with os.fdopen(fd, "wb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise ValueError("Generated export staging must be a regular file.")
                os.fchmod(stream.fileno(), 0o600)
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            # A previous crash can leave an unpublished file. A committed row
            # is checked by the caller before this method can ever replace it.
            os.replace(temporary, path)
            for directory in (self.exports, self.workspace):
                _sync_directory(directory)
        finally:
            temporary.unlink(missing_ok=True)

    def discard(self, document: "Document") -> None:
        """Remove only the copy created by this store for an unsaved document."""
        destination = self._safe(self.workspace / document.relative_path, self.originals)
        expected = self.originals / f"{document.document_id}{destination.suffix}"
        if destination != expected:
            raise ValueError("Refusing to remove a document outside its registered copy.")
        destination.unlink(missing_ok=True)

    def _temporary(self, document: "Document") -> Path:
        directory = private_directory(self.recovery / ".staging")
        return self._safe(directory / str(document.document_id), directory)

    def keep_registration_for_recovery(
        self, document: "Document", action_id: UUID | None = None
    ) -> None:
        directory = private_directory(self.recovery)
        target = self._safe(directory / f"{document.document_id}.json", directory)
        payload = document.model_dump(mode="json")
        if action_id is not None:
            payload["upload_action_id"] = str(action_id)
        _publish(self._temporary(document), target, json.dumps(payload).encode())
        _sync_directory(self.workspace)

    def pending_registrations(self) -> list[tuple["Document", UUID | None]]:
        if not self.recovery.exists():
            return []
        private_directory(self.recovery)
        return [
            registration_metadata(self._safe(path, self.recovery))
            for path in sorted(self.recovery.glob("*.json"))
        ]

    def registrations_to_recover(self) -> list["Document"]:
        return [document for document, _ in self.pending_registrations()]

    def clear_registration_recovery(self, document: "Document") -> None:
        self._temporary(document).unlink(missing_ok=True)
        path = self._safe(self.recovery / f"{document.document_id}.json", self.recovery)
        path.unlink(missing_ok=True)
        _sync_directory(self.recovery)

    def path_for(self, document: "Document") -> Path:
        if document.format is not None:
            assert document.draft_id is not None and document.draft_version is not None
            identifier = export_document_id(
                document.draft_id, document.draft_version, document.format
            )
            expected = f"exports/{identifier}.{document.format}"
            if (
                document.document_id != identifier
                or document.relative_path != expected
                or document.filename
                != export_filename(document.draft_id, document.draft_version, document.format)
            ):
                raise ValueError("The generated document link is invalid.")
            return self._safe(self.workspace / expected, self.exports)
        return self._safe(self.workspace / document.relative_path, self.originals)

    def read(self, document: "Document") -> bytes:
        path = self.path_for(document)
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(descriptor, "rb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise ValueError("A registered document must be a regular file.")
                content = stream.read(MAX_BYTES + 1)
        except OSError:
            raise ValueError("The registered document is missing or unreadable.") from None
        if len(content) != document.size or hashlib.sha256(content).hexdigest() != document.sha256:
            raise ValueError("The registered document no longer matches its saved checksum.")
        return content

    def verify(self, document: "Document") -> None:
        self.read(document)
