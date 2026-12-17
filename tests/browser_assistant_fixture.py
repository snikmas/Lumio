"""Serve the actual assistant API with synthetic inference and offline sources only."""

import argparse
from contextlib import ExitStack
from pathlib import Path
from threading import Event, Lock
from unittest.mock import patch

import uvicorn
from fastapi import HTTPException
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from study_abroad.agent.models import FixtureChatModel
from study_abroad.api.browser import create_browser_app
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.domain.models import ApplicationDraft
from study_abroad.infrastructure import chinese_translation
from study_abroad.infrastructure.providers.codex_subscription import (
    SUBSCRIPTION_MODELS,
    SubscriptionError,
)


class InferenceCalls:
    def __init__(self):
        self.lock = Lock()
        self.calls = []
        self.pending = {}

    def record(self, message, route):
        with self.lock:
            gate = Event() if message.startswith("Synthetic delayed question ") else None
            if gate:
                self.pending[message] = gate
            self.calls.append({"message": message, "route": route})
        if gate and not gate.wait(30):
            raise AssertionError("The browser test did not release synthetic inference.")

    def snapshot(self):
        with self.lock:
            return list(self.calls)

    def release(self, message):
        with self.lock:
            gate = self.pending.pop(message, None)
        if gate is None:
            raise HTTPException(status_code=404, detail="No matching synthetic turn.")
        gate.set()


class AssistantBrowserModel(FixtureChatModel):
    recorded_route: str
    calls: InferenceCalls

    def _generate(self, messages, **kwargs):
        text = next(
            message.content for message in reversed(messages) if isinstance(message, HumanMessage)
        )
        starter_prompts = {
            "我想规划留学申请，请先问我需要了解哪些背景信息。",
            "我还没有选定项目，想先了解申请材料通常有哪些，以及哪些要求必须按项目核实。",
        }
        if not isinstance(text, str) or (
            not text.startswith("Synthetic ") and text not in starter_prompts
        ):
            raise AssertionError("Only synthetic assistant acceptance requests are permitted.")
        self.calls.record(text, self.recorded_route)
        failures = {
            "Synthetic quota question ": "subscription_quota_exceeded",
            "Synthetic unavailable question ": "subscription_model_unavailable",
        }
        for prefix, code in failures.items():
            if text.startswith(prefix):
                raise SubscriptionError(code, "Synthetic selected model failure.")
        message = AIMessage(
            additional_kwargs={"conversation_title": "Planning my university applications"},
            content=(
                "The university offers academic support throughout the semester."
                if "English translation example" in text
                else f"Synthetic answer from {self.recorded_route}"
            ),
        )
        return ChatResult(generations=[ChatGeneration(message=message)])


class SyntheticSettings(RuntimeSettings):
    def choices(self):
        choices = super().choices()
        for choice in choices:
            if choice["provider"] == "chatgpt-subscription":
                choice.update(
                    selectable=True, availability="configured", reason="本地合成测试模型。"
                )
        return choices


def make_app(workspace, frontend_port, api_port):
    calls = InferenceCalls()

    def offline_runtime(provider):
        # A live-shaped session gives the real authorization path exercise while
        # fixture construction excludes external inference and source adapters.
        runtime = create_chat_runtime(
            workspace=workspace,
            provider="fixture",
            fixtures=Path(__file__).parent / "fixtures/programmes",
        )
        runtime.route = f"codex-subscription:{SUBSCRIPTION_MODELS[provider]}:high"
        runtime.policy = {"mode": "live", "source_hosts": ["example.invalid"], "runtime_version": 1}
        runtime.model = AssistantBrowserModel(recorded_route=runtime.route, calls=calls)
        return runtime

    runtime = offline_runtime("codex-subscription-sol")
    settings = SyntheticSettings(runtime, runtime_factory=offline_runtime)
    app = create_browser_app(
        runtime,
        runtime_settings=settings,
        api_port=api_port,
        origins={f"http://{host}:{frontend_port}" for host in ("127.0.0.1", "localhost")},
    )

    @app.middleware("http")
    async def identify_fixture(request, call_next):
        response = await call_next(request)
        response.headers["X-Lumio-Test-Fixture"] = "assistant-synthetic-model-only"
        return response

    @app.post("/api/_test/application-pair")
    def application_pair():
        ids = []
        for institution, programme in (
            ("Northbridge", "MSc Design"),
            ("Eastmere", "MSc Computing"),
        ):
            draft = ApplicationDraft.model_validate(
                {
                    "target": {
                        "institution": institution,
                        "programme": programme,
                        "qualification": "master",
                        "intake": "September 2027",
                        "candidate_url": f"https://example.invalid/{institution}",
                    },
                    "preparation_state": "needs_evidence_review",
                    "next_action": {
                        "owner": "applicant",
                        "description": "Review the transcript requirement",
                        "reason": "Synthetic application walkthrough",
                    },
                }
            )
            ids.append(str(runtime.applications.save(draft)))
        return {"ok": True, "data": ids}

    @app.get("/api/_test/assistant-calls")
    def model_calls():
        return {"ok": True, "data": calls.snapshot()}

    @app.post("/api/_test/assistant-release")
    def release_model(body: dict[str, str]):
        calls.release(body["message"])
        return {"ok": True, "data": None}

    return app


def synthetic_translation(text: str, model: None, tokenizer: None) -> str:
    """Deterministic inference for the same single example as AssistantBrowserModel."""
    if text == "The university offers academic support throughout the semester.":
        return "学校在整个学期提供学术支持。"
    return text


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8798)
    parser.add_argument("--frontend-port", type=int, default=3058)
    parser.add_argument("--synthetic-translation", action="store_true")
    args = parser.parse_args()
    if args.workspace.exists() or not args.workspace.resolve().is_relative_to(Path("/tmp")):
        parser.error("Use a new, nonexistent /tmp workspace for synthetic acceptance.")
    with ExitStack() as inference:
        if args.synthetic_translation:
            print("Using synthetic translation inference for browser recovery tests.")
            inference.enter_context(
                patch.object(chinese_translation, "installed", return_value=True)
            )
            inference.enter_context(
                patch.object(chinese_translation, "_load_model", return_value=(None, None))
            )
            inference.enter_context(
                patch.object(chinese_translation, "_infer", synthetic_translation)
            )
        uvicorn.run(
            make_app(args.workspace, args.frontend_port, args.port),
            host="127.0.0.1",
            port=args.port,
        )
