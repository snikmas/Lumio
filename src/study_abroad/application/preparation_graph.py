"""Serial preparation graph with repository reconciliation at every boundary.

Checkpoints contain references only. Stage intents precede external work; a
committed result wins over an older checkpoint. Continuing invokes a new bounded
pass through the graph, skipping committed stages, even if the last pass ended.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import TYPE_CHECKING, Protocol
from uuid import UUID

from langchain_core.runnables import RunnableConfig

from study_abroad.application.preparation_stages import StageName, stage_payload
from study_abroad.application.preparation_workflows import PreparationWorkflow
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

if TYPE_CHECKING:
    from study_abroad.application.preparation_tasks import PreparationTasks

import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import timedelta
from typing import TypedDict
from uuid import uuid4

from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context
from pydantic import TypeAdapter, ValidationError

from study_abroad.application.preparation_contracts import PreparationResult
from study_abroad.application.preparation_inspection import (
    ResolvedPreparation,
    _failure,
    assemble_preparation_preview,
    resolve_preparation,
)
from study_abroad.application.preparation_stages import STAGES, StageArtifact, content_hash
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.infrastructure.providers.execution import provider_execution
from study_abroad.infrastructure.sources.live_programme import ExtractedCandidate, SourceManifest

_STAGES: tuple[StageName, ...] = STAGES
_execution: ContextVar[tuple[SqliteSaver, Callable[[], bool]] | None] = ContextVar(
    "preparation_execution", default=None
)


@contextmanager
def preparation_execution(saver: SqliteSaver, guard: Callable[[], bool]) -> Iterator[None]:
    token = _execution.set((saver, guard))
    try:
        yield
    finally:
        _execution.reset(token)


class PreparationGraphState(TypedDict, total=False):
    chat_id: str
    workflow_id: str
    generation: int
    stage_ref: str | None
    current_stage: str
    terminal: bool
    error_code: str | None


class PreparationNode(Protocol):
    def __call__(self, state: PreparationGraphState) -> PreparationGraphState: ...


class PreparationGraph:
    def __init__(
        self,
        tasks: PreparationTasks,
        workflow: PreparationWorkflow,
        binding_revision: int,
        selected_application_id: UUID | None,
    ) -> None:
        self.tasks = tasks
        self.workflow = workflow
        self.binding_revision = binding_revision
        self.selected_application_id = selected_application_id
        self.service = tasks.staged_service()
        self.backend = tasks.staged_backend()
        self.policy = self.service.cache_namespace + ":" + self.backend.policy_identity()
        self.guard_callback: Callable[[], bool] = lambda: False

    def guard(self) -> None:
        from study_abroad.agent.chat import ChatError

        try:
            stopped = self.guard_callback()
        except ChatError as error:
            raise ResearchFailure(
                error.code, "Current session permission blocks preparation."
            ) from None
        if stopped:
            raise ResearchFailure("stopped", "Preparation stopped before the next dispatch.")

    def _owned(self, tx: PreparationTransaction) -> PreparationWorkflow:
        current = tx.load(self.workflow.chat_id, self.workflow.workflow_id)
        from study_abroad.application.research_ownership import background_owned

        owned = background_owned(tx, current.workflow_id)
        active, revision = tx.binding(current.chat_id)
        if (
            current.workflow_revision != self.workflow.workflow_revision
            or current.request_revision != self.workflow.request_revision
            or (
                not owned
                and (
                    revision != self.binding_revision
                    or active is None
                    or active.workflow_id != current.workflow_id
                )
            )
        ):
            raise PreparationWorkflowError(
                "workflow_conflict", "The task changed during preparation."
            )
        if current.request.application_id:
            if (
                tx.application(current.request.application_id).version
                != current.expected_application_version
            ):
                raise PreparationWorkflowError(
                    "application_conflict", "The saved application changed; start a new recheck."
                )
        return current

    def _stages(self, tx: PreparationTransaction) -> dict[StageName, StageArtifact]:
        stages = tx.stages(self._owned(tx))
        previous = None
        for name in _STAGES:
            artifact = stages.get(name)
            if artifact is None:
                if any(n in stages for n in STAGES[STAGES.index(name) + 1 :]):
                    raise PreparationWorkflowError(
                        "stage_artifact_unavailable", "A preserved input artifact is missing."
                    )
                break
            if artifact.policy != self.policy:
                raise PreparationWorkflowError(
                    "refresh_required",
                    "Research configuration changed; explicitly refresh this task.",
                )
            if artifact.input_ref != previous:
                raise PreparationWorkflowError(
                    "stage_artifact_unavailable", "Preserved stage lineage is inconsistent."
                )
            if artifact.status == "done":
                previous = artifact.artifact_id
            elif any(n in stages for n in STAGES[STAGES.index(name) + 1 :]):
                raise PreparationWorkflowError(
                    "stage_artifact_unavailable", "A stage references an uncommitted input."
                )
        return stages

    def _fresh(self, manifest: SourceManifest) -> None:
        now = self.service.clock()
        if not all(
            self.service.max_age >= now - p.checked_at >= timedelta(0) for p in manifest.pages
        ):
            raise ResearchFailure(
                "refresh_required", "Source snapshot is old; explicitly refresh before continuing."
            )

    def _operation(self, name: StageName, stages: dict[StageName, StageArtifact]) -> JsonObject:
        if name == "resolve_target":
            resolved = resolve_preparation(
                self.workflow.request,
                repository=self.tasks.applications,
                selected_application_id=self.selected_application_id,
            )
            return (
                {"resolved": resolved.model_dump(mode="json")}
                if isinstance(resolved, ResolvedPreparation)
                else {"result": resolved.model_dump(mode="json")}
            )
        resolved = ResolvedPreparation.model_validate(
            stage_payload(stages["resolve_target"])["resolved"]
        )
        if name == "gather_sources":
            manifest = self.backend.gather_sources(
                str(resolved.source_url), resolved.intake, guard=self.guard
            )
            return {"manifest": manifest.model_dump(mode="json")}
        manifest = SourceManifest.model_validate(
            stage_payload(stages["gather_sources"])["manifest"]
        )
        self._fresh(manifest)
        if name == "extract_requirements":
            candidate = self.backend.extract_requirements(manifest, guard=self.guard)
            return {"candidate": candidate.model_dump(mode="json")}
        candidate = ExtractedCandidate.model_validate(
            stage_payload(stages["extract_requirements"])["candidate"]
        )
        if name == "validate_evidence":
            # The validator and B1 preview assembly are shared with one-shot APIs.
            self.service._validate(
                candidate.result,
                str(resolved.source_url),
                resolved.intake,
                self.service.clock(),
                require_fresh=True,
            )
            result = self.service._result(candidate.result, resolved.intake, reused=False)
            from study_abroad.application.preparation_contracts import PreparationProvenance

            preview = assemble_preparation_preview(
                resolved, result.draft, PreparationProvenance.model_validate(result.provenance)
            )
            return {"result": preview.model_dump(mode="json")}
        # Preserve the exact validated draft and evidence identities.
        return stage_payload(stages["validate_evidence"])

    def _node(self, name: StageName) -> PreparationNode:
        def run(state: PreparationGraphState) -> PreparationGraphState:
            with self.tasks.repository.transaction(write=False) as tx:
                stages = self._stages(tx)
            existing = stages.get(name)
            if existing is not None and existing.status == "done":
                result_value = stage_payload(existing).get("result")
                result = (
                    TypeAdapter(PreparationResult).validate_python(result_value)
                    if result_value
                    else None
                )
                return {
                    "current_stage": name,
                    "stage_ref": str(existing.artifact_id),
                    "terminal": bool(result and result.kind != "preview") or name == _STAGES[-1],
                }
            if existing is not None and existing.status in {"running", "failed"}:
                # Explicit retry clears only the first uncommitted intent before invocation.
                return {
                    "terminal": True,
                    "error_code": existing.error_code or "interrupted",
                    "current_stage": name,
                }
            self.guard()
            previous_name = _STAGES[_STAGES.index(name) - 1] if name != _STAGES[0] else None
            artifact = StageArtifact(
                artifact_id=existing.artifact_id if existing else uuid4(),
                chat_id=self.workflow.chat_id,
                workflow_id=self.workflow.workflow_id,
                generation=self.workflow.request_revision,
                stage=name,
                policy=self.policy,
                input_ref=stages[previous_name].artifact_id if previous_name else None,
                status="running",
            )
            with self.tasks.repository.transaction() as tx:
                self._owned(tx)
                tx.put_stage(artifact)
            try:
                payload = self._operation(name, stages)
            except (ResearchFailure, ValidationError, OSError) as error:
                code = (
                    error.code
                    if isinstance(error, ResearchFailure)
                    else "invalid_research"
                    if isinstance(error, ValidationError)
                    else "inspection_failed"
                )
                artifact = StageArtifact.model_validate(
                    {**artifact.model_dump(), "status": "failed", "error_code": code}
                )
                with self.tasks.repository.transaction() as tx:
                    self._owned(tx)
                    tx.put_stage(artifact)
                return {"current_stage": name, "terminal": True, "error_code": code}
            artifact = StageArtifact.model_validate(
                {
                    **artifact.model_dump(),
                    "status": "done",
                    "payload": payload,
                    "digest": content_hash(payload),
                }
            )
            with self.tasks.repository.transaction() as tx:
                self._owned(tx)
                tx.put_stage(artifact)
            result_value = payload.get("result")
            result = (
                TypeAdapter(PreparationResult).validate_python(result_value)
                if result_value
                else None
            )
            return {
                "current_stage": name,
                "stage_ref": str(artifact.artifact_id),
                "error_code": None,
                "terminal": bool(result and result.kind != "preview") or name == _STAGES[-1],
            }

        return run

    def _run(self, saver: SqliteSaver, guard: Callable[[], bool]) -> PreparationResult:
        self.guard_callback = guard
        graph: StateGraph[
            PreparationGraphState,
            None,
            PreparationGraphState,
            PreparationGraphState,
        ] = StateGraph(PreparationGraphState)

        def following_stage(state: PreparationGraphState) -> str:
            return "end" if state.get("terminal") else "next"

        for index, name in enumerate(_STAGES):
            graph.add_node(name, self._node(name), input_schema=PreparationGraphState)
            following = STAGES[index + 1] if index + 1 < len(STAGES) else END
            graph.add_conditional_edges(
                name,
                following_stage,
                {"end": END, "next": following},
            )
        graph.add_edge(START, STAGES[0])
        compiled = graph.compile(checkpointer=saver)
        config: RunnableConfig = {
            "configurable": {
                "thread_id": (
                    f"preparation:{self.workflow.chat_id}:{self.workflow.workflow_id}:"
                    f"{self.workflow.request_revision}"
                )
            }
        }
        snapshot = compiled.get_state(config)
        with self.tasks.repository.transaction(write=False) as tx:
            stages = self._stages(tx)
            reference = snapshot.values.get("stage_ref")
            if reference and not any(
                str(a.artifact_id) == reference and a.status == "done" for a in stages.values()
            ):
                raise PreparationWorkflowError(
                    "stage_artifact_unavailable", "Checkpoint references missing preserved work."
                )
        try:
            with tracing_context(enabled=False), provider_execution(self.guard):
                state = compiled.invoke(
                    {
                        "chat_id": str(self.workflow.chat_id),
                        "workflow_id": str(self.workflow.workflow_id),
                        "generation": self.workflow.request_revision,
                        "stage_ref": None,
                        "terminal": False,
                        "error_code": None,
                    },
                    config,
                    durability="sync",
                )
        except ResearchFailure as error:
            return _failure(error.code, str(error))
        if state.get("error_code"):
            return _failure(
                state["error_code"],
                "Preparation stopped; preserved work is available through task status.",
            )
        with self.tasks.repository.transaction(write=False) as tx:
            stages = self._stages(tx)
        for name in reversed(_STAGES):
            artifact = stages.get(name)
            if artifact and artifact.status == "done" and "result" in stage_payload(artifact):
                return TypeAdapter(PreparationResult).validate_python(
                    stage_payload(artifact)["result"]
                )
        raise PreparationWorkflowError(
            "stage_artifact_unavailable", "No committed preparation result is available."
        )

    def run(self) -> PreparationResult:
        context = _execution.get()
        if context is not None:
            return self._run(*context)
        # Direct service callers use the same serializer/checkpoint implementation.
        from study_abroad.infrastructure.private_files import private_file, private_sidecars

        path = self.tasks.applications.path.parent / "preparation-checkpoints.sqlite3"
        private_file(path)
        connection = sqlite3.connect(path, check_same_thread=False)
        try:
            saver = SqliteSaver(
                connection,
                serde=JsonPlusSerializer(pickle_fallback=False, allowed_msgpack_modules=None),
            )
            saver.setup()
            private_sidecars(path)

            def guard() -> bool:
                from study_abroad.application.research_ownership import background_owned

                with self.tasks.repository.transaction(write=False) as tx:
                    background_owned(tx, self.workflow.workflow_id)
                return False

            return self._run(saver, guard)
        finally:
            connection.close()
