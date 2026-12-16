"""Passive local preview of verified bytes from the document store."""

from __future__ import annotations

import re
import struct
from collections.abc import Iterator, Mapping
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal, Never
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile
from zlib import error as CompressionError

from study_abroad.application.writing_render import (
    WORD_NS,
    LocalRenderError,
    _read_output,
    _render_pdf,
    _run_local,
    _write_input,
)
from study_abroad.domain.writing_rich_text import (
    MAX_WRITING_TEXT_CHARS,
    RichText,
    RichTextBlock,
    RichTextRun,
)
from study_abroad.infrastructure.documents import MAX_BYTES

type BlockType = Literal["paragraph", "heading1", "heading2", "bullet", "ordered"]


MAX_PAGES = 100
MAX_XML_BYTES = 2 * 1024 * 1024
MAX_XML_NODES = 40_000
MAX_ZIP_ENTRIES = 256
MAX_CENTRAL_DIRECTORY = 128 * 1024
ZIP_END = struct.Struct("<4s4H2LH")
WORD = f"{{{WORD_NS}}}"
STRICT_WORD = "{http://purl.oclc.org/ooxml/wordprocessingml/main}"

# Only these elements can contribute to a faithful passive text preview.
# Known layout properties and editor markers may be discarded, but unfamiliar
# elements (including inside a hyperlink or properties) require the original.
_DOCX_CHILDREN = {
    "document": {"body"},
    "body": {"p", "sectPr"},
    "p": {"pPr", "r", "hyperlink", "bookmarkStart", "bookmarkEnd", "proofErr"},
    "hyperlink": {"r", "bookmarkStart", "bookmarkEnd", "proofErr"},
    "r": {"rPr", "t", "tab", "br", "cr", "lastRenderedPageBreak"},
    "pPr": {
        "pStyle",
        "numPr",
        "pageBreakBefore",
        "outlineLvl",
        "rPr",
        "spacing",
        "ind",
        "jc",
        "keepNext",
        "keepLines",
        "widowControl",
        "contextualSpacing",
    },
    "numPr": {"ilvl", "numId"},
    "rPr": {
        "rStyle",
        "rFonts",
        "b",
        "bCs",
        "i",
        "iCs",
        "color",
        "sz",
        "szCs",
        "lang",
        "noProof",
    },
    "sectPr": {"pgSz", "pgMar", "cols", "docGrid", "type"},
    "cols": {"col"},
}

# Pillow is an optional local system tool. Only pixels survive the round trip.
# The child has bounded address space and file size before opening the image.
_DECODE_IMAGE = """
import sys
import warnings
from PIL import Image

Image.MAX_IMAGE_PIXELS = 25_000_000
warnings.simplefilter('error', Image.DecompressionBombWarning)
path, kind = sys.argv[1:]
with Image.open(path, formats=[kind]) as image:
    width, height = image.size
    if not (0 < width <= 12000 and 0 < height <= 12000):
        sys.exit(1)
    image.verify()
with Image.open(path, formats=[kind]) as image:
    image.load()
    pixels = image.convert('RGBA' if 'transparency' in image.info or 'A' in image.mode else 'RGB')
    pixels.info.clear()
    pixels.thumbnail((1600, 1600))
    pixels.save('preview.png', 'PNG')
"""


class _PassiveXML(ET.TreeBuilder):
    def __init__(self) -> None:
        super().__init__()
        self.depth = 0
        self.nodes = 0

    def start(self, tag: str, attrs: dict[str, str]) -> ET.Element[str]:
        self.depth += 1
        self.nodes += 1
        if self.depth > 48 or self.nodes > MAX_XML_NODES or len(attrs) > 64:
            raise ValueError("The document XML exceeds the preview limits.")
        return super().start(
            tag.replace(STRICT_WORD, WORD, 1) if tag.startswith(STRICT_WORD) else tag,
            {
                key.replace(STRICT_WORD, WORD, 1) if key.startswith(STRICT_WORD) else key: value
                for key, value in attrs.items()
            },
        )

    def end(self, tag: str) -> ET.Element[str]:
        self.depth -= 1
        if tag.startswith(STRICT_WORD):
            tag = tag.replace(STRICT_WORD, WORD, 1)
        return super().end(tag)

    def doctype(self, *_: str | None) -> Never:
        # ElementTree calls this before resolving any declared entities.
        raise ValueError("Document XML declarations are unsupported.")


def _check_zip_directory(content: bytes) -> int:
    position = content.rfind(b"PK\x05\x06", max(0, len(content) - 65_557))
    if position < 0 or position + ZIP_END.size > len(content):
        raise ValueError("The document archive is incomplete.")
    _, disk, central_disk, disk_entries, entries, size, offset, comment_size = ZIP_END.unpack_from(
        content, position
    )
    if (
        disk
        or central_disk
        or disk_entries != entries
        or not 0 < entries <= MAX_ZIP_ENTRIES
        or size > MAX_CENTRAL_DIRECTORY
        or offset + size != position
        or position + ZIP_END.size + comment_size != len(content)
    ):
        raise ValueError("The document archive exceeds the preview limits.")
    return int(entries)


def _xml_part(archive: ZipFile, name: str) -> ET.Element[str] | None:
    try:
        entry = archive.getinfo(name)
    except KeyError:
        return None
    if not 0 < entry.file_size <= MAX_XML_BYTES or entry.flag_bits & 1:
        raise ValueError("The document XML exceeds the preview limits.")
    with archive.open(entry) as stream:
        data = stream.read(MAX_XML_BYTES + 1)
    if len(data) != entry.file_size:
        raise ValueError("The document XML size does not match.")
    return ET.fromstring(data, parser=ET.XMLParser(target=_PassiveXML()))


def _find(node: ET.Element[str] | None, path: str) -> ET.Element[str] | None:
    if node is None:
        return None
    return node.find("/".join(WORD + step for step in path.split("/")))


def _value(node: ET.Element[str] | None, path: str, attr: str = "val") -> str | None:
    match = _find(node, path)
    return match.get(WORD + attr) if match is not None else None


def _mark(node: ET.Element[str] | None, name: str, inherited: bool = False) -> bool:
    element = _find(node, name)
    if element is None:
        return inherited
    return element.get(WORD + "val") not in {"0", "false", "off"}


def _validate_docx_content(node: ET.Element[str]) -> None:
    kind = node.tag.removeprefix(WORD)
    if kind != "t" and node.text and node.text.strip(" \t\r\n"):
        raise ValueError("The document contains unsupported text.")
    if kind == "br" and node.get(WORD + "type") not in {None, "textWrapping", "page"}:
        raise ValueError("The document contains an unsupported break.")
    allowed = _DOCX_CHILDREN.get(kind, ())
    for child in node:
        if not child.tag.startswith(WORD) or child.tag.removeprefix(WORD) not in allowed:
            raise ValueError("The document contains unsupported content.")
        if child.tail and child.tail.strip(" \t\r\n"):
            raise ValueError("The document contains unsupported text.")
        _validate_docx_content(child)


def _style_map(styles: ET.Element[str] | None) -> dict[str | None, ET.Element[str]]:
    if styles is None or styles.tag != WORD + "styles":
        return {}
    return {node.get(WORD + "styleId"): node for node in styles.findall(WORD + "style")}


def _number(value: str | None) -> int | None:
    if value is not None and re.fullmatch(r"[+-]?[0-9]{1,10}", value.strip()):
        return int(value)
    return None


def _numbering_entries(
    root: ET.Element[str], tag: str, attr: str
) -> dict[int, ET.Element[str] | None]:
    entries: dict[int, ET.Element[str] | None] = {}
    for node in root.findall(WORD + tag):
        key = _number(node.get(WORD + attr))
        if key is not None:
            entries[key] = None if key in entries else node
    return entries


def _simple_level(
    abstract: ET.Element[str],
) -> tuple[Literal["ordered", "bullet"], int | None] | None:
    levels = abstract.findall(WORD + "lvl")
    tags = {child.tag.removeprefix(WORD) for child in abstract if child.tag.startswith(WORD)}
    if (
        len(tags) != len(abstract)
        or not tags <= {"nsid", "multiLevelType", "tmpl", "name", "lvl"}
        or len(levels) != 1
        or _number(levels[0].get(WORD + "ilvl")) != 0
        or _value(abstract, "multiLevelType") not in {None, "singleLevel"}
    ):
        return None

    fields = {}
    for child in levels[0]:
        kind = child.tag.removeprefix(WORD)
        if (
            not child.tag.startswith(WORD)
            or kind in fields
            or kind not in {"start", "numFmt", "lvlText", "suff", "lvlJc", "pPr", "rPr"}
        ):
            return None
        if kind in {"start", "numFmt", "lvlText", "suff"}:
            if set(child.attrib) != {WORD + "val"} or len(child):
                return None
        fields[kind] = child.get(WORD + "val")

    if fields.get("suff", "tab") != "tab":
        return None
    start = _number(fields.get("start"))
    if "start" in fields and start is None:
        return None
    if fields.get("numFmt") == "decimal" and fields.get("lvlText") == "%1.":
        return "ordered", start
    if fields.get("numFmt") == "bullet" and fields.get("lvlText") == "•":
        return "bullet", start
    return None


def _numbering_map(
    numbering: ET.Element[str] | None,
) -> tuple[dict[int, Literal["ordered", "bullet"]], set[str]]:
    if numbering is None or numbering.tag != WORD + "numbering":
        return {}, set()
    linked_styles = {
        value
        for node in numbering.iter(WORD + "pStyle")
        if (value := node.get(WORD + "val")) is not None
    }
    levels = {
        key: _simple_level(node)
        for key, node in _numbering_entries(numbering, "abstractNum", "abstractNumId").items()
        if node is not None
    }
    instances: dict[int, Literal["ordered", "bullet"]] = {}
    for identifier, node in _numbering_entries(numbering, "num", "numId").items():
        if identifier <= 0 or node is None or not len(node):
            continue
        reference = node[0]
        if (
            reference.tag != WORD + "abstractNumId"
            or len(reference)
            or set(reference.attrib) != {WORD + "val"}
        ):
            continue
        reference_id = _number(reference.get(WORD + "val"))
        definition = levels.get(reference_id) if reference_id is not None else None
        if definition is None:
            continue
        kind, start = definition
        # Lumio emits this exact start override for each ordered sequence. Level
        # overrides can change the format, label or restart rules and need the original.
        if len(node) == 2:
            override = node[1]
            if (
                override.tag != WORD + "lvlOverride"
                or _number(override.get(WORD + "ilvl")) != 0
                or len(override) != 1
                or override[0].tag != WORD + "startOverride"
                or len(override[0])
                or set(override[0].attrib) != {WORD + "val"}
                or _number(override[0].get(WORD + "val")) != 1
            ):
                continue
            start = 1
        elif len(node) != 1:
            continue
        if kind == "bullet" or start == 1:
            instances[identifier] = kind
    return instances, linked_styles


def _style_may_number(
    style_key: str | None, styles: Mapping[str | None, ET.Element[str]], linked_styles: set[str]
) -> bool:
    visited: set[str] = set()
    while style_key is not None:
        if style_key in visited or len(visited) >= 32:
            return True
        visited.add(style_key)
        style = styles.get(style_key)
        names = (style_key, _value(style, "name") or "")
        if (
            style_key in linked_styles
            or _find(style, "pPr/numPr") is not None
            or any(
                name.casefold().replace(" ", "").startswith(("listbullet", "listnumber"))
                for name in names
            )
        ):
            return True
        style_key = _value(style, "basedOn")
    return False


def _block_type(
    properties: ET.Element[str] | None,
    style_key: str | None,
    style: ET.Element[str] | None,
    numbers: Mapping[int, Literal["ordered", "bullet"]],
    style_numbering: bool,
) -> tuple[BlockType, int | None]:
    style_properties = _find(style, "pPr")
    heading: Literal["heading1", "heading2"] | None = None
    for paragraph_properties in (properties, style_properties):
        level = _value(paragraph_properties, "outlineLvl")
        if level in {"0", "1"}:
            heading = "heading1" if level == "0" else "heading2"
            break
    if heading is None:
        for name in (style_key, _value(style, "name")):
            key = (name or "").casefold().replace(" ", "")
            if key in {"heading1", "heading2"}:
                heading = "heading1" if key == "heading1" else "heading2"
                break

    direct = properties.findall(WORD + "numPr") if properties is not None else []
    if not direct:
        if style_numbering:
            raise ValueError("The document contains style-based numbering.")
        return heading or "paragraph", None
    if len(direct) != 1:
        raise ValueError("The document contains ambiguous numbering.")
    markers = direct[0]
    identifiers = markers.findall(WORD + "numId")
    levels = markers.findall(WORD + "ilvl")
    if len(identifiers) != 1 or len(levels) > 1:
        raise ValueError("The document contains ambiguous numbering.")
    identifier = _number(identifiers[0].get(WORD + "val"))
    if identifier == 0:
        return heading or "paragraph", None
    kind = numbers.get(identifier) if identifier is not None else None
    if (
        kind is None
        or heading is not None
        or (levels and _number(levels[0].get(WORD + "val")) != 0)
        or (not levels and style_numbering)
    ):
        raise ValueError("The document contains unsupported numbering.")
    return kind, identifier


def _inline_runs(paragraph: ET.Element[str]) -> Iterator[ET.Element[str]]:
    for element in paragraph:
        if element.tag == WORD + "r":
            yield element
        elif element.tag == WORD + "hyperlink":
            # Preserve visible labels only. No relationship is resolved or copied.
            yield from element.findall(WORD + "r")


def _paragraph_content(
    paragraph: ET.Element[str],
    styles: Mapping[str | None, ET.Element[str]],
    paragraph_style: ET.Element[str] | None,
) -> Iterator[RichTextRun | None]:
    paragraph_marks = _find(paragraph_style, "rPr")
    for run in _inline_runs(paragraph):
        properties = _find(run, "rPr")
        character_marks = _find(styles.get(_value(properties, "rStyle")), "rPr")
        bold = _mark(properties, "b", _mark(character_marks, "b", _mark(paragraph_marks, "b")))
        italic = _mark(properties, "i", _mark(character_marks, "i", _mark(paragraph_marks, "i")))
        parts = []
        for item in run:
            if item.tag == WORD + "t" and item.text:
                parts.append(item.text)
            elif item.tag == WORD + "tab":
                parts.append("\t")
            elif item.tag == WORD + "br" and item.get(WORD + "type") == "page":
                if parts:
                    yield RichTextRun(text="".join(parts), bold=bold, italic=italic)
                    parts.clear()
                yield None  # Page break
            elif item.tag in {WORD + "br", WORD + "cr"}:
                parts.append("\n")
        if parts:
            yield RichTextRun(text="".join(parts), bold=bold, italic=italic)


def _read_docx(content: bytes) -> tuple[RichText, set[int]]:
    entries = _check_zip_directory(content)
    with ZipFile(BytesIO(content)) as archive:
        names = archive.namelist()
        if len(names) != entries or len(set(names)) != entries:
            raise ValueError("The document archive has unsupported entries.")
        root = _xml_part(archive, "word/document.xml")
        if root is None or root.tag != WORD + "document" or len(root) != 1:
            raise ValueError("The document has no supported body.")
        _validate_docx_content(root)
        body = root[0]
        style_part = _xml_part(archive, "word/styles.xml")
        styles = _style_map(style_part)
        numbers, linked_styles = _numbering_map(_xml_part(archive, "word/numbering.xml"))

    style_numbering = {key: _style_may_number(key, styles, linked_styles) for key in styles}
    default_numbering = _find(style_part, "docDefaults/pPrDefault/pPr/numPr") is not None or any(
        style_numbering[key]
        for key, style in styles.items()
        if style.get(WORD + "type") == "paragraph"
        and style.get(WORD + "default") in {"true", "1", "on"}
    )

    blocks: list[RichTextBlock] = []
    page_breaks = set()
    pending_break = False
    ordered_ids = set()
    active_ordered_id = None
    for paragraph in body.findall(WORD + "p"):
        paragraph_properties = paragraph.findall(WORD + "pPr")
        if len(paragraph_properties) > 1:
            raise ValueError("The document contains ambiguous paragraph properties.")
        properties = paragraph_properties[0] if paragraph_properties else None
        key = _value(properties, "pStyle")
        style = styles.get(key)
        style_properties = _find(style, "pPr")
        if key not in style_numbering:
            style_numbering[key] = _style_may_number(key, styles, linked_styles)
        kind, number_id = _block_type(
            properties, key, style, numbers, default_numbering or style_numbering[key]
        )
        pending_break |= _mark(
            properties, "pageBreakBefore", _mark(style_properties, "pageBreakBefore")
        )
        start = len(blocks)
        runs = []
        inline_break = False
        for run in _paragraph_content(paragraph, styles, style):
            if run is not None:
                runs.append(run)
                continue
            if number_id is not None:
                raise ValueError("The document contains a page break inside a list item.")
            if runs:
                if pending_break and blocks:
                    page_breaks.add(len(blocks))
                blocks.append(RichTextBlock(type=kind, runs=runs))
                runs = []
            inline_break = True
            pending_break = True
        if runs or not inline_break:
            if pending_break and blocks:
                page_breaks.add(len(blocks))
            blocks.append(RichTextBlock(type=kind, runs=runs))
            pending_break = False
        if len(blocks) > start:
            # The writer creates an ordered list for each contiguous run of
            # ordered blocks. Each original ordered ID must map to one such run.
            ordered_id = number_id if kind == "ordered" else None
            if ordered_id != active_ordered_id:
                if ordered_id is not None:
                    if active_ordered_id is not None or ordered_id in ordered_ids:
                        raise ValueError("The document contains unsupported list continuation.")
                    ordered_ids.add(ordered_id)
                active_ordered_id = ordered_id
    document = RichText(schema_version=1, blocks=blocks)
    text = document.as_text()
    if not text.strip() or len(page_breaks) >= MAX_PAGES:
        raise ValueError("The document has no supported text within the preview limits.")
    return document, page_breaks


def _page_count(directory: Path, filename: str) -> int:
    info = directory / "info"
    with info.open("wb") as output:
        _run_local(directory, "/usr/bin/pdfinfo", filename, stdout=output)
    return _pdf_page_count(_read_output(info, 128 * 1024))


def _pdf_page_count(metadata: bytes) -> int:
    count = re.search(rb"^Pages:[ \t]+([0-9]{1,3})\r?$", metadata, re.MULTILINE)
    encrypted = re.search(rb"^Encrypted:[ \t]+yes\b", metadata, re.MULTILINE)
    if count is None or encrypted:
        raise LocalRenderError
    return int(count[1])


def _preview_image(directory: Path, filename: str, format: str) -> bytes:
    _run_local(directory, "/usr/bin/python3", "-I", "-c", _DECODE_IMAGE, filename, format)
    return _read_output(directory / "preview.png", 12 * 1024 * 1024)


def _preview_pdf(directory: Path, content: bytes, page: int) -> tuple[bytes, str, int]:
    tail = re.search(rb"startxref\s+(\d{1,10})\s+%%EOF\s*\Z", content[-1024:])
    if not content.startswith(b"%PDF-") or tail is None:
        raise LocalRenderError
    offset = int(tail[1])
    if not (
        0 < offset < len(content)
        and re.match(rb"(?:xref\s|\d+\s+\d+\s+obj\b)", content[offset : offset + 64])
    ):
        raise LocalRenderError
    _write_input(directory / "input.pdf", content)
    pages = _page_count(directory, "input.pdf")
    if not page <= pages <= MAX_PAGES:
        raise LocalRenderError
    _run_local(
        directory,
        "/usr/bin/pdftoppm",
        "-f",
        str(page),
        "-l",
        str(page),
        "-singlefile",
        "-scale-to",
        "1600",
        "-png",
        "input.pdf",
        "page",
    )
    return _preview_image(directory, "page.png", "PNG"), "image/png", pages


def preview_document(
    content: bytes,
    suffix: str,
    page: int = 1,
) -> tuple[bytes, str, int] | None:
    """Return a verified bitmap, its media type, and the page count, or None."""
    if type(page) is not int or not 1 <= page <= MAX_PAGES or not 0 < len(content) <= MAX_BYTES:
        return None
    suffix = suffix.lower().removeprefix(".")
    try:
        if suffix == "docx":
            document, page_breaks = _read_docx(content)
            content = _render_pdf(document, page_breaks=page_breaks)
            suffix = "pdf"
        elif suffix == "txt":
            text = content.decode("utf-8")
            if not text.strip() or len(text) > MAX_WRITING_TEXT_CHARS:
                return None
            content = _render_pdf(RichText.from_text(text))
            suffix = "pdf"
        with TemporaryDirectory(dir="/tmp", prefix="lumio-preview-") as temporary:
            directory = Path(temporary)
            if suffix == "pdf":
                return _preview_pdf(directory, content, page)
            if suffix in {"png", "jpg", "jpeg"} and page == 1:
                _write_input(directory / "input.image", content)
                format = "PNG" if suffix == "png" else "JPEG"
                return _preview_image(directory, "input.image", format), "image/png", 1
    except (
        LocalRenderError,
        OSError,
        ValueError,
        BadZipFile,
        ET.ParseError,
        RuntimeError,
        LookupError,
        CompressionError,
        EOFError,
    ):
        # All of these are local operational failures or invalid document data.
        # Never surface tool diagnostics, XML input or private paths.
        return None
    return None
