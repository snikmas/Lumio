"""Synthetic assessment consent, source boundaries and durable dispatch checks."""

import copy
import json
import select
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.application.assessments import Assessments
from study_abroad.domain.assessments import PERSPECTIVES


class Source:
    def __init__(self):
        self.identifier = str(uuid4())
        self.evidence_id = str(uuid4())
        self.version = "1"

    def get(self, identifier):
        assert str(identifier) == self.identifier
        item = {
            "name": "Synthetic course",
            "kind": "programme",
            "unknowns": [],
            "evidence": [
                {
                    "evidence_id": self.evidence_id,
                    "url": "https://example.org/course",
                    "source_version": self.version,
                    "excerpt": "Synthetic requirement",
                    "applicable_scope": "Synthetic course",
                }
            ],
            "bookmark_note": "PRIVATE BOOKMARK",
        }
        return SimpleNamespace(model_dump=lambda **kwargs: copy.deepcopy(item))


class Provider:
    def __init__(self):
        self.calls = []
        self.last_usage = None
        self.error = None
        self.modify = lambda result: result
        self.entered = None
        self.release = None

    def complete(self, **kwargs):
        self.calls.append(copy.deepcopy(kwargs))
        if self.entered:
            self.entered.set()
            assert self.release.wait(5)
        self.last_usage = {"input_tokens": 19, "cached_input_tokens": 3, "secret": "DO NOT SAVE"}
        if self.error:
            raise self.error
        payload = kwargs["payload"]
        result = {"summary": "Synthetic provider opinion."}
        if payload["kind"] == "profile_review":
            [name] = kwargs["schema"]["properties"]["perspective"]["enum"]
            result = {
                "perspective": name,
                "takeaway": "Review the cited evidence before drawing conclusions.",
                "impression": "No additional verified observation is available.",
                "next_action": kwargs["schema"]["properties"]["next_action"]["enum"][0],
            }
        elif payload["kind"] == "matches":
            result["matches"] = [
                {
                    "opportunity_id": item["id"],
                    "status": "unknown",
                    "rationale": "Inspect official requirements.",
                    "requirements": [{"text": "Unknown", "status": "unknown"}],
                }
                for item in payload["opportunities"]
            ]
        elif payload["kind"] == "writing_outline":
            result["outline"] = [{"heading": "Evidence", "points": ["Explain confirmed work."]}]
        else:
            result["rubric"] = [{"criterion": "Clarity", "assessment": "Check your contribution."}]
        return self.modify(result)


@pytest.fixture
def setup(tmp_path):
    profile = {
        "version": 1,
        "fields": {
            "name": "Synthetic",
            "experience": [{"role": "Student"}],
            "referees": [{"name": "Referee", "email": "private@example.org"}],
            "notes": "Contact private@example.org",
            "original_bytes": "PRIVATE",
        },
        "documents": [{"path": "NEVER READ", "bytes": "PRIVATE DOCUMENT"}],
    }
    workspace = SimpleNamespace(
        workspace=tmp_path, profile=SimpleNamespace(get=lambda: copy.deepcopy(profile))
    )
    source, provider = Source(), Provider()
    routes = []
    settings = SimpleNamespace(get=lambda: {"route": "selected:test:high"})

    def factory(route):
        routes.append(route)
        return provider

    service = Assessments(workspace, settings, discovery=source, provider_factory=factory)
    return service, profile, source, provider, routes


def run(service, preview, **kwargs):
    return service.run(
        preview["assessment_id"], preview["fingerprint"], kwargs.get("consent", True)
    )


def test_exact_minimized_preview_selected_route_and_usage(setup):
    service, _, source, provider, routes = setup
    preview = service.preview("matches", [source.identifier])
    assert not provider.calls
    assert "private@example.org" not in json.dumps(preview)
    assert "PRIVATE" not in json.dumps(preview)
    assert preview["inputs"]["data"]["profile"]["fields"]["experience"] == [{"role": "Student"}]
    result = run(service, preview)
    assert result["status"] == "succeeded"
    assert provider.calls[0]["payload"] == preview["inputs"]["data"]
    assert routes == ["selected:test:high"]
    assert result["usage"] == {"input_tokens": 19, "cached_input_tokens": 3}
    assert service.path.stat().st_mode & 0o777 == 0o600


def test_refusal_fingerprint_and_changed_profile_never_call(setup):
    service, profile, _, provider, _ = setup
    preview = service.preview("profile_review")
    with pytest.raises(ChatError, match="Consent"):
        run(service, preview, consent=False)
    with pytest.raises(ChatError, match="Consent"):
        service.run(preview["assessment_id"], "0" * 64, True)
    profile["version"] += 1
    with pytest.raises(ChatError, match="Saved inputs changed"):
        run(service, preview)
    assert not provider.calls
    assert service.detail(preview["assessment_id"])["stale"]


def test_duplicate_concurrent_preview_dispatches_once(setup):
    service, _, _, provider, _ = setup
    preview = service.preview("profile_review")
    provider.entered, provider.release = threading.Event(), threading.Event()
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(run, service, preview)
        assert provider.entered.wait(5)
        second = pool.submit(run, service, preview).result(timeout=5)
        assert second["status"] == "running"
        provider.release.set()
        assert first.result(timeout=5)["status"] == "succeeded"
    assert run(service, preview)["status"] == "succeeded"
    assert len(provider.calls) == 4
    assert {job["schema"]["properties"]["perspective"]["enum"][0] for job in provider.calls} == set(
        PERSPECTIVES
    )


@pytest.mark.parametrize(
    "mutation",
    [
        lambda result: {
            **result,
            "evidence": [{"text": "Invented", "source_refs": ["profile.fabricated"]}],
        },
        lambda result: {k: v for k, v in result.items() if k != "perspective"},
        lambda result: {**result, "perspective": "balanced"},
    ],
)
def test_invalid_provider_reference_and_missing_reader_are_safe(setup, mutation):
    service, _, _, provider, _ = setup
    provider.modify = mutation
    result = run(service, service.preview("profile_review"))
    assert result["status"] == "failed" and result["result"] is None
    assert result["error"]["code"] == "assessment_invalid_output"
    assert "fabricated" not in json.dumps(result["error"])


def test_wrong_match_identity_rejected(setup):
    service, _, source, provider, _ = setup
    provider.modify = lambda result: {
        **result,
        "matches": [{**result["matches"][0], "opportunity_id": str(uuid4())}],
    }
    result = run(service, service.preview("matches", [source.identifier]))
    assert result["error"]["code"] == "assessment_invalid_output"


def test_provider_failure_is_safe_and_not_retried(setup):
    service, _, _, provider, _ = setup
    provider.error = RuntimeError("secret token /private/file")
    preview = service.preview("profile_review")
    result = run(service, preview)
    assert result["status"] == "failed" and result["result"] is None
    assert "secret" not in json.dumps(result) and "/private" not in json.dumps(result)
    assert run(service, preview)["status"] == "failed" and len(provider.calls) == 4


def test_restart_retains_history_and_source_staleness(setup):
    service, _, source, provider, _ = setup
    preview = service.preview("matches", [source.identifier])
    run(service, preview)
    restarted = Assessments(
        service.workspace,
        service.settings,
        discovery=source,
        provider_factory=lambda route: provider,
    )
    assert restarted.listing(kind="matches")["entries"][0]["status"] == "succeeded"
    source.version = "2"
    assert restarted.detail(preview["assessment_id"])["stale"]
    assert run(restarted, preview)["stale"] and len(provider.calls) == 1


def test_interrupted_record_never_restarts(setup):
    service, _, _, provider, _ = setup
    preview = service.preview("profile_review")
    with service.database() as db:
        record = service.row(db, preview["assessment_id"])
        record.update(
            status="running", started_at=(datetime.now(UTC) - timedelta(hours=1)).isoformat()
        )
        service.save(db, record)
    result = run(service, preview)
    assert result["status"] == "interrupted"
    assert result["error"]["code"] == "assessment_interrupted" and not provider.calls


def test_saved_writing_brief_versions_and_text_staleness(setup):
    service, _, _, provider, _ = setup
    brief = {
        "target_label": "Synthetic custom",
        "kind": "custom",
        "prompt": "Explain your work.",
        "word_limit": 100,
    }
    draft = service.writing.create("Draft", "I built a synthetic project.", brief=brief)
    preview = service.preview("writing_outline", draft_id=draft["draft_id"])
    assert preview["inputs"]["brief_version"] == 1
    assert run(service, preview)["result"]["outline"]
    service.writing.update_brief(
        UUID(draft["draft_id"]), {**brief, "prompt": "Explain your goals."}, 1
    )
    assert service.detail(preview["assessment_id"])["stale"]
    assert len(provider.calls) == 1


def test_writing_requires_brief_and_suggestions_quote_current_text(setup):
    service, _, _, provider, _ = setup
    draft = service.writing.create("Draft", "Synthetic text.")
    with pytest.raises(ChatError, match="brief"):
        service.preview("writing_review", draft_id=draft["draft_id"])
    service.writing.update_brief(
        UUID(draft["draft_id"]),
        {"target_label": "Custom", "kind": "custom", "prompt": "Explain your work."},
        0,
    )
    provider.modify = lambda result: {
        **result,
        "suggestions": [
            {"before": "Not in current text", "after": "Replacement", "reason": "Clearer"}
        ],
    }
    assert (
        run(service, service.preview("writing_review", draft_id=draft["draft_id"]))["status"]
        == "failed"
    )


def test_api_fixture_consent_csrf_and_new_action_duplicate(tmp_path):
    with client(runtime(tmp_path)) as c:
        body = {"action_id": str(uuid4()), "kind": "profile_review"}
        preview = c.post("/api/assessments/preview", json=body).json()["data"]
        assert c.post("/api/assessments/preview", json=body).json()["data"] == preview
        route = f"/api/assessments/{preview['assessment_id']}/run"
        request = {
            "action_id": str(uuid4()),
            "expected_fingerprint": preview["fingerprint"],
            "consent": False,
        }
        assert c.post(route, json=request).status_code == 409
        request.update(action_id=str(uuid4()), consent=True)
        result = c.post(route, json=request).json()["data"]
        assert result["fixture"] and result["status"] == "succeeded"
        assert "Synthetic fixture" in result["result"]["summary"]
        request["action_id"] = str(uuid4())
        assert c.post(route, json=request).json()["data"] == result
        assert c.get("/api/assessments?kind=profile_review").json()["data"]["total_count"] == 1
        assert (
            c.post(route, json=request, headers={"Origin": "https://hostile.example"}).status_code
            == 403
        )


def test_api_injected_fake_provider(tmp_path, monkeypatch):
    provider, source = Provider(), Source()
    original = Assessments.__init__

    def initialize(self, workspace, settings):
        original(
            self,
            workspace,
            SimpleNamespace(get=lambda: {"route": "fake:exact:high"}),
            discovery=source,
            provider_factory=lambda route: provider,
        )

    monkeypatch.setattr(Assessments, "__init__", initialize)
    with client(runtime(tmp_path)) as c:
        preview = c.post(
            "/api/assessments/preview",
            json={
                "action_id": str(uuid4()),
                "kind": "matches",
                "opportunity_ids": [source.identifier],
            },
        ).json()["data"]
        assert not provider.calls
        result = c.post(
            f"/api/assessments/{preview['assessment_id']}/run",
            json={
                "action_id": str(uuid4()),
                "expected_fingerprint": preview["fingerprint"],
                "consent": True,
            },
        ).json()["data"]
        assert result["status"] == "succeeded" and len(provider.calls) == 1


def test_provider_client_isolated_from_shared_runtime(setup):
    service, _, _, provider, _ = setup
    routes = []

    def for_route(route):
        routes.append(route)
        return SimpleNamespace(model=SimpleNamespace(client=provider))

    service.settings.for_route = for_route
    service.provider_factory = service._provider
    result = run(service, service.preview("profile_review"))
    assert result["status"] == "succeeded"
    assert routes == ["selected:test:high"] * 4
    assert provider.calls == [] and provider.last_usage is None
    assert result["usage"] == {"input_tokens": 76, "cached_input_tokens": 12}


def test_selected_count_and_missing_sources_are_refused(setup):
    service, _, source, _, _ = setup
    with pytest.raises(ChatError):
        service.preview("matches")
    with pytest.raises(ChatError):
        service.preview("matches", [source.identifier] * 2)
    with pytest.raises(ChatError):
        service.preview("profile_review", [uuid4() for _ in range(5)])
    preview = service.preview("matches", [source.identifier])

    def unavailable(identifier):
        raise ChatError("opportunity_not_found", "Unavailable")

    source.get = unavailable
    assert service.detail(preview["assessment_id"])["stale"]
    with pytest.raises(ChatError, match="Saved inputs changed"):
        run(service, preview)


def test_cross_source_support_is_rejected():
    from study_abroad.domain.assessments import AssessmentResult

    first, second = str(uuid4()), str(uuid4())
    ref = f"opportunity:{second}:evidence:{uuid4()}"
    payload = {"allowed_source_refs": {ref: {}}, "opportunities": [{"id": first}, {"id": second}]}
    result = AssessmentResult.model_validate(
        {
            "summary": "Synthetic",
            "matches": [
                {
                    "opportunity_id": first,
                    "status": "aligned",
                    "rationale": "Wrong source",
                    "requirements": [
                        {"text": "Requirement", "status": "supported", "source_refs": [ref]}
                    ],
                },
                {
                    "opportunity_id": second,
                    "status": "unknown",
                    "rationale": "Unknown",
                    "requirements": [{"text": "Unknown", "status": "unknown"}],
                },
            ],
        }
    )
    with pytest.raises(ValueError, match="cross source scope"):
        result.validate_scope("matches", payload)


def test_draft_text_change_marks_review_stale(setup):
    service, _, _, _, _ = setup
    draft = service.writing.create(
        "Draft",
        "Synthetic first text.",
        brief={"kind": "custom", "target_label": "Synthetic", "prompt": "Explain your work."},
    )
    preview = service.preview("writing_review", draft_id=draft["draft_id"])
    run(service, preview)
    service.writing.revise(UUID(draft["draft_id"]), "Synthetic changed text.", 1)
    assert service.detail(preview["assessment_id"])["stale"]
    assert service.listing(kind="writing_review", draft_id=draft["draft_id"])["total_count"] == 1


@pytest.mark.parametrize("kind", ["writing_review", "writing_outline"])
def test_writing_resolves_saved_brief_source_and_rejects_unrelated_ids(setup, kind):
    service, _, source, provider, _ = setup
    draft_id = str(uuid4())
    draft = {
        "draft_id": draft_id,
        "title": "Synthetic",
        "text": "Synthetic writing.",
        "version": 1,
        "brief_version": 1,
        "brief": {
            "opportunity_id": source.identifier,
            "kind": "programme",
            "target_label": "Synthetic course",
            "prompt": "Explain your fit.",
        },
    }
    service.writing = SimpleNamespace(detail=lambda identifier: copy.deepcopy(draft))
    preview = service.preview(kind, draft_id=draft_id)
    assert preview["inputs"]["opportunities"] == [
        {"id": source.identifier, "label": "Synthetic course"}
    ]
    assert (
        preview["inputs"]["data"]["opportunities"][0]["evidence"][0]["excerpt"]
        == "Synthetic requirement"
    )
    assert run(service, preview)["status"] == "succeeded"
    assert provider.calls[0]["payload"] == preview["inputs"]["data"]
    with pytest.raises(ChatError, match="Writing sources must match"):
        service.preview(kind, [str(uuid4())], draft_id)
    source.version = "updated source"
    assert service.detail(preview["assessment_id"])["stale"]
    draft["brief"]["opportunity_id"] = None
    draft["brief"]["kind"] = "custom"
    custom = service.preview(kind, draft_id=draft_id)
    assert custom["inputs"]["opportunities"] == []
    with pytest.raises(ChatError, match="Writing sources must match"):
        service.preview(kind, [source.identifier], draft_id)


@pytest.mark.parametrize("change", ["expired", "stale"])
def test_queued_claim_is_rechecked_before_provider_dispatch(setup, change):
    from study_abroad.application.assessments import _PROVIDER_LOCK

    service, profile, _, provider, _ = setup
    now = [datetime.now(UTC)]
    service.clock = lambda: now[0]
    preview = service.preview("profile_review")
    claimed = threading.Event()
    save = service.save

    def observed_save(db, record):
        save(db, record)
        if record["status"] == "running":
            claimed.set()

    service.save = observed_save
    with ThreadPoolExecutor(max_workers=1) as pool:
        with _PROVIDER_LOCK:
            pending = pool.submit(run, service, preview)
            assert claimed.wait(5)
            if change == "expired":
                now[0] += timedelta(minutes=16)
                assert service.detail(preview["assessment_id"])["status"] == "interrupted"
            else:
                profile["version"] += 1
        result = pending.result(timeout=5)
    assert not provider.calls
    assert result["status"] == ("interrupted" if change == "expired" else "failed")
    if change == "stale":
        assert result["error"]["code"] == "assessment_stale"


def test_provider_schema_requires_every_nested_property():
    from study_abroad.domain.assessments import AssessmentResult

    def check(node):
        if isinstance(node, dict):
            assert "default" not in node
            if node.get("type") == "object":
                assert set(node["required"]) == set(node["properties"])
                assert node["additionalProperties"] is False
            for value in node.values():
                check(value)
        elif isinstance(node, list):
            for value in node:
                check(value)

    from study_abroad.application.profile_review import AgentReport
    from study_abroad.domain.structured_output import strict_schema

    check(AssessmentResult.provider_schema())
    check(strict_schema(AgentReport.model_json_schema()))


@pytest.mark.parametrize("inputs_change", [False, True])
def test_live_owned_reply_survives_window_and_other_process_reads(setup, inputs_change):
    service, profile, _, provider, _ = setup
    now = [datetime.now(UTC)]
    service.clock = lambda: now[0]
    preview = service.preview("profile_review")
    provider.entered, provider.release = threading.Event(), threading.Event()
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(run, service, preview)
        try:
            assert provider.entered.wait(5)
            now[0] += timedelta(hours=2)
            if inputs_change:
                profile["version"] += 1
            # A second service process must not expire or redispatch this owned run.
            script = """
import json, sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from study_abroad.application.assessments import Assessments
service = Assessments(SimpleNamespace(workspace=Path(sys.argv[1])), SimpleNamespace(),
                      discovery=object(), writing=object(),
                      clock=lambda: datetime.fromisoformat(sys.argv[4]))
service.is_stale = lambda record: False
def forbidden(route):
    raise AssertionError("Duplicate dispatch")
service.provider_factory = forbidden
print(json.dumps(service.run(sys.argv[2], sys.argv[3], True)))
"""
            other = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    script,
                    str(service.path.parent),
                    preview["assessment_id"],
                    preview["fingerprint"],
                    now[0].isoformat(),
                ],
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
            assert json.loads(other.stdout)["status"] == "running"
            assert service.detail(preview["assessment_id"])["status"] == "running"
        finally:
            provider.release.set()
        result = pending.result(timeout=5)
    assert result["status"] == "succeeded"
    assert len(result["result"]["readers"]) == 4
    assert result["stale"] is inputs_change
    assert len(provider.calls) == 4
    assert run(service, preview)["status"] == "succeeded"
    assert len(provider.calls) == 4
    with service._run_owner(preview["assessment_id"]) as acquired:
        assert acquired


def test_crashed_owner_recovery_never_dispatches_again(setup):
    service, _, _, provider, _ = setup
    preview = service.preview("profile_review")
    script = """
import os, sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from study_abroad.application.assessments import Assessments
service = Assessments(SimpleNamespace(workspace=Path(sys.argv[1])), SimpleNamespace(),
                      discovery=object(), writing=object())
with service._run_owner(sys.argv[2]) as acquired:
    assert acquired
    with service.database() as db:
        record = service.row(db, sys.argv[2])
        record.update(status="running",
                      started_at=(datetime.now(UTC)-timedelta(hours=2)).isoformat())
        service.save(db, record)
    print("owned", flush=True)
    sys.stdin.readline()
    os._exit(73)
"""
    child = subprocess.Popen(
        [sys.executable, "-c", script, str(service.path.parent), preview["assessment_id"]],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        ready, _, _ = select.select([child.stdout], [], [], 5)
        assert ready and child.stdout.readline().strip() == "owned"
        assert service.detail(preview["assessment_id"])["status"] == "running"
        _, error = child.communicate("crash\n", timeout=5)
        assert child.returncode == 73, error
    finally:
        if child.poll() is None:
            child.kill()
        child.wait(timeout=5)
    assert service.detail(preview["assessment_id"])["status"] == "interrupted"
    assert run(service, preview)["status"] == "interrupted"
    assert provider.calls == []


def test_delayed_queue_claim_without_reader_expires_before_dispatch(setup):
    from study_abroad.application.assessments import _PROVIDER_LOCK

    service, _, _, provider, _ = setup
    now = [datetime.now(UTC)]
    service.clock = lambda: now[0]
    preview = service.preview("profile_review")
    claimed = threading.Event()
    save = service.save

    def observed_save(db, record):
        save(db, record)
        if record["status"] == "running":
            claimed.set()

    service.save = observed_save
    with ThreadPoolExecutor(max_workers=1) as pool:
        with _PROVIDER_LOCK:
            pending = pool.submit(run, service, preview)
            assert claimed.wait(5)
            now[0] += timedelta(hours=2)
        result = pending.result(timeout=5)
    assert result["status"] == "interrupted"
    assert provider.calls == []


def test_stop_while_queued_persists_and_no_provider_is_called(setup):
    from study_abroad.application.assessments import _PROVIDER_LOCK

    service, _, _, provider, _ = setup
    preview = service.preview("profile_review")
    identifier = preview["assessment_id"]
    claimed = threading.Event()
    save = service.save

    def observe(db, record):
        save(db, record)
        if record["status"] == "running":
            claimed.set()

    service.save = observe
    with ThreadPoolExecutor(max_workers=1) as pool:
        with _PROVIDER_LOCK:
            pending = pool.submit(run, service, preview)
            assert claimed.wait(5)
            with pytest.raises(ChatError, match="exact assessment"):
                service.cancel(identifier, "0" * 64)
            cancelled = service.cancel(identifier, preview["fingerprint"])
            assert cancelled["status"] == "cancelled"
            assert cancelled["dispatch_count"] == 0
        assert pending.result(timeout=5)["status"] == "cancelled"
    reopened = Assessments(service.workspace, service.settings, provider_factory=lambda _: provider)
    assert reopened.detail(identifier)["status"] == "cancelled"
    assert run(reopened, preview)["status"] == "cancelled"
    assert not provider.calls


def test_stop_before_delivery_prevents_late_request_and_needs_matching_preview(tmp_path):
    with client(runtime(tmp_path)) as c:
        preview = c.post(
            "/api/assessments/preview", json={"action_id": str(uuid4()), "kind": "profile_review"}
        ).json()["data"]
        url = f"/api/assessments/{preview['assessment_id']}"
        body = {"action_id": str(uuid4()), "expected_fingerprint": preview["fingerprint"]}
        assert (
            c.post(
                url + "/cancel", json=body, headers={"Origin": "https://hostile.example"}
            ).status_code
            == 403
        )
        result = c.post(url + "/cancel", json=body).json()["data"]
        assert result["status"] == "cancelled" and not result["dispatch_count"]
        assert c.post(url + "/cancel", json=body).json()["data"] == result
        late = c.post(url + "/run", json={**body, "action_id": str(uuid4()), "consent": True})
        assert late.json()["data"] == result


def test_withdraw_during_independent_reviews_blocks_only_unsent_calls(setup):
    service, _, _, provider, _ = setup
    preview = service.preview("profile_review")
    provider.entered, provider.release = threading.Event(), threading.Event()
    gate = threading.Lock()
    first = True

    def pause_after_first(route):
        nonlocal first
        with gate:
            allowed = first
            first = False
        if not allowed:
            assert provider.release.wait(10)
        return provider

    service.provider_factory = pause_after_first
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(run, service, preview)
        try:
            assert provider.entered.wait(5)
            stopped = service.cancel(preview["assessment_id"], preview["fingerprint"])
            assert stopped["dispatch_count"] == 1
            assert stopped["status"] == "cancelled"
        finally:
            provider.release.set()
        result = future.result(timeout=10)
    assert result["status"] == "cancelled"
    assert result["result"] is None
    assert result["dispatch_count"] == len(provider.calls) == 1
    assert result["usage"]["input_tokens"] == 19
