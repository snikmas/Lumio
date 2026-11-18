"""Confirmed profile and shared-original recovery against synthetic temp workspaces."""

from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from test_browser_workspace import FIXTURES, client, runtime
from test_catalogue_memory_tools import preference_change

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.workspace_archive import backup, restore
from study_abroad.domain.models import ApplicationDraft

EDUCATION = "Completed a synthetic degree. Then took a year of independent study."
SCHOOL = {"kind": "reference", "entity_id": "school:fixture", "label": "Synthetic University"}
PRIOR_MAJOR = {"kind": "custom", "label": "Synthetic history"}
SUBJECT = {"kind": "reference", "entity_id": "subject:fixture", "label": "Synthetic computing"}
DESTINATIONS = [{"code": "ZZ", "label": "Synthetic destination"}]
STRUCTURED = {
    "school": SCHOOL,
    "prior_major": PRIOR_MAJOR,
    "intended_subject": SUBJECT,
    "destination_choices": DESTINATIONS,
    "intake_choice": {"kind": "month", "year": 2027, "month": 9},
}
LEGACY_GOALS = {
    "subject_goal": SUBJECT["label"],
    "destinations": ["Synthetic destination"],
    "intake_goal": "September 2027",
}


def save(c, version=0, **fields):
    body = {
        "action_id": str(uuid4()),
        "expected_version": version,
        "confirmed": True,
        "fields": {"education": "Synthetic BSc", **fields},
    }
    result = c.put("/api/profile", json=body)
    assert result.status_code == 200, result.text
    return body, result.json()


def original(c):
    headers = {
        "X-Action-ID": str(uuid4()),
        "X-Document-Name": "synthetic.pdf",
        "X-Document-Kind": "transcript",
    }
    content = b"%PDF-1.4 synthetic original only"
    first = c.post("/api/documents", content=content, headers=headers)
    assert first.status_code == 200, first.text
    assert c.post("/api/documents", content=content, headers=headers).json() == first.json()
    return first.json()["data"]


def application(rt):
    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    return str(rt.applications.save(draft))


def test_manual_profile_persists_replay_conflicts_and_shared_original(tmp_path):
    with client(runtime(tmp_path)) as c:
        assert c.get("/api/profile").json()["data"]["version"] == 0
        assert not c.get("/api/profile").json()["data"]["extraction"]["available"]
        body, saved = save(c, budget={"amount": "30000", "currency": "GBP", "period": "year"})
        assert c.put("/api/profile", json=body).json() == saved
        body["action_id"] = str(uuid4())
        stale = c.put("/api/profile", json=body)
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "profile_conflict"
        doc = original(c)
        link = {
            "action_id": str(uuid4()),
            "expected_version": 1,
            "document_id": doc["document_id"],
            "document_version": doc["version"],
        }
        linked = c.post("/api/profile/documents", json=link)
        assert linked.status_code == 200, linked.text
        assert c.post("/api/profile/documents", json=link).json() == linked.json()
        link.update(action_id=str(uuid4()), expected_version=2)
        assert c.post("/api/profile/documents", json=link).json() == linked.json()
        library = c.get("/api/documents").json()["data"]
        assert len(library) == 1
        assert library[0]["profile_associated"]
        assert library[0]["application_ids"] == []
        assert linked.json()["data"]["fields"] == saved["data"]["fields"]
        before = c.get("/api/profile").json()
    with client(runtime(tmp_path)) as c:
        assert c.get("/api/profile").json() == before
        assert c.get(f"/api/documents/{doc['document_id']}/download").content.startswith(b"%PDF")
        assert c.get("/api/documents").json()["data"] == library


def test_explicit_snapshot_isolated_from_profile_edits_and_invalidates_dependencies(tmp_path):
    rt = runtime(tmp_path)
    identifier = application(rt)
    with client(rt) as c:
        save(c)
        document = original(c)
        link = c.post(
            "/api/profile/documents",
            json={
                "action_id": str(uuid4()),
                "expected_version": 1,
                "document_id": document["document_id"],
                "document_version": 1,
            },
        )
        assert link.status_code == 200
        preview = c.get(f"/api/applications/{identifier}/profile-snapshot").json()["data"]
        detail_before = c.get(f"/api/applications/{identifier}").json()["data"]
        assert detail_before["profile_snapshot"] is None
        apply = {
            "action_id": str(uuid4()),
            "confirmed": True,
            "expected_profile_version": preview["expected_profile_version"],
            "expected_application_version": preview["expected_application_version"],
        }
        path = f"/api/applications/{identifier}/profile-snapshot"
        first = c.post(path, json=apply)
        assert first.status_code == 200, first.text
        assert c.post(path, json=apply).json() == first.json()
        detail = c.get(f"/api/applications/{identifier}").json()["data"]
        assert detail["profile_snapshot"]["fields"]["education"] == "Synthetic BSc"
        assert detail["documents"][0]["document_id"] == document["document_id"]
        assert c.get("/api/documents").json()["data"][0]["application_ids"] == [identifier]
        # Create a real dependent confirmation and administrative answers.
        with BrowserWorkspace(rt).workflow() as service:
            app = service.get_application(identifier)
            requirement = app.draft.requirements[0]
            service.confirm_applicant_facts(
                identifier,
                {
                    "facts": [
                        {
                            "key": "current_qualification",
                            "value": "Synthetic BSc",
                            "applicant_confirmed": True,
                        }
                    ],
                    "requirements": [
                        {
                            "requirement_id": str(requirement.requirement_id),
                            "fact_keys": ["profile.education"],
                            "applicant_confirmed_suitable": True,
                        }
                    ],
                },
            )
            service.prepare_administrative_answers(identifier)
            reviewed = service.prepare_submission_review(identifier)
        save(c, version=2, education="Corrected synthetic degree")
        # Profile edits leave the old application and review package untouched.
        with BrowserWorkspace(rt).workflow() as service:
            with service.records.transaction(write=False) as tx:
                state = tx.preparation(UUID(identifier))
                assert state.facts["profile.education"].value == "Synthetic BSc"
            assert state.confirmations and state.answers
            assert reviewed.application_version == service.get_application(identifier).version
        stale = c.post(path, json={**apply, "action_id": str(uuid4())})
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "profile_conflict"
        preview = c.get(path).json()["data"]
        body = {
            "action_id": str(uuid4()),
            "confirmed": True,
            "expected_profile_version": preview["expected_profile_version"],
            "expected_application_version": preview["expected_application_version"],
        }
        result = c.post(path, json=body)
        assert result.status_code == 200, result.text
        with BrowserWorkspace(rt).workflow() as service:
            with service.records.transaction(write=False) as tx:
                state = tx.preparation(UUID(identifier))
                assert state.facts["profile.education"].value == "Corrected synthetic degree"
                assert not state.confirmations and not state.answers
            assert service.get_application(identifier).version > reviewed.application_version
        stale = c.post(path, json={**body, "action_id": str(uuid4())})
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "application_conflict"


def test_concurrent_profile_changes_only_one_wins(tmp_path):
    with client(runtime(tmp_path)) as c:

        def update(value):
            return c.put(
                "/api/profile",
                json={
                    "action_id": str(uuid4()),
                    "expected_version": 0,
                    "confirmed": True,
                    "fields": {"education": value},
                },
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(update, ["Synthetic A", "Synthetic B"]))
        assert sorted(r.status_code for r in results) == [200, 409]
        assert c.get("/api/profile").json()["data"]["version"] == 1


def test_profile_input_validation_and_document_version(tmp_path):
    with client(runtime(tmp_path)) as c:
        for fields in (
            {"budget": {"amount": "0", "currency": "GBP", "period": "year"}},
            {"budget": {"amount": "100", "currency": "GBP"}},
            {"secret": "synthetic"},
        ):
            assert (
                c.put(
                    "/api/profile",
                    json={
                        "action_id": str(uuid4()),
                        "expected_version": 0,
                        "confirmed": True,
                        "fields": fields,
                    },
                ).status_code
                == 422
            )
        for confirmed in (False, 1, "true"):
            assert (
                c.put(
                    "/api/profile",
                    json={
                        "action_id": str(uuid4()),
                        "expected_version": 0,
                        "confirmed": confirmed,
                        "fields": {},
                    },
                ).status_code
                == 422
            )
        document = original(c)
        result = c.post(
            "/api/profile/documents",
            json={
                "action_id": str(uuid4()),
                "expected_version": 0,
                "document_id": document["document_id"],
                "document_version": 2,
            },
        )
        assert result.json()["error"]["code"] == "document_conflict"
        assert not c.get("/api/documents").json()["data"][0]["profile_associated"]


def test_old_client_full_save_preserves_choices_until_legacy_values_change(tmp_path):
    with client(runtime(tmp_path)) as c:
        _, first = save(c, education=EDUCATION, **STRUCTURED)
        fields = first["data"]["fields"]
        assert {key: fields[key] for key in STRUCTURED} == STRUCTURED
        assert {key: fields[key] for key in LEGACY_GOALS} == LEGACY_GOALS
        body, second = save(c, version=1, education=EDUCATION, **LEGACY_GOALS)
        assert second["data"]["fields"] == fields
        body.update(action_id=str(uuid4()))
        body["fields"]["subject_goal"] = "Stale synthetic subject"
        conflict = c.put("/api/profile", json=body)
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "profile_conflict"
        assert c.get("/api/profile").json()["data"] == second["data"]

        _, third = save(
            c,
            version=2,
            education=EDUCATION,
            subject_goal="Legacy subject edit",
            destinations=["Legacy destination edit"],
            intake_goal="Flexible after graduation",
        )
        fields = third["data"]["fields"]
        assert fields["education"] == EDUCATION
        assert fields["school"] == SCHOOL
        assert fields["prior_major"] == PRIOR_MAJOR
        assert not {"intended_subject", "destination_choices", "intake_choice"} & fields.keys()
        assert fields["subject_goal"] == "Legacy subject edit"
        assert fields["destinations"] == ["Legacy destination edit"]
        assert fields["intake_goal"] == "Flexible after graduation"


def test_full_save_handles_echoed_values_and_explicit_clears(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        _, first = save(c, education=EDUCATION, **STRUCTURED)
        echoed = {**first["data"]["fields"], "subject_goal": "Legacy subject edit"}
        _, second = save(c, version=1, **echoed)
        fields = second["data"]["fields"]
        assert "intended_subject" not in fields
        assert fields["subject_goal"] == "Legacy subject edit"
        assert fields["intake_choice"] == STRUCTURED["intake_choice"]

        # Omitted legacy text and deliberately cleared choices have different meanings.
        profile = BrowserWorkspace(rt).profile
        fields = profile.save(
            {"school": None, "destination_choices": [], "intake_choice": None}, 2
        )["fields"]
        assert fields["education"] == EDUCATION
        assert fields["school"] is None
        assert fields["prior_major"] == PRIOR_MAJOR
        assert fields["subject_goal"] == "Legacy subject edit"
        assert fields["destination_choices"] == fields["destinations"] == []
        assert fields["intake_choice"] is None
        assert fields["intake_goal"] == ""


@pytest.mark.parametrize(
    ("intake", "label"),
    [
        ({"kind": "undecided"}, ""),
        ({"kind": "year", "year": 2027}, "2027"),
        ({"kind": "term", "year": 2027, "term": "autumn"}, "Autumn 2027"),
        ({"kind": "month", "year": 2027, "month": 1}, "January 2027"),
        ({"kind": "academic_year", "year": 2027, "end_year": 2028}, "2027/2028"),
    ],
)
def test_structured_intakes_keep_legacy_display(tmp_path, intake, label):
    with client(runtime(tmp_path)) as c:
        _, result = save(c, intake_choice=intake, intake_goal="Stale legacy text")
        assert result["data"]["fields"]["intake_choice"] == intake
        assert result["data"]["fields"]["intake_goal"] == label


@pytest.mark.parametrize(
    "fields",
    [
        {"school": {"kind": "reference", "label": "Synthetic University"}},
        {"prior_major": {"kind": "custom", "entity_id": "synthetic", "label": "History"}},
        {"intended_subject": {"kind": "custom", "label": "  "}},
        {"destination_choices": [{"code": " ", "label": "Synthetic destination"}]},
        {"destination_choices": [*DESTINATIONS, {"code": "zz", "label": "Duplicate"}]},
        {"intake_choice": {"kind": "undecided", "year": 2027}},
        {"intake_choice": {"kind": "year", "year": 27}},
        {"intake_choice": {"kind": "year", "year": "2027"}},
        {"intake_choice": {"kind": "term", "year": 2027}},
        {"intake_choice": {"kind": "month", "year": 2027, "month": 13}},
        {"intake_choice": {"kind": "month", "year": 2027, "month": True}},
        {"intake_choice": {"kind": "academic_year", "year": 2027, "end_year": 2029}},
    ],
)
def test_incoherent_structured_choices_rejected(tmp_path, fields):
    with client(runtime(tmp_path)) as c:
        result = c.put(
            "/api/profile",
            json={
                "action_id": str(uuid4()),
                "expected_version": 0,
                "confirmed": True,
                "fields": fields,
            },
        )
        assert result.status_code == 422
        assert c.get("/api/profile").json()["data"]["version"] == 0


def test_assistant_patch_and_forget_reconcile_choices_without_rewriting_snapshot(tmp_path):
    rt = runtime(tmp_path)
    identifier = UUID(application(rt))
    workspace = BrowserWorkspace(rt)
    profile = workspace.profile
    profile.save({**STRUCTURED, "intake_choice": {"kind": "undecided"}}, 0)
    preview = profile.preview(identifier)
    proposed = {change["key"]: change["proposed"] for change in preview["changes"]}
    assert proposed == {
        "profile.school": SCHOOL["label"],
        "profile.prior_major": PRIOR_MAJOR["label"],
        "profile.subject_goal": SUBJECT["label"],
        "profile.destinations": DESTINATIONS[0]["label"],
    }
    profile.apply(identifier, 1, preview["expected_application_version"])
    before = workspace.application_detail(str(identifier))
    chat = rt.create()["session_id"]

    # Reconfirming the same label retains the reference.
    assert preference_change(rt, chat, {"subject_goal": SUBJECT["label"]}, 1)["ok"]
    assert profile.get()["fields"]["intended_subject"] == SUBJECT
    assert preference_change(rt, chat, {"subject_goal": "Synthetic correction"}, 2)["ok"]
    assert "intended_subject" not in profile.get()["fields"]
    assert preference_change(rt, chat, ["destinations", "intake_goal"], 3, "forget_preferences")[
        "ok"
    ]
    current = profile.get()["fields"]
    assert current["subject_goal"] == "Synthetic correction"
    assert current["destinations"] == []
    assert current["intake_goal"] == ""
    assert "destination_choices" not in current and "intake_choice" not in current
    assert current["school"] == SCHOOL and current["prior_major"] == PRIOR_MAJOR
    assert workspace.application_detail(str(identifier)) == before


def test_old_and_new_profile_snapshots_survive_restore(tmp_path):
    source = tmp_path / "source"
    rt = runtime(source)
    identifier = UUID(application(rt))
    workspace = BrowserWorkspace(rt)
    profile = workspace.profile
    old_fields = profile.save(
        {
            "education": EDUCATION,
            "subject_goal": "Free-form synthetic interest",
            "intake_goal": "After finishing my current degree",
        },
        0,
    )["fields"]
    assert not STRUCTURED.keys() & old_fields.keys()
    version = profile.preview(identifier)["expected_application_version"]
    old_snapshot = profile.apply(identifier, 1, version)["profile_snapshot"]

    old_zip = tmp_path / "legacy.zip"
    backup(source, old_zip, stopped=True)
    old_restored = tmp_path / "legacy-restored"
    restore(old_zip, old_restored)
    restored = BrowserWorkspace(runtime(old_restored))
    profile = restored.profile
    assert profile.get()["fields"] == old_fields
    assert profile.preview(identifier)["previous_snapshot"] == old_snapshot

    current = profile.save(STRUCTURED, 1)
    assert current["fields"]["education"] == EDUCATION
    preview = profile.preview(identifier)
    assert preview["previous_snapshot"] == old_snapshot
    new_snapshot = profile.apply(identifier, 2, preview["expected_application_version"])[
        "profile_snapshot"
    ]
    assert new_snapshot["fields"] == current["fields"]

    new_zip = tmp_path / "structured.zip"
    backup(old_restored, new_zip, stopped=True)
    new_restored = tmp_path / "structured-restored"
    restore(new_zip, new_restored)
    reopened = BrowserWorkspace(runtime(new_restored))
    assert reopened.profile.get() == current
    assert reopened.profile.preview(identifier)["previous_snapshot"] == new_snapshot
    with reopened.workflow() as service, service.records.transaction(write=False) as tx:
        history = tx.preparation(identifier).history
        assert history[-1]["previous"]["profile_snapshot"] == old_snapshot
