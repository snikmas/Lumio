"""Exercise the real fan-out and durable consent claim with isolated synthetic readers."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from types import SimpleNamespace

import pytest

from study_abroad.agent.chat import ChatError
from study_abroad.application.assessments import Assessments, fingerprint
from study_abroad.application.profile_review import AGENTS


def panel(tmp_path, factory):
    profile = {"version": 3, "fields": {"education": [{"field": "Engineering"}]}}
    return Assessments(
        SimpleNamespace(workspace=tmp_path, profile=SimpleNamespace(get=lambda: profile)),
        SimpleNamespace(get=lambda: {"route": "sample:high"}),
        provider_factory=factory,
    )


class Client:
    def __init__(self, on_call):
        self.on_call = on_call
        self.last_usage = None

    def complete(self, *, system_prompt, payload, schema):
        [role] = schema["properties"]["perspective"]["enum"]
        self.last_usage = {
            "input_tokens": 8,
            "input_tokens_details": {"cached_tokens": 5},
            "note": "ignore diagnostics",
        }
        self.on_call(role, payload, system_prompt)
        return {
            "perspective": role,
            "takeaway": "Engineering",
            "impression": "Review the cited evidence before drawing conclusions.",
            "next_action": next(agent.example for agent in AGENTS if agent.perspective == role),
            "evidence": [{"text": "Engineering", "source_refs": ["profile.education"]}],
        }


def test_four_concurrent_clients_receive_independent_snapshots(tmp_path):
    clients = []
    reports = {}
    together = Barrier(4, timeout=6)

    def on_call(role, payload, prompt):
        assert "readers" not in payload
        row = payload["profile"]["fields"]["education"][0]
        assert row["field"] == "Engineering"
        row["field"] = role
        together.wait()
        assert row["field"] == role
        reports[role] = prompt

    def factory(route):
        assert route == "sample:high"
        clients.append(client := Client(on_call))
        return client

    service = panel(tmp_path, factory)
    preview = service.preview("profile_review")
    assert preview["review_mode"] == "independent_v1" and not clients
    args = (preview["assessment_id"], preview["fingerprint"], True)
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(service.run, *args) for _ in range(2)]
        assert all(job.result()["status"] in {"running", "succeeded"} for job in jobs)
    result = service.run(*args)
    assert len(set(clients)) == 4
    assert len(set(reports.values())) == 4
    assert result["status"] == "succeeded"
    assert result["inputs"] == preview["inputs"]
    assert [run["status"] for run in result["reader_runs"]] == ["succeeded"] * 4
    assert result["usage"] == {
        "input_tokens": 32,
        "input_tokens_details": {"cached_tokens": 20},
    }
    for agent in AGENTS:
        assert agent.assignment in reports[agent.perspective]
        assert all(
            other.assignment not in reports[agent.perspective] for other in AGENTS if other != agent
        )
    assert [row["takeaway"] for row in result["result"]["readers"]] == ["Engineering"] * 4
    assert result["result"]["actions"] == [f"{agent.name} · {agent.example}" for agent in AGENTS]
    assert len(set(result["result"]["actions"])) == 4


def test_failed_reader_is_identified_and_not_redispatched(tmp_path):
    roles = []

    def fail_one(role, payload, prompt):
        roles.append(role)
        if role == "sceptical":
            raise RuntimeError("private diagnostic")

    service = panel(tmp_path, lambda _: Client(fail_one))
    preview = service.preview("profile_review")
    args = (preview["assessment_id"], preview["fingerprint"], True)
    result = service.run(*args)
    assert result["status"] == "failed" and result["result"] is None
    assert "private diagnostic" not in str(result)
    assert [r["perspective"] for r in result["reader_runs"] if r["status"] == "failed"] == [
        "sceptical"
    ]
    assert service.run(*args) == result
    assert sorted(roles) == sorted(agent.perspective for agent in AGENTS)


def test_legacy_single_call_consent_cannot_authorize_four_requests(tmp_path):
    service = panel(tmp_path, lambda _: pytest.fail("Legacy preview dispatched"))
    preview = service.preview("profile_review")
    old = fingerprint(preview["route"], preview["inputs"], independent=False)
    assert old != preview["fingerprint"]
    with service.database() as db:
        record = service.row(db, preview["assessment_id"])
        record.pop("review_mode")
        record["fingerprint"] = old
        service.save(db, record)
    assert service.detail(preview["assessment_id"])["stale"]
    with pytest.raises(ChatError, match="new preview"):
        service.run(preview["assessment_id"], old, True)
