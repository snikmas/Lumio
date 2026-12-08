"""Protected by the containing loopback browser app's cookie/origin/CSRF policy."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.catalogue_explore import explore
from study_abroad.application.discovery import BOOKMARK_FIELDS, DiscoveryService
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.funding_preparation import FundingPreparationService
from study_abroad.domain.discovery import AwardProvider, BenefitType, FundingState
from study_abroad.infrastructure.sources.programme_directory import (
    programme_directory_counts,
    read_academic_units,
    read_programme_directory,
)
from study_abroad.infrastructure.sources.scholarship_details import (
    public_scholarship_detail,
    read_scholarship_details,
)
from study_abroad.infrastructure.sources.scholarship_directory import (
    read_scholarship_directory,
    scholarship_directory_counts,
)
from study_abroad.infrastructure.sources.university_enrichment import read_university_enrichment


class SaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID
    expected_revision: int = Field(ge=0, strict=True)
    note: str | None = Field(default=None, max_length=5000)


class UndoSaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID
    undo_id: UUID


class NoteInput(SaveInput):
    note: str = Field(max_length=5000)


class FundingStartInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID


class FundingEditInput(FundingStartInput):
    expected_revision: int = Field(ge=1, strict=True)


class FundingChecklistInput(FundingEditInput):
    reviewed: bool = Field(strict=True)


class FundingDocumentInput(FundingEditInput):
    funding_preparation_id: UUID
    expected_document_version: int = Field(ge=1, strict=True)


class FundingRefreshInput(FundingEditInput):
    funding_preparation_id: UUID
    review_token: str = Field(pattern=r"^[a-f0-9]{64}$")


def result_response(result):
    code = result.get("error", {}).get("code") if not result.get("ok") else None
    missing = {
        "document_not_found",
        "opportunity_not_found",
        "saved_not_found",
        "funding_not_found",
        "funding_requirement_not_found",
    }
    status = 404 if code in missing else 409 if code else 200
    return JSONResponse(jsonable_encoder(result), status_code=status)


def create_discovery_router(runtime):
    router = APIRouter()
    workspace = BrowserWorkspace(runtime)
    service = DiscoveryService(workspace)
    funding = FundingPreparationService(workspace, service)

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

    @router.get("/api/catalogue/explore")
    def explore_catalogue(
        tab: Literal["universities", "scholarships"],
        query: str = Query(default="", max_length=200),
        country: str | None = Query(default=None, max_length=100),
        degree: Literal["bachelor", "master", "phd", "other"] | None = None,
        subject: str | None = Query(default=None, max_length=100),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=25, ge=1, le=100),
        university_id: UUID | None = None,
        programme_offset: int = Query(default=0, ge=0),
    ):
        return {
            "ok": True,
            "data": explore(
                service,
                tab=tab,
                query=query,
                country=country,
                degree=degree,
                subject=subject,
                offset=offset,
                limit=limit,
                university_id=university_id,
                programme_offset=programme_offset,
            ),
        }

    @router.get("/api/catalogue/universities")
    def universities():
        profiles = service.university_profiles.values()
        counts = programme_directory_counts(profiles)
        awards = scholarship_directory_counts(profiles)
        return {
            "ok": True,
            "data": [
                {
                    **item,
                    "programme_directory_count": counts.get(UUID(item["university_id"])),
                    "scholarship_directory_count": awards.get(UUID(item["university_id"])),
                }
                for item in service.universities()
            ],
        }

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
        profile = service.university_profiles.get(university_id)
        counts = programme_directory_counts([profile]) if profile else {}
        try:
            enrichment = read_university_enrichment(university_id)
            enrichment_status = "available" if enrichment else "not_indexed"
        except (OSError, ValueError):
            # Optional public enrichment must not hide the core university record.
            # The dedicated endpoint still reports unavailability.
            enrichment = None
            enrichment_status = "unavailable"
        return {
            "ok": True,
            "data": {
                **found,
                "programme_directory_count": counts.get(university_id),
                "scholarship_directory_count": scholarship_directory_counts([profile]).get(
                    university_id
                ) if profile else None,
                "entries": service.listing(university_id=university_id)["entries"],
                "enrichment": enrichment.model_dump(mode="json") if enrichment else None,
                "enrichment_status": enrichment_status,
            },
        }

    @router.get("/api/catalogue/universities/{university_id}/enrichment")
    def university_enrichment(university_id: UUID):
        if university_id not in service.university_profiles:
            return result_response(safe_failure(
                ChatError("opportunity_not_found", "University is not in the covered catalogue.")
            ))
        try:
            enrichment = read_university_enrichment(university_id)
        except (OSError, ValueError):
            return JSONResponse(
                safe_failure(ChatError(
                    "enrichment_unavailable", "University enrichment is temporarily unavailable."
                )),
                status_code=503,
            )
        return {
            "ok": True,
            "data": enrichment.model_dump(mode="json") if enrichment else None,
        }

    @router.get("/api/catalogue/universities/{university_id}/scholarship-directory")
    def scholarship_directory(university_id: UUID):
        profile = service.university_profiles.get(university_id)
        if profile is None:
            return result_response(safe_failure(
                ChatError("opportunity_not_found", "University is not in the covered catalogue.")
            ))
        directory = read_scholarship_directory(profile)
        try:
            details = read_scholarship_details(profile)
            details_status = "available" if details else "not_indexed"
        except (OSError, ValueError):
            details = []
            details_status = "unavailable"
        data = directory.model_dump(mode="json") if directory else {
            "sources": [], "awards": [], "checked_on": None,
        }
        return {
            "ok": True,
            "data": {
                **data,
                "details": [public_scholarship_detail(row) for row in details],
                "details_status": details_status,
            },
        }

    @router.get("/api/catalogue/universities/{university_id}/programme-directory")
    def programme_directory(university_id: UUID):
        profile = service.university_profiles.get(university_id)
        if profile is None:
            return result_response(
                safe_failure(
                    ChatError(
                        "opportunity_not_found", "University is not in the covered catalogue."
                    )
                )
            )
        directory = read_programme_directory(profile).model_dump(mode="json")
        try:
            academic_units = read_academic_units(profile).model_dump(mode="json")
        except (OSError, ValueError):
            # Keep valid programme listings available when the separate structure is invalid.
            academic_units = None
        return {
            "ok": True,
            "data": {**directory, "academic_units": academic_units},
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

    def funding_record(record):
        return record.model_dump(
            mode="json",
            exclude={
                "snapshot": BOOKMARK_FIELDS,
                "history": {
                    "__all__": {
                        "snapshot": BOOKMARK_FIELDS,
                        "action_id": True,
                        "review_token": True,
                    }
                },
            },
        )

    @router.get("/api/funding-preparations")
    def list_funding():
        return {"ok": True, "data": jsonable_encoder(funding.list_preparations())}

    @router.get("/api/funding-preparations/{opportunity_id}/handoff")
    def open_funding_handoff(
        opportunity_id: UUID, funding_preparation_id: UUID, expected_revision: int = Query(ge=1)
    ):
        try:
            destination = funding.handoff(
                opportunity_id,
                funding_preparation_id=funding_preparation_id,
                expected_revision=expected_revision,
            )
        except ChatError as error:
            return result_response(safe_failure(error))
        return {"ok": True, "data": {"handoff_url": destination}}

    @router.get("/api/funding-preparations/{opportunity_id}")
    def read_funding(opportunity_id: UUID):
        view = funding.read(opportunity_id)
        record = view["record"]
        return {"ok": True, "data": {**view, "record": funding_record(record) if record else None}}

    @router.put("/api/funding-preparations/{opportunity_id}")
    def start_funding(opportunity_id: UUID, data: FundingStartInput):
        return result_response(
            workspace.mutate(
                str(data.action_id),
                f"funding:{opportunity_id}",
                "start",
                {},
                lambda: funding_record(funding.start(opportunity_id)),
                recover_pending=True,
            )
        )

    @router.put("/api/funding-preparations/{opportunity_id}/refresh")
    def refresh_funding(opportunity_id: UUID, data: FundingRefreshInput):
        return result_response(
            workspace.mutate(
                str(data.action_id),
                f"funding:{opportunity_id}",
                "refresh",
                data.model_dump(mode="json", exclude={"action_id"}),
                lambda: funding.refresh(opportunity_id, **data.model_dump()),
                recover_pending=True,
            )
        )

    @router.put("/api/funding-preparations/{opportunity_id}/checklist/{requirement_id}")
    def review_funding_requirement(
        opportunity_id: UUID, requirement_id: UUID, data: FundingChecklistInput
    ):
        return result_response(
            workspace.mutate(
                str(data.action_id),
                f"funding:{opportunity_id}",
                "review_requirement",
                {"requirement_id": str(requirement_id), **data.model_dump(exclude={"action_id"})},
                lambda: funding_record(
                    funding.review(
                        opportunity_id,
                        requirement_id,
                        reviewed=data.reviewed,
                        expected_revision=data.expected_revision,
                    )
                ),
            )
        )

    @router.put(
        "/api/funding-preparations/{opportunity_id}/checklist/{requirement_id}/documents/{document_id}"
    )
    def link_funding_document(
        opportunity_id: UUID, requirement_id: UUID, document_id: UUID, data: FundingDocumentInput
    ):
        return result_response(
            workspace.mutate(
                str(data.action_id),
                f"funding:{opportunity_id}",
                "link_document",
                {
                    "requirement_id": str(requirement_id),
                    "document_id": str(document_id),
                    **data.model_dump(mode="json", exclude={"action_id"}),
                },
                lambda: funding_record(
                    funding.link_document(
                        opportunity_id,
                        requirement_id,
                        document_id,
                        funding_preparation_id=data.funding_preparation_id,
                        expected_revision=data.expected_revision,
                        expected_document_version=data.expected_document_version,
                    )
                ),
            )
        )

    def university_saved_response(execute):
        try:
            return result_response({"ok": True, "data": execute()})
        except ChatError as error:
            return JSONResponse(safe_failure(error), status_code=404)
        except ApplicationStorageError as error:
            return JSONResponse(safe_failure(error), status_code=503)

    @router.get("/api/saved/universities")
    def saved_universities():
        return university_saved_response(service.saved_universities)

    @router.put("/api/saved/universities/{university_id}")
    def save_university(university_id: UUID):
        def execute():
            bookmark = service.save_university(university_id)
            return {**bookmark.model_dump(mode="json"), "saved": True}

        return university_saved_response(execute)

    @router.delete("/api/saved/universities/{university_id}")
    def unsave_university(university_id: UUID):
        def execute():
            service.unsave_university(university_id)
            return {"university_id": str(university_id), "saved": False}

        return university_saved_response(execute)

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

    @router.post("/api/saved/{opportunity_id}/undo")
    def undo_unsave(opportunity_id: UUID, data: UndoSaveInput):
        return result_response(
            workspace.mutate(
                str(data.action_id),
                f"saved:{opportunity_id}",
                "undo_unsave",
                {"undo_id": str(data.undo_id)},
                lambda: service.undo_unsave(opportunity_id, undo_id=data.undo_id),
            )
        )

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
