"""Isolated browser profile QA with real records and a deterministic assistant."""

import argparse
from pathlib import Path

import uvicorn
from test_catalogue_memory_tools import Decisions, runtime

from study_abroad.api.browser import create_browser_app
from study_abroad.application.browser import BrowserWorkspace


def profile_app(workspace, api_port, frontend_port):
    fixture = runtime(workspace)
    profile = BrowserWorkspace(fixture).profile

    def suggest_preferences(_messages):
        return "update_preferences", {
            "patch": {"degree_goal": "phd", "study_preferences": "Synthetic assistant preference"},
            "expected_version": profile.preferences([])["version"],
        }

    fixture.model = Decisions(decision=suggest_preferences)
    app = create_browser_app(
        fixture, origins={f"http://127.0.0.1:{frontend_port}"}, api_port=api_port
    )

    @app.middleware("http")
    async def identify_fixture(request, call_next):
        response = await call_next(request)
        response.headers["X-Lumio-Test-Fixture"] = "profile-offline"
        return response

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8798)
    parser.add_argument("--frontend-port", type=int, default=3058)
    args = parser.parse_args()
    if args.workspace.exists() or not args.workspace.resolve().is_relative_to(Path("/tmp")):
        parser.error("Use a new, nonexistent /tmp workspace for synthetic acceptance.")
    app = profile_app(args.workspace, args.port, args.frontend_port)
    uvicorn.run(app, host="127.0.0.1", port=args.port, access_log=False)
