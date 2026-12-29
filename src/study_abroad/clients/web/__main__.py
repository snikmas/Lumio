"""Run the explicit local browser backend without loading .env or provider secrets."""

import argparse
from pathlib import Path
from types import FrameType

import uvicorn

from study_abroad.api.browser import create_browser_app
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.infrastructure.providers.execution import request_shutdown, reset_shutdown
from study_abroad.infrastructure.tracing import LangSmithTracing


class LocalServer(uvicorn.Server):
    def handle_exit(self, sig: int, frame: FrameType | None) -> None:
        request_shutdown()
        super().handle_exit(sig, frame)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument(
        "--provider",
        choices=(
            "fixture",
            "deepseek",
            "codex-subscription",
            "codex-subscription-sol",
            "codex-subscription-astra",
        ),
        default="codex-subscription-sol",
    )
    parser.add_argument("--fixtures-dir", type=Path)
    parser.add_argument("--source-host", action="append")
    parser.add_argument("--search-provider", choices=("none", "deepseek"), default="none")
    parser.add_argument("--port", type=int, default=8769)
    parser.add_argument("--frontend-port", type=int, default=3000)
    parser.add_argument("--langsmith-project", help="Export browser chat timings and outcomes")
    args = parser.parse_args()
    if not (1024 <= args.port <= 65535 and 1024 <= args.frontend_port <= 65535):
        parser.error("Use local ports between 1024 and 65535.")
    tracing = None
    if args.langsmith_project is not None:
        try:
            tracing = LangSmithTracing.configured(project=args.langsmith_project)
        except ValueError as error:
            parser.error(str(error))
    runtime = create_chat_runtime(
        workspace=args.workspace,
        provider=args.provider,
        fixtures=args.fixtures_dir,
        source_hosts=args.source_host,
        search_provider=args.search_provider,
        tracing=tracing,
    )
    app = create_browser_app(
        runtime,
        origins={f"http://{host}:{args.frontend_port}" for host in ("127.0.0.1", "localhost")},
        api_port=args.port,
    )
    print(f"Local API: http://127.0.0.1:{args.port}; selected route: {runtime.route}", flush=True)
    if tracing is not None:
        print(f"LangSmith project: {tracing.project} (chat metadata only)", flush=True)
    reset_shutdown()
    LocalServer(uvicorn.Config(app, host="127.0.0.1", port=args.port, access_log=False)).run()


if __name__ == "__main__":
    main()
