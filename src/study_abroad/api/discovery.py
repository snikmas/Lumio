"""Protected by the containing loopback browser app's cookie/origin/CSRF policy."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.discovery import BOOKMARK_FIELDS, DiscoveryService
from study_abroad.domain.discovery import AwardProvider, BenefitType, FundingState


class SaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID
    expected_revision: int = Field(ge=0, strict=True)
    note: str | None = Field(default=None, max_length=5000)


class NoteInput(SaveInput):
    note: str = Field(max_length=5000)


def result_response(result):
    code = result.get("error", {}).get("code") if not result.get("ok") else None
    status = 404 if code in {"opportunity_not_found", "saved_not_found"} else 409 if code else 200
    return JSONResponse(jsonable_encoder(result), status_code=status)


def create_discovery_router(runtime):
    router = APIRouter()
    workspace = BrowserWorkspace(runtime)
    service = DiscoveryService(workspace)

    @router.get("/api/catalogue")
    def catalogue(
        q: str = Query(default="", max_length=200),
        country: str | None = Query(default=None, max_length=100),
        qualification: Literal["bachelor", "master", "phd"] | None = None,
        subject: str | None = Query(default=None, max_length=100),
        intake: str | None = Query(default=None, max_length=100),
        funding: FundingState | None = None,
        kind: Literal["programme", "scholarship"] | None = None,
        university_id: UUID | None = None,
        provider_category: AwardProvider | None = None,
        benefit_type: BenefitType | None = None,
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=25, ge=1, le=100),
    ):
        return {
            "ok": True,
            "data": service.listing(
                q=q,
                country=country,
                qualification=qualification,
                subject=subject,
                intake=intake,
                funding=funding,
                kind=kind,
                university_id=university_id,
                provider_category=provider_category,
                benefit_type=benefit_type,
                offset=offset,
                limit=limit,
            ),
        }

    @router.get("/api/catalogue/universities")
    def universities():
        return {"ok": True, "data": service.universities()}

    @router.get("/api/catalogue/universities/{university_id}")
    def university(university_id: UUID):
        found = next(
            (
                item
                for item in service.universities()
                if item["university_id"] == str(university_id)
            ),
            None,
        )
        if found is None:
            return result_response(
                safe_failure(
                    ChatError(
                        "opportunity_not_found", "University is not in the covered catalogue."
                    )
                )
            )
        return {
            "ok": True,
            "data": {**found, "entries": service.listing(university_id=university_id)["entries"]},
        }

    @router.get("/api/catalogue/{opportunity_id}")
    def detail(opportunity_id: UUID):
        try:
            return {
                "ok": True,
                "data": service.get(opportunity_id).model_dump(
                    mode="json", exclude=BOOKMARK_FIELDS
                ),
            }
        except ChatError as error:
            return result_response(safe_failure(error))

    @router.get("/api/saved")
    def saved():
        return {"ok": True, "data": service.saved()}

    def save_action(opportunity_id, data, *, note_only=False):
        result = workspace.mutate(
            str(data.action_id),
            f"saved:{opportunity_id}",
            "note" if note_only else "save",
            data.model_dump(mode="json", exclude={"action_id"}),
            lambda: service.save(
                opportunity_id,
                expected_revision=data.expected_revision,
                note=data.note,
                note_only=note_only,
            ),
        )
        return result_response(result)

    @router.put("/api/saved/{opportunity_id}")
    def save(opportunity_id: UUID, data: SaveInput):
        return save_action(opportunity_id, data)

    @router.put("/api/saved/{opportunity_id}/note")
    def note(opportunity_id: UUID, data: NoteInput):
        return save_action(opportunity_id, data, note_only=True)

    @router.delete("/api/saved/{opportunity_id}")
    def unsave(opportunity_id: UUID, action_id: UUID, expected_revision: int = Query(ge=0)):
        result = workspace.mutate(
            str(action_id),
            f"saved:{opportunity_id}",
            "unsave",
            {"expected_revision": expected_revision},
            lambda: service.unsave(opportunity_id, expected_revision=expected_revision),
        )
        return result_response(result)

    return router
