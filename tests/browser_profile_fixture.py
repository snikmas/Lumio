"""Isolated browser profile QA with real records and a deterministic assistant."""

import argparse
import json
from collections.abc import Callable
from pathlib import Path
from uuid import uuid4

import uvicorn
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field
from test_catalogue_memory_tools import runtime

from study_abroad.agent.models import FixtureChatModel
from study_abroad.api.browser import create_browser_app
from study_abroad.application.browser import BrowserWorkspace

PREFERENCE_REQUEST = (
    "Please remember that my degree goal is PhD and my study preference is "
    "Synthetic assistant preference."
)
PREFERENCE_PATCH = {"degree_goal": "phd", "study_preferences": "Synthetic assistant preference"}


class ProfileFixtureModel(FixtureChatModel):
    preference_version: Callable[[], int] = Field(exclude=True)

    def _generate(self, messages, **kwargs):
        latest = messages[-1]
        if not isinstance(latest, HumanMessage):
            return super()._generate(messages, **kwargs)
        prompt = latest.content.strip()
        if prompt == PREFERENCE_REQUEST:
            version = self.preference_version()
        else:
            previous = next(
                (
                    message
                    for message in reversed(messages[:-1])
                    if isinstance(message, (ToolMessage, HumanMessage))
                ),
                None,
            )
            if not isinstance(previous, ToolMessage) or previous.name != "update_preferences":
                return super()._generate(messages, **kwargs)
            proposal = json.loads(previous.content).get("data", {}).get("proposal")
            if (
                not proposal
                or proposal["patch"] != PREFERENCE_PATCH
                or prompt
                not in {
                    proposal["confirmation"],
                    "cancel preference change",
                }
            ):
                return super()._generate(messages, **kwargs)
            version = proposal["expected_version"]

        reply = AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "update_preferences",
                    "args": {"patch": PREFERENCE_PATCH, "expected_version": version},
                    "id": str(uuid4()),
                }
            ],
        )
        return ChatResult(generations=[ChatGeneration(message=reply)])


def profile_app(workspace, api_port, frontend_port):
    fixture = runtime(workspace)
    profile = BrowserWorkspace(fixture).profile
    fixture.model = ProfileFixtureModel(
        preference_version=lambda: profile.preferences([])["version"]
    )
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
