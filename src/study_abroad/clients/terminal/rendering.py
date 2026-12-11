"""Sanitized chat content with Markdown and terminal-cell-aware wrapping."""

import os
import shutil
import sys

from rich.console import Console
from rich.markdown import Markdown
from rich.padding import Padding
from rich.table import Table
from rich.text import Text

from study_abroad.clients.terminal.streams import terminal_stream
from study_abroad.infrastructure.local_activity import safe_text


def safe_markdown(content: str, *, style: str = "none") -> Markdown:
    document = Markdown(content, justify="left", hyperlinks=False, style=style)
    pending = list(document.parsed)
    while pending:
        token = pending.pop()
        # Entity decoding happens while parsing. Sanitize decoded text and
        # destinations before Rich measures or styles them for the terminal.
        token.content = safe_text(token.content)
        for key, value in token.attrs.items():
            if isinstance(value, str):
                token.attrs[key] = safe_text(value)
        pending.extend(token.children or [])
    return document


def terminal_console() -> Console:
    stream = terminal_stream(sys.stdout)
    size = shutil.get_terminal_size((80, 24))
    width = max(1, size.columns - 1)
    plain = "NO_COLOR" in os.environ or os.environ.get("TERM") == "dumb"
    console = Console(
        file=stream,
        width=width,
        height=max(1, size.lines),
        color_system=None if plain else "auto",
        no_color=plain,
        force_jupyter=False,
        markup=False,
        highlight=False,
        emoji=False,
    )
    return console


def timestamp(elapsed: float | None) -> str:
    return f"{elapsed:05.2f}  " if elapsed is not None else ""


def show_event(label: str, text: str = "", *, elapsed: float | None = None) -> None:
    console = terminal_console()
    prefix = timestamp(elapsed)
    body = Text(f"<{label}> " + safe_text(text))
    if prefix:
        row = Table.grid(padding=0, expand=True)
        row.add_column(width=len(prefix), no_wrap=True)
        row.add_column(ratio=1)
        row.add_row(Text(prefix), body)
        console.print(row)
    else:
        console.print(body)
    console.file.flush()


def show_detail(text: str) -> None:
    console = terminal_console()
    indent = min(7, max(0, console.width - 1))
    console.print(Padding(Text(safe_text(text)), (0, 0, 0, indent)))
    console.file.flush()


def show_message(role: str, content: str, *, elapsed: float | None = None) -> None:
    # Only this renderer owns styling; untrusted text never supplies ANSI.
    content = safe_text(content)
    console = terminal_console()
    if role == "reasoning":
        console.print(Text(timestamp(elapsed) + "<provider-thinking>", style="dim"))
        indent = min(7 if elapsed is not None else 2, max(0, console.width - 1))
        console.print(Padding(safe_markdown(content, style="dim"), (0, 0, 0, indent)))
    else:
        if elapsed is None:
            label = "You" if role == "human" else "Assistant"
            console.print(Text(label + ":", style="bold cyan" if role == "ai" else "bold"))
        else:
            label = "human-message" if role == "human" else "ai-message"
            console.print(Text(timestamp(elapsed) + f"<{label}>", style="bold"))
        body = safe_markdown(content) if role == "ai" else Text(content)
        indent = min(7, max(0, console.width - 1))
        console.print(Padding(body, (0, 0, 0, indent)) if elapsed is not None else body)
    console.print()
    console.file.flush()
