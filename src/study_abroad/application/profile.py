"""Manual profile operations and explicit, version-checked application reuse."""

from __future__ import annotations

import json
from collections.abc import Sequence, Set
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.catalogue_matching import COUNTRY_KEYS, SUBJECT_KEYS, search_key
from study_abroad.application.profile_views import (
    CataloguePreferences,
    PreferencesView,
    ProfileView,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.profile import (
    RECORD_FIELDS,
    STRUCTURED_FIELDS,
    ApplicationProfileSnapshot,
    DestinationChoice,
    IntakeChoice,
    ManualProfile,
    ProfileDocument,
    ProfileFields,
    ProfileSelection,
)
from study_abroad.domain.workflow import ConfirmedFact, Document
from study_abroad.infrastructure.persistence.models import WorkspaceProfileRow
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace


PREFERENCE_FIELDS = frozenset(
    {"degree_goal", "subject_goal", "destinations", "intake_goal", "study_preferences", "budget"}
)
PREFERENCE_PAIRS = {
    "intended_subject": "subject_goal",
    "destination_choices": "destinations",
    "intake_choice": "intake_goal",
}
PROFILE_FACT_KEYS = {
    f"profile.{key}" for key in ProfileFields.model_fields if key not in PREFERENCE_PAIRS
}
CATALOGUE_PREFERENCES = {"destinations", "degree_goal", "subject_goal", "intake_goal", "budget"}


def preference_label(
    key: str, choice: ProfileSelection | list[DestinationChoice] | IntakeChoice
) -> str | list[str]:
    if isinstance(choice, ProfileSelection):
        return choice.label
    if isinstance(choice, list):
        return [destination.label for destination in choice]
    return choice.label()


def merge_fields(
    current: ProfileFields, incoming: ProfileFields, *, partial: bool = False
) -> ProfileFields:
    """Keep omitted choices and reconcile edits made through either representation."""
    supplied = incoming.model_fields_set
    existing = current.model_dump(mode="json")
    edited = incoming.model_dump(mode="json")
    if partial:
        values = {**existing, **{key: edited[key] for key in supplied}}
    else:
        values = {**{key: existing[key] for key in existing.keys() & STRUCTURED_FIELDS}, **edited}
        if "education" not in supplied:
            values["education"] = current.education

    for structured, legacy in PREFERENCE_PAIRS.items():
        old_choice = getattr(current, structured)
        new_choice = getattr(incoming, structured)
        legacy_changed = legacy in supplied and edited[legacy] != existing[legacy]
        if structured in supplied and new_choice != old_choice:
            if new_choice is not None:
                values[legacy] = preference_label(structured, new_choice)
            elif not legacy_changed:
                values.pop(legacy, None)
        elif legacy_changed or (partial and legacy in supplied and not edited[legacy]):
            # Old clients may echo the unchanged structured value. A legacy edit still wins.
            # An explicit assistant clear also removes empty choices such as 'undecided'.
            values.pop(structured, None)
        elif old_choice is not None or legacy not in supplied:
            values[legacy] = existing[legacy]
    return ProfileFields.model_validate(values)


def read_profile(tx: WorkflowTransaction) -> ManualProfile:
    row = tx.session.get(WorkspaceProfileRow, 1)
    return ManualProfile.model_validate(row.payload) if row else ManualProfile()


def store_profile(tx: WorkflowTransaction, profile: ManualProfile) -> None:
    row = tx.session.get(WorkspaceProfileRow, 1)
    payload = profile.model_dump(mode="json")
    if row is None:
        tx.session.add(WorkspaceProfileRow(profile_id=1, payload=payload))
    else:
        row.payload = payload


def require_version(profile: ManualProfile, expected: int) -> None:
    if profile.version != expected:
        raise ChatError("profile_conflict", "Profile changed; reload before confirming this edit.")


def fact_values(fields: ProfileFields) -> dict[str, str]:
    """Project confirmed labels to stable fact keys."""
    values = {}
    for key, value in fields.model_dump(mode="json", exclude=set(PREFERENCE_PAIRS)).items():
        if key == "budget" and value is not None:
            value = f"{value['amount']} {value['currency']} / {value['period']}"
        elif key in {"school", "prior_major"} and value is not None:
            value = value["label"]
        elif key in RECORD_FIELDS:
            value = (
                json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
                if value
                else ""
            )
        elif isinstance(value, list):
            value = "; ".join(value)
        if value is not None and value != "":
            values[f"profile.{key}"] = str(value)
    return values


class BrowserProfile:
    def __init__(self, workspace: BrowserWorkspace) -> None:
        self.workspace = workspace

    def _view(self, profile: ManualProfile, tx: WorkflowTransaction | None = None) -> ProfileView:
        data = profile.model_dump(mode="json")
        if profile.documents:
            assert tx is not None
        data["documents"] = [
            {
                **link.model_dump(mode="json"),
                **self.workspace.document_view(tx.get("document", link.document_id, Document)),
            }
            for link in profile.documents
            if tx is not None
        ]
        data["extraction"] = {
            "available": False,
            "reason": "Document extraction is unavailable. Enter and confirm details manually.",
        }
        return TypeAdapter(ProfileView).validate_python(data)

    def get(self) -> ProfileView:
        if not self.workspace.applications.path.exists():
            return self._view(ManualProfile())
        with self.workspace.workflow() as service, service.records.transaction(write=False) as tx:
            return self._view(read_profile(tx), tx)

    def save(self, fields: ProfileFields | JsonObject, expected_version: int) -> ProfileView:
        fields = ProfileFields.model_validate(fields)
        with (
            self.workspace.workflow(initialize=True) as service,
            service.records.transaction() as tx,
        ):
            profile = read_profile(tx)
            require_version(profile, expected_version)
            merged = merge_fields(profile.fields, fields)
            self._validate_record_sources(merged, profile, tx)
            profile.fields = merged
            profile.version += 1
            profile.confirmed_at = service.clock()
            store_profile(tx, profile)
            return self._view(profile, tx)

    @staticmethod
    def _validate_record_sources(
        fields: ProfileFields, profile: ManualProfile, tx: WorkflowTransaction
    ) -> None:
        links = {link.document_id: link.document_version for link in profile.documents}
        for key in RECORD_FIELDS:
            for record in getattr(fields, key):
                if record.source_document_id is None:
                    continue
                if links.get(record.source_document_id) != record.source_document_version:
                    raise ChatError(
                        "profile_source_conflict",
                        "Choose a currently linked original and its exact version.",
                    )
                document = tx.get("document", record.source_document_id, Document)
                if document.version != record.source_document_version:
                    raise ChatError(
                        "document_conflict",
                        "A record source changed; relink the original and review the record.",
                    )

    def _confirmed(self) -> ManualProfile:
        if not self.workspace.applications.path.exists():
            return ManualProfile()
        with self.workspace.workflow() as service, service.records.transaction(write=False) as tx:
            return read_profile(tx)

    @staticmethod
    def _preferences_view(profile: ManualProfile, selected: Set[str]) -> PreferencesView:
        values = profile.fields.model_dump(mode="json")
        return {
            "version": profile.version,
            "fields": {key: values[key] for key in sorted(selected)},
            "confirmed_at": profile.confirmed_at.isoformat() if profile.confirmed_at else None,
            "provenance": {"source": "applicant_confirmed_workspace_profile", "scope": "private"},
        }

    def preferences(self, fields: Sequence[str] | None = None) -> PreferencesView:
        """Read only requested confirmed preferences, without private facts or originals."""
        selected = PREFERENCE_FIELDS if fields is None else set(fields)
        if not selected <= PREFERENCE_FIELDS:
            raise ChatError("invalid_preference", "Only reusable study preferences are available.")
        return self._preferences_view(self._confirmed(), selected)

    def catalogue_preferences(self) -> tuple[PreferencesView, CataloguePreferences]:
        """Use picker identities for search and keep the confirmed labels for readback."""
        profile = self._confirmed()
        fields = profile.fields
        destinations = fields.destinations
        if fields.destination_choices is not None:
            destinations = [
                choice.code if search_key(choice.code) in COUNTRY_KEYS else choice.label
                for choice in fields.destination_choices
            ]
        subject = fields.intended_subject
        subject_value: str | None = fields.subject_goal
        if subject:
            subject_value = (
                subject.entity_id
                if search_key(subject.entity_id) in SUBJECT_KEYS
                else subject.label
            )
        return self._preferences_view(profile, CATALOGUE_PREFERENCES), {
            "countries": destinations,
            "qualification": fields.degree_goal,
            "subject": subject_value,
            "intake": fields.intake_choice.label() if fields.intake_choice else fields.intake_goal,
        }

    def patch_preferences(self, patch: JsonObject, expected_version: int) -> JsonObject:
        """Partial confirmed edit; application snapshots and applicant facts are untouched."""
        if not patch or not set(patch) <= PREFERENCE_FIELDS:
            raise ChatError("invalid_preference", "Choose specific reusable study preferences.")
        with (
            self.workspace.workflow(initialize=True) as service,
            service.records.transaction() as tx,
        ):
            profile = read_profile(tx)
            require_version(profile, expected_version)
            fields = ProfileFields.model_validate(patch)
            profile.fields = merge_fields(profile.fields, fields, partial=True)
            profile.version += 1
            profile.confirmed_at = service.clock()
            store_profile(tx, profile)
            return {
                "version": profile.version,
                "changed_fields": [field for field in sorted(patch)],
                "confirmed_at": profile.confirmed_at.isoformat(),
                "application_snapshots_changed": False,
            }

    def attach(
        self, document_id: UUID, document_version: int, expected_version: int
    ) -> ProfileView:
        with (
            self.workspace.workflow(initialize=True) as service,
            service.records.transaction() as tx,
        ):
            profile = read_profile(tx)
            require_version(profile, expected_version)
            document = tx.get("document", document_id, Document)
            if document.version != document_version:
                raise ChatError("document_conflict", "The original changed; reload before linking.")
            service.documents.verify(document)
            link = ProfileDocument(document_id=document_id, document_version=document_version)
            if link not in profile.documents:
                profile.documents = [
                    existing
                    for existing in profile.documents
                    if existing.document_id != document_id
                ] + [link]
                profile.version += 1
                # Linking an original does not confirm any of its contents.
                store_profile(tx, profile)
            return self._view(profile, tx)

    def preview(self, application_id: UUID) -> JsonObject:
        with self.workspace.workflow() as service, service.records.transaction(write=False) as tx:
            app = tx.application(application_id)
            profile = read_profile(tx)
            state = tx.preparation(application_id)
            proposed = fact_values(profile.fields)
            keys = sorted(set(proposed) | (state.facts.keys() & PROFILE_FACT_KEYS))
            return {
                "expected_profile_version": profile.version,
                "expected_application_version": app.version,
                "profile": json_object(self._view(profile, tx)),
                "previous_snapshot": (
                    state.profile_snapshot.model_dump(mode="json")
                    if state.profile_snapshot
                    else None
                ),
                "changes": [
                    {
                        "key": key,
                        "previous": state.facts[key].value if key in state.facts else None,
                        "proposed": proposed.get(key),
                        "status": (
                            "unchanged"
                            if key in state.facts and state.facts[key].value == proposed.get(key)
                            else "replace"
                            if key in state.facts
                            else "add"
                        ),
                    }
                    for key in keys
                ],
                "warnings": [
                    "Manual profile confirmation is not proof of eligibility.",
                    "Document links do not confirm requirement satisfaction.",
                    "Applying changes requires a new review of the application package.",
                ],
            }

    def apply(
        self, application_id: UUID, expected_profile_version: int, expected_application_version: int
    ) -> JsonObject:
        with self.workspace.workflow() as service, service.records.transaction() as tx:
            profile = read_profile(tx)
            require_version(profile, expected_profile_version)
            if not profile.confirmed_at:
                raise ChatError("profile_unconfirmed", "Save and confirm profile details first.")
            app, state = service._editable(tx, application_id, expected_application_version)
            for link in profile.documents:
                document = tx.get("document", link.document_id, Document)
                if document.version != link.document_version:
                    raise ChatError("document_conflict", "A linked original changed; reload it.")
                service.documents.verify(document)
            self._validate_record_sources(profile.fields, profile, tx)
            previous = state.model_dump(mode="json", exclude={"history"})
            values = fact_values(profile.fields)
            keys = set(values) | (state.facts.keys() & PROFILE_FACT_KEYS)
            changed = set()
            for key in keys:
                old = state.facts.get(key)
                value = values.get(key)
                if old and old.value == value and old.document_id is None:
                    continue
                changed.add(key)
                if value is None:
                    state.facts.pop(key, None)
                else:
                    state.facts[key] = ConfirmedFact(
                        key=key,
                        value=value,
                        version=old.version + 1 if old else 1,
                        confirmed_at=profile.confirmed_at,
                    )
                state.conflicts.pop(key, None)
            for rid, confirmation in list(state.confirmations.items()):
                if changed.intersection(confirmation.fact_keys):
                    del state.confirmations[rid]
            for link in profile.documents:
                if link.document_id not in state.document_ids:
                    state.document_ids.append(link.document_id)
            state.answers = []
            state.profile_snapshot = ApplicationProfileSnapshot(
                profile_version=profile.version,
                fields=profile.fields.model_copy(deep=True),
                documents=[link.model_copy() for link in profile.documents],
                applied_at=service.clock(),
            )
            state.history.append(
                {
                    "kind": "profile_snapshot_confirmed",
                    "actor": service.actor,
                    "at": service.clock().isoformat(),
                    "previous": previous,
                }
            )
            new_version = tx.save_preparation(state, app.version)
            return {
                "application_id": str(application_id),
                "application_version": new_version,
                "profile_snapshot": state.profile_snapshot.model_dump(mode="json"),
            }
