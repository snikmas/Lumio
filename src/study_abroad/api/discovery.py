"""Protected by the containing loopback browser app's cookie/origin/CSRF policy."""

from collections.abc import Callable, Mapping
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.chat import ChatError
from study_abroad.api.contracts import JsonObject, error_code
from study_abroad.application.award_filters import AwardFilters
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.catalogue_explore import explore, reviewed_programmes
from study_abroad.application.discovery import BOOKMARK_FIELDS, DiscoveryService
from study_abroad.application.errors import (
    ApplicationStorageError,
    SourceNotFound,
    WorkflowConflict,
)
from study_abroad.application.funding_comparisons import (
    comparison_dates,
    count_comparisons,
    list_comparisons,
    save_comparison,
)
from study_abroad.application.funding_preparation import (
    FundingPreparation,
    FundingPreparationService,
)
from study_abroad.application.sessions import ChatSessions
from study_abroad.application.source_bookmarks import (
    SourceNote,
    SourceSelection,
    change_source,
    keep_source,
    list_bookmarks,
    saved_award_sources,
    source_counts,
)
from study_abroad.domain.discovery import AwardProvider, BenefitType, FundingState
from study_abroad.domain.funding_comparison import SaveFundingComparison
from study_abroad.domain.json_data import model_json
from study_abroad.infrastructure.sources.programme_directory import (
    programme_directory_counts,
    read_academic_units,
    read_programme_directory,
)
from study_abroad.infrastructure.sources.scholarship_details import (
    dated_directory,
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


def result_response(result: Mapping[str, object]) -> JSONResponse:
    code = error_code(result)
    missing = {
        "document_not_found",
        "opportunity_not_found",
        "saved_not_found",
        "funding_not_found",
        "funding_requirement_not_found",
    }
    status = 404 if code in missing else 409 if code else 200
    return JSONResponse(jsonable_encoder(result), status_code=status)


def create_discovery_router(runtime: ChatSessions) -> APIRouter:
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
    ) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder(
                {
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
            )
        )

    @router.get("/api/catalogue/explore")
    def explore_catalogue(
        tab: Literal["universities", "scholarships"],
        query: str = Query(default="", max_length=200),
        country: str | None = Query(default=None, max_length=2048),
        degree: str | None = Query(
            None,
            max_length=64,
            pattern=r"^(bachelor|master|phd|other)(,(bachelor|master|phd|other))*$",
        ),
        language: str | None = Query(None, max_length=160, pattern=r"^[a-z]+(,[a-z]+)*$"),
        subject: str | None = Query(default=None, max_length=2048),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=25, ge=1, le=100),
        university_id: UUID | None = None,
        programme_offset: int = Query(default=0, ge=0),
        award_method: str | None = Query(
            None,
            max_length=64,
            pattern=r"^(automatic|included|application|unknown)(,(automatic|included|application|unknown))*$",
        ),
        award_level: str | None = Query(
            None, max_length=48, pattern=r"^(bachelor|postgraduate)(,(bachelor|postgraduate))*$"
        ),
        award_days: int | None = Query(None, ge=1, le=365),
        award_known_level: bool = False,
        award_amount: bool = False,
        award_international: bool = False,
        award_ids: str | None = Query(
            None, max_length=4096, pattern=r"^(none|[a-f0-9-]{36}(,[a-f0-9-]{36})*)$"
        ),
        award_source_ids: Literal["all", "none"] | None = None,
        award_sort: Literal["name", "deadline", "amount"] | None = None,
    ) -> JSONResponse:
        sources = None
        if award_source_ids is not None and tab == "scholarships":
            try:
                sources = (
                    saved_award_sources(workspace) if award_source_ids == "all" else frozenset()
                )
            except ApplicationStorageError as error:
                return result_response(safe_failure(error))
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": explore(
                        service,
                        tab=tab,
                        query=query,
                        country=country,
                        degree=degree,
                        language=language,
                        subject=subject,
                        offset=offset,
                        limit=limit,
                        university_id=university_id,
                        programme_offset=programme_offset,
                        award_filters=AwardFilters(
                            methods=frozenset(award_method.split(","))
                            if award_method
                            else frozenset(),
                            levels=frozenset(award_level.split(","))
                            if award_level
                            else frozenset(),
                            days=award_days,
                            known_level=award_known_level,
                            stated_amount=award_amount,
                            international=award_international,
                            saved=frozenset(award_ids.split(",")) if award_ids else None,
                            saved_sources=sources,
                            sort=award_sort,
                        )
                        if any(
                            (
                                award_method,
                                award_level,
                                award_days,
                                award_known_level,
                                award_amount,
                                award_international,
                                award_ids,
                                award_source_ids,
                                award_sort,
                            )
                        )
                        else None,
                    ),
                }
            )
        )

    @router.get("/api/catalogue/universities")
    def universities() -> JSONResponse:
        profiles = service.university_profiles.values()
        counts = programme_directory_counts(profiles)
        awards = scholarship_directory_counts(profiles)
        return JSONResponse(
            jsonable_encoder(
                {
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
            )
        )

    @router.get("/api/catalogue/universities/{university_id}", response_model=None)
    def university(university_id: UUID) -> JSONResponse:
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
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": {
                        **found,
                        "programme_directory_count": counts.get(university_id),
                        "scholarship_directory_count": scholarship_directory_counts([profile]).get(
                            university_id
                        )
                        if profile
                        else None,
                        "entries": service.listing(university_id=university_id)["entries"],
                        "enrichment": enrichment.model_dump(mode="json") if enrichment else None,
                        "enrichment_status": enrichment_status,
                    },
                }
            )
        )

    @router.get("/api/catalogue/universities/{university_id}/enrichment", response_model=None)
    def university_enrichment(university_id: UUID) -> JSONResponse:
        if university_id not in service.university_profiles:
            return result_response(
                safe_failure(
                    ChatError(
                        "opportunity_not_found", "University is not in the covered catalogue."
                    )
                )
            )
        try:
            enrichment = read_university_enrichment(university_id)
        except (OSError, ValueError):
            return JSONResponse(
                safe_failure(
                    ChatError(
                        "enrichment_unavailable",
                        "University enrichment is temporarily unavailable.",
                    )
                ),
                status_code=503,
            )
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": enrichment.model_dump(mode="json") if enrichment else None,
                }
            )
        )

    @router.get(
        "/api/catalogue/universities/{university_id}/scholarship-directory", response_model=None
    )
    def scholarship_directory(university_id: UUID) -> JSONResponse:
        profile = service.university_profiles.get(university_id)
        if profile is None:
            return result_response(
                safe_failure(
                    ChatError(
                        "opportunity_not_found", "University is not in the covered catalogue."
                    )
                )
            )
        directory = read_scholarship_directory(profile)
        try:
            details = read_scholarship_details(profile)
            details_status = "available" if details else "not_indexed"
        except (OSError, ValueError):
            details = []
            details_status = "unavailable"
        data = (
            dated_directory(directory, details).model_dump(mode="json")
            if directory
            else {
                "sources": [],
                "awards": [],
                "checked_on": None,
            }
        )
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": {
                        **data,
                        "details": [public_scholarship_detail(row) for row in details],
                        "details_status": details_status,
                    },
                }
            )
        )

    @router.get(
        "/api/catalogue/universities/{university_id}/programme-directory", response_model=None
    )
    def programme_directory(university_id: UUID) -> JSONResponse:
        profile = service.university_profiles.get(university_id)
        if profile is None:
            return result_response(
                safe_failure(
                    ChatError(
                        "opportunity_not_found", "University is not in the covered catalogue."
                    )
                )
            )
        reviewed = reviewed_programmes(university_id)
        try:
            directory = read_programme_directory(profile).model_dump(mode="json")
        except (OSError, ValueError):
            directory = {"sources": [], "programmes": [], "directory_unavailable": True}
        if reviewed:
            directory["reviewed_programmes"] = reviewed
        try:
            academic_units = read_academic_units(profile).model_dump(mode="json")
        except (OSError, ValueError):
            # Keep valid programme listings available when the separate structure is invalid.
            academic_units = None
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": {**directory, "academic_units": academic_units},
                }
            )
        )

    @router.get("/api/catalogue/{opportunity_id}", response_model=None)
    def detail(opportunity_id: UUID) -> JSONResponse:
        try:
            return JSONResponse(
                jsonable_encoder(
                    {
                        "ok": True,
                        "data": service.get(opportunity_id).model_dump(
                            mode="json", exclude=BOOKMARK_FIELDS
                        ),
                    }
                )
            )
        except ChatError as error:
            return result_response(safe_failure(error))

    def funding_record(record: FundingPreparation) -> JsonObject:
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
    def list_funding() -> JSONResponse:
        return JSONResponse(
            jsonable_encoder({"ok": True, "data": jsonable_encoder(funding.list_preparations())})
        )

    @router.get("/api/funding-preparations/{opportunity_id}/handoff", response_model=None)
    def open_funding_handoff(
        opportunity_id: UUID, funding_preparation_id: UUID, expected_revision: int = Query(ge=1)
    ) -> JSONResponse:
        try:
            destination = funding.handoff(
                opportunity_id,
                funding_preparation_id=funding_preparation_id,
                expected_revision=expected_revision,
            )
        except ChatError as error:
            return result_response(safe_failure(error))
        return JSONResponse(jsonable_encoder({"ok": True, "data": {"handoff_url": destination}}))

    @router.get("/api/funding-preparations/{opportunity_id}")
    def read_funding(opportunity_id: UUID) -> JSONResponse:
        view = funding.read(opportunity_id)
        record = view["record"]
        return JSONResponse(
            jsonable_encoder(
                {"ok": True, "data": {**view, "record": funding_record(record) if record else None}}
            )
        )

    @router.put("/api/funding-preparations/{opportunity_id}")
    def start_funding(opportunity_id: UUID, data: FundingStartInput) -> JSONResponse:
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
    def refresh_funding(opportunity_id: UUID, data: FundingRefreshInput) -> JSONResponse:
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
    ) -> JSONResponse:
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
    ) -> JSONResponse:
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

    def university_saved_response[T](execute: Callable[[], T]) -> JSONResponse:
        try:
            return result_response({"ok": True, "data": execute()})
        except ChatError as error:
            return JSONResponse(safe_failure(error), status_code=404)
        except ApplicationStorageError as error:
            return JSONResponse(safe_failure(error), status_code=503)

    @router.get("/api/saved/universities")
    def saved_universities() -> JSONResponse:
        return university_saved_response(service.saved_universities)

    @router.put("/api/saved/universities/{university_id}")
    def save_university(university_id: UUID) -> JSONResponse:
        def execute() -> JsonObject:
            bookmark = service.save_university(university_id)
            return {**bookmark.model_dump(mode="json"), "saved": True}

        return university_saved_response(execute)

    @router.delete("/api/saved/universities/{university_id}")
    def unsave_university(university_id: UUID) -> JSONResponse:
        def execute() -> JsonObject:
            service.unsave_university(university_id)
            return {"university_id": str(university_id), "saved": False}

        return university_saved_response(execute)

    def source_response[T](execute: Callable[[], T]) -> JSONResponse:
        try:
            return result_response({"ok": True, "data": execute()})
        except SourceNotFound:
            error = ChatError("source_not_found", "The original directory entry has changed.")
            return JSONResponse(safe_failure(error), status_code=404)
        except WorkflowConflict:
            conflict = ChatError("source_conflict", "This saved link changed in another window.")
            return JSONResponse(safe_failure(conflict), status_code=409)
        except ApplicationStorageError as error:
            return JSONResponse(safe_failure(error), status_code=503)

    @router.get("/api/source-bookmarks")
    def source_bookmarks(include_notes: bool = False) -> JSONResponse:
        return source_response(
            lambda: [
                item.model_dump(mode="json", exclude=set() if include_notes else {"note"})
                for item in list_bookmarks(workspace)
            ]
        )

    @router.get("/api/source-bookmarks/counts")
    def source_bookmark_counts() -> JSONResponse:
        return source_response(lambda: source_counts(workspace))

    @router.post("/api/source-bookmarks")
    def bookmark_source(data: SourceSelection) -> JSONResponse:
        return source_response(
            lambda: keep_source(service, data).model_dump(mode="json", exclude={"note"})
        )

    @router.put("/api/source-bookmarks/{bookmark_id}/note")
    def write_source_note(bookmark_id: UUID, data: SourceNote) -> JSONResponse:
        return source_response(
            lambda: change_source(workspace, bookmark_id, data.expected_revision, note=data.note)
        )

    @router.delete("/api/source-bookmarks/{bookmark_id}")
    def remove_source(bookmark_id: UUID, expected_revision: int = Query(ge=1)) -> JSONResponse:
        return source_response(
            lambda: change_source(workspace, bookmark_id, expected_revision, note=None)
        )

    @router.get("/api/funding-comparisons/count")
    def saved_comparison_count() -> JSONResponse:
        return JSONResponse({"ok": True, "data": count_comparisons(workspace)})

    @router.get("/api/funding-comparisons/dates")
    def saved_comparison_dates() -> JSONResponse:
        return JSONResponse(
            {"ok": True, "data": [model_json(item) for item in comparison_dates(workspace)]}
        )

    @router.get("/api/funding-comparisons")
    def saved_comparisons() -> JSONResponse:
        return JSONResponse(
            {"ok": True, "data": [model_json(item) for item in list_comparisons(workspace)]}
        )

    @router.post("/api/funding-comparisons")
    def keep_comparison(data: SaveFundingComparison) -> JSONResponse:
        return JSONResponse({"ok": True, "data": model_json(save_comparison(workspace, data))})

    @router.get("/api/saved")
    def saved() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": service.saved()}))

    def save_action(
        opportunity_id: UUID, data: SaveInput, *, note_only: bool = False
    ) -> JSONResponse:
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
    def save(opportunity_id: UUID, data: SaveInput) -> JSONResponse:
        return save_action(opportunity_id, data)

    @router.put("/api/saved/{opportunity_id}/note")
    def note(opportunity_id: UUID, data: NoteInput) -> JSONResponse:
        return save_action(opportunity_id, data, note_only=True)

    @router.post("/api/saved/{opportunity_id}/undo")
    def undo_unsave(opportunity_id: UUID, data: UndoSaveInput) -> JSONResponse:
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
    def unsave(
        opportunity_id: UUID, action_id: UUID, expected_revision: int = Query(ge=0)
    ) -> JSONResponse:
        result = workspace.mutate(
            str(action_id),
            f"saved:{opportunity_id}",
            "unsave",
            {"expected_revision": expected_revision},
            lambda: service.unsave(opportunity_id, expected_revision=expected_revision),
        )
        return result_response(result)

    return router
