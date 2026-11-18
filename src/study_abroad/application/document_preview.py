"""Passive local preview of verified bytes from the document store."""

import re
import struct
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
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
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.nodes = 0

    def start(self, tag, attrs):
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

    def end(self, tag):
        self.depth -= 1
        if tag.startswith(STRICT_WORD):
            tag = tag.replace(STRICT_WORD, WORD, 1)
        return super().end(tag)

    def doctype(self, *_):
        # ElementTree calls this before resolving any declared entities.
        raise ValueError("Document XML declarations are unsupported.")


def _check_zip_directory(content):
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
    return entries


def _xml_part(archive, name):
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


def _find(node, path):
    if node is None:
        return None
    return node.find("/".join(WORD + step for step in path.split("/")))


def _value(node, path, attr="val"):
    match = _find(node, path)
    return match.get(WORD + attr) if match is not None else None


def _mark(node, name, inherited=False):
    element = _find(node, name)
    if element is None:
        return inherited
    return element.get(WORD + "val") not in {"0", "false", "off"}


def _validate_docx_content(node):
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


def _style_map(styles):
    if styles is None or styles.tag != WORD + "styles":
        return {}
    return {node.get(WORD + "styleId"): node for node in styles.findall(WORD + "style")}


def _numbering_map(numbering):
    if numbering is None or numbering.tag != WORD + "numbering":
        return {}
    definitions = {}
    for node in numbering.findall(WORD + "abstractNum"):
        identifier = node.get(WORD + "abstractNumId")
        for level in node.findall(WORD + "lvl"):
            if (
                level.get(WORD + "ilvl") != "0"
                or _find(level, "lvlPicBulletId") is not None
                or _value(level, "start") not in {None, "1"}
            ):
                continue
            fmt = _value(level, "numFmt")
            label = _value(level, "lvlText")
            if fmt == "bullet" and label in {None, "•", "●", "○", "◦", "▪", "\uf0b7"}:
                definitions[identifier] = "bullet"
            elif fmt == "decimal" and label in {None, "%1."}:
                definitions[identifier] = "ordered"
    instances = {}
    for number in numbering.findall(WORD + "num"):
        identifier = number.get(WORD + "numId")
        kind = definitions.get(_value(number, "abstractNumId"))
        if kind and not any(
            _find(override, "lvl") is not None or _value(override, "startOverride") != "1"
            for override in number.findall(WORD + "lvlOverride")
            if override.get(WORD + "ilvl") == "0"
        ):
            instances[identifier] = kind
    return instances


def _block_type(paragraph_properties, style_properties, style_key, style, numbers):
    for properties in (paragraph_properties, style_properties):
        level = _value(properties, "outlineLvl")
        if level in {"0", "1"}:
            return f"heading{int(level) + 1}"
        identifier = _value(properties, "numPr/numId")
        if identifier == "0":
            return "paragraph"
        if identifier is not None:
            kind = numbers.get(identifier)
            if kind is None or _value(properties, "numPr/ilvl") not in {None, "0"}:
                raise ValueError("The document contains unsupported numbering.")
            return kind
    for name in (style_key, _value(style, "name")):
        key = (name or "").casefold().replace(" ", "")
        if key in {"heading1", "heading2"}:
            return key
        if key.startswith("listbullet"):
            return "bullet"
        if key.startswith("listnumber"):
            return "ordered"
    return "paragraph"


def _inline_runs(paragraph):
    for element in paragraph:
        if element.tag == WORD + "r":
            yield element
        elif element.tag == WORD + "hyperlink":
            # Preserve visible labels only. No relationship is resolved or copied.
            yield from element.findall(WORD + "r")


def _paragraph_content(paragraph, styles, paragraph_style):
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


def _read_docx(content):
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
        styles = _style_map(_xml_part(archive, "word/styles.xml"))
        numbers = _numbering_map(_xml_part(archive, "word/numbering.xml"))

    blocks = []
    page_breaks = set()
    pending_break = False
    for paragraph in body.findall(WORD + "p"):
        properties = _find(paragraph, "pPr")
        key = _value(properties, "pStyle")
        style = styles.get(key)
        style_properties = _find(style, "pPr")
        kind = _block_type(properties, style_properties, key, style, numbers)
        pending_break |= _mark(
            properties, "pageBreakBefore", _mark(style_properties, "pageBreakBefore")
        )
        runs = []
        inline_break = False
        for run in _paragraph_content(paragraph, styles, style):
            if run is not None:
                runs.append(run)
                continue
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
    document = RichText(schema_version=1, blocks=blocks)
    text = document.as_text()
    if not text.strip() or len(page_breaks) >= MAX_PAGES:
        raise ValueError("The document has no supported text within the preview limits.")
    return document, page_breaks


def _page_count(directory, filename):
    info = directory / "info"
    with info.open("wb") as output:
        _run_local(directory, "/usr/bin/pdfinfo", filename, stdout=output)
    metadata = _read_output(info, 128 * 1024)
    count = re.search(rb"^Pages:[ \t]+([0-9]{1,3})\r?$", metadata, re.MULTILINE)
    encrypted = re.search(rb"^Encrypted:[ \t]+yes\b", metadata, re.MULTILINE)
    if count is None or encrypted:
        raise LocalRenderError
    return int(count[1])


def _preview_image(directory, filename, format):
    _run_local(directory, "/usr/bin/python3", "-I", "-c", _DECODE_IMAGE, filename, format)
    return _read_output(directory / "preview.png", 12 * 1024 * 1024)


def _preview_pdf(directory, content, page):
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
