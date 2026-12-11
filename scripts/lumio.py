#!/usr/bin/env python3
"""Run Lumio's shipped local setup, launcher, and offline recovery commands."""

import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "src"))

if __name__ == "__main__":
    from study_abroad.clients.lumio import main

    raise SystemExit(main(project=PROJECT))
