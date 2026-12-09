"""Real isolated PTYs and numeric input; no user settings or provider access."""

import fcntl
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time
from pathlib import Path

import pytest

from study_abroad.clients.terminal.menu import choose

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    "answer,expected", [("", "b"), ("0", None), ("back", None), ("\x1b[B", None), ("1", "a")]
)
def test_fallback_default_and_cancel(answer, expected, capsys):
    result = choose(
        "Model",
        [("First", "a"), ("Second", "b")],
        default="b",
        read=lambda _: answer,
        interactive=False,
    )
    assert result == expected
    output = capsys.readouterr().out
    assert "> 2. Second (current)" in output and "\x1b" not in output


def read_until(master, marker, data=b""):
    deadline = time.monotonic() + 5
    while marker not in data and time.monotonic() < deadline:
        if select.select([master], [], [], max(0, deadline - time.monotonic()))[0]:
            try:
                data += os.read(master, 65536)
            except OSError:
                break
    assert marker in data, data.decode(errors="replace")
    return data


def spawn_pty(script, tmp_path, rows, columns, env_vars=None):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
    env = {
        **os.environ,
        "TERM": "xterm-256color",
        "PYTHONPATH": str(ROOT / "src"),
        "XDG_CONFIG_HOME": str(tmp_path / "config"),
        "XDG_DATA_HOME": str(tmp_path / "data"),
    }
    env.pop("NO_COLOR", None)
    env.update(env_vars or {})
    process = subprocess.Popen(
        [sys.executable, "-c", script],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        cwd=tmp_path,
        env=env,
    )
    return process, master, slave


@pytest.mark.parametrize("rows,columns", [(24, 80), (20, 60)])
@pytest.mark.parametrize("action", ["arrows", "back", "interrupt", "resize", "error"])
def test_real_picker_keys_resize_errors_and_terminal_restoration(tmp_path, rows, columns, action):
    script = """
import curses
import sys
import termios
from contextlib import redirect_stdout
from study_abroad.clients.terminal.interactive import SafeOutput
from study_abroad.clients.terminal.menu import choose
before = termios.tcgetattr(0)
"""
    if action == "error":
        script += """
def fail():
    raise RuntimeError("Synthetic render error")
curses.has_colors = fail
try:
    with redirect_stdout(SafeOutput(sys.stdout)):
        choose("Lumio", [("First", "a"), ("Second", "b")])
except RuntimeError:
    print("EXPECTED_ERROR", flush=True)
"""
    else:
        script += """
try:
    with redirect_stdout(SafeOutput(sys.stdout)):
        result = choose(
            "Lumio", [("Choice " + str(i), str(i)) for i in range(25)],
            default="0", subtitle="Untrusted title\\x1b[2J · Study-abroad workspace",
        )
    print("RESULT=" + str(result), flush=True)
except KeyboardInterrupt:
    print("RESULT=interrupted", flush=True)
"""
    script += """
print("RESTORED=" + str(termios.tcgetattr(0) == before), flush=True)
"""
    process, master, slave = spawn_pty(script, tmp_path, rows, columns)
    try:
        if action == "error":
            output = read_until(master, b"RESTORED=True")
            assert b"EXPECTED_ERROR" in output
        else:
            output = read_until(master, b"Esc Back")
            assert b"Lumio" in output
            assert b"\\u001b[2J" in output  # External controls are text, not terminal commands.
            if action == "arrows":
                os.write(master, b"\x1b[B\x1b[B\x1b[A\r")
                expected = b"RESULT=1"
            elif action == "back":
                os.write(master, b"\x1b")
                expected = b"RESULT=None"
            elif action == "interrupt":
                process.send_signal(signal.SIGINT)
                expected = b"RESULT=interrupted"
            else:
                fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 20, 60, 0, 0))
                process.send_signal(signal.SIGWINCH)
                os.write(master, b"\x1b[B" * 24 + b"\r")
                expected = b"RESULT=24"
            output = read_until(master, b"RESTORED=True", output)
            assert expected in output
        assert process.wait(timeout=3) == 0
        assert b"Traceback" not in output
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)


@pytest.mark.parametrize("rows,columns", [(24, 80), (20, 60)])
def test_real_home_provider_back_and_exit_do_not_touch_settings(tmp_path, rows, columns):
    script = """
import termios
from study_abroad.clients.terminal.interactive import Terminal
before = termios.tcgetattr(0)
Terminal().run()
print("RESTORED=" + str(termios.tcgetattr(0) == before), flush=True)
"""
    process, master, slave = spawn_pty(script, tmp_path, rows, columns)
    try:
        output = read_until(master, b"Esc Back")
        assert b"Lumio" in output and b"GPT-6.1 Sol" in output
        assert b"Start a new chat" in output and b"Exit" in output
        assert b"codex-subscription:" not in output and b"terminal-live" not in output
        os.write(master, b"\x1b[B\x1b[B\r")
        provider = read_until(master, b"Access checked")
        assert b"Provider" in provider
        os.write(master, b"\x1b")
        home = read_until(master, b"Start a new chat")
        assert b"Lumio" in home
        os.write(master, b"\x1b[A\r")  # Up wraps from New chat to Exit.
        output = read_until(master, b"RESTORED=True", output + provider + home)
        assert process.wait(timeout=3) == 0
        assert b"Traceback" not in output
        assert not (tmp_path / "config/lumio/terminal.json").exists()
        assert not (tmp_path / "data/lumio/terminal-live").exists()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)


@pytest.mark.parametrize("mode", ["dumb", "no-color"])
def test_real_terminal_dumb_fallback_and_no_color(tmp_path, mode):
    script = """
import termios
from study_abroad.clients.terminal.menu import choose
before = termios.tcgetattr(0)
result = choose("Model", [("First", "a"), ("Second", "b")], default="b")
print("RESULT=" + str(result), flush=True)
print("RESTORED=" + str(termios.tcgetattr(0) == before), flush=True)
"""
    env = {"TERM": "dumb"} if mode == "dumb" else {"NO_COLOR": "1"}
    process, master, slave = spawn_pty(script, tmp_path, 20, 60, env)
    try:
        marker = b"Choose [Enter: 2" if mode == "dumb" else b"Esc Back"
        output = read_until(master, marker)
        os.write(master, b"\n")
        output = read_until(master, b"RESTORED=True", output)
        assert b"RESULT=b" in output and process.wait(timeout=3) == 0
        if mode == "dumb":
            assert b"\x1b" not in output
        else:
            assert not re.search(rb"\x1b\[(?:\d+;)*3[0-8](?:;\d+)*m", output)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)


def test_menu_without_current_choice_starts_at_first_action():
    assert (
        choose(
            "Settings",
            [("Provider", "provider"), ("Back", None)],
            read=lambda _: "",
            interactive=False,
        )
        == "provider"
    )


@pytest.mark.parametrize("case", ["empty", "storage", "malformed"])
def test_menu_feedback_remains_visible_until_acknowledged(tmp_path, case):
    if case == "malformed":
        config = tmp_path / "config/lumio"
        config.mkdir(parents=True)
        (config / "terminal.json").write_text("{broken")
    script = """
from study_abroad.clients.terminal.interactive import Terminal
from study_abroad.agent.chat import ChatError
def unavailable(**kwargs):
    raise ChatError("session_storage_error", "Synthetic storage unavailable")
"""
    script += (
        "Terminal(runtime_factory=unavailable).run()" if case == "storage" else "Terminal().run()"
    )
    process, master, slave = spawn_pty(script, tmp_path, 20, 60)
    try:
        if case == "malformed":
            notice = read_until(master, b"Esc Back")
            assert b"Terminal settings need attention" in notice
            assert b"malformed" in notice and b"Start a new chat" not in notice
        else:
            read_until(master, b"Esc Back")
            os.write(master, b"\x1b[B\r" if case == "empty" else b"\r")
            marker = b"No saved chats yet" if case == "empty" else b"Synthetic storage unavailable"
            notice = read_until(master, marker)
            notice = read_until(master, b"> Back", notice[notice.index(marker) :])
            assert b"> Start a new chat" not in notice
        # Curses may emit only changed cells; drain the remaining redraw bytes.
        # Home must not return before the user acknowledges the notice.
        deadline = time.monotonic() + 0.2
        while time.monotonic() < deadline:
            if select.select([master], [], [], max(0, deadline - time.monotonic()))[0]:
                notice += os.read(master, 65536)
        assert b"> Start a new chat" not in notice
        assert process.poll() is None
        os.write(master, b"\r")
        read_until(master, b"Start a new chat")
        os.write(master, b"\x1b")
        assert process.wait(timeout=3) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)
