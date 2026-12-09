"""Chat-bound durable research controls behind the existing browser authority."""

from uuid import UUID

from fastapi import APIRouter
from pydantic import Field

from study_abroad.application.preparation_contracts import ContractModel
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.research_job_contracts import EnqueueResearch


class Mutation(ContractModel):
    action_id: UUID


class AtContext(Mutation):
    expected_context: str = Field(pattern=r"^[a-f0-9]{64}$")


class Enqueue(AtContext, EnqueueResearch):
    pass


class Cancel(Mutation):
    expected_attempt: int = Field(ge=1, le=3, strict=True)


class Retry(AtContext, Cancel):
    pass


class Answer(Retry):
    workflow_revision: int = Field(ge=1, strict=True)
    question_revision: int = Field(ge=1, strict=True)
    answer: str = Field(min_length=1, max_length=2000)


class Save(Retry):
    workflow_revision: int = Field(ge=1, strict=True)
    result_ref: UUID


def create_research_jobs_router(settings, workspace, respond):
    router = APIRouter()

    def run(chat, action, body, job_id=None):
        data = body.model_dump(mode="json", exclude={"action_id", "expected_context"})
        arguments = {"action": action, **data, **({"job_id": str(job_id)} if job_id else {})}

        def execute():
            runtime = settings.for_chat(str(chat))
            result = runtime.research_job_control(
                str(chat),
                arguments,
                action_id=str(body.action_id),
                expected_context=getattr(body, "expected_context", None),
            )
            if not result.get("ok"):
                error = result["error"]
                raise PreparationWorkflowError(error["code"], error["message"])
            # A save receipt can be complete even when its job projection needs a new read.
            return result["data"]

        return respond(
            workspace.mutate(str(body.action_id), f"research:{chat}", action, arguments, execute)
        )

    @router.get("/api/chats/{chat}/research-jobs")
    def listing(chat: UUID):
        return respond(
            settings.for_chat(str(chat)).research_job_control(str(chat), {"action": "list"})
        )

    @router.get("/api/chats/{chat}/research-jobs/{job_id}")
    def show(chat: UUID, job_id: UUID):
        return respond(
            settings.for_chat(str(chat)).research_job_control(
                str(chat), {"action": "show", "job_id": job_id}
            )
        )

    @router.post("/api/chats/{chat}/research-jobs")
    def enqueue(chat: UUID, body: Enqueue):
        return run(chat, "enqueue", body)

    @router.post("/api/chats/{chat}/research-jobs/{job_id}/cancel")
    def cancel(chat: UUID, job_id: UUID, body: Cancel):
        return run(chat, "cancel", body, job_id)

    @router.post("/api/chats/{chat}/research-jobs/{job_id}/retry")
    def retry(chat: UUID, job_id: UUID, body: Retry):
        return run(chat, "retry", body, job_id)

    @router.post("/api/chats/{chat}/research-jobs/{job_id}/answer")
    def answer(chat: UUID, job_id: UUID, body: Answer):
        return run(chat, "answer", body, job_id)

    @router.post("/api/chats/{chat}/research-jobs/{job_id}/save")
    def save(chat: UUID, job_id: UUID, body: Save):
        return run(chat, "save", body, job_id)

    return router
