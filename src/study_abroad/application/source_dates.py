"""Interpret sourced dates at their recorded precision."""

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from study_abroad.domain.discovery import CatalogueDeadline

FIXED_SOURCE_OFFSETS = {"CET": 1, "CEST": 2, "EST": -5, "EDT": -4}
# Current civil time spans UTC−12 through UTC+14.
EARLIEST_CALENDAR = timezone(timedelta(hours=14))
LATEST_CALENDAR = timezone(timedelta(hours=-12))


@dataclass(frozen=True)
class ScheduleDate:
    """A sourced calendar date or an exact timestamp, with its original precision."""

    value: date | datetime
    calendar_zone: tzinfo | None = None
    calendar_zone_label: str | None = None
    minute_precision: bool = False

    def days_remaining(self, local_now: datetime, *, opening: bool = False) -> int:
        if isinstance(self.value, datetime):
            return (self.value.astimezone(local_now.tzinfo).date() - local_now.date()).days
        latest_day = local_now.astimezone(self.calendar_zone or LATEST_CALENDAR).date()
        days = (self.value - latest_day).days
        if self.calendar_zone is not None or opening or days < 0:
            return days
        # Send advance reminders early, without declaring the date passed while
        # it could still be the recorded day at the source.
        return max(0, (self.value - local_now.astimezone(EARLIEST_CALENDAR).date()).days)

    def reached(self, local_now: datetime, *, opening: bool = False) -> bool:
        if isinstance(self.value, datetime):
            elapsed = local_now.astimezone(UTC) - self.value.astimezone(UTC)
            # A published closing minute is still in progress at its first second.
            minimum = (
                timedelta(minutes=1) if self.minute_precision and not opening else timedelta(0)
            )
            return elapsed >= minimum
        days = self.days_remaining(local_now, opening=opening)
        return days <= 0 if opening else days < 0

    @property
    def source_date(self) -> date:
        return self.value.date() if isinstance(self.value, datetime) else self.value


def catalogue_date(detail: CatalogueDeadline) -> ScheduleDate | None:
    if detail.date is None:
        return None
    zone = source_timezone(detail.timezone) if detail.timezone else None
    if detail.time is None:
        return ScheduleDate(detail.date, zone, detail.timezone if zone is not None else None)
    if zone is None:
        return None
    instant = datetime.combine(detail.date, detail.time, tzinfo=zone)
    if instant.utcoffset() != instant.replace(fold=1).utcoffset():
        # A repeated or nonexistent local time needs an explicit offset from the source.
        return None
    return ScheduleDate(
        instant, minute_precision=not (detail.time.second or detail.time.microsecond)
    )


def source_timezone(value: str) -> tzinfo | None:
    if value in FIXED_SOURCE_OFFSETS:
        return timezone(timedelta(hours=FIXED_SOURCE_OFFSETS[value]))
    offset = re.fullmatch(r"(?:UTC|GMT)?([+-])([01]\d|2[0-3]):([0-5]\d)", value)
    if offset:
        direction, hours, minutes = offset.groups()
        delta = timedelta(hours=int(hours), minutes=int(minutes))
        return timezone(-delta if direction == "-" else delta)
    try:
        return ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        return None
