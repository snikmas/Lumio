"""Private links to directory records. Never create opportunities or watch dates."""

from __future__ import annotations

from datetime import date
from hashlib import sha256
from typing import TYPE_CHECKING, Literal
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from study_abroad.application.award_filters import SavedAwardSource
from study_abroad.application.errors import (
    ApplicationStorageError,
    SourceNotFound,
    WorkflowConflict,
)
from study_abroad.application.prepared_programme import prepared_programme
from study_abroad.application.undergraduate_programmes import reviewed_bachelor
from study_abroad.domain.discovery import UniversityProfile
from study_abroad.domain.funding_comparison import Name, SourceURL
from study_abroad.domain.json_data import model_json
from study_abroad.domain.models import DomainModel
from study_abroad.infrastructure.persistence.models import SourceBookmarkRow
from study_abroad.infrastructure.sources.programme_directory import read_programme_directory
from study_abroad.infrastructure.sources.scholarship_directory import read_scholarship_directory

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.discovery import DiscoveryService


class SourceSelection(DomainModel):
    kind: Literal["programme", "scholarship"]
    university_id: UUID
    title: Name
    url: SourceURL
    source_url: SourceURL
    source_key: Name | None = None
    campus: Name | None = None
    levels: list[Name] = Field(default_factory=list, max_length=4)
    unit: Name | None = None
    languages: list[Name] = Field(default_factory=list, max_length=64)

    def identity(self) -> str:
        return sha256(self.model_dump_json().encode()).hexdigest()


class SourceSnapshot(DomainModel):
    selection: SourceSelection
    institution: Name
    institution_zh: Name | None
    title_en: Name | None
    title_zh: Name | None
    checked_on: date


class SourceBookmark(DomainModel):
    bookmark_id: UUID
    saved_at: AwareDatetime
    snapshot: SourceSnapshot
    revision: int = Field(strict=True, ge=1)
    note: str = Field(max_length=5000)


class SourceNote(DomainModel):
    expected_revision: int = Field(strict=True, ge=1)
    note: str = Field(max_length=5000)


def _resolve(profile: UniversityProfile, selected: SourceSelection) -> SourceSnapshot:
    """Bind the original site, translations and date to one exact catalogue entry."""

    def snapshot(en: str | None, zh: str | None, checked: date) -> SourceSnapshot:
        return SourceSnapshot(
            selection=selected,
            institution=profile.name,
            institution_zh=profile.name_zh,
            title_en=en,
            title_zh=zh,
            checked_on=checked,
        )

    university_id = profile.university_id
    if selected.kind == "scholarship":
        awards = read_scholarship_directory(profile)
        if awards:
            for award in awards.awards:
                if award.title == selected.title and selected == SourceSelection(
                    kind="scholarship",
                    university_id=university_id,
                    title=award.title,
                    url=str(award.url),
                    source_url=str(award.source_url),
                ):
                    return snapshot(
                        award.title_en, award.title_zh, award.checked_on or awards.checked_on
                    )
    else:
        for route in (prepared_programme(university_id), reviewed_bachelor(university_id)):
            if (
                route
                and route.get("checked_on")
                and selected
                == SourceSelection(
                    kind="programme",
                    university_id=university_id,
                    title=route["name"],
                    url=route["url"] or route["source_url"],
                    source_url=route["source_url"],
                    source_key=route["source_key"],
                    levels=route["levels"],
                    campus=route.get("campus"),
                )
            ):
                return snapshot(
                    route["name_en"], route["name_zh"], date.fromisoformat(route["checked_on"])
                )
        directory = read_programme_directory(profile, copy=False)
        sources = {source.key: source for source in directory.sources}
        for row in directory.programmes:
            if row.name != selected.title:
                continue
            source = sources[row.source_key]
            if selected == SourceSelection(
                kind="programme",
                university_id=university_id,
                title=row.name,
                url=str(row.url or source.url),
                source_url=str(source.url),
                source_key=source.key,
                campus=row.campus,
                unit=row.unit,
                languages=row.languages,
                levels=list(
                    dict.fromkeys(level for level in (row.level, *row.additional_levels) if level)
                ),
            ):
                return snapshot(row.name_en, row.name_zh, source.checked_on)
    raise SourceNotFound


def _read(row: SourceBookmarkRow) -> SourceBookmark:
    try:
        snapshot = SourceSnapshot.model_validate(row.snapshot)
        if snapshot.selection.identity() != row.source_id:
            raise ApplicationStorageError("Stored directory bookmark identity changed.")
        return SourceBookmark(
            bookmark_id=row.bookmark_id,
            saved_at=row.saved_at,
            snapshot=snapshot,
            revision=row.revision,
            note=row.note,
        )
    except ValidationError:
        raise ApplicationStorageError("Could not read a directory bookmark.") from None


def read_bookmarks(session: Session) -> list[SourceBookmark]:
    query = select(SourceBookmarkRow).order_by(
        SourceBookmarkRow.saved_at.desc(), SourceBookmarkRow.bookmark_id
    )
    return [_read(row) for row in session.scalars(query)]


def source_counts(workspace: BrowserWorkspace) -> dict[str, int]:
    """Home counts links without loading private notes or treating them as deadlines."""
    counts = {"programme": 0, "scholarship": 0}
    if workspace.applications.path.exists():
        kind = SourceBookmarkRow.snapshot["selection"]["kind"].as_string()
        query = select(kind, func.count()).group_by(kind)
        with workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
            for source_kind, count in tx.session.execute(query):
                if source_kind not in counts:
                    raise ApplicationStorageError("Unknown directory bookmark type.")
                counts[source_kind] = count
    return counts


def list_bookmarks(workspace: BrowserWorkspace) -> list[SourceBookmark]:
    if not workspace.applications.path.exists():
        return []
    with workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
        return read_bookmarks(tx.session)


def saved_award_sources(workspace: BrowserWorkspace) -> frozenset[SavedAwardSource]:
    """Resolve exact saved scholarship identities without reading private notes."""
    if not workspace.applications.path.exists():
        return frozenset()
    query = select(SourceBookmarkRow.source_id, SourceBookmarkRow.snapshot).where(
        SourceBookmarkRow.snapshot["selection"]["kind"].as_string() == "scholarship"
    )
    selections: set[SavedAwardSource] = set()
    with workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
        for source_id, raw in tx.session.execute(query):
            try:
                selection = SourceSnapshot.model_validate(raw).selection
            except ValidationError:
                raise ApplicationStorageError("Could not read a directory bookmark.") from None
            if selection.identity() != source_id:
                raise ApplicationStorageError("Stored directory bookmark identity changed.")
            selections.add(
                (
                    str(selection.university_id),
                    selection.title,
                    selection.url,
                    selection.source_url,
                )
            )
    return frozenset(selections)


def keep_source(service: DiscoveryService, selected: SourceSelection) -> SourceBookmark:
    profile = service.university_profiles.get(selected.university_id)
    if profile is None:
        raise SourceNotFound
    try:
        snapshot = _resolve(profile, selected)
    except (OSError, ValueError):
        raise ApplicationStorageError("Could not load the directory.") from None

    key = selected.identity()
    with (
        service.workspace.workflow(initialize=True) as workflow,
        workflow.records.transaction() as tx,
    ):
        row = tx.session.scalar(select(SourceBookmarkRow).where(SourceBookmarkRow.source_id == key))
        if row is None:
            row = SourceBookmarkRow(
                bookmark_id=uuid4(),
                source_id=key,
                saved_at=workflow.clock(),
                snapshot=model_json(snapshot),
                revision=1,
                note="",
            )
            tx.session.add(row)
        return _read(row)


def change_source(
    workspace: BrowserWorkspace, bookmark_id: UUID, expected_revision: int, *, note: str | None
) -> SourceBookmark | None:
    if not workspace.applications.path.exists():
        raise WorkflowConflict
    with workspace.workflow() as workflow, workflow.records.transaction() as tx:
        row = tx.session.get(SourceBookmarkRow, bookmark_id)
        if row is None or _read(row).revision != expected_revision:
            raise WorkflowConflict
        if note is None:
            tx.session.delete(row)
            return None
        row.note = note
        row.revision += 1
        return _read(row)
