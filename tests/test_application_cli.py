import json
import subprocess
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


def fixture_data(name):
    return json.loads((FIXTURES / f"{name}.json").read_text())


def cli(cwd, *arguments):
    return subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            *map(str, arguments),
        ],
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=15,
    )


def successful_json(result):
    assert result.returncode == 0, result.stderr
    assert result.stderr == ""
    return json.loads(result.stdout)


def test_url_to_save_reopen_list_and_status_in_separate_terminal_processes(tmp_path):
    database = tmp_path / "workspace" / "applications.sqlite3"
    data = fixture_data("melbourne")
    url = data["target"]["candidate_url"]
    preview = successful_json(
        cli(
            tmp_path,
            "inspect",
            url,
            "--fixtures-dir",
            FIXTURES,
            "--database",
            database,
            "--json",
            "--provisional",
        )
    )
    assert preview["data"]["saved"] is False
    assert preview["data"]["provenance"]["mode"] == "fixture"
    assert preview["data"]["draft"]["target"]["intake"] is None
    assert not database.parent.exists()

    saved = successful_json(
        cli(
            tmp_path,
            "inspect",
            url,
            "--fixtures-dir",
            FIXTURES,
            "--provisional",
            "--database",
            database,
            "--save",
            "--json",
        )
    )
    application_id = str(UUID(saved["application_id"]))
    assert saved["saved"] is True
    assert saved["source_modes"] == ["fixture"]
    loaded = successful_json(cli(tmp_path, "get", application_id, "--database", database, "--json"))
    assert loaded["application_id"] == application_id
    assert loaded["draft"] == preview["data"]["draft"]
    assert loaded["version"] == 1
    listed = successful_json(cli(tmp_path, "list", "--database", database, "--json"))
    assert listed == [loaded]
    status = successful_json(
        cli(tmp_path, "status", application_id, "--database", database, "--json")
    )
    assert status["application_id"] == application_id
    assert status["next_action"] == loaded["draft"]["next_action"]
    assert "Target intake is unknown." in status["blockers"]
    assert status["source_modes"] == ["fixture"]
    assert "fulfilment and submission readiness are unassessed" in status["progress"]

    repeated = successful_json(
        cli(
            tmp_path,
            "inspect",
            url,
            "--fixtures-dir",
            FIXTURES,
            "--provisional",
            "--save",
            "--database",
            database,
            "--json",
        )
    )
    assert repeated["application_id"] == application_id
    saved_text = cli(tmp_path, "get", application_id, "--database", database)
    assert saved_text.returncode == 0
    assert "fixture / saved" in saved_text.stdout
    assert "not saved" not in saved_text.stdout
    assert "unknown AUD" in saved_text.stdout
    status_text = cli(tmp_path, "status", application_id, "--database", database)
    assert status_text.returncode == 0
    assert "Blockers:" in status_text.stdout
    assert "Next action:" in status_text.stdout
    assert "Owner: applicant" in status_text.stdout
    all_status = cli(tmp_path, "status", "--database", database)
    assert all_status.returncode == 0
    assert application_id in all_status.stdout
    assert "unknown intake" in all_status.stdout


@pytest.mark.parametrize("command", ["list", "status", "get"])
def test_reads_do_not_create_missing_workspace(command, tmp_path):
    database = tmp_path / "missing" / "applications.sqlite3"
    arguments = [command]
    if command == "get":
        arguments.append(str(uuid4()))
    result = cli(tmp_path, *arguments, "--database", database)
    assert result.returncode == 2
    assert "No workspace database" in result.stderr
    assert result.stdout == ""
    assert not database.parent.exists()


@pytest.mark.parametrize("failure", ["unknown_url", "wrong_intake", "invalid_input"])
def test_invalid_inspection_never_saves(failure, tmp_path):
    url = fixture_data("manchester")["target"]["candidate_url"]
    extra = ["--intake", "September 2027"]
    if failure == "unknown_url":
        url = "https://example.invalid/unknown"
    elif failure == "wrong_intake":
        extra = ["--intake", "different intake"]
    else:
        url = "file:///tmp/source"
    database = tmp_path / "missing" / "applications.sqlite3"
    result = cli(
        tmp_path,
        "inspect",
        url,
        "--fixtures-dir",
        FIXTURES,
        "--save",
        "--database",
        database,
        *extra,
    )
    assert result.returncode == 2
    assert result.stdout == ""
    assert not database.parent.exists()


def test_failed_commit_displays_no_saved_id(tmp_path):
    database = tmp_path / "applications.sqlite3"
    initialize_database(database)
    engine = create_sqlite_engine(database)
    try:
        with engine.begin() as connection:
            connection.exec_driver_sql(
                "CREATE TABLE commit_failure (application_id CHAR(32) REFERENCES "
                "applications(application_id) DEFERRABLE INITIALLY DEFERRED)"
            )
            connection.exec_driver_sql(
                "CREATE TRIGGER fail_at_commit AFTER INSERT ON applications BEGIN "
                "INSERT INTO commit_failure VALUES ('00000000000040008000000000000000'); END"
            )
    finally:
        engine.dispose()
    result = cli(
        tmp_path,
        "save",
        "--fixture",
        FIXTURES / "manchester.json",
        "--database",
        database,
        "--json",
    )
    assert result.returncode == 2
    assert result.stdout == ""
    assert "not saved" in result.stderr
    assert "INSERT" not in result.stderr
    assert successful_json(cli(tmp_path, "list", "--database", database, "--json")) == []


def test_missing_and_malformed_application_ids_are_explicit_errors(tmp_path):
    database = tmp_path / "applications.sqlite3"
    initialize_database(database)
    for application_id, expected in ((str(uuid4()), "was not found"), ("invalid", "UUID")):
        result = cli(tmp_path, "get", application_id, "--database", database)
        assert result.returncode == 2
        assert result.stdout == ""
        assert expected in result.stderr
