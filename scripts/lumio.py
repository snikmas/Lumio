#!/usr/bin/env python3
"""Run Lumio's shipped local setup, launcher, and offline recovery commands."""

import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "src"))

from study_abroad.clients.local import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main(project=PROJECT))
