"""Small local selection UI. Only sanitized text crosses the curses boundary."""

import curses
import os
import sys
import textwrap
import unicodedata
from collections.abc import Callable, Sequence
from contextlib import redirect_stdout

from study_abroad.clients.terminal.streams import terminal_stream
from study_abroad.infrastructure.local_activity import safe_text


def clipped(text: str, width: int) -> str:
    result, used = [], 0
    for char in safe_text(text).replace("\n", " "):
        cells = (
            0
            if unicodedata.combining(char)
            else (2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1)
        )
        if used + cells > width:
            break
        result.append(char)
        used += cells
    return "".join(result)


def choose[T](
    title: str,
    choices: Sequence[tuple[str, T]],
    *,
    read: Callable[[str], str] = input,
    default: T | None = None,
    subtitle: str = "",
    interactive: bool = True,
) -> T | None:
    """Enter accepts the highlighted/default value; Esc/0/Back cancels everywhere."""
    if not choices:
        print(safe_text(title) + ": No saved choices yet.")
        return None
    choices = [
        (f"{label} (current)" if default is not None and value == default else label, value)
        for label, value in choices
    ]
    selected = next(
        (i for i, (_, value) in enumerate(choices) if default is not None and value == default),
        0,
    )
    stream = terminal_stream(sys.stdout)
    index: int | str | None
    if (
        interactive
        and sys.stdin.isatty()
        and stream.isatty()
        and os.environ.get("TERM", "dumb") != "dumb"
    ):
        # SafeOutput must not escape curses' own terminal protocol. Every displayed
        # string is independently sanitized in clipped(), including saved titles.
        with redirect_stdout(stream):
            try:
                index = curses.wrapper(_select, title, choices, selected, subtitle)
            except curses.error:
                # wrapper has already restored terminal modes before fallback.
                index = "fallback"
        if not isinstance(index, str):
            return None if index is None else choices[index][1]
    print(safe_text(title))
    if subtitle:
        print(safe_text(subtitle))
    for index, (label, _) in enumerate(choices):
        print(f"{'>' if index == selected else ' '} {index + 1}. {safe_text(label)}")
    while True:
        answer = read(f"Choose [Enter: {selected + 1}; 0: Back]: ").strip()
        if not answer:
            return choices[selected][1]
        if answer.lower() in {"0", "b", "back", "esc"} or "\x1b" in answer:
            return None
        if answer.isdecimal() and 1 <= int(answer) <= len(choices):
            return choices[int(answer) - 1][1]
        print("Choose a displayed number, or 0 to go back.")


def _select[T](
    screen: curses.window,
    title: str,
    choices: Sequence[tuple[str, T]],
    selected: int,
    subtitle: str,
) -> int | None:
    previous_cursor = None
    previous_escdelay = curses.get_escdelay()
    try:
        curses.set_escdelay(35)
        try:
            previous_cursor = curses.curs_set(0)
        except curses.error:
            pass
        screen.keypad(True)
        accent = curses.A_BOLD
        if curses.has_colors():
            curses.start_color()
            try:
                curses.use_default_colors()
                if "NO_COLOR" not in os.environ:
                    curses.init_pair(1, curses.COLOR_CYAN, -1)
                    accent |= curses.color_pair(1)
            except curses.error:
                pass
        while True:
            screen.erase()
            height, width = screen.getmaxyx()
            width = max(1, width - 2)

            def line(
                y: int,
                text: str,
                style: int = 0,
                *,
                height: int = height,
                width: int = width,
            ) -> None:
                if 0 <= y < height - 1:
                    try:
                        screen.addstr(y, 1, clipped(text, width), style)
                    except curses.error:
                        pass  # Resize between dimensions and drawing; redraw on next key.

            line(1, title, accent)
            descriptions = []
            for paragraph in safe_text(subtitle).splitlines():
                descriptions.extend(textwrap.wrap(paragraph, width) or [""])
            # Leave room for choices and key hints, even on a tiny terminal.
            descriptions = descriptions[: max(0, min(6, height - 8))]
            for y, text in enumerate(descriptions, 3):
                line(y, text)
            top = min(4 + len(descriptions), max(0, height - 4))
            capacity = max(1, height - top - 3)
            start = max(0, min(selected - capacity + 1, len(choices) - capacity))
            for y, index in enumerate(range(start, min(len(choices), start + capacity)), top):
                label, _ = choices[index]
                marker = ">" if index == selected else " "
                line(y, f"{marker} {label}", accent if index == selected else 0)
            if len(choices) > capacity:
                line(height - 3, f"Choice {selected + 1} of {len(choices)}")
            line(height - 2, "↑/↓ Move   Enter Choose   Esc Back")
            screen.refresh()
            key = screen.get_wch()
            if key == curses.KEY_RESIZE:
                continue
            if key == "\x1b":
                # Accept both normal and application-cursor arrow sequences. A
                # lone Esc remains Back, never a request to open another picker.
                screen.timeout(80)
                try:
                    tail = screen.get_wch()
                    if tail in {"[", "O"}:
                        tail = screen.get_wch()
                        key = {"A": curses.KEY_UP, "B": curses.KEY_DOWN}.get(str(tail), "\x1b")
                except curses.error:
                    key = "\x1b"
                finally:
                    screen.timeout(-1)
                if key == "\x1b":
                    return None
            if key in (curses.KEY_UP, "k"):
                selected = (selected - 1) % len(choices)
            elif key in (curses.KEY_DOWN, "j"):
                selected = (selected + 1) % len(choices)
            elif key in ("\n", "\r", curses.KEY_ENTER):
                return selected
            elif key == "\x03":
                raise KeyboardInterrupt
            elif key in ("q", curses.KEY_BACKSPACE, "\x7f"):
                return None
    finally:
        curses.set_escdelay(previous_escdelay)
        if previous_cursor is not None:
            try:
                curses.curs_set(previous_cursor)
            except curses.error:
                pass
