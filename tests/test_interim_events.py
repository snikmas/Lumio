"""Interim decisions stay local and preserve each independent reminder."""

from uuid import uuid4

from test_browser_workspace import client, runtime

from study_abroad.application.browser import BrowserWorkspace


def test_record_interim_events_and_resolve_follow_up(tmp_path, draft):
    rt = runtime(tmp_path)
    with BrowserWorkspace(rt).workflow(initialize=True) as service:
        identifier = service.save_application(draft)
    path = f"/api/applications/{identifier}"
    with client(rt) as c:
        row = c.get(path).json()["data"]["journey"]

        def save(operation, value=None, status=200, **extra):
            nonlocal row
            body = {
                "action_id": str(uuid4()),
                "expected_version": row["version"],
                "operation": operation,
                "value": value,
                **extra,
            }
            response = c.put(path + "/lifecycle", json=body)
            assert response.status_code == status, response.text
            if status == 200:
                row = response.json()["data"]
                assert c.put(path + "/lifecycle", json=body).json()["data"] == row
            return body

        save("interview", status=409)
        save("applicant_reported", True)
        save("follow_up", "2027-05-02")
        save("interview", status=422, event_follow_up="2026-02-30")
        save("result", "Accepted", status=422, event_follow_up="2027-03-31")
        save("conditional_offer", True, status=422)
        invite = save("interview", "English interview", event_follow_up="2020-03-19")
        assert row["tasks"][0]["kind"] == "follow_up"
        assert row["general_follow_up_at"] == "2027-05-02"
        assert row["follow_up_at"] == "2020-03-19"
        save("waitlist")
        save("conditional_offer", "Send transcript", event_follow_up="2027-01-07")
        assert row["stage"] == "waiting" and not row["closed"] and not row["result"]
        assert [item["kind"] for item in row["interim_events"]] == [
            "interview",
            "waitlist",
            "conditional_offer",
        ]
        assert row["interim_events"][0]["note"] == "English interview"
        save("complete_event_follow_up", str(uuid4()), status=409)
        save("complete_event_follow_up", invite["action_id"])
        assert row["follow_up_at"] == "2027-01-07"
        assert row["interim_events"][0]["followed_up_at"]
        save("complete_event_follow_up", invite["action_id"], status=409)
        save("result", "Final decision")
        assert row["closed"] and not row["tasks"]
        save("interview", status=409)
        save("result", None)
        assert row["stage"] == "waiting"
        assert c.put(path + "/lifecycle", json={**invite, "value": "changed"}).status_code == 409
        assert (
            c.put(path + "/lifecycle", json={**invite, "action_id": str(uuid4())}).status_code
            == 409
        )
    with client(runtime(tmp_path)) as restarted:
        assert restarted.get(path).json()["data"]["journey"] == row
