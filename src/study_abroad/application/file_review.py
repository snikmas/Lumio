"""Validated one-question file consent and bounded passive local extraction."""

from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Self
from uuid import UUID
from xml.etree import ElementTree as ET
from zipfile import BadZipFile
from zlib import error as CompressionError

from pydantic import BaseModel, ConfigDict, Field, model_validator

from study_abroad.agent.chat import ChatError
from study_abroad.application.document_preview import MAX_PAGES, _page_count, _read_docx
from study_abroad.application.writing_render import (
    LocalRenderError,
    _read_output,
    _run_local,
    _write_input,
)
from study_abroad.infrastructure.documents import MAX_BYTES

MAX_REVIEW_CHARS = 40_000


class ReviewDocument(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    document_id: UUID
    version: int = Field(ge=1, strict=True)


class FileReview(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    documents: list[ReviewDocument] = Field(min_length=1, max_length=3)
    route: str = Field(min_length=1, max_length=200, strict=True)
    approved_once: bool = Field(strict=True)

    @model_validator(mode="after")
    def unique_documents(self) -> Self:
        if not self.approved_once:
            raise ValueError("Approve this one question explicitly.")
        identifiers = [document.document_id for document in self.documents]
        if len(set(identifiers)) != len(identifiers):
            raise ValueError("Select each file only once.")
        return self


def extract_review_text(content: bytes, suffix: str) -> str:
    """No OCR: unsupported, empty, encrypted, oversized or complex files fail closed."""
    if not 0 < len(content) <= MAX_BYTES:
        raise ChatError("file_review_unsupported", "The file exceeds the supported review limits.")
    suffix = suffix.lower()
    try:
        if suffix == ".docx":
            document, _ = _read_docx(content)
            text = document.as_text()
        elif suffix == ".txt":
            text = content.decode("utf-8")
        elif suffix == ".pdf":
            if not content.startswith(b"%PDF-"):
                raise LocalRenderError
            with TemporaryDirectory(dir="/dev/shm", prefix="lumio-file-review-") as temporary:
                directory = Path(temporary)
                _write_input(directory / "input.pdf", content)
                if not 1 <= _page_count(directory, "input.pdf") <= MAX_PAGES:
                    raise LocalRenderError
                _run_local(
                    directory,
                    "/usr/bin/pdftotext",
                    "-enc",
                    "UTF-8",
                    "-nopgbrk",
                    "input.pdf",
                    "text",
                )
                text = _read_output(directory / "text", MAX_REVIEW_CHARS * 4).decode("utf-8")
        else:
            raise ChatError(
                "file_review_unsupported",
                "Images and scanned files need OCR, which is unavailable. "
                "Select a text PDF or supported DOCX, or enter the text manually.",
            )
        if not text.strip() or len(text) > MAX_REVIEW_CHARS:
            raise LocalRenderError
        return text
    except (
        LocalRenderError,
        OSError,
        ValueError,
        BadZipFile,
        NotImplementedError,
        ET.ParseError,
        CompressionError,
        EOFError,
    ):
        raise ChatError(
            "file_review_unsupported",
            "The file has no supported text within the review limits. OCR is unavailable; "
            "enter the text manually or select a text PDF or supported DOCX.",
        ) from None
