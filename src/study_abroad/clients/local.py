r"""Set up, run, back up, or restore a local Lumio checkout.

From a fresh checkout: python3 scripts/lumio.py setup
Then: python3 scripts/lumio.py run --workspace /absolute/new/workspace \
      --provider codex-subscription-sol --source-host www.manchester.ac.uk \
      --api-port 8769 --web-port 3000

Install Python 3.12, uv, Node.js >=22, and the package.json pnpm version first.
Authenticate the Codex CLI using its own login flow for subscription calls.
The launcher never reads authentication files or installs global tools.
Backups exclude authentication, environment files, unregistered inbox and locks.
Stop all clients and manual workers before backup; restore always uses a NEW path.
"""

import argparse
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import time
from pathlib import Path

from study_abroad.application.workspace_archive import (
    ArchiveError,
    backup,
    restore,
    safe_path,
    workspace_lock,
)


def _project(path):
    project = safe_path(path)
    if (
        not (project / "pyproject.toml").is_file()
        or not (project / "frontend/package.json").is_file()
    ):
        raise ArchiveError(
            "Select a Lumio source checkout with pyproject.toml and frontend/package.json."
        )
    for relative in (".venv", "frontend/node_modules"):
        candidate = project / relative
        if candidate.is_symlink():
            raise ArchiveError(
                "Use this checkout's own .venv and frontend/node_modules; "
                "linked dependencies are not accepted."
            )
    return project


def _executable(name):
    executable = shutil.which(name)
    if executable is None:
        raise ArchiveError(f"Install {name} first; no global tools are installed automatically.")
    return executable


def _frontend_tools(project):
    node, pnpm = _executable("node"), _executable("pnpm")
    version = subprocess.check_output([node, "--version"], text=True, timeout=10).strip()
    if not re.fullmatch(r"v\d+\.\d+\.\d+", version) or int(version[1:].split(".")[0]) < 22:
        raise ArchiveError("Node.js 22 or newer is required.")
    expected = json.loads((project / "frontend/package.json").read_text())["packageManager"]
    actual = subprocess.check_output([pnpm, "--version"], text=True, timeout=10).strip()
    if expected != f"pnpm@{actual}":
        raise ArchiveError(f"Use the pnpm version declared in package.json ({expected}).")
    return pnpm


def _environment(project):
    environment = os.environ.copy()
    environment["UV_PROJECT_ENVIRONMENT"] = str(project / ".venv")
    environment["PYTHONPATH"] = str(project / "src")
    environment["NEXT_TELEMETRY_DISABLED"] = "1"
    environment.pop("JINGDONG_NEXT_DIST_DIR", None)
    return environment


def setup(project):
    project = _project(project)
    pnpm = _frontend_tools(project)
    environment = _environment(project)
    subprocess.run(
        [_executable("uv"), "sync", "--frozen", "--project", str(project)],
        cwd=project,
        env=environment,
        check=True,
    )
    subprocess.run(
        [pnpm, "install", "--frozen-lockfile"],
        cwd=project / "frontend",
        env=environment,
        check=True,
    )
    subprocess.run([pnpm, "build"], cwd=project / "frontend", env=environment, check=True)
    print("Local dependencies and production frontend are ready. No provider login was performed.")


def _available_port(port):
    with socket.socket() as listener:
        try:
            listener.bind(("127.0.0.1", port))
        except OSError:
            raise ArchiveError(
                f"Loopback port {port} is already in use; choose another port."
            ) from None


def _ready(port, process, *, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise ArchiveError("A Lumio child exited during startup; inspect the output above.")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.1)
    raise ArchiveError(
        "Local service startup timed out; only this launcher's children will be stopped."
    )


def _stop(children):
    # Each child starts in its own session. Do not pkill a name or touch an
    # already-running service belonging to another checkout or workspace.
    for child in children:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        active = []
        for child in children:
            child.poll()  # Reap our exited group leader, without missing its descendants.
            try:
                os.killpg(child.pid, 0)
                active.append(child)
            except ProcessLookupError:
                pass
        if not active:
            break
        time.sleep(0.05)
    else:
        for child in active:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
    for child in children:
        child.wait(timeout=2)


def run(project, args):
    project = _project(project)
    pnpm = _frontend_tools(project)
    python = project / ".venv/bin/python"
    if not python.is_file() or not (project / "frontend/node_modules").is_dir():
        raise ArchiveError("Run python3 scripts/lumio.py setup in this checkout first.")
    if not args.dev and not (project / "frontend/.next/BUILD_ID").is_file():
        raise ArchiveError(
            "Production frontend is not built; run setup first or explicitly use --dev."
        )
    if args.api_port == args.web_port:
        raise ArchiveError("API and web ports must differ.")
    if args.provider == "fixture":
        if args.source_host or not args.fixtures_dir or not args.fixtures_dir.is_dir():
            raise ArchiveError("Fixture mode requires --fixtures-dir and no --source-host.")
    elif not args.source_host or args.fixtures_dir:
        raise ArchiveError(
            "Live mode requires explicit --source-host values and no --fixtures-dir."
        )
    for host in args.source_host or []:
        if not re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?", host) or ".." in host:
            raise ArchiveError(
                "Source hosts must be bare DNS host names, without URLs or wildcards."
            )
    for port in (args.api_port, args.web_port):
        _available_port(port)
    environment = _environment(project)
    environment["JINGDONG_BACKEND_PORT"] = str(args.api_port)
    backend = [
        str(python),
        "-m",
        "study_abroad.clients.web",
        "--workspace",
        str(args.workspace.absolute()),
        "--provider",
        args.provider,
        "--port",
        str(args.api_port),
        "--frontend-port",
        str(args.web_port),
    ]
    if args.fixtures_dir:
        backend += ["--fixtures-dir", str(args.fixtures_dir.absolute())]
    for host in args.source_host or []:
        backend += ["--source-host", host]
    frontend = [pnpm, "dev" if args.dev else "start", "--port", str(args.web_port)]
    children = []
    previous = {}

    def stop_requested(signum, frame):
        raise KeyboardInterrupt

    with workspace_lock(args.workspace, create=True):
        try:
            for signum in (signal.SIGINT, signal.SIGTERM):
                previous[signum] = signal.signal(signum, stop_requested)
            children.append(
                subprocess.Popen(backend, cwd=project, env=environment, start_new_session=True)
            )
            _ready(args.api_port, children[-1])
            children.append(
                subprocess.Popen(
                    frontend, cwd=project / "frontend", env=environment, start_new_session=True
                )
            )
            _ready(args.web_port, children[-1])
            print(
                f"Lumio: http://127.0.0.1:{args.web_port} | provider: {args.provider}", flush=True
            )
            print(
                "Foreground launcher: Ctrl+C stops only its own API and web processes.", flush=True
            )
            while all(child.poll() is None for child in children):
                time.sleep(0.2)
            raise ArchiveError("A Lumio child exited; this launcher's remaining child was stopped.")
        except KeyboardInterrupt:
            print("Stopping this launcher's Lumio processes.", flush=True)
        finally:
            for signum, handler in previous.items():
                signal.signal(signum, handler)
            _stop(children)


def main(argv=None, *, project=None):
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--project",
        type=Path,
        default=project or Path.cwd(),
        help="Lumio source checkout (default: this script's checkout)",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser(
        "setup", help="Install THIS checkout's frozen dependencies and build the frontend"
    )
    launch = commands.add_parser(
        "run", help="Run API and web in foreground; Ctrl+C stops only owned children"
    )
    launch.add_argument("--workspace", type=Path, required=True)
    launch.add_argument(
        "--provider",
        choices=("fixture", "codex-subscription-sol", "codex-subscription", "deepseek"),
        required=True,
    )
    launch.add_argument("--source-host", action="append")
    launch.add_argument("--fixtures-dir", type=Path)
    launch.add_argument("--api-port", type=int, default=8769)
    launch.add_argument("--web-port", type=int, default=3000)
    launch.add_argument(
        "--dev",
        action="store_true",
        help="Explicitly run Next development mode instead of production build",
    )
    save = commands.add_parser(
        "backup", help="OFFLINE only; archive application state, originals and checksums"
    )
    save.add_argument("--workspace", type=Path, required=True)
    save.add_argument("--archive", type=Path, required=True)
    save.add_argument(
        "--stopped",
        action="store_true",
        help="I have stopped ALL Lumio clients and manual/background workers; "
        "the launcher lock alone cannot prove that",
    )
    recover = commands.add_parser(
        "restore", help="Validate archive and restore into a NEW, nonexistent workspace path"
    )
    recover.add_argument("--archive", type=Path, required=True)
    recover.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "setup":
            setup(args.project)
        elif args.command == "run":
            if not all(1024 <= port <= 65535 for port in (args.api_port, args.web_port)):
                parser.error("Use local ports between 1024 and 65535.")
            run(args.project, args)
        elif args.command == "backup":
            print(json.dumps(backup(args.workspace, args.archive, stopped=args.stopped)))
        else:
            print(json.dumps(restore(args.archive, args.destination)))
    except (ArchiveError, OSError, subprocess.SubprocessError) as error:
        parser.exit(2, f"Lumio: {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
