r"""Set up, run, back up, or restore a local Lumio checkout.

From a fresh checkout: python3 scripts/lumio.py setup
Then: python3 scripts/lumio.py run --workspace ./judge-demo \
      --provider fixture --fixtures-dir tests/fixtures/programmes

On Linux, install Python 3.12, uv, Node.js >=22.13.0 and pnpm 11.15.1 first.
Setup builds the frontend and installs the 67 MiB offline English–Chinese display pack.
Open the printed loopback URL for 知渡. Fixture mode needs no provider login.
Ctrl+C stops the launcher. Rerun the same command to reopen your workspace.
Stop all clients and workers before backup. Restore requires a NEW workspace path.
"""

import argparse
import errno
import json
import os
import re
import select
import shutil
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from types import FrameType

from study_abroad.application.workspace_archive import (
    ArchiveError,
    backup,
    restore,
    safe_path,
    workspace_lock,
)


class LaunchArguments(argparse.Namespace):
    dev: bool
    api_port: int
    web_port: int
    workspace: Path
    provider: str
    source_host: list[str] | None
    fixtures_dir: Path | None


def _project(path: str | Path) -> Path:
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


def _executable(name: str) -> str:
    executable = shutil.which(name)
    if executable is None:
        raise ArchiveError(f"Install {name} first; no global tools are installed automatically.")
    return executable


def _frontend_tools(project: Path) -> str:
    node, pnpm = _executable("node"), _executable("pnpm")
    version = subprocess.check_output([node, "--version"], text=True, timeout=10).strip()
    manifest = json.loads((project / "frontend/package.json").read_text())
    minimum = manifest["engines"]["node"].removeprefix(">=")
    stable = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", version)
    if stable is None or tuple(map(int, stable.groups())) < tuple(map(int, minimum.split("."))):
        raise ArchiveError(f"Node.js {minimum} or newer is required.")
    expected = manifest["packageManager"]
    actual = subprocess.check_output([pnpm, "--version"], text=True, timeout=10).strip()
    if expected != f"pnpm@{actual}":
        raise ArchiveError(f"Use the pnpm version declared in package.json ({expected}).")
    return pnpm


def _environment(project: Path) -> dict[str, str]:
    environment = os.environ.copy()
    environment["UV_PROJECT_ENVIRONMENT"] = str(project / ".venv")
    environment["PYTHONPATH"] = str(project / "src")
    environment["NEXT_TELEMETRY_DISABLED"] = "1"
    environment.pop("JINGDONG_NEXT_DIST_DIR", None)
    return environment


def setup(project: str | Path) -> None:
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
        [str(project / ".venv/bin/python"), "-m", "study_abroad.clients.local_render_check"],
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
    subprocess.run(
        [str(project / ".venv/bin/python"), "-m", "study_abroad.clients.local_translation_setup"],
        cwd=project,
        env=environment,
        check=True,
    )
    print("Local dependencies and production frontend are ready. No provider login was performed.")


def _available_port(port: int) -> None:
    with socket.socket() as listener:
        # Linux permits reuse after a clean shutdown with residual TIME_WAIT.
        # A listening socket still prevents this bind, even with SO_REUSEADDR.
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
        except OSError as error:
            if error.errno != errno.EADDRINUSE:
                raise
            raise ArchiveError(
                f"Loopback port {port} is already in use; choose another port."
            ) from None


def _ready(port: int, process: subprocess.Popen[bytes], *, timeout: float = 30) -> None:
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


def _worker_ready(fd: int, process: subprocess.Popen[bytes], *, timeout: float = 30) -> None:
    """The child acknowledges readiness only while holding its workspace flock."""
    if select.select([fd], [], [], timeout)[0]:
        message = os.read(fd, 32)
        if message == b"ready\n" and process.poll() is None:
            return
        if message == b"busy\n":
            raise ArchiveError(
                "Another local research worker owns this workspace; stop that worker "
                "before launching Lumio. The existing owner was left running."
            )
    raise ArchiveError("Research worker did not become ready; inspect the output above.")


def _stop(
    children: Sequence[subprocess.Popen[bytes]],
    *,
    worker: subprocess.Popen[bytes] | None = None,
    grace: float = 5,
    provider_services: Sequence[subprocess.Popen[bytes]] = (),
) -> None:
    # Each child starts in its own session. Do not pkill a name or touch an
    # already-running service belonging to another checkout or workspace.
    for child in children:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + grace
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
                if (child is worker or child in provider_services) and child.poll() is None:
                    # An in-flight provider CLI owns a separate session. Leave
                    # its worker alive through that call and cleanup;
                    # async exceptions or SIGKILL could skip provider ownership.
                    role = "research worker" if child is worker else "API provider cleanup"
                    print(
                        f"Waiting for this launcher's {role} to finish its "
                        "current request and cleanup.",
                        flush=True,
                    )
                    continue
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
    for child in children:
        # Provider cleanup owns its termination; wait for that unwind
        # rather than assuming a hard-kill deadline makes detached children safe.
        child.wait(timeout=None if child is worker or child in provider_services else 2)


def run(
    project: str | Path, args: LaunchArguments, *, langsmith_project: str | None = None
) -> None:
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
    worker_fixtures = ["--provider", args.provider]
    for host in args.source_host or []:
        worker_fixtures += ["--source-host", host]
    if args.fixtures_dir:
        fixtures_dir = str(args.fixtures_dir.absolute())
        backend += ["--fixtures-dir", fixtures_dir]
        worker_fixtures += ["--fixtures", fixtures_dir]
    for host in args.source_host or []:
        backend += ["--source-host", host]
    if langsmith_project is not None:
        backend += ["--langsmith-project", langsmith_project]
    frontend = [pnpm, "dev" if args.dev else "start", "--port", str(args.web_port)]
    children: list[subprocess.Popen[bytes]] = []
    worker = None
    provider_services: list[subprocess.Popen[bytes]] = []
    previous = {}
    stopping = False
    registering = False
    stop_pending = False

    def stop_requested(signum: int, frame: FrameType | None) -> None:
        nonlocal stop_pending
        if stopping:
            return  # Keep provider cleanup alive if Ctrl+C is repeated.
        if registering:
            stop_pending = True
            return
        raise KeyboardInterrupt

    @contextmanager
    def register_child() -> Iterator[None]:
        # Defer the Python exception, without blocking OS signals inherited by
        # the child. A stop during Popen must not escape before we own its PID.
        nonlocal registering
        registering = True
        try:
            yield
        finally:
            registering = False
            if stop_pending:
                raise KeyboardInterrupt

    with workspace_lock(args.workspace, create=True):
        try:
            for signum in (signal.SIGINT, signal.SIGTERM):
                previous[signum] = signal.signal(signum, stop_requested)
            ready_read = None
            try:
                with register_child():
                    ready_read, ready_write = os.pipe()
                    try:
                        worker = subprocess.Popen(
                            [
                                str(python),
                                "-c",
                                "from study_abroad.clients.terminal.cli import main; main()",
                                "research-worker",
                                "--workspace",
                                str(args.workspace.absolute()),
                                *worker_fixtures,
                                "--supervised-ready-fd",
                                str(ready_write),
                            ],
                            cwd=project,
                            env=environment,
                            start_new_session=True,
                            pass_fds=(ready_write,),
                        )
                        children.append(worker)
                    finally:
                        os.close(ready_write)
                _worker_ready(ready_read, worker)
            finally:
                if ready_read is not None:
                    os.close(ready_read)
            with register_child():
                children.append(
                    subprocess.Popen(backend, cwd=project, env=environment, start_new_session=True)
                )
                provider_services.append(children[-1])
            _ready(args.api_port, children[-1])
            with register_child():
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
                "Foreground launcher: Ctrl+C stops its own API, web and research worker; "
                "an in-flight provider call gets cleanup time.",
                flush=True,
            )
            while all(child.poll() is None for child in children):
                time.sleep(0.2)
            raise ArchiveError(
                "A Lumio child exited; this launcher's remaining children were stopped."
            )
        except KeyboardInterrupt:
            print("Stopping this launcher's Lumio processes.", flush=True)
        finally:
            stopping = True
            try:
                _stop(children, worker=worker, provider_services=provider_services)
            finally:
                for signum, handler in previous.items():
                    signal.signal(signum, handler)


def _recovery(project: Path, args: argparse.Namespace) -> None:
    project = _project(project)
    environment_path = project / ".venv"
    python = environment_path / "bin/python"
    if not python.is_file():
        raise ArchiveError(
            "Run Lumio setup first; recovery validates records in this checkout's .venv."
        )
    if Path(sys.prefix).absolute() != environment_path.absolute():
        command = [
            str(python),
            "-m",
            "study_abroad.clients.local",
            "--project",
            str(project),
            args.command,
            "--archive",
            str(args.archive.absolute()),
        ]
        if args.command == "backup":
            command += ["--workspace", str(args.workspace.absolute())]
            if args.stopped:
                command.append("--stopped")
        else:
            command += ["--destination", str(args.destination.absolute())]
        subprocess.run(command, cwd=project, env=_environment(project), check=True)
    elif args.command == "backup":
        print(json.dumps(backup(args.workspace, args.archive, stopped=args.stopped)))
    else:
        print(json.dumps(restore(args.archive, args.destination)))


def main(argv: list[str] | None = None, *, project: Path | None = None) -> int:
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
        "run",
        help="Run API, web and one research worker (POSIX); stop only owned children",
        epilog="Shutdown waits for in-flight research and provider cleanup; "
        "it can exceed five seconds.",
    )
    launch.add_argument("--workspace", type=Path, required=True)
    launch.add_argument(
        "--provider",
        choices=(
            "fixture",
            "codex-subscription-sol",
            "codex-subscription",
            "deepseek",
            "codex-subscription-astra",
        ),
        required=True,
    )
    launch.add_argument("--source-host", action="append")
    launch.add_argument("--fixtures-dir", type=Path)
    launch.add_argument("--api-port", type=int, default=8769)
    launch.add_argument("--web-port", type=int, default=3000)
    launch.add_argument("--langsmith-project", help="Export browser chat timings and outcomes")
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
    args = parser.parse_args(argv, namespace=LaunchArguments())
    try:
        if args.command == "setup":
            setup(args.project)
        elif args.command == "run":
            if not all(1024 <= port <= 65535 for port in (args.api_port, args.web_port)):
                parser.error("Use local ports between 1024 and 65535.")
            run(args.project, args, langsmith_project=args.langsmith_project)
        else:
            _recovery(args.project, args)
    except (ArchiveError, OSError, subprocess.SubprocessError) as error:
        parser.exit(2, f"Lumio: {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
