"""Document renderer acceptance using generated, offline fixtures."""

import asyncio
import re
import struct
from io import BytesIO
from pathlib import Path
from uuid import uuid4
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile
from zlib import compress, crc32

import httpx
import pytest
from test_browser_workspace import ORIGIN, runtime
from uvicorn import Config

from study_abroad.agent.chat import ChatError
from study_abroad.api.browser import create_browser_app
from study_abroad.application import document_preview, writing_render
from study_abroad.application.document_preview import preview_document
from study_abroad.application.writing_render import WORD_NS, LocalRenderError, render_revision
from study_abroad.domain.writing_rich_text import RichText

WORD = f"{{{WORD_NS}}}"
SYSTEM_PYTHON = "/usr/bin/python3"
COVER = "<w:p><w:r><w:t>Synthetic cover letter</w:t></w:r></w:p>"
QUALIFICATION_TABLE = (
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4500"/></w:tblGrid>'
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>'
    "<w:p><w:r><w:t>Qualification: MSc</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
)


@pytest.fixture
def mixed_revision():
    document = {
        "schema_version": 1,
        "blocks": [
            {"type": "heading1", "runs": [{"text": "Synthetic application 中国"}]},
            {
                "type": "paragraph",
                "runs": [
                    {"text": "English and "},
                    {"text": "中文", "bold": True},
                    {"text": " 日本語 한국어", "italic": True},
                ],
            },
            {"type": "heading2", "runs": [{"text": "Activities 活动"}]},
            {"type": "bullet", "runs": [{"text": "Project 项目"}]},
            {"type": "ordered", "runs": [{"text": "First 第一"}]},
            {"type": "ordered", "runs": [{"text": "Second 第二"}]},
            {"type": "paragraph", "runs": [{"text": "Body paragraph."}]},
            {"type": "ordered", "runs": [{"text": "Restart 重新编号"}]},
            *(
                {
                    "type": "paragraph",
                    "runs": [{"text": f"Synthetic line {index:02d} 混合语言"}],
                }
                for index in range(32)
            ),
        ],
    }
    return {
        "version": 7,
        "text": RichText.model_validate(document).as_text(),
        "rich_text": document,
    }


@pytest.fixture
def confined_tools(tmp_path):
    if not all(Path(path).is_file() for path in ("/usr/bin/setpriv", SYSTEM_PYTHON)):
        pytest.skip("Linux local confinement tools unavailable")
    try:
        writing_render._run_local(tmp_path, "/usr/bin/true")
    except LocalRenderError:
        pytest.skip("Linux Landlock/seccomp confinement unavailable")
    return tmp_path


@pytest.fixture
def image_tools(confined_tools):
    try:
        writing_render._run_local(confined_tools, SYSTEM_PYTHON, "-I", "-c", "import PIL")
    except LocalRenderError:
        pytest.skip("System Pillow image decoder unavailable")
    return confined_tools


@pytest.fixture
def office_tools(image_tools):
    if not any(Path(path).is_file() for path, _ in writing_render._office_installations()):
        pytest.skip("LibreOffice unavailable")
    if not all(
        (Path("/usr/bin") / tool).is_file()
        for tool in ("fc-list", "pdfinfo", "pdftoppm", "pdftotext")
    ):
        pytest.skip("Fontconfig or Poppler unavailable")
    try:
        writing_render._pdf_fonts(RichText.from_text("中文 日本語 한국어"), image_tools)
    except LocalRenderError:
        pytest.skip("Suitable mixed-script system fonts unavailable")
    return image_tools


def _zip(parts):
    buffer = BytesIO()
    with ZipFile(buffer, "w", ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
    return buffer.getvalue()


def _word_body(content):
    return f'<w:document xmlns:w="{WORD_NS}"><w:body>{content}</w:body></w:document>'


def _chunk(kind, content):
    return (
        struct.pack(">I", len(content)) + kind + content + struct.pack(">I", crc32(kind + content))
    )


def _png(width, height, raw, *, depth=8, metadata=b""):
    header = struct.pack(">IIBBBBB", width, height, depth, 0, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", header)
        + (_chunk(b"tEXt", metadata) if metadata else b"")
        + _chunk(b"IDAT", compress(raw))
        + _chunk(b"IEND", b"")
    )


def _blank_pdf(pages):
    children = " ".join(f"{index + 3} 0 R" for index in range(pages))
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{children}] /Count {pages} >>".encode(),
        *(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" for _ in range(pages)),
    ]
    output = BytesIO(b"%PDF-1.4\n")
    output.seek(0, 2)
    offsets = []
    for index, entry in enumerate(objects, start=1):
        offsets.append(output.tell())
        output.write(f"{index} 0 obj\n".encode() + entry + b"\nendobj\n")
    xref = output.tell()
    output.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        output.write(f"{offset:010d} 00000 n \n".encode())
    output.write(
        f"trailer\n<< /Root 1 0 R /Size {len(objects) + 1} >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    return output.getvalue()


def _ink_box(directory, png, name):
    (directory / name).write_bytes(png)
    stats = directory / "stats"
    with stats.open("wb") as output:
        writing_render._run_local(
            directory,
            SYSTEM_PYTHON,
            "-I",
            "-c",
            "from PIL import Image, ImageOps; import sys; "
            "im = Image.open(sys.argv[1]); im.load(); "
            "print(im.size, ImageOps.invert(im.convert('L')).getbbox())",
            name,
            stdout=output,
        )
    stats_text = stats.read_text()
    assert "(1132, 1600)" in stats_text
    assert "None" not in stats_text
    return stats_text


def test_fixed_docx_is_deterministic_and_plain_txt_is_exact(mixed_revision):
    assert render_revision(mixed_revision, "txt") == mixed_revision["text"].encode("utf-8")
    docx = render_revision(mixed_revision, "docx")
    assert docx == render_revision(mixed_revision, "docx")
    with ZipFile(BytesIO(docx)) as archive:
        document = ET.fromstring(archive.read("word/document.xml"))
        assert document.findall(f".//{WORD}b")
        assert document.findall(f".//{WORD}i")
        assert [node.get(WORD + "val") for node in document.iter(WORD + "pStyle")] == [
            "Heading1",
            "Heading2",
        ]
        assert [node.get(WORD + "val") for node in document.iter(WORD + "numId")] == [
            "1",
            "2",
            "2",
            "3",
        ]
        assert b"Noto Sans CJK SC" in archive.read("word/styles.xml")

    older = {"version": 2, "text": "  Older English / 中文\n\nSecond line.\n"}
    assert render_revision(older, "txt") == older["text"].encode()
    decoded, page_breaks = document_preview._read_docx(render_revision(older, "docx"))
    assert decoded.as_text() == older["text"]
    assert not page_breaks


def test_two_page_pdf_and_rebuilt_docx_preview(office_tools, mixed_revision):
    pdf = render_revision(mixed_revision, "pdf")
    directory = office_tools
    (directory / "draft.pdf").write_bytes(pdf)
    writing_render._run_local(directory, "/usr/bin/pdftotext", "-layout", "draft.pdf", "text")
    extracted = (directory / "text").read_text()
    for expected in ("中文", "日本語", "한국어", "•", "1. First", "2. Second", "1. Restart"):
        assert expected in extracted
    assert len(extracted.strip().split("\f")) == 2
    assert "Synthetic line 31" in extracted.split("\f")[1]

    docx = render_revision(mixed_revision, "docx")
    page_bitmaps = set()
    for page in (1, 2):
        raster, media_type, pages = preview_document(pdf, ".pdf", page)
        assert (media_type, pages) == ("image/png", 2)
        assert preview_document(docx, "docx", page) == (raster, media_type, pages)
        page_bitmaps.add(_ink_box(directory, raster, f"page-{page}.png"))
    assert len(page_bitmaps) == 2
    assert preview_document(pdf, ".pdf", 3) is None
    assert preview_document(mixed_revision["text"].encode(), "txt")[1] == "image/png"


def test_docx_keeps_link_labels_and_ignores_never_rendered_relationships(office_tools, monkeypatch):
    passive = _word_body(
        '<w:p><w:pPr><w:pStyle w:val="CustomHeading"/></w:pPr>'
        '<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/'
        'relationships" r:id="rExternal"><w:r><w:rPr><w:b/></w:rPr>'
        "<w:t>First page 第一页</w:t></w:r></w:hyperlink>"
        '<w:r><w:br w:type="page"/><w:t>Second page 第二页</w:t></w:r></w:p>'
    )
    archive = _zip(
        {
            "word/document.xml": passive,
            "word/styles.xml": (
                f'<w:styles xmlns:w="{WORD_NS}"><w:style w:styleId="CustomHeading">'
                '<w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>'
            ),
            "word/_rels/document.xml.rels": (
                '<Relationships><Relationship Id="rExternal" TargetMode="External" '
                'Target="https://example.invalid/PRIVATE_MARKER"/>'
                '<Relationship Id="rUnused" TargetMode="External" '
                'Target="https://example.invalid/PRIVATE_MARKER.png"/></Relationships>'
            ),
            "word/embeddings/object.bin": b"PRIVATE_MARKER",
            "../PRIVATE_MARKER": b"Path traversal fixture",
        }
    )
    run_local = writing_render._run_local
    converted = []

    def observe(directory, *command, **options):
        if "--convert-to" in command:
            clean = Path(command[-1]).read_bytes()
            assert clean != archive
            with ZipFile(BytesIO(clean)) as rendered:
                assert all(
                    b"PRIVATE_MARKER" not in rendered.read(name) for name in rendered.namelist()
                )
                assert "word/embeddings/object.bin" not in rendered.namelist()
            content, breaks = document_preview._read_docx(clean)
            assert content.as_text() == "First page 第一页\nSecond page 第二页"
            assert all(block.type == "heading2" for block in content.blocks)
            assert content.blocks[0].runs[0].bold
            assert breaks == {1}
            converted.append(True)
        return run_local(directory, *command, **options)

    monkeypatch.setattr(writing_render, "_run_local", observe)
    image, media_type, pages = preview_document(archive, ".docx", 2)
    assert converted and (media_type, pages) == ("image/png", 2)
    _ink_box(office_tools, image, "rebuilt.png")


@pytest.mark.parametrize(
    "unsupported",
    [
        pytest.param(QUALIFICATION_TABLE, id="qualification-table"),
        pytest.param("<w:p><w:r><w:drawing/></w:r></w:p>", id="drawing"),
        pytest.param("<w:p><w:r><w:object/></w:r></w:p>", id="attached-object"),
        pytest.param("<w:sectPr><w:headerReference/></w:sectPr>", id="header-reference"),
        pytest.param("<w:sectPr><w:footerReference/></w:sectPr>", id="footer-reference"),
        pytest.param(
            "<w:p><w:pPr><w:sectPr><w:headerReference/></w:sectPr></w:pPr></w:p>",
            id="section-header-reference",
        ),
        pytest.param(
            "<w:p><w:r><w:pict><w:txbxContent>" + COVER + "</w:txbxContent></w:pict></w:r></w:p>",
            id="textbox",
        ),
        pytest.param("<w:sdt><w:sdtContent>" + COVER + "</w:sdtContent></w:sdt>", id="control"),
        pytest.param("<w:p><w:r><w:footnoteReference/></w:r></w:p>", id="footnote"),
        pytest.param("<w:p><w:r><w:endnoteReference/></w:r></w:p>", id="endnote"),
        pytest.param(
            "<w:p><w:fldSimple><w:r><w:t>Visible field</w:t></w:r></w:fldSimple></w:p>",
            id="simple-field",
        ),
        pytest.param(
            "<w:p><w:r><w:fldChar/><w:instrText>PAGE</w:instrText></w:r>"
            "<w:r><w:t>Cached field</w:t></w:r></w:p>",
            id="complex-field",
        ),
        pytest.param(
            "<w:p><w:hyperlink><w:r><w:t>Visible link</w:t></w:r><w:smartTag>"
            "<w:r><w:t>Additional link text</w:t></w:r></w:smartTag></w:hyperlink></w:p>",
            id="unexpected-link-wrapper",
        ),
        pytest.param(
            '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/'
            'markup-compatibility/2006"><mc:Fallback>'
            + COVER
            + "</mc:Fallback></mc:AlternateContent>",
            id="alternate-content",
        ),
    ],
)
def test_docx_rejects_unsupported_content_even_after_supported_text(unsupported, monkeypatch):
    def reject_conversion(*args, **options):
        pytest.fail("An incomplete document reached the converter")

    monkeypatch.setattr(document_preview, "_render_pdf", reject_conversion)
    data = _zip({"word/document.xml": _word_body(COVER + unsupported)})
    assert preview_document(data, "docx") is None


@pytest.mark.parametrize(
    "level_markup",
    [
        pytest.param('<w:lvlPicBulletId w:val="0"/>', id="picture-bullet"),
        pytest.param('<w:lvlText w:val="Qualification:"/>', id="custom-visible-label"),
    ],
)
def test_docx_rejects_unsupported_list_markers(monkeypatch, level_markup):
    def reject_conversion(*args, **options):
        pytest.fail("An incomplete document reached the converter")

    monkeypatch.setattr(document_preview, "_render_pdf", reject_conversion)
    data = _zip(
        {
            "word/document.xml": _word_body(
                COVER + '<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>'
                "<w:r><w:t>Qualification</w:t></w:r></w:p>"
            ),
            "word/numbering.xml": (
                f'<w:numbering xmlns:w="{WORD_NS}"><w:abstractNum w:abstractNumId="0">'
                f'<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/>{level_markup}'
                '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/>'
                "</w:num></w:numbering>"
            ),
        }
    )
    assert preview_document(data, "docx") is None


def test_cover_and_qualification_table_offer_exact_original_over_http(tmp_path, monkeypatch):
    original = render_revision({"text": "Synthetic cover letter"}, "docx")
    with ZipFile(BytesIO(original)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        b"<w:sectPr>", QUALIFICATION_TABLE.encode() + b"<w:sectPr>", 1
    )
    assert b"Qualification: MSc" in entries["word/document.xml"]
    original_with_table = _zip(entries)

    def reject_conversion(*args, **options):
        pytest.fail("The library attempted to render the cover without the qualification table")

    monkeypatch.setattr(document_preview, "_render_pdf", reject_conversion)
    app = create_browser_app(runtime(tmp_path), origins={ORIGIN})

    async def check_routes():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8769") as http:
            bootstrap = await http.get("/api/bootstrap")
            assert bootstrap.status_code == 200
            http.headers.update(
                {"Origin": ORIGIN, "X-CSRF-Token": bootstrap.json()["data"]["csrf"]}
            )
            upload = await http.post(
                "/api/documents",
                content=original_with_table,
                headers={"x-action-id": str(uuid4()), "x-document-name": "qualifications.docx"},
            )
            assert upload.status_code == 200, upload.text
            path = f"/api/documents/{upload.json()['data']['document_id']}"
            preview = await http.get(f"{path}/preview?page=1")
            assert preview.status_code == 415
            assert preview.json()["error"]["code"] == "document_preview_unavailable"
            download = await http.get(f"{path}/download")
            assert download.status_code == 200
            assert download.headers["content-disposition"].startswith("attachment")
            assert download.content == original_with_table

    asyncio.run(
        asyncio.wait_for(check_routes(), timeout=10),
        loop_factory=Config(app).get_loop_factory(),
    )


def test_rejects_corrupt_and_excessive_inputs_before_office(monkeypatch):
    def reject_execution(*args, **kwargs):
        pytest.fail("Invalid bytes reached a document tool")

    monkeypatch.setattr(document_preview, "_render_pdf", reject_execution)
    monkeypatch.setattr(document_preview, "_run_local", reject_execution)
    for data, suffix, page in [
        (b"PK\x03\x04garbage", "docx", 1),
        (b"%PDF-invalid\nstartxref\n500\n%%EOF\n", "pdf", 1),
        (b"anything", "pdf", 101),
        (b"anything", "pdf", True),
        (b"*" * (document_preview.MAX_BYTES + 1), "pdf", 1),
        (b"\xff\xff", "txt", 1),
    ]:
        assert preview_document(data, suffix, page) is None

    entity_xml = '<!DOCTYPE w:document [<!ENTITY local "SECRET">]>' + _word_body(
        "<w:p><w:r><w:t>&local;</w:t></w:r></w:p>"
    )
    for xml in (
        entity_xml.encode("utf-16"),
        _word_body("<w:p>" * 51 + "</w:p>" * 51),
        _word_body("<w:p/>" * 40_001),
        _word_body(" " * (document_preview.MAX_XML_BYTES + 1)),
        "<unclosed",
    ):
        assert preview_document(_zip({"word/document.xml": xml}), "docx") is None
    too_many_entries = {str(i): b"." for i in range(document_preview.MAX_ZIP_ENTRIES + 1)}
    assert preview_document(_zip(too_many_entries), "docx") is None


def test_image_decodes_pixels_and_rejects_fakes(image_tools):
    image = _png(2, 2, b"\0\x00\xff\0\xff\x00", metadata=b"Comment\0PRIVATE_MARKER")
    verified, media_type, pages = preview_document(image, ".png", 1)
    assert verified.startswith(b"\x89PNG\r\n\x1a\n")
    assert b"PRIVATE_MARKER" not in verified
    assert (media_type, pages) == ("image/png", 1)
    assert preview_document(image, ".png", 2) is None
    assert preview_document(image[:28], ".png") is None
    assert preview_document(image, ".jpeg") is None

    writing_render._run_local(
        image_tools,
        SYSTEM_PYTHON,
        "-I",
        "-c",
        "from PIL import Image; Image.new('RGB',(2,2),(1,2,3)).save('small.jpg')",
    )
    jpeg = (image_tools / "small.jpg").read_bytes()
    assert preview_document(jpeg, ".jpg")[1:] == ("image/png", 1)
    assert preview_document(jpeg[:12], ".jpg") is None

    # A valid small ZIP-like compression ratio in a PNG must not allocate
    # an arbitrarily large decoded bitmap.
    oversized = _png(5_100, 5_100, bytes(5_100 * (1 + (5_100 + 7) // 8)), depth=1)
    assert preview_document(oversized, ".png") is None


def test_pdf_page_count_is_bounded(office_tools):
    too_many = _blank_pdf(101)
    (office_tools / "long.pdf").write_bytes(too_many)
    assert document_preview._page_count(office_tools, "long.pdf") == 101
    assert preview_document(too_many, "pdf") is None
    data = _blank_pdf(2)
    assert preview_document(data[:-20], "pdf") is None
    invalid_structure = re.sub(rb"startxref\s+\d+", b"startxref\n1", data[-1024:])
    assert preview_document(data[:-1024] + invalid_structure, "pdf") is None


def test_missing_converter_or_cjk_font_falls_back(monkeypatch):
    saved = {"text": "Synthetic 中文"}
    monkeypatch.setattr(writing_render, "_office_installations", lambda: iter(()))

    def list_fonts(directory, *command, stdout=None, **kwargs):
        assert command[0] == "/usr/bin/fc-list"
        stdout.write(b"Liberation Sans\t20-7e 2022\n")

    monkeypatch.setattr(writing_render, "_run_local", list_fonts)
    with pytest.raises(ChatError, match="Try DOCX or TXT") as caught:
        render_revision(saved, "pdf")
    assert caught.value.code == "writing_export_unavailable"
    assert preview_document(render_revision(saved, "docx"), ".docx") is None
    assert render_revision(saved, "txt") == b"Synthetic " + "中文".encode()
    with pytest.raises(ChatError, match="Try DOCX or TXT"):
        render_revision({"text": "Synthetic English"}, "pdf")


def test_runner_has_no_network_or_access_to_other_private_files(confined_tools):
    outside = confined_tools / "sibling.txt"
    outside.write_text("Synthetic confidential bytes")
    private = confined_tools / "private"
    private.mkdir(mode=0o700)
    probe = """
import socket
import sys
from pathlib import Path

assert Path.cwd().stat().st_mode & 0o777 == 0o700
actions = (
    lambda: socket.socket(socket.AF_INET),
    lambda: socket.socket(socket.AF_INET6),
    lambda: socket.socket(socket.AF_UNIX),
    lambda: Path(sys.argv[1]).read_bytes(),
)
for action in actions:
    try:
        action()
    except PermissionError:
        pass
    else:
        sys.exit(1)
"""
    writing_render._run_local(private, SYSTEM_PYTHON, "-I", "-c", probe, str(outside))
    with pytest.raises(LocalRenderError):
        writing_render._run_local(
            private, SYSTEM_PYTHON, "-I", "-c", "import time; time.sleep(10)", timeout=1
        )
