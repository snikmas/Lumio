"""Lumio entrypoint: terminal opt-in, with legacy local commands unchanged."""

import argparse
import os
import shlex
import sys
from pathlib import Path


def install_terminal(project: str | Path, bin_dir: str | Path) -> Path:
    """Explicit, no-overwrite checkout launcher; never modify an unrelated launcher."""
    project = Path(project).absolute()
    python = project / ".venv/bin/python"
    script = project / "scripts/lumio.py"
    if (project / ".venv").is_symlink() or not os.access(python, os.X_OK) or not script.is_file():
        raise ValueError("This checkout needs its own existing .venv and scripts/lumio.py.")
    bin_dir = Path(bin_dir).expanduser().absolute()
    bin_dir.mkdir(parents=True, exist_ok=True)
    target = bin_dir / "lumio"
    payload = (
        "#!/bin/sh\n# Explicit Lumio checkout launcher. No server is started here.\n"
        f'exec {shlex.quote(str(python))} {shlex.quote(str(script))} "$@"\n'
    )
    descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o700)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        stream.write(payload)
    return target


def main(argv: list[str] | None = None, *, project: Path | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "--term":
        parser = argparse.ArgumentParser(prog="lumio --term", description="Interactive terminal")
        parser.parse_args(argv[1:])
        from study_abroad.clients.terminal.interactive import Terminal

        try:
            return Terminal().run()
        except (OSError, ValueError):
            print("Lumio: terminal preferences unavailable; inspect the app-owned XDG config path.")
            return 2
    if argv and argv[0] == "install-terminal":
        parser = argparse.ArgumentParser(
            prog="lumio install-terminal",
            description="Explicitly create a no-overwrite user-bin launcher for this checkout.",
        )
        parser.add_argument("--bin-dir", type=Path, default=Path.home() / ".local/bin")
        parser.add_argument("--project", type=Path, default=project or Path.cwd())
        args = parser.parse_args(argv[1:])
        try:
            target = install_terminal(args.project, args.bin_dir)
        except (OSError, ValueError):
            parser.exit(
                2,
                "Launcher not installed. Check the checkout/bin paths; existing files "
                "are never replaced.\n",
            )
        print(f"Installed {target}. Add its directory to PATH, then run lumio --term.")
        return 0
    if argv in (["--help"], ["-h"]):
        print("Terminal: lumio --term; explicit launcher: lumio install-terminal --help\n")
    from study_abroad.clients.local import main as local_main

    return local_main(argv, project=project)


if __name__ == "__main__":
    raise SystemExit(main())
