"""Current sourced reminders and durable inbox preferences for one local workspace."""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import UTC, datetime, time, timedelta
from typing import TYPE_CHECKING, Annotated
from uuid import NAMESPACE_URL, UUID, uuid5
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import StrictBool, StringConstraints, field_validator

from study_abroad.agent.chat import ChatError
from study_abroad.application.discovery import SNAPSHOT_MAX_AGE, DiscoveryService
from study_abroad.application.funding_preparation import RECORD_KIND, FundingPreparation
from study_abroad.application.hit_portal_route import deadline_sources, provisional_date
from study_abroad.application.notification_views import NotificationInbox, NotificationItem
from study_abroad.application.preparation_contracts import intake_identity
from study_abroad.application.source_dates import ScheduleDate, catalogue_date
from study_abroad.application.workflow import deadline_source_needs_review
from study_abroad.domain.discovery import CatalogueDeadline
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import (
    Application,
    DomainModel,
    EvidenceState,
    PreparationState,
    SourceEvidence,
    SourceMode,
)
from study_abroad.domain.workflow import Opportunity, Submission, utcnow
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace


SETTINGS_KIND = "deadline_notification_settings"
DISPOSITION_KIND = "deadline_notification_disposition"
SETTINGS_ID = uuid5(NAMESPACE_URL, "lumio:deadline-notification-settings")
REMINDER_DAYS = (1, 3, 7)
APPLICATION_EVENTS = {"application", "funding_application"}
ClockTime = Annotated[str, StringConstraints(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")]


class NotificationSettings(DomainModel):
    timezone: Annotated[str, StringConstraints(min_length=1, max_length=100, strict=True)] = "UTC"
    quiet_hours_start: ClockTime | None = "22:00"
    quiet_hours_end: ClockTime | None = "07:00"
    urgent_override: StrictBool = False

    @field_validator("timezone")
    @classmethod
    def known_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Use an IANA time zone.") from None
        return value

    def is_quiet(self, local_now: datetime) -> bool:
        if self.quiet_hours_start is None or self.quiet_hours_end is None:
            return False
        start = time.fromisoformat(self.quiet_hours_start)
        end = time.fromisoformat(self.quiet_hours_end)
        now = local_now.time()
        if start < end:
            return start <= now < end
        return now >= start or now < end


class NotificationDisposition(DomainModel):
    dismissed: bool = False


def is_opening(detail: CatalogueDeadline) -> bool:
    if detail.phase is not None:
        return detail.phase == "opening"
    # The retained Helsinki dossier uses this exact label before phase was available.
    return detail.label.casefold() == "application window opens"


def reaches_before(first: ScheduleDate, second: ScheduleDate) -> bool:
    if isinstance(first.value, datetime) and isinstance(second.value, datetime):
        return first.value.astimezone(UTC) < second.value.astimezone(UTC)
    return first.source_date <= second.source_date


class DeadlineNotifications:
    def __init__(
        self, workspace: BrowserWorkspace, *, clock: Callable[[], datetime] | None = None
    ) -> None:
        self.workspace = workspace
        self.discovery = DiscoveryService(workspace)
        self.clock = clock or utcnow

    def inbox(self) -> NotificationInbox:
        if not self.workspace.applications.path.exists():
            return self._inbox(None)
        with self.workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
            return self._inbox(tx)

    def update_settings(self, changes: JsonObject) -> NotificationInbox:
        with (
            self.workspace.workflow(initialize=True) as workflow,
            workflow.records.transaction() as tx,
        ):
            current = self._settings(tx)
            settings = NotificationSettings.model_validate({**current.model_dump(), **changes})
            start, end = settings.quiet_hours_start, settings.quiet_hours_end
            if (start is None) != (end is None) or (start is not None and start == end):
                raise ChatError(
                    "invalid_quiet_hours", "Set two different quiet-hour times or clear both."
                )
            tx.put(SETTINGS_KIND, SETTINGS_ID, settings)
            return self._inbox(tx, settings=settings)

    def update_item(self, identifier: UUID, *, action: str) -> NotificationInbox:
        if not self.workspace.applications.path.exists():
            raise self._missing_item()
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            settings = self._settings(tx)
            now = self.clock().astimezone(ZoneInfo(settings.timezone))
            quiet = settings.is_quiet(now)
            items, watched = self._current(tx, settings, now, quiet)
            if str(identifier) not in items:
                raise self._missing_item()
            state = tx.maybe(DISPOSITION_KIND, identifier, NotificationDisposition)
            if state is None or (action == "dismiss" and not state.dismissed):
                tx.put(
                    DISPOSITION_KIND,
                    identifier,
                    NotificationDisposition(dismissed=action == "dismiss"),
                )
            return self._view(tx, settings, quiet, items, watched)

    def update_watch(self, identifier: UUID, *, watch: bool) -> NotificationInbox:
        if not self.workspace.applications.path.exists():
            raise self._missing_saved()
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            saved = tx.maybe("bookmark", identifier, Opportunity)
            if saved is None:
                raise self._missing_saved()
            if saved.bookmark_watched != watch:
                fields: dict[str, bool | datetime] = {"bookmark_watched": watch}
                if watch and saved.bookmark_saved_at is None:
                    fields["bookmark_saved_at"] = self.clock()
                tx.put("bookmark", identifier, saved.model_copy(update=fields))
            return self._inbox(tx)

    @staticmethod
    def _missing_item() -> ChatError:
        return ChatError("notification_not_found", "This reminder is no longer current.")

    @staticmethod
    def _missing_saved() -> ChatError:
        return ChatError("saved_not_found", "Save the opportunity before setting its watch.")

    @staticmethod
    def _settings(tx: WorkflowTransaction | None) -> NotificationSettings:
        stored = tx.maybe(SETTINGS_KIND, SETTINGS_ID, NotificationSettings) if tx else None
        return stored or NotificationSettings()

    def _inbox(
        self, tx: WorkflowTransaction | None, *, settings: NotificationSettings | None = None
    ) -> NotificationInbox:
        settings = settings or self._settings(tx)
        now = self.clock().astimezone(ZoneInfo(settings.timezone))
        quiet = settings.is_quiet(now)
        items, watched = self._current(tx, settings, now, quiet)
        return self._view(tx, settings, quiet, items, watched)

    @staticmethod
    def _view(
        tx: WorkflowTransaction | None,
        settings: NotificationSettings,
        quiet: bool,
        items: dict[str, NotificationItem],
        watched: list[str],
    ) -> NotificationInbox:
        visible: list[NotificationItem] = []
        for item in items.values():
            assert tx is not None
            state = tx.maybe(DISPOSITION_KIND, UUID(item["id"]), NotificationDisposition)
            if state is None or not state.dismissed:
                visible.append({**item, "read": state is not None})
        visible.sort(
            key=lambda item: (
                item["days_remaining"] is None,
                item["days_remaining"] or 0,
                item["due_at"] if item.get("provisional") else "",
                item["title"],
                item["id"],
            )
        )
        return {
            "items": visible,
            "unread_count": sum(not item["read"] for item in visible),
            "settings": settings,
            "quiet_now": quiet,
            "watched_saved_ids": sorted(watched),
        }

    def _current(
        self,
        tx: WorkflowTransaction | None,
        settings: NotificationSettings,
        now: datetime,
        quiet: bool,
    ) -> tuple[dict[str, NotificationItem], list[str]]:
        if tx is None:
            return {}, []
        items: dict[str, NotificationItem] = {}
        for app in tx.applications():
            self._application_item(tx, app, settings, now, quiet, items)
        active_awards = set()
        for record in tx.list(RECORD_KIND, FundingPreparation):
            snapshot = record.snapshot
            current = self._matching_opportunity(snapshot)
            if (
                current is not None
                and snapshot.catalogue is not None
                and current.university_id == snapshot.university_id
                and current.catalogue is not None
                and current.catalogue.scope == snapshot.catalogue.scope
                and current.catalogue.applicable_scope == snapshot.catalogue.applicable_scope
            ):
                active_awards.add(snapshot.opportunity_id)
                self._opportunity_items(
                    current, snapshot, settings, now, quiet, items, active_funding=True
                )
        watched = []
        for snapshot in tx.list("bookmark", Opportunity):
            if snapshot.bookmark_watched:
                watched.append(str(snapshot.opportunity_id))
                if snapshot.opportunity_id not in active_awards:
                    current = self._matching_opportunity(snapshot)
                    if current is not None:
                        self._opportunity_items(current, snapshot, settings, now, quiet, items)
        return items, watched

    @staticmethod
    def _application_item(
        tx: WorkflowTransaction,
        app: Application,
        settings: NotificationSettings,
        now: datetime,
        quiet: bool,
        items: dict[str, NotificationItem],
    ) -> None:
        target = app.draft.target
        if not target.has_core_identity or (
            app.draft.preparation_state == PreparationState.NEEDS_TARGET_CLARIFICATION
        ):
            return
        state = tx.preparation(app.application_id)
        if (
            state.archived
            or state.deadline_needs_review
            or state.lifecycle.award_phase == "inactive"
        ):
            return
        lifecycle = state.lifecycle
        if (
            lifecycle.result
            or lifecycle.applicant_reported_at
            or lifecycle.institution_receipt
            or lifecycle.submission_unknown_at
        ):
            return
        when = state.deadline or provisional_date(app)
        if when is None:
            return
        sources = deadline_sources(app)
        source: SourceEvidence | None = (
            sources[0]
            if isinstance(when, str)
            else next((e for e in sources if e.evidence_id == state.deadline_evidence_id), None)
        )
        if (source is None and state.deadline_link is None) or any(
            attempt.state in {"simulated_success", "dispatching", "outcome_unknown"}
            for attempt in tx.list("submission", Submission, app.application_id)
        ):
            return
        title = target.programme
        if app.draft.scholarship_target_id:
            title = next(
                s.name
                for s in app.draft.scholarships
                if s.scholarship_id == app.draft.scholarship_target_id
            )
        if isinstance(when, str):
            if source is None:
                return
            key = str(
                uuid5(app.application_id, f"verify-date:{when}:{source.url}:{source.excerpt}")
            )
            items[key] = {
                "id": key,
                "application_id": str(app.application_id),
                "saved_id": None,
                "funding_opportunity_id": None,
                "kind": "source_review",
                "provisional": True,
                "event": "funding_application"
                if app.draft.scholarship_target_id
                else "application",
                "due_at": when,
                "source_calendar_timezone": None,
                "source_url": str(source.url),
                "title": title or "",
                "days_remaining": None,
                "presentation_allowed": not quiet,
            }
            return
        _add_item(
            items,
            settings,
            now,
            quiet,
            ScheduleDate(when),
            application_id=app.application_id,
            title=title or "",
            source_url=str(source.url if source else state.deadline_link),
            source_identity=(str(target.target_id), source.excerpt, source.applicable_scope)
            if source
            else (str(target.target_id), "applicant", str(state.deadline_link)),
            event="funding_application" if app.draft.scholarship_target_id else "application",
            source_needs_review=state.deadline_recorded_only
            or deadline_source_needs_review(state, source, now),
        )

    def _matching_opportunity(self, snapshot: Opportunity) -> Opportunity | None:
        current = self.discovery.catalogue.get(snapshot.opportunity_id)
        if (
            current is None
            or current.catalogue is None
            or current.kind != snapshot.kind
            or not current.target.intake
            or intake_identity(current.target.intake) != intake_identity(snapshot.target.intake)
        ):
            return None
        return current

    @staticmethod
    def _opportunity_items(
        current: Opportunity,
        snapshot: Opportunity,
        settings: NotificationSettings,
        now: datetime,
        quiet: bool,
        items: dict[str, NotificationItem],
        *,
        active_funding: bool = False,
    ) -> None:
        details = current.catalogue
        assert details is not None
        evidence = {item.evidence_id: item for item in current.evidence}
        independent_award = current.kind == "scholarship" and current.university_id is None
        record_fresh = timedelta(0) <= now - details.checked_at <= SNAPSHOT_MAX_AGE
        dates = []
        for detail in details.deadlines:
            if (
                detail.evidence_state != EvidenceState.SUPPORTED
                or not detail.evidence_ids
                or detail.event not in APPLICATION_EVENTS
                or detail.applicable_scope != details.applicable_scope
                or not set(detail.evidence_ids) <= evidence.keys()
            ):
                continue
            when = catalogue_date(detail)
            if when is None:
                continue
            sources = [evidence[key] for key in detail.evidence_ids]
            fresh = record_fresh and all(
                source.mode == SourceMode.LIVE
                and timedelta(0) <= now - source.checked_at <= SNAPSHOT_MAX_AGE
                for source in sources
            )
            dates.append((detail, when, is_opening(detail), sources[0], fresh))
        for detail, when, opening, source, fresh in dates:
            if opening and any(
                not other_opening
                and (other_fresh or not fresh)
                and other.event == detail.event
                and reaches_before(when, other_date)
                and other_date.reached(now)
                for other, other_date, other_opening, _, other_fresh in dates
            ):
                continue
            # The same independent award event keeps its disposition as the
            # optional watch gives way to a durable preparation.
            _add_item(
                items,
                settings,
                now,
                quiet,
                when,
                saved_id=None if active_funding else current.opportunity_id,
                funding_opportunity_id=current.opportunity_id if active_funding else None,
                opening=opening,
                title=f"{current.name} · {detail.label}",
                source_url=str(source.url),
                event="funding_application" if current.kind == "scholarship" else detail.event,
                source_needs_review=not fresh,
                source_identity=(
                    snapshot.bookmark_saved_at.isoformat()
                    if snapshot.bookmark_saved_at and not independent_award
                    else None,
                    detail.event,
                    detail.label,
                    detail.applicable_scope,
                    detail.source_text,
                    detail.timezone,
                ),
            )


def _add_item(
    items: dict[str, NotificationItem],
    settings: NotificationSettings,
    now: datetime,
    quiet: bool,
    when: ScheduleDate,
    *,
    title: str,
    source_url: str,
    source_identity: tuple[str | None, ...],
    event: str,
    source_needs_review: bool,
    application_id: UUID | None = None,
    saved_id: UUID | None = None,
    funding_opportunity_id: UUID | None = None,
    opening: bool = False,
) -> None:
    days = when.days_remaining(now, opening=opening)
    reminder = None
    if opening:
        if not when.reached(now, opening=True):
            return
        kind = "opportunity_opened"
    elif when.reached(now):
        kind = "deadline_overdue" if application_id else "opportunity_closed"
    else:
        reminder = next((offset for offset in REMINDER_DAYS if days <= offset), None)
        if reminder is None:
            return
        kind = "deadline_due"
    due_at = when.value.isoformat()
    application_key = str(application_id) if application_id else None
    saved_key = str(saved_id) if saved_id else None
    funding_key = str(funding_opportunity_id) if funding_opportunity_id else None
    identity = json.dumps(
        [
            "lumio-deadline",
            application_key,
            saved_key or funding_key,
            f"source_review:{kind}" if source_needs_review else kind,
            reminder,
            due_at,
            source_url,
            *source_identity,
        ],
        separators=(",", ":"),
    )
    identifier = str(uuid5(NAMESPACE_URL, identity))
    urgent = not source_needs_review and (
        kind in {"deadline_overdue", "opportunity_closed"} or reminder == 1
    )
    items[identifier] = {
        "id": identifier,
        "application_id": application_key,
        "saved_id": saved_key,
        "funding_opportunity_id": funding_key,
        "kind": "source_review" if source_needs_review else kind,
        "event": event,
        "due_at": due_at,
        "source_calendar_timezone": when.calendar_zone_label,
        "source_url": source_url,
        "title": title,
        "days_remaining": None if source_needs_review else days,
        "presentation_allowed": not quiet or (urgent and settings.urgent_override),
    }
