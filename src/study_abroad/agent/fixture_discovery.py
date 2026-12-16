"""Deliberately small, deterministic beginner discovery in the offline demonstration."""

import re
from typing import Literal

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.directory_tools import DirectoryQuery, ExploreArguments
from study_abroad.agent.message_content import message_text
from study_abroad.application.catalogue_matching import COUNTRIES, country_key
from study_abroad.domain.json_data import JsonObject

BEGINNER_PROMPTS = {
    "i’m not sure where to study. help me choose, one question at a time.",
    "i'm not sure where to study. help me choose, one question at a time.",
    "我还不确定去哪儿留学。请每次问我一个问题，帮我选择。",
}
DEGREES: dict[str, Literal["bachelor", "master", "phd"]] = {
    "bachelor": "bachelor",
    "bachelor's": "bachelor",
    "本科": "bachelor",
    "master": "master",
    "master's": "master",
    "硕士": "master",
    "phd": "phd",
    "博士": "phd",
}
AWARDS = {"find scholarships", "scholarships", "yes, find scholarships", "寻找奖学金", "奖学金"}


class Programme(BaseModel):
    name: str
    name_zh: str | None = None
    source_url: str
    checked_on: str | None = None
    applicant_scope: str | None = None
    admissions_note: str | None = None


class UniversityGroup(BaseModel):
    university: JsonObject | None
    matching_programmes: list[Programme]
    matching_programme_count: int


class Award(BaseModel):
    title: str
    title_zh: str | None = None
    source_url: str
    checked_on: str | None
    applicant_scope: str | None
    scope_note: str | None
    award_level: str | None


class Page(BaseModel):
    items: list[UniversityGroup | Award]
    total: int
    next_offset: int | None


class DirectoryOutcome(BaseModel):
    model_config = ConfigDict(extra="ignore")
    ok: bool
    data: Page | None = None


def _last_query(messages: list[BaseMessage]) -> DirectoryQuery | None:
    for message in reversed(messages):
        if (
            isinstance(message, HumanMessage)
            and message_text(message).strip().casefold() in BEGINNER_PROMPTS
        ):
            return None
        if isinstance(message, ToolMessage) and message.name == "explore_catalogue":
            if not DirectoryOutcome.model_validate_json(message_text(message)).ok:
                return None
            for preceding in reversed(messages):
                if isinstance(preceding, AIMessage):
                    for call in preceding.tool_calls:
                        if call["id"] == message.tool_call_id:
                            return ExploreArguments.model_validate(call["args"]).request
    return None


def _destination(text: str) -> str | None:
    match = re.fullmatch(r"i (?:want|would like) to study in (.+?)[.!]?", text, re.I)
    chinese = re.fullmatch(r"我想(?:去|在)(.+?)(?:留学|学习)[。！]?", text)
    value = match[1] if match else chinese[1] if chinese else text
    known = COUNTRIES.get(country_key(value.strip()))
    return known[0] if known else None


def _read_reply(message: ToolMessage, request: DirectoryQuery, english: bool) -> str:
    result = DirectoryOutcome.model_validate_json(message_text(message))
    prefix = "[Offline demo · indexed sources]" if english else "[离线演示 · 本地来源记录]"
    page = result.data
    if not result.ok or page is None:
        return prefix + (
            " Directory read failed; try Explore." if english else " 读取失败，请到探索页重试。"
        )
    lines = [prefix]
    for item in page.items[:3]:
        if isinstance(item, UniversityGroup):
            university = item.university or {}
            name = (
                university.get("name")
                if english
                else university.get("name_zh") or university.get("name")
            )
            if name:
                count = item.matching_programme_count
                lines.append(
                    f"- {name} · showing up to 1 of {count} matching programmes"
                    if english
                    else f"- {name} · {count} 个匹配项目，最多展示 1 个"
                )
            for row in item.matching_programmes[:1]:
                title = row.name if english else row.name_zh or row.name
                lines.append(f"  {title} · {row.source_url} · {row.checked_on or 'unknown date'}")
                if row.applicant_scope or row.admissions_note:
                    lines.append(
                        f"  {row.applicant_scope or ''} {row.admissions_note or ''}".rstrip()
                    )
        else:
            title = item.title if english else item.title_zh or item.title
            lines.append(f"- {title} · {item.source_url} · {item.checked_on or 'unknown date'}")
            if item.applicant_scope or item.scope_note:
                lines.append(f"  {item.applicant_scope or ''} {item.scope_note or ''}".rstrip())
    if not page.items:
        lines.append(
            "No indexed matches for these filters." if english else "当前筛选没有本地匹配记录。"
        )
    lines.append(
        "These are dated directory listings, not live verification or eligibility advice. "
        "Unknown scope remains unknown; no matches do not prove absence. "
        "Nothing was saved or started."
        if english
        else "这些是有日期的本地目录记录，未经实时核验，不能证明申请资格；未知仍是未知。"
        "没有匹配不等于不存在。尚未保存或开始申请。"
    )
    if request.tab == "universities" and not request.degrees:
        lines.append(
            "Which degree: bachelor, master or PhD?" if english else "你想读本科、硕士还是博士？"
        )
    elif request.tab == "universities":
        lines.append(
            "Would you like to find scholarships?" if english else "你想继续寻找奖学金吗？"
        )
    else:
        lines.append(
            "Which award would you like to examine in Explore?"
            if english
            else "你想在探索页查看哪项奖学金？"
        )
    return "\n".join(lines)


class SavedProgramme(BaseModel):
    university: str
    title: str
    level: str
    campus: str


class SavedAward(BaseModel):
    title: str


class SavedPair(BaseModel):
    route: SavedProgramme
    award: SavedAward | None
    intake: str
    next_check: str = Field(alias="nextCheck")


class ComparisonEntry(BaseModel):
    snapshot: SavedPair


class ComparisonPage(BaseModel):
    entries: list[ComparisonEntry]
    total_count: int


class ComparisonResult(BaseModel):
    ok: bool
    data: ComparisonPage | None = None


def _comparison_reply(message: ToolMessage, english: bool) -> str:
    result = ComparisonResult.model_validate_json(message_text(message))
    if not result.ok or result.data is None:
        return "Check Saved to retry the comparison." if english else "请前往收藏页重试。"
    count = result.data.total_count
    lines = [
        f"[Offline demo] Saved funding comparisons · {count}"
        if english
        else f"[离线演示] 已保存的资助比较 · {count}"
    ]
    for item in result.data.entries:
        pair = item.snapshot
        route = pair.route
        award = pair.award.title if pair.award else ("No award selected" if english else "未选奖项")
        facts = (route.university, route.title, route.level, route.campus, pair.intake, award)
        lines.append(" · ".join(filter(None, facts)))
        lines.append(("Next check · " if english else "下一步核实 · ") + pair.next_check)
    lines.append(
        "Open Saved for all copies and verify dates with the original sources."
        if english
        else "请前往收藏查看全部副本，并根据原始来源核实日期。"
    )
    return "\n".join(lines)


def fixture_discovery(
    messages: list[BaseMessage],
    english: bool,
) -> tuple[tuple[str, JsonObject] | None, str | None] | None:
    latest = messages[-1]
    if isinstance(latest, ToolMessage) and latest.name == "list_saved_catalogue":
        preceding = next((m for m in reversed(messages) if isinstance(m, AIMessage)), None)
        if preceding and any(
            call["id"] == latest.tool_call_id and call["args"].get("scope") == "funding_comparisons"
            for call in preceding.tool_calls
        ):
            return None, _comparison_reply(latest, english)
    if isinstance(latest, ToolMessage) and latest.name == "explore_catalogue":
        retained_query = _last_query(messages)
        if retained_query is not None:
            return None, _read_reply(latest, retained_query, english)
        return None, (
            "[Offline demo] Directory read failed; try Explore."
            if english
            else "[离线演示] 目录读取失败，请到探索页重试。"
        )
    if not isinstance(latest, HumanMessage):
        return None
    text = message_text(latest).strip().casefold()
    if text.rstrip(".?!。？！") in {
        "show my saved funding comparisons",
        "show my funding comparisons",
        "list saved funding comparisons",
        "查看我的资助比较",
        "查看已保存的资助比较",
    }:
        return ("list_saved_catalogue", {"scope": "funding_comparisons", "limit": 3}), None
    if text in BEGINNER_PROMPTS:
        return None, (
            "[Offline demo] I can show local directory records with a few fixed steps. "
            "Which country would you like to study in?"
            if english
            else "[离线演示] 我可以按几个固定步骤展示本地目录记录。你想去哪个国家留学？"
        )
    destination = _destination(text)
    previous = _last_query(messages)
    request: DirectoryQuery | None = None
    if destination:
        request = DirectoryQuery(tab="universities", country=destination, limit=3)
    elif text in DEGREES and previous is not None:
        request = DirectoryQuery(
            tab="universities",
            country=previous.country,
            degrees=[DEGREES[text]],
            limit=3,
        )
    elif text in AWARDS and previous is not None:
        request = DirectoryQuery(
            tab="scholarships",
            country=previous.country,
            limit=3,
            award_levels=["bachelor" if previous.degrees == ["bachelor"] else "postgraduate"]
            if previous.degrees
            else previous.award_levels,
        )
    if request is not None:
        return ("explore_catalogue", {"request": request.model_dump(mode="json")}), None
    return None
