"""Shared catalogue/bookmark operations over the existing workflow repository."""

from datetime import timedelta
from secrets import randbelow
from urllib.parse import urlsplit
from uuid import UUID

from study_abroad.agent.chat import ChatError
from study_abroad.domain.workflow import Opportunity, utcnow
from study_abroad.infrastructure.sources.maintained_catalogue import COVERAGE, entries

SNAPSHOT_MAX_AGE = timedelta(days=30)
BOOKMARK_FIELDS = {"bookmark_note", "bookmark_saved_at", "bookmark_revision"}


class DiscoveryService:
    def __init__(self, workspace, *, catalogue=None, clock=utcnow):
        self.workspace = workspace
        self.clock = clock
        records = entries() if catalogue is None else catalogue
        self.catalogue = {item.opportunity_id: item for item in records}

    def get(self, opportunity_id):
        item = self.catalogue.get(UUID(str(opportunity_id)))
        if item is None:
            raise ChatError(
                "opportunity_not_found", "This opportunity is no longer in the covered catalogue."
            )
        return item.model_copy(deep=True)

    def search(
        self,
        *,
        q="",
        country=None,
        qualification=None,
        subject=None,
        intake=None,
        funding=None,
        kind=None,
        university_id=None,
    ):
        matches = []
        needle = q.strip().casefold()
        for item in self.catalogue.values():
            target, details = item.target, item.catalogue
            related_awards = (
                [self.catalogue.get(key) for key in details.funding_ids] if details else []
            )
            text = " ".join(
                [
                    item.name,
                    target.institution or "",
                    target.programme or "",
                    target.major or "",
                    details.subject if details else "",
                    *[award.name for award in related_awards if award is not None],
                ]
            ).casefold()
            if needle and needle not in text:
                continue
            if country and (target.country or "").casefold() != country.casefold():
                continue
            if qualification and target.qualification != qualification:
                continue
            if (
                subject
                and subject.casefold() not in (details.subject if details else "").casefold()
            ):
                continue
            if intake and target.intake != intake:
                continue
            if funding and (details.funding_state if details else "unknown") != funding:
                continue
            if kind and item.kind != kind:
                continue
            if university_id and item.university_id != university_id:
                continue
            matches.append(item.model_copy(deep=True))
        return matches

    def universities(self):
        results = {}
        for item in self.catalogue.values():
            if item.kind != "programme":
                continue
            record = results.setdefault(
                item.university_id,
                {
                    "university_id": str(item.university_id),
                    "name": item.target.institution,
                    "country": item.target.country,
                    "programme_ids": [],
                    "coverage_note": "Only the listed programme/intake records are covered.",
                },
            )
            record["programme_ids"].append(str(item.opportunity_id))
        return list(results.values())

    def preparation_capability(self):
        runtime = self.workspace.chat
        fixture = runtime.route == "fixture"
        hosts = runtime.policy.get("source_hosts", [])
        host = (
            urlsplit(str(next(iter(self.catalogue.values())).target.candidate_url)).hostname
            if self.catalogue
            else None
        )
        available = not fixture and host in hosts
        return {
            "available": available,
            "mode": "fixture" if fixture else "live",
            "reason": None
            if available
            else (
                "Sample mode cannot research these maintained programme records. "
                "Use the explicitly labelled sample journey."
                if fixture
                else "The programme's official source host is not enabled for this runtime."
            ),
        }

    def stale(self, item):
        checked = item.catalogue.checked_at if item.catalogue else None
        return checked is None or not timedelta(0) <= self.clock() - checked <= SNAPSHOT_MAX_AGE

    def view(self, snapshot):
        current = self.catalogue.get(snapshot.opportunity_id)
        status = (
            "unavailable"
            if current is None
            else (
                "current"
                if current.model_dump(exclude=BOOKMARK_FIELDS)
                == snapshot.model_dump(exclude=BOOKMARK_FIELDS)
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

    def saved(self):
        if not self.workspace.applications.path.exists():
            return []
        with self.workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
            return [
                self.view(item)
                for item in sorted(tx.list("bookmark", Opportunity), key=lambda item: item.name)
            ]

    @staticmethod
    def check_revision(snapshot, expected_revision):
        actual = snapshot.bookmark_revision if snapshot else 0
        if actual != expected_revision:
            raise ChatError(
                "saved_conflict", "This saved item changed in another tab. Reload before editing."
            )

    def save(self, opportunity_id, *, expected_revision, note=None, note_only=False):
        # Notes on a removed catalogue entry remain editable through Saved.
        current = None if note_only else self.get(opportunity_id)
        with (
            self.workspace.workflow(initialize=True) as workflow,
            workflow.records.transaction() as tx,
        ):
            existing = tx.maybe("bookmark", opportunity_id, Opportunity)
            self.check_revision(existing, expected_revision)
            if note_only and existing is None:
                raise ChatError("saved_not_found", "Save this opportunity before editing its note.")
            snapshot = existing or current
            if existing is not None and (note is None or note == existing.bookmark_note):
                return self.view(existing)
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
            return self.view(snapshot)

    def unsave(self, opportunity_id, *, expected_revision):
        if not self.workspace.applications.path.exists():
            self.check_revision(None, expected_revision)
            return {"opportunity_id": str(opportunity_id), "saved": False}
        with self.workspace.workflow() as workflow, workflow.records.transaction() as tx:
            existing = tx.maybe("bookmark", opportunity_id, Opportunity)
            self.check_revision(existing, expected_revision)
            tx.remove_bookmark(opportunity_id)
        return {"opportunity_id": str(opportunity_id), "saved": False}

    def listing(self, **filters):
        found = self.search(**filters)
        return {
            "entries": [item.model_dump(mode="json", exclude=BOOKMARK_FIELDS) for item in found],
            "coverage": COVERAGE,
            "updated_at": max(
                (item.catalogue.checked_at for item in self.catalogue.values() if item.catalogue),
                default=None,
            ),
            "stale": any(self.stale(item) for item in found),
            "freshness_days": SNAPSHOT_MAX_AGE.days,
            "preparation": self.preparation_capability(),
        }
