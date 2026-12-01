"""Sanitized chat content with Markdown and terminal-cell-aware wrapping."""

import os
import shutil
import sys

from rich.console import Console
from rich.markdown import Markdown
from rich.text import Text

from study_abroad.infrastructure.local_activity import safe_text


def safe_markdown(content):
    document = Markdown(content, justify="left", hyperlinks=False)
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


def show_message(role, content):
    # Only this renderer owns terminal styling. Sanitize model/user text before
    # Markdown parsing; never let its escape codes bypass the general SafeOutput.
    content = safe_text(content)
    stream = sys.stdout
    while hasattr(stream, "stream"):
        stream = stream.stream
    width = max(1, shutil.get_terminal_size((80, 24)).columns - 1)
    plain = "NO_COLOR" in os.environ or os.environ.get("TERM") == "dumb"
    console = Console(
        file=stream,
        width=width,
        color_system=None if plain else "auto",
        no_color=plain,
        force_jupyter=False,
        markup=False,
        highlight=False,
        emoji=False,
    )
    label = "You" if role == "human" else "Assistant"
    console.print(Text(label + ":", style="bold cyan" if role == "ai" else "bold"))
    if role == "ai":
        # Hyperlinks remain visible text; no OSC terminal-link protocol or fetch.
        console.print(safe_markdown(content))
    else:
        console.print(Text(content))
    console.print()
    stream.flush()
