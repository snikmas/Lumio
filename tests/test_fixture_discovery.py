"""The explicitly limited offline beginner journey executes real directory reads."""

import json

import pytest
from langchain_core.messages import AIMessage, HumanMessage
from test_catalogue_memory_tools import runtime, tool_result

from study_abroad.agent.discovery_intent import (
    ASK_AWARDS,
    DIRECTORY_HEADER,
    StudyGoal,
    discovery_goal,
)
from study_abroad.agent.fixture_funding import funding_decision
from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application import catalogue_explore
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService


def reply(view):
    return next(
        message["data"]["content"]
        for message in reversed(view["messages"])
        if message["type"] == "ai" and message["data"]["content"]
    )


@pytest.mark.parametrize(
    "language,starter,country,degree,awards",
    [
        (
            "en",
            "I’m not sure where to study. Help me choose, one question at a time.",
            "I want to study in China",
            "bachelor",
            "find scholarships",
        ),
        (
            "zh",
            "我还不确定去哪儿留学。请每次问我一个问题，帮我选择。",
            "我想去中国留学",
            "本科",
            "寻找奖学金",
        ),
    ],
)
def test_offline_beginner_country_degree_awards_read_shared_directory(
    tmp_path,
    language,
    starter,
    country,
    degree,
    awards,
):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    introduction = rt.send(chat, starter, reply_language=language)
    assert (
        "Offline demo" in reply(introduction)
        if language == "en"
        else "离线演示" in reply(introduction)
    )
    assert not any(m["type"] == "tool" for m in introduction["messages"])
    destinations = rt.send(chat, country, reply_language=language)
    assert tool_result(destinations)["data"]["total"] > 0
    assert "explore_catalogue" in str(destinations["messages"])
    bachelor = rt.send(chat, degree, reply_language=language)
    data = tool_result(bachelor)["data"]
    assert data["items"] and data["items"][0]["matching_programmes"]
    assert all(
        "bachelor" in row["levels"] for item in data["items"] for row in item["matching_programmes"]
    )
    assert "https://" in reply(bachelor)
    assert (
        "Nothing was saved" in reply(bachelor)
        if language == "en"
        else "尚未保存" in reply(bachelor)
    )
    funding = rt.send(chat, awards, reply_language=language)
    assert tool_result(funding)["data"]["items"]
    assert "https://" in reply(funding)
    assert "eligibility" in reply(funding) if language == "en" else "申请资格" in reply(funding)
    assert rt.applications.list() == []
    assert DiscoveryService(BrowserWorkspace(rt)).saved_catalogue() == []
    question = rt.send(chat, "Can I apply?", reply_language=language)
    assert rt.applications.list() == []
    assert "save_application" not in str(question["messages"])
    assert "inspect_programme" not in str(question["messages"])


def test_fixture_discovery_keeps_country_context_out_of_a_new_chat(tmp_path):
    rt = runtime(tmp_path)
    first = rt.create()["session_id"]
    rt.send(first, "I want to study in China", reply_language="en")
    fresh = rt.send(rt.create()["session_id"], "bachelor", reply_language="en")
    assert not any(m["type"] == "tool" for m in fresh["messages"])
    assert rt.applications.list() == []


def test_subscription_adapter_supplies_nested_schema_and_executes_directory_request(tmp_path):
    class Client:
        model = "gpt-6.1-sol"

        def __init__(self):
            self.calls = []

        def complete(self, **kwargs):
            self.calls.append(kwargs)
            if kwargs["payload"]["messages"][-1]["role"] == "human":
                return {
                    "message": "",
                    "tool_call": {
                        "name": "explore_catalogue",
                        "arguments_json": json.dumps(
                            {
                                "request": {
                                    "tab": "universities",
                                    "country": "China",
                                    "degrees": ["bachelor"],
                                    "limit": 1,
                                }
                            }
                        ),
                    },
                }
            return {"message": "Local directory result; eligibility is unknown.", "tool_call": None}

    rt = runtime(tmp_path)
    client = Client()
    rt.model = SubscriptionChatModel(client=client)
    done = rt.send(rt.create()["session_id"], "Find bachelor courses in China", reply_language="en")
    assert len(client.calls) == 2 and tool_result(done)["ok"]
    handoff = done["messages"][-1]["data"]["additional_kwargs"]["explore_filters"]
    assert handoff["country"] == "China" and handoff["degree"] == "bachelor"
    schema = next(
        tool["function"]["parameters"]
        for tool in client.calls[0]["payload"]["tools"]
        if tool["function"]["name"] == "explore_catalogue"
    )
    nested = schema["properties"]["request"]
    assert nested["properties"]["tab"]["enum"] == ["universities", "scholarships"]
    assert nested["properties"]["degrees"]["items"]["enum"] == [
        "bachelor",
        "master",
        "phd",
        "other",
    ]
    assert nested["properties"]["award_known_level"]["default"] is False
    prompt = " ".join(client.calls[0]["system_prompt"].split())
    assert "without winning an award" in prompt
    assert "only if I win" in prompt and "missing costs as zero" in prompt
    assert "Never invent odds" in prompt
    assert "authorize reads, not research, saving or starting" in prompt
    assert nested["additionalProperties"] is False
    assert rt.applications.list() == []


def _turn(rt, chat, text, language):
    rt.send(chat, text, reply_language=language)
    return BrowserWorkspace(rt).chat_view(chat)["messages"][-1]


@pytest.mark.parametrize(
    "language,destination,degree,yes,no",
    [
        ("en", "China", "bachelor’s", "yes", "no, thanks"),
        ("zh-CN", "中国", "读本科", "好的", "不用了"),
    ],
)
def test_yes_answers_only_the_pending_award_question(
    tmp_path, language, destination, degree, yes, no
):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    assert "explore_filters" not in _turn(rt, chat, yes, language)
    destination_reply = _turn(rt, chat, destination, language)["text"]
    degree_reply = _turn(rt, chat, degree, language)["text"]
    assert ("Which degree" if language == "en" else "你想读") in destination_reply.splitlines()[1]
    assert degree_reply.splitlines()[1] == ASK_AWARDS[language != "en"]
    awards = _turn(rt, chat, yes, language)
    budget_question = "What could you pay" if language == "en" else "每年能负担"
    assert budget_question in awards["text"].splitlines()[1]
    assert awards["explore_filters"] == {
        "tab": "scholarships",
        "query": "",
        "country": "China",
        "degree": "bachelor",
        "language": "",
        "subject": "",
        "award_levels": ["bachelor"],
        "award_international": False,
    }
    assert "Elite" in awards["text"] and "2027-05-20" in awards["text"]
    assert "explore_filters" not in _turn(rt, chat, yes, language)
    other = rt.create()["session_id"]
    _turn(rt, other, destination, language)
    _turn(rt, other, degree, language)
    declined = _turn(rt, other, no, language)
    assert declined["explore_filters"]["tab"] == "universities"
    assert "Elite" not in declined["text"]
    assert "scholarships?" not in declined["text"] and "奖学金吗" not in declined["text"]
    assert rt.applications.list() == []


@pytest.mark.parametrize(
    "language,goal,change_degree,change_subject",
    [
        (
            "en",
            "Find English-taught CS bachelor's degrees in China with scholarships. "
            "I can pay CNY 30,000/year.",
            "Actually, a master's instead.",
            "Change my subject to Data Science.",
        ),
        (
            "zh-CN",
            "我想去中国读英语授课的计算机本科，需要奖学金，每年预算三万元（3万元）。",
            "改成硕士",
            "换成数据科学专业",
        ),
    ],
)
def test_compound_search_keeps_hard_filters_and_rechecks_funding(
    tmp_path, language, goal, change_degree, change_subject
):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    result = _turn(rt, chat, goal, language)
    opening = result["text"].split("https://", 1)[0]
    if language == "en":
        assert "over budget before food" in opening and "Even with a tuition waiver" in opening
    else:
        assert "不算餐费也都超出预算" in opening and "即使免学费" in opening
    filters = result["explore_filters"]
    assert filters == {
        "tab": "universities",
        "country": "China",
        "query": "",
        "degree": "bachelor",
        "subject": "Computer Science",
        "language": "english",
        "award_levels": [],
        "award_international": False,
    }
    expected = catalogue_explore.explore(
        DiscoveryService(BrowserWorkspace(rt)),
        tab="universities",
        country="China",
        degree="bachelor",
        language="english",
        subject="Computer Science",
        limit=3,
    )
    assert tool_result(rt.view(chat))["data"]["items"] == expected["items"]
    assert all(
        part in result["text"]
        for part in (
            "30,000",
            "37,100",
            "11,200",
            "7,100",
            "31,800",
            "6,800",
            "1,800",
            "2027-04-20",
            "2027-05-31",
            "2027-05-20",
            "Asia/Shanghai",
            "CSCA",
            "2026-12-17",
        )
    )
    citations = {entry["url"] for entry in result["citations"]}
    for group in expected["items"][:2]:
        row = group["matching_programmes"][0]
        for url in [row["source_url"], row["url"], row["tuition_waiver"]["award_url"]]:
            assert url in citations and url in result["text"]
    master = _turn(rt, chat, change_degree, language)
    assert master["explore_filters"] == {**filters, "degree": "master"}
    assert "Elite" not in master["text"] and "37,100" not in master["text"]
    assert "30,000" in master["text"]
    changed = _turn(rt, chat, change_subject, language)
    assert changed["explore_filters"] == {**filters, "degree": "master", "subject": "Data Science"}
    assert "Elite" not in changed["text"] and "37,100" not in changed["text"]
    assert "30,000" in changed["text"]
    assert rt.applications.list() == []
    assert DiscoveryService(BrowserWorkspace(rt)).saved_catalogue() == []


@pytest.mark.parametrize(
    "text",
    [
        "English-taught CS in China, not bachelor’s",
        "不要中国的计算机本科",
        "yes",
        "好的",
    ],
)
def test_negation_or_unprompted_yes_does_not_silently_search(tmp_path, text):
    rt = runtime(tmp_path)
    view = rt.send(rt.create()["session_id"], text)
    assert [message["type"] for message in view["messages"]] == ["human", "ai"]
    assert "explore_filters" not in view["messages"][-1]["data"]["additional_kwargs"]


def test_partial_request_then_destination_preserves_subject_and_period_limits(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = _turn(rt, chat, "Find English-taught Computer Science bachelor's scholarships", "en")
    assert "Which country" in first["text"] and "explore_filters" not in first
    second = _turn(rt, chat, "China, CNY 3000 per month", "en")
    assert second["explore_filters"]["language"] == "english"
    assert second["explore_filters"]["subject"] == "Computer Science"
    assert "3,000/year" not in second["text"] and "exceeds your budget" not in second["text"]
    changed = _turn(rt, chat, "Actually, 2029 intake", "en")
    assert "2029" in changed["text"] and "Elite" not in changed["text"]
    assert "37,100" not in changed["text"]


@pytest.mark.parametrize("zh,yes", [(False, "yes"), (True, "好的")])
def test_old_scholarship_question_is_distinct_from_a_quoted_listing(zh, yes):
    header, question = DIRECTORY_HEADER[zh], ASK_AWARDS[zh]

    def follow_up(answer):
        return discovery_goal(
            [
                HumanMessage(content="China, bachelor"),
                AIMessage(
                    content=answer, additional_kwargs={"explore_filters": {"degree": "bachelor"}}
                ),
                HumanMessage(content=yes),
            ]
        )

    previous = follow_up(f"{header}\nChina\n{question}")
    assert previous and previous.funding and previous.country == "China"
    assert follow_up(f"{header}\nChina\n- Listing · {question}") is None
    assert follow_up(f"{header}\nChina\n{question}\n- Another listing") is None


@pytest.mark.parametrize("estimates", [[], [37100, None], [37100, 30000], [37100, 29000]])
def test_budget_conclusion_requires_every_lower_estimate_to_exceed_budget(estimates):
    goal = StudyGoal(budget=30000, funding=True)
    assert "over budget" not in funding_decision(goal, estimates, True)
    assert "超出预算" not in funding_decision(goal, estimates, False)
