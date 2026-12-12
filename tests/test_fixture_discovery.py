"""The explicitly limited offline beginner journey executes real directory reads."""

import json

import pytest
from test_catalogue_memory_tools import runtime, tool_result

from study_abroad.agent.models import SubscriptionChatModel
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
