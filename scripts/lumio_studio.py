"""Load Lumio's chat graph for local Studio debugging with an isolated fixture workspace."""

from pathlib import Path

from study_abroad.application.chat_runtime import create_chat_runtime

_project = Path(__file__).resolve().parents[1]
# Keep fixture application records alongside the checkpoint files created by Agent Server.
_runtime = create_chat_runtime(
    workspace=_project / ".langgraph_api" / "lumio-fixtures",
    provider="fixture",
    fixtures=_project / "tests" / "fixtures" / "programmes",
)
# Agent Server owns Studio thread checkpoints. The browser continues using its local workspace.
graph = _runtime.compile_graph()
