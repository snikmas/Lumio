"""Build a synthetic DOCX with an ordinary linked illustration at a reserved .invalid URL."""

import sys
from io import BytesIO
from zipfile import ZipFile

PRIVATE_DOCUMENT_TEXT = "SYNTHETIC_ORIGINAL_BYTES_CANARY"
LINKED_IMAGE = "https://synthetic-preview.invalid/illustration.png"


def synthetic_docx():
    """An ordinary word-processing document with a linked illustration."""
    relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package_relationships = "http://schemas.openxmlformats.org/package/2006/relationships"
    contents = BytesIO()
    with ZipFile(contents, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.'
            'relationships+xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.'
            'openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            "</Types>",
        )
        archive.writestr(
            "_rels/.rels",
            f'<Relationships xmlns="{package_relationships}">'
            f'<Relationship Id="rId1" Type="{relationships}/officeDocument"'
            ' Target="word/document.xml"/></Relationships>',
        )
        archive.writestr(
            "word/_rels/document.xml.rels",
            f'<Relationships xmlns="{package_relationships}">'
            f'<Relationship Id="rId1" Type="{relationships}/image"'
            f' Target="{LINKED_IMAGE}" TargetMode="External"/></Relationships>',
        )
        archive.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
            f' xmlns:r="{relationships}"'
            ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
            ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
            ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f"<w:body><w:p><w:r><w:t>{PRIVATE_DOCUMENT_TEXT}</w:t></w:r></w:p>"
            "<w:p><w:r><w:drawing><wp:inline>"
            '<wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Illustration"/>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Illustration"/>'
            '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:link="rId1"/>'
            "<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>"
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
            "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>",
        )
    return contents.getvalue()


if __name__ == "__main__":
    sys.stdout.buffer.write(synthetic_docx())
