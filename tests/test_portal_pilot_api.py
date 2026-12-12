"""Actual protected browser routes, temporary synthetic workspace, no provider/network access."""

from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from study_abroad.api.browser import create_browser_app
from study_abroad.application.chat_runtime import create_chat_runtime

FIXTURES = Path(__file__).parent / "fixtures/programmes"
ORIGIN = "http://127.0.0.1:3000"


def test_protected_creation_review_restart_and_strict_no_external_action_contract(tmp_path):
    def application():
        runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
        return create_browser_app(runtime, origins={ORIGIN})

    request = {
        "action_id": str(uuid4()),
        "application_kind": "admission",
        "instruction_language": "English",
        "confirmed_exact_route": True,
    }
    with TestClient(application(), base_url="http://127.0.0.1:8769") as client:
        assert client.post("/api/portal-pilot/applications", json=request).status_code == 401
        csrf = client.get("/api/bootstrap").json()["data"]["csrf"]
        assert client.post("/api/portal-pilot/applications", json=request).status_code == 403
        client.headers.update({"Origin": ORIGIN, "X-CSRF-Token": csrf})
        made = client.post("/api/portal-pilot/applications", json=request)
        assert made.status_code == 200, made.text
        app = made.json()["data"]["application_id"]
        assert client.post("/api/portal-pilot/applications", json=request).json() == made.json()
        assert len(client.get("/api/applications").json()["data"]) == 1
        path = f"/api/applications/{app}/portal-preparation"
        view = client.get(path).json()["data"]
        body = {
            "action": "save",
            "action_id": str(uuid4()),
            "expected_revision": view["record"]["revision"],
            "expected_application_version": view["application_version"],
            "facts": {
                "legal_name": "Synthetic UI Applicant",
                "registration_email": "test@example.invalid",
                "passport_number": "SYNTH-ONLY",
            },
            "confirmed_facts": True,
            "confirmed_sources": True,
            "studying_in_china": False,
            "registration_mode": "first_time",
            "documents": {},
            "award_phase": "unknown",
        }
        assert client.post(path, json=body).status_code == 200
        for secret in (
            "password",
            "verification_code",
            "receipt",
            "destination",
            "institution_confirmed",
        ):
            denied = client.post(
                path, json={**body, "action_id": str(uuid4()), secret: "synthetic-untrusted"}
            )
            assert denied.status_code == 422
            assert "synthetic-untrusted" not in denied.text
        for action in ("freeze", "approve", "handoff"):
            view = client.get(path).json()["data"]
            command = {
                "action": action,
                "action_id": str(uuid4()),
                "expected_revision": view["record"]["revision"],
                "expected_application_version": view["application_version"],
            }
            if action != "freeze":
                command.update(
                    package_id=view["package"]["package_id"],
                    package_digest=view["package"]["digest"],
                )
            if action == "handoff":
                command["approval_id"] = view["approval"]["approval_id"]
            response = client.post(path, json=command)
            assert response.status_code == 200, response.text
            assert client.post(path, json=command).json() == response.json()
        assert (
            client.post(
                path, json={**command, "action_id": str(uuid4()), "action": "submit"}
            ).status_code
            == 422
        )
        assert (
            client.post(
                path, json=command, headers={"Origin": "https://attacker.invalid"}
            ).status_code
            == 403
        )
        assert (
            client.post(
                path, content=b"x" * 128001, headers={"Content-Type": "application/json"}
            ).status_code
            == 413
        )
        before = client.get(path).json()["data"]
        # The ordinary application/detail caller can read this actual named application.
        detail = client.get(f"/api/applications/{app}").json()["data"]
        assert detail["application"]["draft"]["application_kind"] == "admission"
        assert detail["application"]["draft"]["target"]["intake"] == "2027"
        assert detail["documents"] == []
    with TestClient(application(), base_url="http://127.0.0.1:8769") as reopened:
        reopened.get("/api/bootstrap")
        after = reopened.get(path).json()["data"]
        assert after["handoffs"] == before["handoffs"]
        assert after["approval"]["consumed_at"]
        assert after["handoffs"][-1]["institution_confirmed"] is False


def test_programme_evidence_retains_per_source_dates_and_distinct_funding_window() -> None:
    from study_abroad.application import hit_portal_route as hit

    sources = {s["url"]: s for s in hit.sources()}
    assert "worksheet row 15" in sources[hit.MAJORS]["excerpt"]
    assert "31 May 2027" in sources[hit.MASTER_GUIDE]["excerpt"]
    assert "20 April 2027" in sources[hit.MASTER_GUIDE]["excerpt"]
    assert sources[hit.REGISTRATION]["checked_at"] != sources[hit.MAJORS]["checked_at"]
    for item in hit.named_draft("admission").evidence:
        assert item.checked_at.isoformat() == sources[str(item.url)]["checked_at"]
