import json
import subprocess
import sys
from pathlib import Path

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"
ENTRY = "from study_abroad.clients.terminal.cli import main; main()"


def command(workspace, *options, expected=0, stdin=None):
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "chat",
            "--workspace",
            str(workspace),
            "--provider",
            "fixture",
            "--fixtures-dir",
            str(FIXTURES),
            *options,
        ],
        input=stdin,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == expected, result.stderr + result.stdout
    return result.stdout


def test_terminal_agent_restart_and_fresh_chat(tmp_path):
    first = json.loads(command(tmp_path, "--message", f"inspect {URL} --provisional", "--json"))
    identifier = first["session_id"]
    saved = json.loads(command(tmp_path, "--session", identifier, "--message", "save", "--json"))
    application_id = saved["selected_application_id"]
    assert application_id
    history = json.loads(command(tmp_path, "--session", identifier, "--history", "--json"))
    assert history["messages"] == saved["messages"]
    resumed = json.loads(
        command(tmp_path, "--session", identifier, "--message", "status", "--json")
    )
    assert resumed["selected_application_id"] == application_id
    assert len(resumed["messages"]) > len(saved["messages"])
    fresh = json.loads(command(tmp_path, "--message", "save", "--json"))
    assert fresh["session_id"] != identifier
    assert fresh["selected_application_id"] is None
    assert "Inspect a programme" in fresh["messages"][-1]["data"]["content"]
    listed = json.loads(
        command(tmp_path, "--session", fresh["session_id"], "--message", "list", "--json")
    )
    rows = json.loads(listed["messages"][-2]["data"]["content"])["data"]["applications"]
    assert [row["application_id"] for row in rows] == [application_id]


def test_interactive_new_resume_history_and_session_list(tmp_path):
    first = json.loads(command(tmp_path, "--message", f"inspect {URL} --provisional", "--json"))
    identifier = first["session_id"]
    output = command(
        tmp_path,
        "--session",
        identifier,
        stdin=f"/new Second chat\nsave\n/sessions\n/resume {identifier}\n/history\n/quit\n",
    )
    assert "Inspect a programme in this chat first" in output
    assert "Second chat" in output
    assert "tool: inspect_programme (result retained)" in output
    result = subprocess.run(
        [sys.executable, "-c", ENTRY, "sessions", "--workspace", str(tmp_path), "--json"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0
    assert len(json.loads(result.stdout)["sessions"]) == 2


def test_cloud_chat_does_not_dispatch_without_session_consent(tmp_path):
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "chat",
            "--workspace",
            str(tmp_path),
            "--provider",
            "codex-subscription",
            "--source-host",
            "example.edu",
            "--message",
            "Hello",
            "--json",
        ],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 1
    data = json.loads(result.stdout)
    assert data["error"]["code"] == "cloud_consent_required"
    assert data["session_id"]


def test_cross_process_busy_session_returns_error_without_new_message(tmp_path):
    from study_abroad.application.chat_runtime import create_chat_runtime

    service = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    identifier = service.create()["session_id"]
    with service.store.claim(identifier):
        result = json.loads(
            command(tmp_path, "--session", identifier, "--message", "list", "--json", expected=1)
        )
    assert result["error"]["code"] == "session_busy"
    assert service.view(identifier)["messages"] == []


def test_interactive_new_does_not_inherit_cloud_consent(tmp_path):
    from study_abroad.infrastructure.persistence.sessions import SessionStore

    command(tmp_path, "--allow-cloud-context", stdin="/new Fresh chat\n/quit\n")
    store = SessionStore(tmp_path / "chats")
    sessions = {row["title"]: store.get(row["session_id"]) for row in store.list()}
    assert sessions["New chat"]["cloud_consent"] == 1
    assert sessions["Fresh chat"]["cloud_consent"] == 0


def test_slash_status_lists_applications_even_with_a_selected_record(tmp_path):
    first = json.loads(command(tmp_path, "--message", f"inspect {URL} --provisional", "--json"))
    identifier = first["session_id"]
    saved = json.loads(command(tmp_path, "--session", identifier, "--message", "save", "--json"))
    output = command(tmp_path, "--session", identifier, stdin="/status\n/quit\n")
    assert "Saved applications:" in output
    assert saved["selected_application_id"] in output
