"""Exercise the local document renderers with fixed synthetic inputs."""

from pathlib import Path
from tempfile import TemporaryDirectory

from study_abroad.agent.chat import ChatError
from study_abroad.application.document_preview import preview_document
from study_abroad.application.writing_render import (
    LocalRenderError,
    _pdf_fonts,
    _run_local,
    render_revision,
)
from study_abroad.domain.writing_rich_text import RichText

CHINESE_SAMPLE = "知渡写作示例"


def _sample_pdf() -> bytes:
    # A one-page PDF independent of LibreOffice, so PDF preview can be checked
    # even on a machine where Writing PDF export is unavailable.
    objects = (
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
    )
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, content in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf.extend(f"{index} 0 obj\n".encode() + content + b"\nendobj\n")
    xref = len(pdf)
    pdf.extend(b"xref\n0 4\n0000000000 65535 f \n")
    for offset in offsets:
        pdf.extend(f"{offset:010d} 00000 n \n".encode())
    pdf.extend(f"trailer\n<< /Root 1 0 R /Size 4 >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(pdf)


def render_capabilities() -> list[tuple[str, str | None]]:
    """Return each capability and a fixed diagnostic when it is unavailable."""
    with TemporaryDirectory(dir="/tmp", prefix="lumio-render-check-") as temporary:
        directory = Path(temporary)
        try:
            _run_local(directory, "/usr/bin/true")
        except LocalRenderError:
            cause = (
                "Requires Landlock-capable setpriv, Linux kernel support, "
                "system Python and libseccomp."
            )
            return [("Document preview", cause), ("Writing PDF export", cause)]
        preview_error = None
        try:
            _run_local(directory, "/usr/bin/python3", "-I", "-c", "import PIL")
        except LocalRenderError:
            preview_error = "Install Pillow for /usr/bin/python3 (python3-pil)."
        else:
            image = preview_document(_sample_pdf(), "pdf")
            if image is None or image[1:] != ("image/png", 1):
                preview_error = "The confined Poppler PDF preview failed. Check poppler-utils."
        try:
            _pdf_fonts(RichText.from_text(CHINESE_SAMPLE), directory)
        except (LocalRenderError, OSError, ValueError):
            export_error: str | None = (
                "Install fontconfig and Chinese fonts such as fonts-noto-cjk."
            )
        else:
            export_error = None
            try:
                pdf = render_revision({"text": CHINESE_SAMPLE}, "pdf")
            except ChatError:
                export_error = "Confined LibreOffice PDF export failed. Check libreoffice-writer."
            else:
                (directory / "sample.pdf").write_bytes(pdf)
                try:
                    _run_local(directory, "/usr/bin/pdftotext", "sample.pdf", "sample.txt")
                    if CHINESE_SAMPLE not in (directory / "sample.txt").read_text(encoding="utf-8"):
                        raise LocalRenderError
                except (LocalRenderError, OSError, UnicodeError):
                    export_error = (
                        "Chinese text could not be verified in the exported PDF. "
                        "Check Poppler and the Chinese fonts."
                    )
        return [("Document preview", preview_error), ("Writing PDF export", export_error)]


if __name__ == "__main__":
    for capability, diagnostic in render_capabilities():
        status = f"unavailable. {diagnostic}" if diagnostic else "ready (synthetic sample)"
        print(f"{capability}: {status}", flush=True)
