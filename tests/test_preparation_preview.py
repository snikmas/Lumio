import json
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from study_abroad.application.preparation import preview_preparation

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


def run_preview(path, cwd):
    return subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "preview",
            "--fixture",
            str(path),
        ],
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=15,
    )


def test_preview_accepts_data_and_returns_detached_unsaved_draft(draft):
    original = draft.model_dump_json()
    result = preview_preparation(draft)
    assert result == preview_preparation(draft.model_dump()) == draft
    result.requirements[0].text = "Changed in the preview only."
    assert draft.model_dump_json() == original


def test_preview_revalidates_mutated_model(draft):
    draft.requirements[0].evidence_ids.append(uuid4())
    with pytest.raises(ValidationError, match="outside this draft"):
        preview_preparation(draft)


@pytest.mark.parametrize("state", ["uncertain", "conflicting", "unavailable"])
def test_preview_preserves_review_states_without_promoting_claims(draft, state):
    data = draft.model_dump()
    data["preparation_state"] = "needs_evidence_review"
    data["requirements"][0]["evidence_state"] = state
    result = preview_preparation(data)
    assert result.requirements[0].evidence_state == state
    assert result.preparation_state == "needs_evidence_review"
    assert result.next_action == draft.next_action


@pytest.mark.parametrize("name", ["hku", "manchester", "melbourne", "nus"])
def test_fixture_command_runs_in_fresh_process_without_creating_runtime_files(name, tmp_path):
    result = run_preview(FIXTURES / f"{name}.json", tmp_path)
    assert result.returncode == 0, result.stderr
    assert result.stdout.startswith("fixture / not saved\n")
    assert "Initial requirements" in result.stdout
    assert "Excerpt:" in result.stdout
    assert "Checked:" in result.stdout
    assert "Scope:" in result.stdout
    assert "Next action" in result.stdout
    assert result.stderr == ""
    assert list(tmp_path.iterdir()) == []
    if name == "melbourne":
        assert "intake: unknown" in result.stdout
        assert "unknown AUD" in result.stdout
        assert "needs_target_clarification" in result.stdout
    if name == "hku":
        assert "conflicting" in result.stdout
    if name == "nus":
        assert "academic year: 2026/27" in result.stdout
        assert "academic year: 2027/28" in result.stdout


@pytest.mark.parametrize("case", ["missing_file", "malformed_json", "invalid_model", "live"])
def test_fixture_command_fails_without_a_preview_or_runtime_files(case, tmp_path):
    path = tmp_path / "fixture.json"
    marker = "REJECTED_INPUT_MUST_NOT_APPEAR"
    if case == "malformed_json":
        path.write_text("{broken JSON", encoding="utf-8")
    elif case in {"invalid_model", "live"}:
        data = json.loads((FIXTURES / "manchester.json").read_text())
        if case == "invalid_model":
            data["target"]["qualification"] = marker
        else:
            data["evidence"][0]["mode"] = "live"
        path.write_text(json.dumps(data), encoding="utf-8")
    before = list(tmp_path.iterdir())
    result = run_preview(path, tmp_path)
    assert result.returncode == 2
    assert result.stdout == ""
    assert "error:" in result.stderr
    assert marker not in result.stderr
    assert list(tmp_path.iterdir()) == before
