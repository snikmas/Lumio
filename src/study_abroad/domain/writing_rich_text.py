"""Versioned writing structure and its lossless plain-text projection."""

import re
from itertools import groupby
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_WRITING_TEXT_CHARS = 20_000
# A nonempty run uses at least one character, and each block after the first uses an LF.
MAX_WRITING_STRUCTURE_ENTRIES = MAX_WRITING_TEXT_CHARS + 1


class RichTextRun(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    text: str = Field(max_length=MAX_WRITING_TEXT_CHARS)
    bold: bool = False
    italic: bool = False


class RichTextBlock(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    type: Literal["paragraph", "heading1", "heading2", "bullet", "ordered"]
    runs: list[RichTextRun] = Field(max_length=MAX_WRITING_TEXT_CHARS)


class RichText(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    schema_version: int = Field(ge=1, le=1)
    blocks: list[RichTextBlock] = Field(max_length=MAX_WRITING_STRUCTURE_ENTRIES)

    @model_validator(mode="after")
    def bounded_content(self) -> Self:
        entry_count = len(self.blocks)
        text_length = max(0, entry_count - 1)
        for block in self.blocks:
            entry_count += len(block.runs)
            if entry_count > MAX_WRITING_STRUCTURE_ENTRIES:
                raise ValueError("Too many writing blocks and runs.")
            text_length += sum(len(run.text) for run in block.runs)
            if text_length > MAX_WRITING_TEXT_CHARS:
                raise ValueError("Rich text exceeds the draft character limit.")
        return self

    @classmethod
    def from_text(cls, text: str) -> "RichText":
        return cls(
            schema_version=1,
            blocks=[
                RichTextBlock(type="paragraph", runs=[RichTextRun(text=line)] if line else [])
                for line in text.split("\n")
            ],
        )

    def as_text(self) -> str:
        return "\n".join("".join(run.text for run in block.runs) for block in self.blocks)

    def normalized(self) -> "RichText":
        """Apply writing's whitespace cleanup to physical lines and retain their source marks."""
        text = self.as_text()
        sources: list[tuple[int, RichTextRun | None]] = []
        for index, block in enumerate(self.blocks):
            for run in block.runs:
                sources.extend((index, run) for _ in run.text)
            if index < len(self.blocks) - 1:
                sources.append((index, None))  # The LF between blocks has no marks.

        start = 0
        lines: list[tuple[int, int, int]] = []
        for boundary in re.finditer(r"\r\n?|\n|\Z", text):
            content = text[start : boundary.start()].rstrip()
            end = start + len(content)
            if not lines:
                start = end - len(content.lstrip())
            # Keep at most one empty line between nonempty lines.
            if start < end or (lines and lines[-1][0] < lines[-1][1]):
                lines.append((start, end, boundary.end() - 1))
            start = boundary.end()
        if lines and lines[-1][0] == lines[-1][1]:
            lines.pop()

        segments: list[tuple[int, list[tuple[str, RichTextRun | None]]]] = []
        previous_separator = 0
        for start, end, separator in lines:
            index, _ = sources[start]
            if not segments or segments[-1][0] != index:
                segments.append((index, []))
            else:
                # Keep a newline inside the same block, using its original run's marks.
                segments[-1][1].append(("\n", sources[previous_separator][1]))
            segments[-1][1].extend(
                (text[position], sources[position][1]) for position in range(start, end)
            )
            previous_separator = separator

        blocks = []
        for index, characters in segments:
            runs = []
            for _, group in groupby(characters, key=lambda item: id(item[1])):
                part = list(group)
                value = "".join(character for character, _ in part)
                source = part[0][1]
                runs.append(
                    source.model_copy(update={"text": value})
                    if source is not None
                    else RichTextRun(text=value)
                )
            blocks.append(RichTextBlock(type=self.blocks[index].type, runs=runs))
        return RichText(schema_version=1, blocks=blocks)
