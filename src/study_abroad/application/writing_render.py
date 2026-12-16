"""Render fixed writing revisions with local, private document tools."""

from __future__ import annotations

import os
import re
import shutil
import signal
import stat
import subprocess
from collections.abc import Iterator, Mapping, Set
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import BinaryIO
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from pydantic import JsonValue

from study_abroad.agent.chat import ChatError
from study_abroad.application.writing_views import WritingRevision
from study_abroad.domain.writing_rich_text import MAX_WRITING_TEXT_CHARS, RichText, RichTextRun
from study_abroad.infrastructure.documents import MAX_BYTES

WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
ZIP_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
DEFAULT_CJK_FONT = "Noto Sans CJK SC"
DEFAULT_LATIN_FONT = "Liberation Sans"
OFFICE = "/usr/lib/libreoffice/program/soffice.bin"
OFFICE_KIT = Path(OFFICE).with_name("libmergedlo.so")
XML_INVALID = re.compile(r"[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")
CJK = re.compile(
    r"[\u1100-\u11ff\u2e80-\u31ff\u3400-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff"
    r"\uff00-\uffef\U0001b000-\U0001b2ff\U00020000-\U000323af]"
)

# The launcher runs after Landlock. Use a fresh process for rlimits and seccomp
# so the web server can safely run other requests while rendering.
_LOCAL_LAUNCHER = """
import ctypes
import errno
import os
import resource
import sys

os.umask(0o077)
for key, limit in (
    (resource.RLIMIT_AS, 1024 * 1024 * 1024),
    (resource.RLIMIT_FSIZE, 20 * 1024 * 1024),
    (resource.RLIMIT_CPU, 8),
    (resource.RLIMIT_NOFILE, 64),
    (resource.RLIMIT_CORE, 0),
):
    resource.setrlimit(key, (limit, limit))

seccomp = ctypes.CDLL('libseccomp.so.2')
seccomp.seccomp_init.argtypes = (ctypes.c_uint32,)
seccomp.seccomp_init.restype = ctypes.c_void_p
seccomp.seccomp_syscall_resolve_name.argtypes = (ctypes.c_char_p,)
seccomp.seccomp_rule_add.argtypes = (
    ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint,
)
seccomp.seccomp_load.argtypes = (ctypes.c_void_p,)
context = seccomp.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
if not context:
    sys.exit(1)
for name in (
    b'socket', b'socketcall', b'connect', b'io_uring_setup', b'ptrace',
    b'process_vm_readv', b'process_vm_writev', b'pidfd_getfd',
):
    number = seccomp.seccomp_syscall_resolve_name(name)
    if number >= 0 and seccomp.seccomp_rule_add(context, 0x50000 | errno.EPERM, number, 0):
        sys.exit(1)
if seccomp.seccomp_load(context):
    sys.exit(1)
os.execv(sys.argv[1], sys.argv[1:])
"""


class LocalRenderError(Exception):
    """A local tool or its bounded output was unavailable."""


def _run_local(
    directory: Path,
    *command: str,
    stdin: BinaryIO | None = None,
    stdout: BinaryIO | None = None,
    timeout: int = 10,
    office_tree: Path | None = None,
) -> None:
    read = "execute,read-file,read-dir"
    write = "write-file,remove-dir,remove-file,make-dir,make-reg,refer,truncate"
    rules = [
        f"--landlock-rule=path-beneath:{read}:/usr",
        f"--landlock-rule=path-beneath:{read},{write}:{directory}",
        "--landlock-rule=path-beneath:read-file,write-file:/dev/null",
        "--landlock-rule=path-beneath:read-file:/dev/urandom",
    ]
    for path in ("/etc/fonts", "/etc/libreoffice", "/var/cache/fontconfig"):
        if Path(path).is_dir():
            rules.append(f"--landlock-rule=path-beneath:read-file,read-dir:{path}")
    env = {
        "PATH": "/usr/bin",
        "LANG": "C.UTF-8",
        "HOME": str(directory),
        "TMPDIR": str(directory),
        "XDG_CONFIG_HOME": str(directory),
        "XDG_CACHE_HOME": str(directory),
        "XDG_RUNTIME_DIR": str(directory),
        "SAL_USE_VCLPLUGIN": "svp",
        "SAL_DISABLE_OPENCL": "1",
    }
    if office_tree is not None:
        rules.append(f"--landlock-rule=path-beneath:{read}:{office_tree}")
        env["LD_LIBRARY_PATH"] = str(office_tree / "program")
    try:
        with subprocess.Popen(
            [
                "/usr/bin/setpriv",
                "--no-new-privs",
                "--landlock-access=fs",
                *rules,
                "/usr/bin/python3",
                "-I",
                "-c",
                _LOCAL_LAUNCHER,
                *command,
            ],
            cwd=directory,
            env=env,
            stdin=subprocess.DEVNULL if stdin is None else stdin,
            stdout=subprocess.DEVNULL if stdout is None else stdout,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        ) as process:
            try:
                status = process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                raise LocalRenderError from None
            if status:
                raise LocalRenderError
    except OSError:
        raise LocalRenderError from None


def _read_output(path: Path, limit: int = MAX_BYTES) -> bytes:
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
                raise LocalRenderError
            data = stream.read(limit + 1)
    except OSError:
        raise LocalRenderError from None
    if not 0 < len(data) <= limit:
        raise LocalRenderError
    return data


def _write_input(path: Path, content: bytes) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(content)


def _word(tag: str, **attrs: str | int) -> ET.Element[str]:
    return ET.Element(f"w:{tag}", {f"w:{key}": str(value) for key, value in attrs.items()})


def _child(parent: ET.Element[str], tag: str, **attrs: str | int) -> ET.Element[str]:
    node = _word(tag, **attrs)
    parent.append(node)
    return node


def _word_part(tag: str) -> ET.Element[str]:
    node = _word(tag)
    node.set("xmlns:w", WORD_NS)
    return node


def _run_xml(paragraph: ET.Element[str], run: RichTextRun) -> None:
    element = _child(paragraph, "r")
    if run.bold or run.italic:
        properties = _child(element, "rPr")
        if run.bold:
            _child(properties, "b")
        if run.italic:
            _child(properties, "i")
    for part in re.split(r"(\r\n|[\r\n\t])", run.text):
        if part == "\t":
            _child(element, "tab")
        elif part in {"\r\n", "\n", "\r"}:
            _child(element, "br")
        elif part:
            text = _child(element, "t")
            text.set("xml:space", "preserve")
            text.text = part


def _styles(latin_font: str, cjk_font: str) -> ET.Element[str]:
    root = _word_part("styles")
    defaults = _child(_child(_child(root, "docDefaults"), "rPrDefault"), "rPr")
    _child(defaults, "rFonts", ascii=latin_font, hAnsi=latin_font, eastAsia=cjk_font)
    _child(defaults, "sz", val=22)
    _child(defaults, "lang", val="en-US", eastAsia="zh-CN")
    normal = _child(root, "style", type="paragraph", styleId="Normal", default=1)
    _child(normal, "name", val="Normal")
    _child(_child(normal, "pPr"), "spacing", after=140, line=276, lineRule="auto")

    for level, size in ((1, 36), (2, 28)):
        heading = _child(root, "style", type="paragraph", styleId=f"Heading{level}")
        _child(heading, "name", val=f"heading {level}")
        _child(heading, "basedOn", val="Normal")
        _child(heading, "next", val="Normal")
        paragraph = _child(heading, "pPr")
        _child(paragraph, "keepNext")
        _child(paragraph, "spacing", before=220, after=120)
        _child(paragraph, "outlineLvl", val=level - 1)
        run = _child(heading, "rPr")
        _child(run, "b")
        _child(run, "sz", val=size)
    return root


def _numbering(last_id: int, latin_font: str) -> ET.Element[str]:
    root = _word_part("numbering")
    for abstract_id, kind, label in ((0, "bullet", "•"), (1, "decimal", "%1.")):
        abstract = _child(root, "abstractNum", abstractNumId=abstract_id)
        _child(abstract, "multiLevelType", val="singleLevel")
        level = _child(abstract, "lvl", ilvl=0)
        _child(level, "start", val=1)
        _child(level, "numFmt", val=kind)
        _child(level, "lvlText", val=label)
        _child(level, "lvlJc", val="left")
        _child(_child(level, "pPr"), "ind", left=540, hanging=320)
        if kind == "bullet":
            _child(_child(level, "rPr"), "rFonts", ascii=latin_font, hAnsi=latin_font)
    for identifier in range(1, last_id + 1):
        number = _child(root, "num", numId=identifier)
        _child(number, "abstractNumId", val=int(identifier != 1))
        if identifier != 1:
            _child(_child(number, "lvlOverride", ilvl=0), "startOverride", val=1)
    return root


def _docx(
    document: RichText,
    latin_font: str = DEFAULT_LATIN_FONT,
    cjk_font: str = DEFAULT_CJK_FONT,
    *,
    page_breaks: Set[int] = frozenset(),
) -> bytes:
    root = _word_part("document")
    body = _child(root, "body")
    list_id = 1  # Shared bullet definition. Ordered sequences have distinct instances.
    previous_type = None
    for index, block in enumerate(document.blocks):
        paragraph = _child(body, "p")
        if block.type != "paragraph" or index in page_breaks:
            properties = _child(paragraph, "pPr")
            if block.type in {"heading1", "heading2"}:
                _child(properties, "pStyle", val=f"Heading{block.type[-1]}")
            if index in page_breaks:
                _child(properties, "pageBreakBefore")
            if block.type in {"bullet", "ordered"}:
                if block.type == "ordered" and previous_type != "ordered":
                    list_id += 1
                number = _child(properties, "numPr")
                _child(number, "ilvl", val=0)
                _child(number, "numId", val=1 if block.type == "bullet" else list_id)
        for run in block.runs:
            if XML_INVALID.search(run.text):
                raise ValueError("The draft contains characters unsupported by DOCX.")
            _run_xml(paragraph, run)
        previous_type = block.type
    section = _child(body, "sectPr")
    _child(section, "pgSz", w=11906, h=16838)
    _child(
        section,
        "pgMar",
        top=1134,
        right=1134,
        bottom=1134,
        left=1134,
        header=567,
        footer=567,
        gutter=0,
    )

    word_type = "application/vnd.openxmlformats-officedocument.wordprocessingml"
    parts = {
        "document": root,
        "styles": _styles(latin_font, cjk_font),
        "numbering": _numbering(list_id, latin_font),
    }
    types = ET.Element("Types", xmlns=CONTENT_TYPES_NS)
    ET.SubElement(
        types,
        "Default",
        Extension="rels",
        ContentType="application/vnd.openxmlformats-package.relationships+xml",
    )
    for part in parts:
        content_type = "document.main" if part == "document" else part
        ET.SubElement(
            types,
            "Override",
            PartName=f"/word/{part}.xml",
            ContentType=f"{word_type}.{content_type}+xml",
        )
    package = ET.Element("Relationships", xmlns=ZIP_REL_NS)
    ET.SubElement(
        package,
        "Relationship",
        Id="rId1",
        Type=f"{OFFICE_REL_NS}/officeDocument",
        Target="word/document.xml",
    )
    relationships = ET.Element("Relationships", xmlns=ZIP_REL_NS)
    for identifier, name in enumerate(("styles", "numbering"), start=1):
        ET.SubElement(
            relationships,
            "Relationship",
            Id=f"rId{identifier}",
            Type=f"{OFFICE_REL_NS}/{name}",
            Target=f"{name}.xml",
        )

    data = BytesIO()
    with ZipFile(data, "w") as archive:
        entries = {
            "[Content_Types].xml": types,
            "_rels/.rels": package,
            "word/_rels/document.xml.rels": relationships,
            **{f"word/{part}.xml": xml for part, xml in parts.items()},
        }
        for path, xml in entries.items():
            info = ZipInfo(path)
            info.create_system = 3
            info.external_attr = 0o600 << 16
            archive.writestr(
                info, ET.tostring(xml, encoding="utf-8"), ZIP_DEFLATED, compresslevel=6
            )
    return data.getvalue()


def _font_covering(
    families: Mapping[str, list[str]], characters: list[int], preferred: list[str]
) -> str:
    # Use a fixed fallback order and require the chosen font to cover the CJK
    # characters. Fontconfig represents the installed face's actual charset.
    for family in dict.fromkeys(preferred + sorted(families)):
        for charset in families.get(family, ()):
            ranges = []
            for entry in charset.split():
                start, _, end = entry.partition("-")
                ranges.append((int(start, 16), int(end or start, 16)))
            # Both sequences are sorted, so checking all code points is linear.
            cursor = 0
            for range_start, range_end in ranges:
                while cursor < len(characters) and range_start <= characters[cursor] <= range_end:
                    cursor += 1
                if cursor == len(characters):
                    return family
    raise LocalRenderError


def _pdf_fonts(document: RichText, directory: Path) -> tuple[str, str]:
    font_list = directory / "fonts"
    with font_list.open("wb") as output:
        _run_local(
            directory,
            "/usr/bin/fc-list",
            "-f",
            "%{family[0]}\t%{charset}\n",
            stdout=output,
        )
    families: dict[str, list[str]] = {}
    for line in _read_output(font_list, 2 * 1024 * 1024).decode("utf-8").splitlines():
        name, separator, charset = line.partition("\t")
        if separator and name and not XML_INVALID.search(name):
            families.setdefault(name, []).append(charset)
    latin = _font_covering(
        families, [65, 97, 0x2022], [DEFAULT_LATIN_FONT, "Noto Sans", "DejaVu Sans"]
    )
    cjk = sorted({ord(character) for character in CJK.findall(document.as_text())})
    if not cjk:
        return latin, DEFAULT_CJK_FONT
    return latin, _font_covering(
        families, cjk, [DEFAULT_CJK_FONT, "Noto Serif CJK SC", "Droid Sans Fallback"]
    )


# The desktop launcher requires a socket even with --headless. The stable
# LibreOfficeKit C interface loads Writer inside our confined child instead.
# Only the first three fields of each table in LibreOfficeKit.h are needed.
_WRITER_KIT = """
import sys
from ctypes import (
    CDLL, CFUNCTYPE, POINTER, Structure, c_char_p, c_int, c_size_t, c_void_p, sizeof,
)
from pathlib import Path

class DocumentClass(Structure):
    _fields_ = [
        ("size", c_size_t),
        ("destroy", CFUNCTYPE(None, c_void_p)),
        ("save_as", CFUNCTYPE(c_int, c_void_p, c_char_p, c_char_p, c_char_p)),
    ]

class OfficeClass(Structure):
    _fields_ = [
        ("size", c_size_t),
        ("destroy", CFUNCTYPE(None, c_void_p)),
        ("load", CFUNCTYPE(POINTER(POINTER(DocumentClass)), c_void_p, c_char_p)),
    ]

def url(name: str) -> bytes:
    return (Path.cwd() / name).as_uri().encode()

library = Path(sys.argv[1])
hook = CDLL(str(library)).libreofficekit_hook_2
hook.argtypes = (c_char_p, c_char_p)
hook.restype = POINTER(POINTER(OfficeClass))
office = hook(bytes(library.parent), url("profile-kit"))
if not office or not office[0] or office[0].contents.size < sizeof(OfficeClass):
    sys.exit(1)
try:
    doc = office[0].contents.load(office, url("document.docx"))
    if not doc or not doc[0] or doc[0].contents.size < sizeof(DocumentClass):
        sys.exit(1)
    try:
        if not doc[0].contents.save_as(doc, url("document.pdf"), b"pdf", None):
            sys.exit(1)
    finally:
        doc[0].contents.destroy(doc)
finally:
    office[0].contents.destroy(office)
"""


def _office_installations() -> Iterator[tuple[str, Path | None]]:
    yield str(OFFICE_KIT) if OFFICE_KIT.is_file() else OFFICE, None
    # The Codex headless distribution exposes a shell wrapper on PATH. Use its
    # actual binary and grant access only to the bundled Office installation.
    wrapper = shutil.which("soffice")
    if wrapper is None:
        return
    path = Path(wrapper).resolve()
    if path.parts[-3:] != ("bin", "override", "soffice"):
        return
    tree = path.parents[2] / "native/libreoffice-headless/libreoffice"
    binary = tree / "program/soffice.bin"
    if binary.is_file():
        yield str(binary), tree


def _render_pdf(document: RichText, *, page_breaks: Set[int] = frozenset()) -> bytes:
    with TemporaryDirectory(dir="/tmp", prefix="lumio-render-") as temporary:
        directory = Path(temporary)
        latin, cjk = _pdf_fonts(document, directory)
        # This is the sole Writer input. It comes from the passive model.
        source = directory / "document.docx"
        _write_input(source, _docx(document, latin, cjk, page_breaks=page_breaks))
        target = directory / "document.pdf"
        for index, (binary, tree) in enumerate(_office_installations()):
            try:
                if binary == str(OFFICE_KIT):
                    _run_local(directory, "/usr/bin/python3", "-IS", "-c", _WRITER_KIT, binary)
                else:
                    _run_local(
                        directory,
                        binary,
                        f"-env:UserInstallation={(directory / f'profile-{index}').as_uri()}",
                        "--headless",
                        "--norestore",
                        "--nodefault",
                        "--convert-to",
                        "pdf:writer_pdf_Export",
                        "--outdir",
                        str(directory),
                        str(source),
                        office_tree=tree,
                    )
                content = _read_output(target)
                if content.startswith(b"%PDF-"):
                    return content
            except LocalRenderError:
                pass
            target.unlink(missing_ok=True)
        raise LocalRenderError


def render_revision(saved: WritingRevision | Mapping[str, JsonValue], format: str) -> bytes:
    """Render exactly the supplied revision. Older saved drafts may carry only text."""
    if format not in {"txt", "docx", "pdf"}:
        raise ChatError("invalid_writing_export", "Choose TXT, DOCX or PDF for this revision.")
    try:
        text = saved["text"]
        if not isinstance(text, str) or len(text) > MAX_WRITING_TEXT_CHARS:
            raise ValueError
        if format == "txt":
            return text.encode("utf-8")
        rich = saved.get("rich_text")
        document = RichText.from_text(text) if rich is None else RichText.model_validate(rich)
        if document.as_text() != text:
            raise ValueError
        return _docx(document) if format == "docx" else _render_pdf(document)
    except (KeyError, ValueError):
        raise ChatError(
            "invalid_writing_export", "This saved revision could not be rendered."
        ) from None
    except (LocalRenderError, OSError):
        raise ChatError(
            "writing_export_unavailable", "Local PDF export is unavailable. Try DOCX or TXT."
        ) from None
