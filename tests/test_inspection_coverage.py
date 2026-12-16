"""Partial source review never turns missing records into negative source evidence."""

import json
from dataclasses import replace
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import select
from test_chat_sessions import URL as FIXTURE_URL
from test_chat_sessions import runtime
from test_live_programme_backend import TEXT, URL, Client, Fetcher

from study_abroad.agent.models import DeepSeekChatModel
from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.application.preparation_contracts import InspectionCoverage
from study_abroad.application.preparation_stages import content_hash
from study_abroad.application.preparation_workflows import transition
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.infrastructure.persistence.models import (
    PreparationArtifactRow,
    PreparationStageRow,
)
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

AWARDS = "Computing Alumni Assistance Award\nAtos Scholarship\nUndergraduate Scholarships"
REQUEST = {"source_url": URL, "intake": "September 2027"}


class AwardFetcher(Fetcher):
    def fetch(self, url):
        return replace(super().fetch(url), text=TEXT + "\n" + AWARDS)


def inspection(cache=None):
    return LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=AwardFetcher(), client=Client(), allow_search=False),
        cache_path=cache,
        cache_namespace="offline-awards",
    )


def award_runtime(path):
    rt = runtime(path)
    rt.preparation_tasks.source_mode = "live"
    rt.preparation_tasks.source_adapter = None
    rt.preparation_tasks.inspection_service = inspection()
    return rt


def assert_coverage(coverage, *, legacy=False):
    assert coverage["scope"] == ("initial_admission_requirements" if legacy else "source_review")
    assert coverage["fees"] == coverage["funding"] == ("not_assessed" if legacy else "unknown")
    assert coverage["applicant_eligibility"] == (
        "not_assessed" if legacy else "criteria_review_only"
    )
    assert coverage["empty_fields_are_absence_evidence"] is False


def test_named_awards_without_terms_remain_unknown(tmp_path):
    service = inspection(tmp_path / "cache")
    backend = service.backend
    policy = backend.policy_identity()
    first = service.inspect(URL, REQUEST["intake"])
    # The extractor received named awards but no published terms. An empty
    # structured result cannot establish source absence or award availability.
    lines = backend.client.calls[0]["payload"]["pages"][0]["lines"]
    assert all(name in "\n".join(lines.values()) for name in AWARDS.splitlines())
    assert first.draft.fees == first.draft.scholarships == []
    assert_coverage(first.provenance["coverage"])
    cached = {p.name: p.read_bytes() for p in (tmp_path / "cache").glob("*.json")}
    reopened = inspection(tmp_path / "cache")
    second = reopened.inspect(URL, REQUEST["intake"])
    assert second.provenance["reused"]
    assert second.draft == first.draft
    assert_coverage(second.provenance["coverage"])
    assert reopened.backend.fetcher.calls == reopened.backend.client.calls == []
    assert cached == {p.name: p.read_bytes() for p in (tmp_path / "cache").glob("*.json")}
    assert policy == reopened.backend.policy_identity()

    # Legacy direct inspect/preview adapters expose the same boundary.
    tools = {
        tool.name: tool
        for tool in build_preparation_tools(
            repository=runtime(tmp_path / "app").applications, inspection_service=reopened
        )
    }
    result = tools["inspect_programme"].invoke(REQUEST)
    assert_coverage(result["data"]["provenance"]["coverage"])
    preview = tools["preview_preparation"].invoke({"draft": result["data"]["draft"]})
    assert preview["data"]["draft"] == result["data"]["draft"]
    assert preview["data"]["coverage"]["scope"] == "draft_validation_only"
    assert preview["data"]["coverage"]["funding"] == "not_assessed"


def test_real_chat_serialization_delivers_scope_and_empty_field_semantics(tmp_path):
    class ChatClient:
        def __init__(self):
            self.calls = []

        def complete(self, **kwargs):
            self.calls.append(kwargs)
            if len(self.calls) == 1:
                return {
                    "message": "",
                    "tool_call": {
                        "name": "inspect_programme",
                        "arguments_json": json.dumps({**REQUEST, "label": "Funding request"}),
                    },
                }
            return {
                "message": "Fee and funding terms remain unknown after this partial source review.",
                "tool_call": None,
            }

    rt = award_runtime(tmp_path)
    client = ChatClient()
    rt.model = DeepSeekChatModel(client=client)
    chat = rt.create()["session_id"]
    before = rt.preparation_tasks.inspection_service.backend.policy_identity()
    result = rt.send(chat, "Please research funding from the supplied official page.")
    assert len(client.calls) == 2
    final = client.calls[-1]
    assert "applicant eligibility" in final["system_prompt"]
    assert "Empty fees or scholarships arrays are never evidence" in final["system_prompt"]
    assert "Never deduct a potential award" in final["system_prompt"]
    tool_result = json.loads(final["payload"]["messages"][-1]["content"])
    assert_coverage(tool_result["data"]["provenance"]["coverage"])
    assessment = tool_result["data"]["provenance"]["assessment"]
    assert assessment["applicant_eligibility"] == "unknown"
    assert assessment["eligibility_checks"][0]["evidence_ids"]
    assert tool_result["data"]["draft"]["fees"] == []
    assert tool_result["data"]["draft"]["scholarships"] == []
    descriptions = {
        t["function"]["name"]: t["function"]["description"] for t in final["payload"]["tools"]
    }
    for name in ("inspect_programme", "preview_preparation", "preparation_workflow"):
        assert "funding" in descriptions[name]
        assert any(
            phrase in descriptions[name]
            for phrase in ("not assessed", "unassessed", "does not assess", "unknown", "incomplete")
        )
    assert result["messages"][-1]["data"]["content"].startswith(
        "Fee and funding terms remain unknown"
    )
    assert rt.applications.list() == []
    assert before == rt.preparation_tasks.inspection_service.backend.policy_identity()


def retained_payloads(rt):
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        return {
            model.__name__: {
                str(row.artifact_id): json.loads(json.dumps(row.payload))
                for row in tx.session.scalars(select(model))
            }
            for model in (PreparationArtifactRow, PreparationStageRow)
        }


@pytest.mark.parametrize("historical", [False, True])
def test_legacy_retained_coverage_is_read_only_and_preserves_save_replay(tmp_path, historical):
    rt = award_runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = rt.preparation_control(chat, "start", REQUEST)
    workflow = first["data"]["workflow"]
    original_draft = first["data"]["draft"]
    with rt.preparation_tasks.repository.transaction() as tx:
        # Construct pre-change persisted data, including its original stage hashes.
        for row in tx.session.scalars(select(PreparationArtifactRow)):
            value = json.loads(json.dumps(row.payload))
            value["preview"]["provenance"].pop("coverage")
            row.payload = value
        for row in tx.session.scalars(select(PreparationStageRow)):
            value = json.loads(json.dumps(row.payload))
            if row.stage in {"validate_evidence", "present_preview"}:
                value["payload"]["result"]["data"]["provenance"].pop("coverage")
                value["digest"] = content_hash(value["payload"])
                row.payload = value
        if historical:
            current = tx.load(UUID(chat), UUID(workflow["workflow_id"]))
            running = transition(current, "researching")
            tx.put_workflow(running, expected_revision=current.workflow_revision)
            failed = transition(running, "failed", last_error_code="source_unavailable")
            tx.put_workflow(failed, expected_revision=running.workflow_revision)
    stored = retained_payloads(rt)
    rt = award_runtime(tmp_path)

    def forbidden(*args, **kwargs):
        pytest.fail("Retained read/save/replay attempted research")

    backend = rt.preparation_tasks.inspection_service.backend
    backend.fetcher.fetch = forbidden
    backend.client.complete = forbidden
    shown = rt.preparation_control(chat, "show")
    preview = shown["data"]["historical_preview"] if historical else shown["data"]
    assert_coverage(preview["provenance"]["coverage"], legacy=True)
    assert preview["draft"] == original_draft
    assert shown["data"]["workflow"]["artifact_ref"] == workflow["artifact_ref"]
    assert retained_payloads(rt) == stored
    if not historical:
        identity = {k: workflow[k] for k in ("workflow_id", "workflow_revision")}
        saved = rt.preparation_control(chat, "save", identity, action_id="save-legacy-exact")
        replay = rt.preparation_control(chat, "save", identity, action_id="save-legacy-exact")
        assert saved == replay
        assert saved["data"]["application"]["draft"] == original_draft
        assert len(rt.applications.list()) == 1
        assert retained_payloads(rt) == stored


def test_fixture_values_are_preserved_and_scope_cannot_claim_funding_assessment(tmp_path):
    rt = runtime(tmp_path)
    tools = {
        t.name: t
        for t in build_preparation_tools(
            repository=rt.applications, source_adapter=rt.preparation_tasks.source_adapter
        )
    }
    inspected = tools["inspect_programme"].invoke(
        {"source_url": FIXTURE_URL, "allow_provisional": True}
    )
    data = inspected["data"]
    assert data["provenance"]["mode"] == "fixture"
    assert data["provenance"]["coverage"] is None
    assert data["draft"]["fees"] and data["draft"]["scholarships"]
    preview = tools["preview_preparation"].invoke({"draft": data["draft"]})
    assert preview["data"]["draft"] == data["draft"]
    assert preview["data"]["coverage"]["scope"] == "draft_validation_only"
    with pytest.raises(ValidationError):
        InspectionCoverage(funding="assessed")
    with pytest.raises(ValidationError):
        InspectionCoverage(empty_fields_are_absence_evidence=True)
