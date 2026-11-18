"""Fresh synthetic Settings QA server; hard-fails before any provider call."""

import argparse
from pathlib import Path

import uvicorn

from study_abroad.api.browser import create_browser_app
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.chat_runtime import create_chat_runtime


def guarded(runtime):
    def forbidden(**kwargs):
        raise AssertionError("Settings browser acceptance must never dispatch a model")

    runtime.model.client.complete = forbidden
    return runtime


class GuardedSettings(RuntimeSettings):
    def _build(self, provider):
        return guarded(super()._build(provider))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8797)
    parser.add_argument("--frontend-port", type=int, default=3057)
    parser.add_argument("--source-host", action="append", help="Synthetic catalogue form host")
    args = parser.parse_args()
    if args.workspace.exists() or not args.workspace.resolve().is_relative_to(Path("/tmp")):
        parser.error("Use a new, nonexistent /tmp workspace for synthetic acceptance.")
    runtime = guarded(
        create_chat_runtime(
            workspace=args.workspace,
            provider="codex-subscription-sol",
            source_hosts=args.source_host or ["example.edu"],
        )
    )
    app = create_browser_app(
        runtime,
        runtime_settings=GuardedSettings(runtime),
        api_port=args.port,
        origins={f"http://{host}:{args.frontend_port}" for host in ("127.0.0.1", "localhost")},
    )

    @app.middleware("http")
    async def identify_fixture(request, call_next):
        response = await call_next(request)
        response.headers["X-Lumio-Test-Fixture"] = "ai-settings-no-model-calls"
        return response

    uvicorn.run(app, host="127.0.0.1", port=args.port, access_log=False)
