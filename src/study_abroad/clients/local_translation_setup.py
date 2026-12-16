"""Install the pinned English → Simplified Chinese pack for offline display translation."""

import hashlib
import shutil
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from study_abroad.infrastructure.chinese_translation import (
    MODEL_DIR,
    _load_model,
    installed,
    verify_model,
)

URL = "https://argos-net.com/v1/translate-en_zh-1_9.argosmodel"
DIGEST = "433e7c4f034d87fbe2353161e05f18646d7999452f801a4e1f0378522b9850ab"
FILES = (
    "README.md",
    "metadata.json",
    "sentencepiece.model",
    "model/shared_vocabulary.json",
    "model/model.bin",
    "model/config.json",
)


def install(archive: str | Path | None = None) -> None:
    if installed():
        try:
            verify_model(MODEL_DIR)
        except (OSError, RuntimeError, ValueError):
            print("Offline translation pack is unusable; repairing it from the verified package.")
        else:
            return
    MODEL_DIR.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MODEL_DIR.parent) as temp:
        source = Path(archive) if archive else Path(temp) / "download"
        if archive is None:
            with urllib.request.urlopen(URL, timeout=120) as response, source.open("wb") as output:
                shutil.copyfileobj(response, output)
        with source.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != DIGEST:
                raise ValueError("Chinese translation pack checksum mismatch.")
        staging = Path(temp) / MODEL_DIR.name
        with zipfile.ZipFile(source) as package:
            for name in FILES:
                target = staging / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with package.open(f"{MODEL_DIR.name}/{name}") as entry, target.open("wb") as output:
                    shutil.copyfileobj(entry, output)
        verify_model(staging)
        previous = Path(temp) / "previous-pack"
        if MODEL_DIR.exists():
            MODEL_DIR.rename(previous)
        try:
            staging.rename(MODEL_DIR)
        except OSError:
            if previous.exists():
                previous.rename(MODEL_DIR)
            raise
        _load_model.cache_clear()


if __name__ == "__main__":
    install()
