"""Immutable local originals selected from a workspace inbox; no cloud processing."""

import hashlib
from pathlib import Path
from uuid import uuid4

from study_abroad.domain.workflow import Document

ALLOWED_SUFFIXES = {".pdf", ".docx", ".jpg", ".jpeg", ".png"}
MAX_BYTES = 20 * 1024 * 1024


class LocalDocumentStore:
    def __init__(self, workspace: Path):
        if workspace.is_symlink():
            raise ValueError("Document workspace cannot be a symlink.")
        self.workspace = workspace.resolve()
        self.inbox = self.workspace / "inbox"
        self.originals = self.workspace / "originals"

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

    def register(self, source: Path, *, kind: str, mode: str) -> Document:
        if self.originals.is_symlink():
            raise ValueError("Symlink original directories are not accepted.")
        source = self._safe(source, self.inbox)
        if source.suffix.lower() not in ALLOWED_SUFFIXES or not source.is_file():
            raise ValueError("Select a PDF, DOCX, JPEG or PNG from the workspace inbox.")
        if self.originals.exists() and len(list(self.originals.iterdir())) >= 100:
            raise ValueError("This workspace has reached its 100-original limit.")
        with source.open("rb") as stream:
            content = stream.read(MAX_BYTES + 1)
        if not content or len(content) > MAX_BYTES:
            raise ValueError("Document must contain 1 byte to 20 MiB.")
        document_id = uuid4()
        relative = f"originals/{document_id}{source.suffix.lower()}"
        document = Document(
            document_id=document_id,
            filename=source.name,
            relative_path=relative,
            sha256=hashlib.sha256(content).hexdigest(),
            size=len(content),
            kind=kind,
            mode=mode,
        )
        self.originals.mkdir(parents=True, exist_ok=True)
        destination = self._safe(self.workspace / relative, self.originals)
        with destination.open("xb") as stream:
            stream.write(content)
        return document

    def verify(self, document: Document) -> None:
        path = self._safe(self.workspace / document.relative_path, self.originals)
        try:
            with path.open("rb") as stream:
                content = stream.read(MAX_BYTES + 1)
        except OSError:
            raise ValueError("An attached original is missing or unreadable.") from None
        if len(content) != document.size or hashlib.sha256(content).hexdigest() != document.sha256:
            raise ValueError("An attached original changed; register its new version for review.")
