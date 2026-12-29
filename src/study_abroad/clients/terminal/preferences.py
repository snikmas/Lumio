"""Only Lumio-owned, non-secret terminal preferences; no ambient config loading."""

import json
import os
import re
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path

from study_abroad.infrastructure.private_files import private_directory, private_file

PROVIDERS = (
    "codex-subscription-sol",
    "codex-subscription",
    "deepseek",
    "fixture",
    "codex-subscription-astra",
)


def xdg(name: str, fallback: str) -> Path:
    value = os.environ.get(name)
    return Path(value) if value and Path(value).is_absolute() else Path.home() / fallback


def hosts(text: str) -> list[str]:
    values = sorted(set(text.lower().replace(",", " ").split()))
    if not values or any(
        len(value) > 253
        or "." not in value
        or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", p) for p in value.split("."))
        for value in values
    ):
        raise ValueError("Use explicit DNS hostnames, not URLs, paths, ports or wildcards.")
    return values


@dataclass
class Preferences:
    workspace: str = field(
        default_factory=lambda: str(xdg("XDG_DATA_HOME", ".local/share") / "lumio/terminal-live")
    )
    fixture_workspace: str = field(
        default_factory=lambda: str(
            xdg("XDG_DATA_HOME", ".local/share") / "lumio/terminal-fixtures"
        )
    )
    provider: str = "codex-subscription-sol"
    source_hosts: list[str] = field(default_factory=lambda: ["www.manchester.ac.uk"])
    fixtures: str | None = None
    activity: bool = True

    @property
    def active_workspace(self) -> Path:
        return Path(self.fixture_workspace if self.provider == "fixture" else self.workspace)


class PreferenceStore:
    def __init__(self) -> None:
        self.path = xdg("XDG_CONFIG_HOME", ".config") / "lumio/terminal.json"
        self.warning: str | None = None
        self.damaged = False

    def load(self) -> tuple[Preferences, bool]:
        if not self.path.exists() and not self.path.is_symlink():
            return Preferences(), True
        private_file(self.path)
        try:
            if self.path.stat().st_size > 16_384:
                raise ValueError
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict) or set(raw) != set(asdict(Preferences())):
                raise ValueError
            prefs = Preferences(**raw)
            if prefs.provider not in PROVIDERS or type(prefs.activity) is not bool:
                raise ValueError
            for path in (prefs.workspace, prefs.fixture_workspace):
                if not isinstance(path, str) or not Path(path).is_absolute():
                    raise ValueError
            if not isinstance(prefs.source_hosts, list) or not all(
                isinstance(h, str) for h in prefs.source_hosts
            ):
                raise ValueError
            prefs.source_hosts = hosts(" ".join(prefs.source_hosts))
            if prefs.fixtures is not None and (
                not isinstance(prefs.fixtures, str) or not Path(prefs.fixtures).is_absolute()
            ):
                raise ValueError
            if prefs.provider == "fixture" and prefs.fixtures is None:
                raise ValueError
            if Path(prefs.workspace).resolve() == Path(prefs.fixture_workspace).resolve():
                raise ValueError
            return prefs, False
        except (ValueError, TypeError, UnicodeError):
            self.damaged = True
            self.warning = (
                "Terminal preferences are malformed; using temporary defaults. Original retained. "
                "Use /settings reset to explicitly replace them, or /workspace to reconnect."
            )
            return Preferences(), False

    def save(self, prefs: Preferences, *, reset: bool = False) -> None:
        if self.damaged and not reset:
            return  # Never silently replace malformed preferences.
        private_directory(self.path.parent)
        if self.path.exists() or self.path.is_symlink():
            private_file(self.path)
        descriptor, name = tempfile.mkstemp(prefix=".terminal-", dir=self.path.parent)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                json.dump(asdict(prefs), stream, ensure_ascii=False)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
            self.damaged = False
        finally:
            if os.path.exists(name):
                os.unlink(name)
