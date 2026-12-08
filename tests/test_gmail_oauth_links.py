"""One-use link status/cancellation for isolated browser lifecycle controls."""

from urllib.parse import parse_qs, urlsplit

from test_browser_workspace import client, runtime
from test_gmail_pilot import MemorySecrets, Provider, connected


def state(flow):
    return parse_qs(urlsplit(flow["authorization_url"]).query)["state"][0]


def test_completed_cancelled_replaced_and_expired_flows_are_not_live_links(tmp_path):
    _, _, pilot, _, _, now = connected(tmp_path)
    pilot.disconnect()
    first = pilot.begin("applicant@example.invalid")
    assert pilot.status()["oauth_flow"]["id"] == first["flow_id"]
    second = pilot.begin("applicant@example.invalid")
    assert not pilot.valid_callback(state(first))
    assert pilot.status()["oauth_flow"]["id"] == second["flow_id"]
    pilot.cancel_flow(first["flow_id"])
    assert pilot.status()["oauth_flow"]["id"] == second["flow_id"]
    pilot.cancel_flow(second["flow_id"])
    assert pilot.status()["oauth_flow"] is None
    assert not pilot.valid_callback(state(second))
    expired = pilot.begin("applicant@example.invalid")
    now[0] += 301
    assert pilot.status()["oauth_flow"] is None
    assert not pilot.valid_callback(state(expired))
    fresh = pilot.begin("applicant@example.invalid")
    pilot.complete(state(fresh), "synthetic-code")
    assert pilot.status()["oauth_flow"] is None
    assert not pilot.valid_callback(state(fresh))
    pilot.cancel_flow(fresh["flow_id"])
    assert pilot.status()["state"] == "connected"


def test_cancel_route_keeps_csrf_and_one_use_callback_boundary(tmp_path):
    with client(runtime(tmp_path)) as c:
        provider = Provider()
        c.app.state.gmail.provider, c.app.state.gmail.secrets = provider, MemorySecrets()
        flow = c.post("/api/gmail/connect", json={"account": provider.account}).json()["data"]
        assert (
            c.post(
                "/api/gmail/cancel",
                json={"flow_id": flow["flow_id"]},
                headers={"X-CSRF-Token": "wrong"},
            ).status_code
            == 403
        )
        assert c.get("/api/gmail").json()["data"]["oauth_flow"]["id"] == flow["flow_id"]
        assert c.post("/api/gmail/cancel", json={"flow_id": flow["flow_id"]}).status_code == 200
        assert c.get("/api/gmail").json()["data"]["oauth_flow"] is None
        callback = c.get(
            "/api/gmail/oauth/callback", params={"state": state(flow), "code": "synthetic-code"}
        )
        assert callback.status_code == 403
        assert provider.calls == []
