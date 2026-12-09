"""Submission catalogue regressions using the actual chat graph and synthetic profiles."""

import json
from datetime import UTC, datetime
from uuid import UUID

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from test_catalogue_memory_tools import Decisions, runtime, send, tool_result

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.funding_preparation import CDE_AWARD_ID, FundingPreparationService
from study_abroad.infrastructure.sources.maintained_catalogue import (
    AWARD_ID,
    PROGRAMME_ID,
    UNIVERSITY_ID,
)

NURSING_IDS = {
    "5f00bb40-8e09-5d16-860d-e8fa9512f052",  # Southampton
    "853fa0f0-661e-5059-8bb2-21b3a0067351",  # Deakin
    "1c4cde66-545b-5dd2-8fbc-dc4da1e02421",  # Hong Kong
    "982c73c3-f09a-5700-805b-77890a1fa66e",  # The separate Southampton award
}


def identifiers(result):
    assert result["ok"], result
    return {entry["record"]["opportunity_id"] for entry in result["data"]["entries"]}


def find(runtime, chat, **args):
    return send(runtime, chat, "Search the catalogue", "search_catalogue", {"limit": 25, **args})


def test_picker_destination_alone_matches_twelve_explicit_uk_programmes(tmp_path):
    rt = runtime(tmp_path)
    profile = BrowserWorkspace(rt).profile
    view = profile.save({"destination_choices": [{"code": "GB", "label": "英国"}]}, 0)
    assert view["fields"]["destinations"] == ["英国"]
    chat = rt.create()["session_id"]
    direct = find(rt, chat, kind="programme", country="United Kingdom")
    using_preferences = find(rt, chat, kind="programme", use_preferences=True)
    assert len(identifiers(direct)) == direct["data"]["total_count"] == 12
    assert identifiers(using_preferences) == identifiers(direct)
    assert identifiers(find(rt, chat, country="UK", kind="programme", use_preferences=True)) == (
        identifiers(direct)
    )
    assert find(rt, chat, country="Canada", use_preferences=True)["error"]["code"] == (
        "preference_choice_required"
    )


@pytest.mark.parametrize(
    ("fields", "equivalent", "incompatible"),
    [
        (
            {
                "intended_subject": {
                    "kind": "reference",
                    "entity_id": "computing",
                    "label": "计算机科学",
                }
            },
            {"subject": "Computer Science"},
            {"subject": "Nursing"},
        ),
        (
            {"intake_choice": {"kind": "year", "year": 2027}},
            {"intake": "September 2027"},
            {"intake": "2028"},
        ),
        (
            {"intake_choice": {"kind": "month", "month": 9, "year": 2027}},
            {"intake": "2027"},
            {"intake": "October 2027"},
        ),
        (
            {"destinations": ["英国"], "subject_goal": "计算机科学", "intake_goal": "2027"},
            {"country": "GB", "subject": "Computing", "intake": "2027年9月"},
            {"country": "Canada"},
        ),
    ],
)
def test_picker_and_legacy_subjects_and_intakes_keep_manchester(
    tmp_path, fields, equivalent, incompatible
):
    rt = runtime(tmp_path)
    BrowserWorkspace(rt).profile.save(fields, 0)
    chat = rt.create()["session_id"]
    args = {"q": "MSc Advanced Computer Science", "kind": "programme", "use_preferences": True}
    assert identifiers(find(rt, chat, **args)) == {str(PROGRAMME_ID)}
    assert identifiers(find(rt, chat, **args, **equivalent)) == {str(PROGRAMME_ID)}
    assert find(rt, chat, **args, **incompatible)["error"]["code"] == "preference_choice_required"


def test_nursing_search_keeps_four_distinct_ids_and_does_not_infer_intake(tmp_path):
    discovery = DiscoveryService(BrowserWorkspace(runtime(tmp_path)))
    for query in ("护理", "Nursing"):
        for field in ("q", "subject"):
            matches = discovery.search(qualification="bachelor", **{field: query})
            assert {str(item.opportunity_id) for item in matches} == NURSING_IDS
            assert sum(item.target.intake is None for item in matches) == 3
    known_year = discovery.search(qualification="bachelor", subject="护理", intake="2027")
    assert [item.name for item in known_year] == ["Nursing (Adult) BSc"]
    assert not discovery.search(qualification="bachelor", subject="护理", intake="September 2027")
    assert not discovery.search(qualification="bachelor", subject="护理", intake="待核实")
    september = discovery.search(intake="September 2027")
    assert {PROGRAMME_ID, CDE_AWARD_ID} <= {item.opportunity_id for item in september}
    edition = discovery.search(intake="September 2027 (edition 4)")
    assert [item.opportunity_id for item in edition] == [CDE_AWARD_ID]


def test_manchester_alias_has_same_university_and_two_distinct_opportunities(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    for query in ("曼彻斯特大学", "Manchester"):
        universities = send(rt, chat, "Find a university", "catalogue_universities", {"q": query})
        assert universities["data"]["total_count"] == 1
        university = universities["data"]["entries"][0]
        assert university["university_id"] == str(UNIVERSITY_ID)
        assert university["programme_ids"] == [str(PROGRAMME_ID)]
        assert university["award_ids"] == [str(AWARD_ID)]
        result = find(rt, chat, q=query)
        assert identifiers(result) == {str(PROGRAMME_ID), str(AWARD_ID)}
        assert {entry["record"]["kind"] for entry in result["data"]["entries"]} == {
            "programme",
            "scholarship",
        }
    detail = send(
        rt,
        chat,
        "Read discount conditions",
        "get_catalogue_detail",
        {
            "opportunity_id": str(AWARD_ID),
        },
    )["data"]["record"]
    assert detail["scholarship"]["consideration_state"] == "unassessed"
    assert any("Manchester" in condition for condition in detail["scholarship"]["conditions"])


def test_award_capability_and_funding_progress_are_scoped_read_only(tmp_path, monkeypatch):
    now = datetime(2026, 11, 18, 12, tzinfo=UTC)
    initialize = DiscoveryService.__init__

    def with_clock(self, workspace, **kwargs):
        initialize(self, workspace, clock=lambda: now, **kwargs)

    monkeypatch.setattr(DiscoveryService, "__init__", with_clock)
    rt = runtime(tmp_path)
    workspace = BrowserWorkspace(rt)
    discovery = DiscoveryService(workspace)
    direct = FundingPreparationService(workspace, discovery)
    # Only the source-policy check runs as live; the scripted model and data stay offline.
    rt.policy["source_hosts"] = [
        discovery.get(key).target.candidate_url.host
        for key in (PROGRAMME_ID, AWARD_ID, CDE_AWARD_ID)
    ]
    rt.route = "synthetic-live"
    chat = rt.create(cloud_consent=True)["session_id"]

    for identifier, expected in (
        (PROGRAMME_ID, (True, False)),
        (AWARD_ID, (False, False)),
        (CDE_AWARD_ID, (False, True)),
    ):
        detail = send(
            rt,
            chat,
            "Check supported workflow",
            "get_catalogue_detail",
            {
                "opportunity_id": str(identifier),
            },
        )
        capability = detail["data"]["preparation"]
        assert (capability["available"], capability["funding_checklist_available"]) == expected

    def progress(identifier):
        return send(
            rt,
            chat,
            "Read this funding checklist",
            "get_funding_progress",
            {
                "opportunity_id": str(identifier),
            },
        )["data"]

    before = progress(CDE_AWARD_ID)
    assert before["available"] and before["revision"] is None and not before["requirements"]
    assert not rt.applications.path.exists()
    checklist = direct.start(CDE_AWARD_ID)
    requirement = checklist.snapshot.catalogue.requirements[0]
    reviewed = direct.review(
        CDE_AWARD_ID,
        requirement.requirement_id,
        reviewed=True,
        expected_revision=checklist.revision,
    )
    result = progress(CDE_AWARD_ID)
    assert result["revision"] == reviewed.revision == 2
    assert result["source_status"] == direct.read(CDE_AWARD_ID)["source_status"]
    assert [item for item in result["requirements"] if item["status"] == "reviewed"] == [
        {
            "requirement_id": str(requirement.requirement_id),
            "text": requirement.text,
            "status": "reviewed",
        }
    ]
    other = progress(AWARD_ID)
    assert other["revision"] is None and other["requirements"] == []
    assert direct.read(CDE_AWARD_ID)["record"] == reviewed
    assert rt.applications.list() == []


def test_four_catalogue_queries_then_exact_evidence_in_one_chat(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    discovery = DiscoveryService(BrowserWorkspace(rt))
    decisions = {
        "Show the first 25 options": ("search_catalogue", {"limit": 25}),
        "Show the next 25 options": ("search_catalogue", {"limit": 25, "offset": 25}),
        "Show the final options": ("search_catalogue", {"limit": 25, "offset": 50}),
        "Show just the first 25 master’s options": (
            "search_catalogue",
            {"limit": 25, "qualification": "master"},
        ),
    }

    def select(messages):
        text = messages[-1].content
        if text in decisions:
            return decisions[text]
        assert text == "What is the retained source for the Manchester MSc English requirement?"
        page = next(item for item in reversed(messages) if isinstance(item, ToolMessage))
        record = next(
            row["record"]
            for row in json.loads(page.content)["data"]["entries"]
            if row["record"]["name"] == "MSc Advanced Computer Science"
        )
        return "get_catalogue_detail", {"opportunity_id": record["opportunity_id"]}

    class Answers(Decisions):
        def _generate(self, messages, **kwargs):
            last = messages[-1]
            if not isinstance(last, ToolMessage):
                return super()._generate(messages, **kwargs)
            data = json.loads(last.content)["data"]
            if last.name == "search_catalogue":
                content = "\n".join(
                    f"{row['record']['name']} · {row['record']['target']['institution']}"
                    for row in data["entries"]
                )
            else:
                record = data["record"]
                requirement = next(
                    row
                    for row in record["catalogue"]["requirements"]
                    if row["document_kind"] == "language_test"
                )
                source = next(
                    row
                    for row in record["evidence"]
                    if row["evidence_id"] in requirement["evidence_ids"]
                )
                content = f"{record['name']}: {requirement['text']} Source: {source['url']}"
            return ChatResult(generations=[ChatGeneration(message=AIMessage(content=content))])

    rt.model = Answers(decision=select)
    # Delay assertions until the reported fourth turn has actually run on the same chat.
    results = [rt.send(chat, question) for question in decisions]
    detail = rt.send(
        chat, "What is the retained source for the Manchester MSc English requirement?"
    )
    full_result = tool_result(detail)
    record = full_result["data"]["record"]
    assert record["opportunity_id"] == str(PROGRAMME_ID)
    expected = discovery.get(PROGRAMME_ID)
    assert record["evidence"] == [row.model_dump(mode="json") for row in expected.evidence]
    assert "6.5" in detail["messages"][-1]["data"]["content"]
    assert str(expected.target.candidate_url) in detail["messages"][-1]["data"]["content"]

    pages = [tool_result(result)["data"]["entries"] for result in results]
    catalogue = list(discovery.catalogue.values())
    masters = [
        item for item in discovery.catalogue.values() if item.target.qualification == "master"
    ]
    counts = [25, 25, 25, 22]
    assert [len(page) for page in pages] == counts
    all_ids = [UUID(row["record"]["opportunity_id"]) for page in pages[:3] for row in page]
    assert all_ids == list(discovery.catalogue)
    assert [UUID(row["record"]["opportunity_id"]) for row in pages[3]] == [
        item.opportunity_id for item in masters
    ]
    for page in pages:
        for row in page:
            assert set(row) == {"record", "source_refs", "stale"}
            assert {"evidence", "fees", "unknowns", "scholarship"}.isdisjoint(row["record"])
            item = discovery.get(row["record"]["opportunity_id"])
            assert row["source_refs"] == [
                {"evidence_id": str(source.evidence_id), "url": str(source.url)}
                for source in item.evidence
            ]
    history = runtime(tmp_path).view(chat)["messages"]
    tools = [item["data"]["content"] for item in history if item["type"] == "tool"]
    assert len(tools) == 5
    assert all(len(payload.encode("utf-8")) < 40_000 for payload in tools[:4])
    assert len(json.dumps(history, ensure_ascii=False).encode("utf-8")) < 400_000

    projection = BrowserWorkspace(runtime(tmp_path)).chat_view(chat)
    assert [item["text"] for item in projection["messages"] if item["role"] == "human"] == [
        *decisions,
        "What is the retained source for the Manchester MSc English requirement?",
    ]
    answers = [item for item in projection["messages"] if item["role"] == "ai"]
    assert len(answers) == 5
    expected_pages = (catalogue[:25], catalogue[25:50], catalogue[50:], masters)
    for answer, result, expected_page in zip(answers[:4], results, expected_pages, strict=True):
        expected_names = [f"{item.name} · {item.target.institution}" for item in expected_page]
        assert answer["text"].splitlines() == expected_names
        assert answer["text"] == result["messages"][-1]["data"]["content"]
        assert "citations" not in answer
    requirement = next(
        item for item in expected.catalogue.requirements if item.document_kind == "language_test"
    )
    source = next(
        item for item in expected.evidence if item.evidence_id in requirement.evidence_ids
    )
    assert answers[-1]["text"] == f"{expected.name}: {requirement.text} Source: {source.url}"
    assert any(
        item["evidence_id"] == str(source.evidence_id)
        and item["opportunity_id"] == str(PROGRAMME_ID)
        and item["url"] == str(source.url)
        and item["excerpt"] == source.excerpt
        and item["provenance"] == "maintained"
        for item in answers[-1]["citations"]
    )
