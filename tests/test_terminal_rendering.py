"""Readable chat output from public/synthetic replies, including real PTYs."""

import io
import os
import re
from contextlib import redirect_stdout

import pytest
from rich.cells import cell_len
from test_terminal_menu import read_until, spawn_pty

from study_abroad.clients.terminal import rendering
from study_abroad.clients.terminal.interactive import SafeOutput, Terminal

CATALOGUE = """The catalogue currently includes **50 universities across 15 destinations**:

- **United Kingdom:** The University of Manchester; University of Oxford;
University of Cambridge; University College London; The University of Edinburgh;
The University of Southampton.
- **Australia:** The University of Melbourne; The University of Sydney; Monash University;
The Australian National University.
- **Switzerland:** ETH Zürich; EPFL.

Coverage includes selected programmes at each university, rather than their full course
offerings. These synthetic examples are for display testing.

Which subject and degree level would you like to explore?"""


@pytest.mark.parametrize("columns", [94, 80, 60, 24])
def test_markdown_catalogue_wraps_at_words_and_preserves_names(monkeypatch, capsys, columns):
    monkeypatch.setattr(
        rendering.shutil, "get_terminal_size", lambda _: os.terminal_size((columns, 24))
    )
    rendering.show_message("ai", CATALOGUE)
    output = capsys.readouterr().out
    assert "**" not in output
    assert "Assistant:" in output and "• United Kingdom:" in output
    assert all(cell_len(line) <= columns - 1 for line in output.splitlines())
    # Every ordinary word stays intact instead of terminal autowrap breaking it.
    for word in re.findall(r"[\w]+", CATALOGUE):
        assert word in output
    normalized = " ".join(output.split())
    assert "University of Cambridge" in normalized
    assert "The Australian National University" in normalized
    assert "Which subject and degree level would you like to explore?" in normalized


def test_user_text_stays_literal_and_model_controls_cannot_escape(monkeypatch):
    monkeypatch.setenv("NO_COLOR", "1")
    stream = io.StringIO()
    with redirect_stdout(SafeOutput(stream)):
        rendering.show_message("human", "Please explain **this literal text**")
        rendering.show_message(
            "ai", "**Answer**\x1b[2J\r\u202e\n[Official](https://example.edu/programme)"
        )
    output = stream.getvalue()
    assert "**this literal text**" in output
    assert "**Answer**" not in output
    assert "\x1b" not in output and "\r" not in output and "\u202e" not in output
    assert "\\u001b" in output and "\\u202e" in output
    assert "https://example.edu/programme" in output


def test_code_unicode_and_long_links_remain_bounded(monkeypatch, capsys):
    monkeypatch.setattr(rendering.shutil, "get_terminal_size", lambda _: os.terminal_size((40, 24)))
    rendering.show_message(
        "ai",
        "## Next step\n\n大学申请进度：请先选择专业。\n\n"
        "```python\nprint('synthetic')\n```\n\n"
        "https://example.edu/" + "a" * 300 + "\n\n" + "long " * 5000,
    )
    output = capsys.readouterr().out
    assert "大学申请进度" in output and "synthetic" in output
    assert "```" not in output and "[truncated]" in output
    assert all(cell_len(line) <= 39 for line in output.splitlines())


def test_current_and_history_use_same_message_renderer(monkeypatch, capsys, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    term = Terminal(read=lambda _: "")
    view = {
        "pending": False,
        "session_id": "synthetic",
        "messages": [
            {"type": "human", "data": {"content": "Show universities"}},
            {"type": "ai", "data": {"content": CATALOGUE}},
        ],
    }
    term.show(view)
    current = capsys.readouterr().out
    term.show(view, history=True)
    history = capsys.readouterr().out
    assert current in history and "**" not in history


@pytest.mark.parametrize("columns", [94, 60])
@pytest.mark.parametrize("no_color", [False, True])
def test_actual_pty_renders_reply_at_window_width(tmp_path, columns, no_color):
    # This exercises the same SafeOutput boundary as Terminal.run, with real
    # TTY color detection and window dimensions, without provider/user data.
    script = """
import sys
from contextlib import redirect_stdout
from study_abroad.clients.terminal.interactive import SafeOutput
from study_abroad.clients.terminal.rendering import show_message
with redirect_stdout(SafeOutput(sys.stdout)):
    show_message('ai', REPLY)
print('RENDER_COMPLETE', flush=True)
""".replace("REPLY", repr(CATALOGUE))
    process, master, slave = spawn_pty(
        script, tmp_path, 30, columns, {"NO_COLOR": "1"} if no_color else {}
    )
    try:
        output = read_until(master, b"RENDER_COMPLETE")
        assert process.wait(timeout=3) == 0
        assert b"**" not in output and b"Traceback" not in output
        assert b"\x1b]8;" not in output
        if no_color:
            assert b"\x1b" not in output
        else:
            assert b"\x1b[1" in output  # Actual bold styling, not escaped ANSI text.
        visible = re.sub(rb"\x1b\[[0-9;]*m", b"", output).decode().replace("\r", "")
        assert all(cell_len(line) <= columns - 1 for line in visible.splitlines())
        assert "University of Cambridge" in " ".join(visible.split())
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)


@pytest.mark.parametrize(
    "content",
    [
        "**Official** &#x202e;example.edu&#x202c;",
        "[Official](https://example.edu/&#x202e;name&#x202c;)",
        "&#x200b;invisible&#x200d;characters&#x2066;",
        "- **Source:** &#8238;University of Cambridge&#8236;",
    ],
)
@pytest.mark.parametrize("role", ["ai", "reasoning"])
def test_decoded_markdown_controls_are_sanitized_before_layout(monkeypatch, content, role):
    monkeypatch.setenv("NO_COLOR", "1")
    stream = io.StringIO()
    with redirect_stdout(SafeOutput(stream)):
        rendering.show_message(role, content)
    output = stream.getvalue()
    assert all(c not in output for c in ("\u202e", "\u202c", "\u200b", "\u200d", "\u2066", "\x1b"))
    if content.startswith("[Official]"):
        # markdown-it normalizes URL controls to percent-encoded ASCII.
        assert "%E2%80%AEname%E2%80%AC" in output
    else:
        assert "\\u" in output


@pytest.mark.parametrize("columns", [94, 60, 24])
def test_reasoning_uses_quiet_markdown_and_spacing(monkeypatch, capsys, tmp_path, columns):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setattr(
        rendering.shutil, "get_terminal_size", lambda _: os.terminal_size((columns, 24))
    )
    term = Terminal(read=lambda _: "")
    term.show_activity({"kind": "model", "phase": "start", "name": "agent.model"})
    term.show_activity(
        {
            "kind": "reasoning",
            "phase": "finish",
            "name": "synthetic",
            "label": "Provider reasoning summary",
            "text": "**Responding with JSON greeting**",
        }
    )
    rendering.show_message("ai", "Hi! What would you like to do?")
    output = capsys.readouterr().out
    assert "**" not in output and "<provider-thinking>" in output
    assert "  Responding" in output and "Assistant:" in output
    assert output.count("<model-status>") == 1
    assert "greeting\n\nAssistant:" in "\n".join(line.rstrip() for line in output.splitlines())
    assert all(cell_len(line) <= columns - 1 for line in output.splitlines())


def test_real_pty_reasoning_is_dim_and_markdown_is_rendered(tmp_path):
    script = """
import sys
from contextlib import redirect_stdout
from study_abroad.clients.terminal.interactive import SafeOutput, Terminal
with redirect_stdout(SafeOutput(sys.stdout)):
    term = Terminal(read=lambda _: '')
    term.show_activity({'kind':'reasoning','phase':'finish','name':'synthetic',
        'label':'Provider reasoning summary','text':'**Responding with JSON greeting**'})
    term.show({'pending':False,'messages':[{'type':'ai','data':{'content':'Hi!'}}]})
print('REASONING_COMPLETE', flush=True)
"""
    process, master, slave = spawn_pty(script, tmp_path, 20, 60)
    try:
        output = read_until(master, b"REASONING_COMPLETE")
        assert process.wait(timeout=3) == 0
        assert b"**" not in output and b"<provider-thinking>" in output
        assert re.search(rb"\x1b\[[0-9;]*2[;m]", output)  # Dim comes from trusted Rich styles.
        visible = re.sub(rb"\x1b\[[0-9;]*m", b"", output).decode().replace("\r", "")
        assert "  Responding with JSON greeting" in visible
        assert "Assistant:" in visible and "Hi!" in visible
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)
