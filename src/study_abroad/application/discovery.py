"""Shared catalogue/bookmark operations over the existing workflow repository."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import datetime, timedelta
from secrets import randbelow
from typing import TYPE_CHECKING, Unpack
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.catalogue_matching import (
    country_key,
    country_label,
    intake_matches,
    query_matches,
    search_key,
    subject_key,
    subject_matches,
    university_matches,
)
from study_abroad.application.discovery_views import (
    DiscoveryFilters,
    DiscoveryListing,
    PreparationCapability,
    SavedOpportunityView,
    SavedUniversityView,
    UniversityView,
)
from study_abroad.application.preparation_contracts import normalize_intake
from study_abroad.domain.discovery import UniversityProfile
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.workflow import BookmarkRemoval, Opportunity, UniversityBookmark, utcnow
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction
from study_abroad.infrastructure.sources.catalogue_names import enrich_opportunity
from study_abroad.infrastructure.sources.maintained_catalogue import COVERAGE, entries, universities

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace


BOOKMARK_UNDO_WINDOW = timedelta(minutes=5)
SNAPSHOT_MAX_AGE = timedelta(days=30)
BOOKMARK_FIELDS = {"bookmark_note", "bookmark_saved_at", "bookmark_revision", "bookmark_watched"}
DISPLAY_FIELDS = {"name_en", "name_zh", "name_translation_reference"}


class DiscoveryService:
    def __init__(
        self,
        workspace: BrowserWorkspace,
        *,
        catalogue: Sequence[Opportunity] | None = None,
        university_profiles: Sequence[UniversityProfile] | None = None,
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        self.workspace = workspace
        self.clock = clock
        records = entries() if catalogue is None else catalogue
        self.catalogue = {item.opportunity_id: enrich_opportunity(item) for item in records}
        if len(self.catalogue) != len(records):
            raise ValueError("Duplicate catalogue identity")
        profiles = universities() if university_profiles is None else university_profiles
        self.university_profiles = {item.university_id: item for item in profiles}

    def get(self, opportunity_id: UUID | str) -> Opportunity:
        item = self.catalogue.get(UUID(str(opportunity_id)))
        if item is None:
            raise ChatError(
                "opportunity_not_found", "This opportunity is no longer in the covered catalogue."
            )
        return item.model_copy(deep=True)

    def search(
        self,
        *,
        q: str = "",
        country: str | None = None,
        countries: Sequence[str] = (),
        qualification: str | None = None,
        subject: str | None = None,
        intake: str | None = None,
        funding: str | None = None,
        kind: str | None = None,
        university_id: UUID | None = None,
        provider_category: str | None = None,
        benefit_type: str | None = None,
    ) -> list[Opportunity]:
        matches = []
        needle = search_key(q)
        destination_keys = {country_key(country)} if country else set(map(country_key, countries))
        for item in self.catalogue.values():
            target, details = item.target, item.catalogue
            if destination_keys and country_key(target.country) not in destination_keys:
                continue
            if qualification and target.qualification != qualification:
                continue
            if intake and not intake_matches(intake, target.intake):
                continue
            if kind and item.kind != kind:
                continue
            if university_id and item.university_id != university_id:
                continue
            related_awards = (
                [self.catalogue.get(key) for key in details.funding_ids] if details else []
            )
            related_programmes = (
                [self.catalogue.get(key) for key in details.programme_ids] if details else []
            )
            subjects = [
                details.subject if details else None,
                target.major,
                *[
                    programme.catalogue.subject
                    for programme in related_programmes
                    if programme is not None and programme.catalogue is not None
                ],
            ]
            if subject and not any(subject_matches(subject, value) for value in subjects):
                continue
            university = (
                self.university_profiles.get(item.university_id) if item.university_id else None
            )
            if needle and not (
                (
                    university
                    and university_matches(
                        needle, university.name, university.name_zh, university.aliases
                    )
                )
                or query_matches(
                    needle,
                    [
                        item.name,
                        item.name_en,
                        item.name_zh,
                        target.institution,
                        target.programme,
                        target.campus,
                        target.country,
                        country_label(target.country or ""),
                        *subjects,
                        *[
                            name
                            for award in related_awards
                            if award is not None
                            for name in (award.name, award.name_en, award.name_zh)
                        ],
                    ],
                )
                or country_key(needle) == country_key(target.country)
                or (
                    subject_key(needle) != needle
                    and any(subject_matches(needle, value) for value in subjects)
                )
            ):
                continue
            funding_candidates = [
                candidate.catalogue
                for candidate in [item, *related_awards]
                if candidate is not None and candidate.catalogue is not None
            ]
            # Match a combination on one record. Different awards cannot jointly
            # satisfy (for example) university-owned AND tuition+living funding.
            if any((funding, provider_category, benefit_type)) and not any(
                (not funding or candidate.funding_state == funding)
                and (not provider_category or candidate.provider_category == provider_category)
                and (not benefit_type or candidate.benefit_type == benefit_type)
                for candidate in funding_candidates
            ):
                continue
            matches.append(item.model_copy(deep=True))
        return matches

    def universities(self) -> list[UniversityView]:
        results: dict[UUID, UniversityView] = {
            profile.university_id: TypeAdapter(UniversityView).validate_python(
                {
                    **profile.model_dump(mode="json"),
                    "programme_ids": [],
                    "award_ids": [],
                }
            )
            for profile in self.university_profiles.values()
        }
        for item in self.catalogue.values():
            if item.kind != "programme" or item.university_id is None:
                continue
            profile = self.university_profiles.get(item.university_id)
            record = results.setdefault(
                item.university_id,
                TypeAdapter(UniversityView).validate_python(
                    {
                        **(profile.model_dump(mode="json") if profile else {}),
                        "university_id": str(item.university_id),
                        "name": profile.name if profile else item.target.institution,
                        "country": profile.country if profile else item.target.country,
                        "programme_ids": [],
                        "award_ids": [],
                        "coverage_note": profile.coverage_note
                        if profile
                        else "Only the listed programme/intake records are covered.",
                    }
                ),
            )
            record["programme_ids"].append(str(item.opportunity_id))
        for university_id, record in results.items():
            record["award_ids"] = [
                str(item.opportunity_id)
                for item in self.catalogue.values()
                if item.kind == "scholarship" and item.university_id == university_id
            ]
            record["programme_count"] = len(record["programme_ids"])
            record["award_count"] = len(record["award_ids"])
            record["funding_coverage"] = (
                "indexed_awards"
                if record["award_ids"]
                else ("directory_only" if record.get("funding_directory_url") else "unassessed")
            )
        return list(results.values())

    def preparation_capability(
        self, opportunity_id: UUID | str | None = None
    ) -> PreparationCapability:
        from study_abroad.application.funding_preparation import reviewed_handoff

        runtime = self.workspace.chat
        fixture = runtime.route == "fixture"
        hosts = {
            host.casefold()
            for host in TypeAdapter(list[str]).validate_python(
                runtime.policy.get("source_hosts", [])
            )
        }
        selected = (
            [self.get(opportunity_id)]
            if opportunity_id is not None
            else list(self.catalogue.values())
        )
        programme_only = bool(selected) and all(item.kind == "programme" for item in selected)
        funding_checklist_available = (
            opportunity_id is not None and reviewed_handoff(selected[0]) is not None
        )
        # A global hint may be true only if every record is permitted. Selecting
        # the first entry here would authorize other universities by accident.
        available = (
            not fixture
            and programme_only
            and all(urlsplit(str(item.target.candidate_url)).hostname in hosts for item in selected)
        )
        intake = selected[0].target.intake if opportunity_id is not None else None
        try:
            preparation_intake = normalize_intake(intake) if intake else None
        except ValueError:
            # A catalogue may describe a round/window in prose. Keep that source
            # label visible, but require an explicit applicant choice before use.
            preparation_intake = None
        reason = None
        if not available:
            if opportunity_id is not None and not programme_only:
                reason = "Programme research is available for programme records."
            elif fixture:
                reason = (
                    "离线样例模式无法研究目录中的真实项目。"
                    "可在「探索」的「手动准备」中试用标注的样例。"
                )
            elif not programme_only:
                reason = "Select an individual programme to check its research availability."
            else:
                reason = "The programme's official source host is not enabled for this runtime."
        return {
            "available": available,
            "funding_checklist_available": funding_checklist_available,
            "mode": "fixture" if fixture else "live",
            "intake": preparation_intake,
            "intake_note": intake if intake and preparation_intake is None else None,
            "reason": reason,
        }

    def stale(self, item: Opportunity) -> bool:
        checked = item.catalogue.checked_at if item.catalogue else None
        return checked is None or not timedelta(0) <= self.clock() - checked <= SNAPSHOT_MAX_AGE

    def view(self, snapshot: Opportunity) -> SavedOpportunityView:
        current = self.catalogue.get(snapshot.opportunity_id)
        snapshot = enrich_opportunity(snapshot)
        status = (
            "unavailable"
            if current is None
            else (
                "current"
                if current.model_dump(exclude=BOOKMARK_FIELDS | DISPLAY_FIELDS)
                == snapshot.model_dump(exclude=BOOKMARK_FIELDS | DISPLAY_FIELDS)
                else "changed"
            )
        )
        return {
            "opportunity_id": str(snapshot.opportunity_id),
            "snapshot": snapshot.model_dump(mode="json", exclude=BOOKMARK_FIELDS),
            "current": current.model_dump(mode="json", exclude=BOOKMARK_FIELDS)
            if current
            else None,
            "note": snapshot.bookmark_note,
            "saved_at": snapshot.bookmark_saved_at.isoformat()
            if snapshot.bookmark_saved_at
            else None,
            "revision": snapshot.bookmark_revision,
            "status": status,
            "stale": status != "current" or self.stale(snapshot),
        }

    def prune_removals(self, tx: WorkflowTransaction) -> None:
        for removal in tx.list("bookmark_undo", BookmarkRemoval):
            if removal.expires_at <= self.clock():
                tx.remove_record("bookmark_undo", removal.snapshot.opportunity_id)

    def saved_universities(self) -> list[UniversityBookmark]:
        if not self.workspace.applications.path.exists():
            return []
        with self.workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
            return sorted(
                tx.list("university_bookmark", UniversityBookmark),
                key=lambda item: (item.saved_at, item.university_id),
                reverse=True,
            )

    def save_university(self, university_id: UUID) -> UniversityBookmark:
        if university_id not in self.university_profiles:
            raise ChatError(
                "university_not_found", "This university is no longer in the covered catalogue."
            )
        with (
            self.workspace.workflow(initialize=True) as workflow,
            workflow.records.transaction() as tx,
        ):
            bookmark = tx.maybe("university_bookmark", university_id, UniversityBookmark)
            if bookmark is None:
                bookmark = UniversityBookmark(university_id=university_id, saved_at=self.clock())
                tx.put("university_bookmark", university_id, bookmark)
            return bookmark

    def unsave_university(self, university_id: UUID) -> None:
        if self.workspace.applications.path.exists():
            with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
                tx.remove_record("university_bookmark", university_id)

    def saved(self) -> list[SavedOpportunityView]:
        if not self.workspace.applications.path.exists():
            return []
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            self.prune_removals(tx)
            return [
                self.view(item)
                for item in sorted(tx.list("bookmark", Opportunity), key=lambda item: item.name)
            ]

    def saved_catalogue(self) -> list[SavedOpportunityView | SavedUniversityView]:
        """Read both bookmark kinds in one snapshot, without changing browser saved views."""
        if not self.workspace.applications.path.exists():
            return []
        with self.workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
            opportunities = tx.list("bookmark", Opportunity)
            institutions = tx.list("university_bookmark", UniversityBookmark)
        rows: list[SavedOpportunityView | SavedUniversityView] = [
            {"entity_type": "opportunity", **self.view(item)} for item in opportunities
        ]
        for bookmark in institutions:
            profile = self.university_profiles.get(bookmark.university_id)
            rows.append(
                {
                    "entity_type": "institution",
                    "university_id": str(bookmark.university_id),
                    "saved_at": bookmark.saved_at.isoformat(),
                    "available": profile is not None,
                    "current": profile.model_dump(mode="json") if profile else None,
                }
            )

        def ordering(row: SavedOpportunityView | SavedUniversityView) -> tuple[str, str, str]:
            if row.get("entity_type") != "institution":
                opportunity = TypeAdapter(SavedOpportunityView).validate_python(row)
                label, identifier = opportunity["snapshot"]["name"], opportunity["opportunity_id"]
            else:
                institution = TypeAdapter(SavedUniversityView).validate_python(row)
                identifier = institution["university_id"]
                label = institution["current"]["name"] if institution["current"] else identifier
            return (
                TypeAdapter(str).validate_python(label).casefold(),
                row["entity_type"],
                identifier,
            )

        rows.sort(key=ordering)
        return rows

    @staticmethod
    def check_revision(snapshot: Opportunity | None, expected_revision: int) -> None:
        actual = snapshot.bookmark_revision if snapshot else 0
        if actual != expected_revision:
            raise ChatError(
                "saved_conflict", "This saved item changed in another tab. Reload before editing."
            )

    def save(
        self,
        opportunity_id: UUID,
        *,
        expected_revision: int,
        note: str | None = None,
        note_only: bool = False,
    ) -> SavedOpportunityView:
        # Notes on a removed catalogue entry remain editable through Saved.
        current = None if note_only else self.get(opportunity_id)
        with (
            self.workspace.workflow(initialize=True) as workflow,
            workflow.records.transaction() as tx,
        ):
            self.prune_removals(tx)
            existing = tx.maybe("bookmark", opportunity_id, Opportunity)
            self.check_revision(existing, expected_revision)
            if note_only and existing is None:
                raise ChatError("saved_not_found", "Save this opportunity before editing its note.")
            snapshot = existing or current
            if existing is not None and (note is None or note == existing.bookmark_note):
                return self.view(existing)
            assert snapshot is not None
            snapshot = snapshot.model_copy(
                update={
                    "bookmark_note": note if note is not None else "",
                    "bookmark_saved_at": snapshot.bookmark_saved_at or self.clock(),
                    # A new opaque revision also prevents stale edits after unsave/resave (ABA).
                    # Keep it within JavaScript's safe integer range.
                    "bookmark_revision": randbelow(2**53 - 1) + 1,
                }
            )
            tx.put("bookmark", opportunity_id, snapshot)
            tx.remove_record("bookmark_undo", opportunity_id)
            return self.view(snapshot)

    def unsave(self, opportunity_id: UUID, *, expected_revision: int) -> JsonObject:
        if not self.workspace.applications.path.exists():
            self.check_revision(None, expected_revision)
            return {"opportunity_id": str(opportunity_id), "saved": False}
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            self.prune_removals(tx)
            existing = tx.maybe("bookmark", opportunity_id, Opportunity)
            self.check_revision(existing, expected_revision)
            removal = (
                BookmarkRemoval(
                    snapshot=existing,
                    undo_id=uuid4(),
                    expires_at=self.clock() + BOOKMARK_UNDO_WINDOW,
                )
                if existing
                else None
            )
            tx.remove_bookmark(opportunity_id)
            if removal:
                tx.put("bookmark_undo", opportunity_id, removal)
        return {
            "opportunity_id": str(opportunity_id),
            "saved": False,
            "undo_id": str(removal.undo_id) if removal else None,
            "undo_expires_at": removal.expires_at.isoformat() if removal else None,
        }

    def undo_unsave(self, opportunity_id: UUID, *, undo_id: UUID) -> SavedOpportunityView:
        with (
            self.workspace.workflow(initialize=True) as workflow,
            workflow.records.transaction() as tx,
        ):
            # A later save, including another tab's note/watch, always wins.
            self.check_revision(tx.maybe("bookmark", opportunity_id, Opportunity), 0)
            removal = tx.maybe("bookmark_undo", opportunity_id, BookmarkRemoval)
            if not removal or removal.undo_id != undo_id or removal.expires_at <= self.clock():
                raise ChatError(
                    "saved_undo_expired",
                    "This removal can no longer be undone. Reload Saved before saving again.",
                )
            restored = removal.snapshot.model_copy(
                update={"bookmark_revision": randbelow(2**53 - 1) + 1}
            )
            tx.put("bookmark", opportunity_id, restored)
            tx.remove_record("bookmark_undo", opportunity_id)
            return self.view(restored)

    def listing(
        self, *, offset: int = 0, limit: int = 25, **filters: Unpack[DiscoveryFilters]
    ) -> DiscoveryListing:
        if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 100:
            raise ChatError(
                "invalid_catalogue_page", "Use a nonnegative offset and a limit of 1–100."
            )
        found = self.search(**filters)
        page = found[offset : offset + limit]
        return {
            "entries": [item.model_dump(mode="json", exclude=BOOKMARK_FIELDS) for item in page],
            "total_count": len(found),
            "offset": offset,
            "limit": limit,
            "next_offset": offset + limit if offset + limit < len(found) else None,
            "coverage": COVERAGE,
            "updated_at": max(
                (item.catalogue.checked_at for item in self.catalogue.values() if item.catalogue),
                default=None,
            ),
            "stale": any(self.stale(item) for item in found),
            "freshness_days": SNAPSHOT_MAX_AGE.days,
            "preparation": self.preparation_capability(),
            "preparation_by_id": {
                str(item.opportunity_id): self.preparation_capability(item.opportunity_id)
                for item in page
            },
        }
