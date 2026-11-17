"""Synthetic browser acceptance backend; all writes use real chat tools and storage."""

import argparse
import json
import re
from pathlib import Path

import uvicorn
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from study_abroad.agent.models import FixtureChatModel
from study_abroad.api.browser import create_browser_app
from study_abroad.application.chat_runtime import create_chat_runtime


class BrowserFixtureModel(FixtureChatModel):
    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        decision = None
        if isinstance(messages[-1], HumanMessage):
            text = messages[-1].content
            if match := re.fullmatch(r"save catalogue ([\w-]+) revision (\d+)", text):
                decision = (
                    "catalogue_bookmark",
                    {
                        "opportunity_id": match[1],
                        "expected_revision": int(match[2]),
                        "action": "save",
                    },
                )
            elif match := re.fullmatch(r"remember destinations (.+) version (\d+)", text):
                decision = (
                    "update_preferences",
                    {"patch": {"destinations": [match[1]]}, "expected_version": int(match[2])},
                )
            elif re.fullmatch(r"confirm preference [a-f0-9]{20}", text):
                for message in reversed(messages):
                    if isinstance(message, ToolMessage) and message.name == "update_preferences":
                        proposal = json.loads(message.content).get("data", {}).get("proposal")
                        if proposal and proposal["confirmation"] == text:
                            decision = (
                                "update_preferences",
                                {
                                    "patch": proposal["patch"],
                                    "expected_version": proposal["expected_version"],
                                },
                            )
                        break
        if decision:
            name, args = decision
            return ChatResult(
                generations=[
                    ChatGeneration(
                        message=AIMessage(
                            content="",
                            tool_calls=[{"name": name, "args": args, "id": "browser-fixture"}],
                        )
                    )
                ]
            )
        return super()._generate(messages, stop=stop, run_manager=run_manager, **kwargs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--frontend-port", type=int, default=3047)
    args = parser.parse_args()
    runtime = create_chat_runtime(
        workspace=args.workspace,
        provider="fixture",
        fixtures=Path(__file__).parent / "fixtures/programmes",
    )
    runtime.model = BrowserFixtureModel()
    uvicorn.run(
        create_browser_app(
            runtime, origins={f"http://127.0.0.1:{args.frontend_port}"}, api_port=args.port
        ),
        host="127.0.0.1",
        port=args.port,
    )
