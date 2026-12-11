"""Short preparation transactions share the application database and write reservation."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import select

from study_abroad.application.preparation_stages import StageArtifact, StageName
from study_abroad.application.preparation_workflows import (
    PreparationArtifact,
    PreparationWorkflow,
    PreparationWorkflowError,
)
from study_abroad.infrastructure.persistence.models import (
    PreparationActionRow,
    PreparationArtifactRow,
    PreparationBindingRow,
    PreparationStageRow,
    PreparationWorkflowRow,
    ResearchJobRow,
)
from study_abroad.infrastructure.persistence.workflow import (
    SQLiteWorkflowRepository,
    WorkflowTransaction,
)

if TYPE_CHECKING:
    from study_abroad.application.tool_runtime import WorkspaceApplications


class PreparationTransaction(WorkflowTransaction):
    def active_chat_job(self, chat_id: UUID) -> ResearchJobRow | None:
        return self.session.scalar(
            select(ResearchJobRow).where(
                ResearchJobRow.chat_id == chat_id,
                ResearchJobRow.state.in_(("queued", "running")),
            )
        )

    def active_job(self, workflow_id: UUID) -> ResearchJobRow | None:
        return self.session.scalar(
            select(ResearchJobRow).where(
                ResearchJobRow.workflow_id == workflow_id,
                ResearchJobRow.state.in_(("queued", "running")),
            )
        )

    def has_research_job(self, workflow_id: UUID) -> bool:
        return (
            self.session.scalar(
                select(ResearchJobRow.job_id)
                .where(ResearchJobRow.workflow_id == workflow_id)
                .limit(1)
            )
            is not None
        )

    def load(self, chat_id: UUID, workflow_id: UUID) -> PreparationWorkflow:
        row = self.session.get(PreparationWorkflowRow, workflow_id)
        if row is None or row.chat_id != chat_id:
            raise PreparationWorkflowError(
                "workflow_not_found", "No task with that ID belongs to this chat."
            )
        workflow = PreparationWorkflow.model_validate(row.payload)
        if (workflow.workflow_id, workflow.chat_id, workflow.workflow_revision) != (
            row.workflow_id,
            row.chat_id,
            row.revision,
        ):
            raise PreparationWorkflowError(
                "workflow_corrupt", "Task identity or revision is inconsistent."
            )
        return workflow

    def workflows(self, chat_id: UUID, *, limit: int | None = 51) -> list[PreparationWorkflow]:
        identifiers = self.session.scalars(
            select(PreparationWorkflowRow.workflow_id)
            .where(PreparationWorkflowRow.chat_id == chat_id)
            .order_by(PreparationWorkflowRow.workflow_id)
            .limit(limit)
        ).all()
        return [self.load(chat_id, identifier) for identifier in identifiers]

    def put_workflow(self, workflow: PreparationWorkflow, *, expected_revision: int | None) -> None:
        workflow = PreparationWorkflow.model_validate(workflow.model_dump())
        row = self.session.get(PreparationWorkflowRow, workflow.workflow_id)
        if row is None:
            if expected_revision is not None:
                raise PreparationWorkflowError("workflow_conflict", "The task no longer exists.")
            row = PreparationWorkflowRow(workflow_id=workflow.workflow_id, chat_id=workflow.chat_id)
            self.session.add(row)
        elif row.chat_id != workflow.chat_id or row.revision != expected_revision:
            raise PreparationWorkflowError(
                "workflow_conflict", "The task changed; reload before acting."
            )
        row.revision = workflow.workflow_revision
        row.payload = workflow.model_dump(mode="json")
        self.session.flush()

    def binding(self, chat_id: UUID) -> tuple[PreparationWorkflow | None, int]:
        row = self.session.get(PreparationBindingRow, chat_id)
        if row is None:
            return None, 0
        return self.load(chat_id, row.workflow_id), row.revision

    def activate(self, chat_id: UUID, workflow_id: UUID, expected_revision: int) -> None:
        self.load(chat_id, workflow_id)
        row = self.session.get(PreparationBindingRow, chat_id)
        if (row.revision if row else 0) != expected_revision:
            raise PreparationWorkflowError(
                "active_workflow_conflict", "The active task changed; reload it."
            )
        if row is None:
            self.session.add(
                PreparationBindingRow(
                    chat_id=chat_id,
                    workflow_id=workflow_id,
                    revision=1,
                )
            )
        else:
            row.workflow_id = workflow_id
            row.revision += 1
        self.session.flush()

    def artifact(self, workflow: PreparationWorkflow) -> PreparationArtifact:
        row = self.session.get(PreparationArtifactRow, workflow.artifact_ref)
        if row is None or row.workflow_id != workflow.workflow_id:
            raise PreparationWorkflowError(
                "artifact_unavailable",
                "The retained artifact is missing; retry research deliberately.",
            )
        try:
            artifact = PreparationArtifact.model_validate(row.payload)
        except ValidationError:
            raise PreparationWorkflowError(
                "artifact_unavailable", "The retained artifact is invalid; retry deliberately."
            ) from None
        if (
            (artifact.artifact_id, artifact.workflow_id, artifact.chat_id)
            != (
                row.artifact_id,
                workflow.workflow_id,
                workflow.chat_id,
            )
            or artifact.preview.provenance.mode != workflow.source_mode
            or any(
                evidence.mode != workflow.source_mode
                for evidence in artifact.preview.draft.evidence
            )
        ):
            raise PreparationWorkflowError(
                "artifact_unavailable", "The artifact failed its ownership or mode check."
            )
        if workflow.phase == "preview_ready" and (
            artifact.request_revision != workflow.request_revision
            or artifact.workflow_revision != workflow.workflow_revision
            or artifact.request != workflow.request
        ):
            raise PreparationWorkflowError(
                "artifact_unavailable",
                "The retained preview belongs to an older request; retry deliberately.",
            )
        return artifact

    def put_artifact(self, artifact: PreparationArtifact) -> None:
        artifact = PreparationArtifact.model_validate(artifact.model_dump())
        self.load(artifact.chat_id, artifact.workflow_id)
        self.session.add(
            PreparationArtifactRow(
                artifact_id=artifact.artifact_id,
                workflow_id=artifact.workflow_id,
                payload=artifact.model_dump(mode="json"),
            )
        )
        self.session.flush()

    def stages(self, workflow: PreparationWorkflow) -> dict[StageName, StageArtifact]:
        rows = self.session.scalars(
            select(PreparationStageRow).where(
                PreparationStageRow.workflow_id == workflow.workflow_id,
                PreparationStageRow.generation == workflow.request_revision,
            )
        ).all()
        result = {}
        for row in rows:
            try:
                artifact = StageArtifact.model_validate(row.payload)
            except ValidationError:
                raise PreparationWorkflowError(
                    "stage_artifact_unavailable", "Preserved stage content is invalid."
                ) from None
            if (
                artifact.artifact_id,
                artifact.workflow_id,
                artifact.chat_id,
                artifact.generation,
                artifact.stage,
            ) != (
                row.artifact_id,
                workflow.workflow_id,
                workflow.chat_id,
                row.generation,
                row.stage,
            ):
                raise PreparationWorkflowError(
                    "stage_artifact_unavailable", "Stage ownership or generation is inconsistent."
                )
            result[artifact.stage] = artifact
        return result

    def put_stage(self, artifact: StageArtifact) -> None:
        artifact = StageArtifact.model_validate(artifact.model_dump())
        self.load(artifact.chat_id, artifact.workflow_id)
        row = self.session.get(PreparationStageRow, artifact.artifact_id)
        if row is None:
            row = PreparationStageRow(
                artifact_id=artifact.artifact_id,
                workflow_id=artifact.workflow_id,
                generation=artifact.generation,
                stage=artifact.stage,
            )
            self.session.add(row)
        elif (
            row.workflow_id != artifact.workflow_id
            or row.generation != artifact.generation
            or row.stage != artifact.stage
        ):
            raise PreparationWorkflowError("stage_artifact_unavailable", "Stage identity mismatch.")
        row.payload = artifact.model_dump(mode="json")
        self.session.flush()

    def action(
        self, chat_id: UUID, action_id: str, fingerprint: str
    ) -> PreparationActionRow | None:
        row = self.session.get(PreparationActionRow, (chat_id, action_id))
        if row is not None:
            if row.fingerprint != fingerprint:
                raise PreparationWorkflowError(
                    "action_conflict", "An action ID cannot be reused for a different request."
                )
            self.load(chat_id, row.workflow_id)
        return row

    def put_action(
        self,
        chat_id: UUID,
        action_id: str,
        fingerprint: str,
        workflow_id: UUID,
        *,
        status: str = "done",
    ) -> PreparationActionRow:
        row = PreparationActionRow(
            chat_id=chat_id,
            action_id=action_id,
            fingerprint=fingerprint,
            workflow_id=workflow_id,
            status=status,
        )
        self.session.add(row)
        self.session.flush()
        return row


class WorkspacePreparationRepository:
    def __init__(self, applications: "WorkspaceApplications") -> None:
        self.applications = applications

    @property
    def exists(self) -> bool:
        return self.applications.path.is_file()

    @contextmanager
    def transaction(self, *, write: bool = True) -> Iterator[PreparationTransaction]:
        with self.applications._open(initialize=write) as applications:
            with SQLiteWorkflowRepository(applications.engine).transaction(write=write) as tx:
                try:
                    yield PreparationTransaction(
                        tx.session, gmail_gates=tx.gmail_gates, workspace=tx.workspace
                    )
                except ValidationError:
                    raise PreparationWorkflowError(
                        "workflow_corrupt", "Stored task data is invalid; no action was performed."
                    ) from None
