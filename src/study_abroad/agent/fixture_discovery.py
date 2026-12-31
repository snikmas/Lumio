"""Offline guidance grounded in successful reads of the same directory as Explore."""

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, Field, HttpUrl

from study_abroad.agent.discovery_intent import (
    ASK_AWARDS,
    ASK_COUNTRY,
    ASK_SUBJECT,
    DIRECTORY_HEADER,
    StudyGoal,
    UniversityChoiceRequired,
    UniversityIndexUnavailable,
    UniversityNotRecognized,
    discovery_goal,
)
from study_abroad.agent.fixture_funding import funding_decision, funding_example
from study_abroad.agent.message_content import message_text
from study_abroad.application.catalogue_matching import SUBJECTS, country_label
from study_abroad.domain.catalogue_views import TuitionWaiverView
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.sources.scholarship_directory import ReviewedProgrammeScope

BEGINNER_PROMPTS = {
    "i’m not sure where to study. help me choose, one question at a time.",
    "i'm not sure where to study. help me choose, one question at a time.",
    "我还不确定去哪儿留学。请每次问我一个问题，帮我选择。",
}


class Programme(BaseModel):
    name: str
    name_en: str | None = None
    name_zh: str | None = None
    url: HttpUrl | None = None
    source_url: HttpUrl
    checked_on: str | None = None
    applicant_scope: str | None = None
    admissions_note: str | None = None
    campus: str | None = None
    intake: str | None = None
    levels: list[str]
    tuition_waiver: TuitionWaiverView | None = None


class University(BaseModel):
    name: str
    name_zh: str | None = None


class UniversityGroup(BaseModel):
    university: University | None
    matching_programmes: list[Programme]
    matching_programme_count: int


class Award(BaseModel):
    title: str
    university_name: str | None = None
    title_en: str | None = None
    title_zh: str | None = None
    source_url: HttpUrl
    checked_on: str | None
    applicant_scope: str | None
    scope_note: str | None
    award_level: str | None
    call_status: str | None
    closes_on: str | None
    reviewed_programme: ReviewedProgrammeScope | None = None


class Coverage(BaseModel):
    complete: bool


class Page(BaseModel):
    items: list[UniversityGroup | Award]
    as_of: str
    catalogue_coverage: Coverage


class DirectoryOutcome(BaseModel):
    ok: bool
    data: Page | None = None


_DEGREE = {
    "bachelor": ("Bachelor’s", "本科"),
    "master": ("Master’s", "硕士"),
    "phd": ("PhD", "博士"),
}
_LANGUAGE = {
    "english": "英语授课",
    "chinese": "中文授课",
    "japanese": "日语授课",
    "french": "法语授课",
    "german": "德语授课",
}
_SCOPE = {
    "domestic_only": ("Domestic applicants only", "仅限本国申请人"),
    "not_listed_for_international": (
        "Not listed for international applicants",
        "未列入国际学生招生目录",
    ),
    "uk_home_fee_status": ("UK home fee status required", "需符合英国本地学费身份要求"),
    "exchange_only": ("Exchange students only", "仅限交换生"),
}


def _filters(goal: StudyGoal, english: bool) -> str:
    labels = [c if english else country_label(c) for c in goal.country.split(",") if c]
    if goal.school:
        labels.insert(0, goal.school.name if english else goal.school.name_zh or goal.school.name)
    if goal.any_destination:
        labels.append("All destinations" if english else "不限国家")
    labels.extend(_DEGREE[d][not english] for d in goal.degrees)
    for subject in goal.subjects:
        local = next((value for value in SUBJECTS[subject] if not value.isascii()), subject)
        labels.append(subject if english else local)
    labels.extend(
        language.title() if english else _LANGUAGE.get(language, language)
        for language in goal.languages
    )
    if isinstance(goal.budget, int):
        labels.append(f"CNY {goal.budget:,}/year" if english else f"每年 {goal.budget:,} 元")
    if goal.budget == "full":
        labels.append("Full funding needed" if english else "需要全额资助")
    return " · ".join(labels)


def _scope(scope: str | None, english: bool) -> str:
    if not scope:
        return ""
    return _SCOPE.get(scope, (scope, scope))[not english]


def _award(item: Award, as_of: str, english: bool) -> str:
    title = (item.title_en if english else item.title_zh) or item.title
    checked = item.checked_on or ("date unknown" if english else "核对日期未知")
    parts = [f"[{title}]({item.source_url})", ("Checked " if english else "核对日期 ") + checked]
    if programme := item.reviewed_programme:
        parts.append(
            f"[{programme.name}]({programme.url}) · {programme.intake} · "
            + (
                "International bachelor’s, tuition waiver only"
                if english
                else "国际学生本科，仅免学费"
            )
        )
    else:
        parts.extend(filter(None, [_scope(item.applicant_scope, english), item.scope_note]))
        if not item.award_level:
            parts.append("Degree scope unclear" if english else "适用学位待核实")
    if (item.call_status or "").startswith(("closed", "historical", "published_closed")) or (
        item.closes_on and item.closes_on < as_of
    ):
        parts.append("Past call" if english else "往期项目")
    if item.closes_on:
        parts.append(("Award deadline " if english else "奖学金截止 ") + item.closes_on)
    else:
        parts.append("Deadline unknown" if english else "截止日期未知")
    return " · ".join(parts)


def _programme(row: Programme, university: University | None, english: bool) -> str:
    parts = []
    if university:
        parts.append(university.name if english else university.name_zh or university.name)
    name = (row.name_en if english else row.name_zh) or row.name
    parts.append(f"[{name}]({row.source_url})")
    parts.extend(_DEGREE[level][not english] for level in row.levels if level in _DEGREE)
    parts.extend(filter(None, [row.campus, row.intake, _scope(row.applicant_scope, english)]))
    date = row.checked_on or ("date unknown" if english else "日期未知")
    parts.append(("Checked " if english else "核对日期 ") + date)
    if row.tuition_waiver and row.url:
        parts.append(f"[{'Guide' if english else '招生简章'}]({row.url})")
    elif row.admissions_note:
        parts.append(row.admissions_note)
    return " · ".join(parts)


def _next_question(goal: StudyGoal, english: bool) -> str | None:
    if (
        goal.funding
        and goal.budget in (None, "unclear")
        and (not goal.school or (goal.degrees and goal.intake))
    ):
        return (
            "What could you pay per year without an award? Include the currency, or say “not sure”."
            if english
            else "不拿奖学金的话，你每年能负担多少费用？请注明币种，也可以回答“不确定”。"
        )
    if not goal.degrees:
        return (
            "Which degree interests you — bachelor’s, master’s or PhD?"
            if english
            else "你想读本科、硕士还是博士？"
        )
    if goal.school and not goal.intake:
        return "Which year do you plan to start?" if english else "你打算哪一年入学？"
    if goal.school and not goal.subjects:
        return "Which programme interests you?" if english else "你想申请哪个专业？"
    if goal.funding is None:
        return ASK_AWARDS[not english]
    if not goal.subjects:
        return "What would you like to study?" if english else "你想学什么专业？"
    return None


def _next_step(goal: StudyGoal, english: bool) -> str:
    if goal.funding:
        return (
            "Open Explore to compare costs. Check the award rules before applying."
            if english
            else "在探索页对比费用，申请前请核实奖学金规定。"
        )
    return (
        "Open the programme guide to check entry requirements."
        if english
        else "请打开项目官网核实入学要求。"
    )


def _read_reply(message: ToolMessage, goal: StudyGoal | None, english: bool) -> str:
    result = DirectoryOutcome.model_validate_json(message_text(message))
    prefix = DIRECTORY_HEADER[not english]
    page = result.data
    if not result.ok or page is None or not goal:
        return prefix + (
            " I couldn’t load these listings. Try the search again in Explore."
            if english
            else " 目录读取失败，请到探索页重试。"
        )
    lines = [prefix, _filters(goal, english)]
    if not page.catalogue_coverage.complete:
        lines.append("Some sources were unavailable." if english else "部分来源暂时无法读取。")
    if goal.intake:
        lines.append(
            f"Requested intake {goal.intake}. Check it against each listing."
            if english
            else f"目标入学年份为 {goal.intake} 年，请逐项核实招生批次。"
        )
    programmes = [
        (group.university, row)
        for group in page.items
        if isinstance(group, UniversityGroup)
        and (not goal.school or (group.university and group.university.name == goal.school.name))
        for row in group.matching_programmes[:1]
    ]
    awards = [
        item
        for item in page.items
        if isinstance(item, Award) and (not goal.school or item.university_name == goal.school.name)
    ]
    open_scope = [(school, row) for school, row in programmes if not row.applicant_scope]
    programmes = open_scope or programmes
    exact = [item for item in awards if item.reviewed_programme]
    awards = exact or awards
    reviewed = [
        (school, row)
        for school, row in programmes
        if row.tuition_waiver
        and (not goal.intake or goal.intake == (row.intake or "").split("/")[0])
    ]
    comparing = bool(goal.funding or goal.budget is not None)
    question = _next_question(goal, english)
    if question and (programmes or awards):
        lines.insert(1, question)
    if comparing and reviewed:
        estimates = []
        details = []
        for school, row in reviewed:
            details.append(_programme(row, school, english))
            if row.tuition_waiver:
                minimum, example = funding_example(row.tuition_waiver, goal, page.as_of, english)
                estimates.append(minimum)
                details.extend(example)
        lines.append(funding_decision(goal, estimates, english))
        lines.extend(details)
        lines.append(
            "Examples include housing, insurance and the application fee. Food, travel and "
            "other costs are extra. Check the campus, upfront payments and renewal rules."
            if english
            else "示例含住宿、保险和申请费。餐费、交通等另计，请核实校区、预付款及续奖条件。"
        )
    elif programmes:
        if goal.school and not goal.subjects:
            lines.append(
                "Check the admissions guide for your degree and entry year first. "
                "Here’s one example from the directory."
                if english
                else "请先核对目标学位和入学年份对应的招生简章。以下是目录中的一个示例。"
            )
        lines.extend("- " + _programme(row, school, english) for school, row in programmes)
        if comparing:
            lines.append(
                "I couldn’t verify a matching fee and award package for these listings. "
                "Check fees and scholarship terms with each university."
                if english
                else "这些项目尚无可核实的对应费用和奖学金组合，请向学校核实费用及奖学金条件。"
            )
    elif awards:
        lines.extend("- " + _award(item, page.as_of, english) for item in awards)
        lines.append(
            "Verify the exact degree, admission dates and time zone in each guide."
            if english
            else "请在各校简章中核实适用学位、入学申请日期和时区。"
        )
    else:
        lines.append(
            "I found no listings for those filters. Other options may exist. "
            "Which filter can change?"
            if english
            else "目录中没有匹配的项目，其他渠道可能还有选择。你愿意调整哪项筛选条件？"
        )
    lines.append(
        "Current availability and eligibility are unverified. Nothing was saved or started."
        if english
        else "当前是否开放及申请资格均待核实。尚未保存或开始申请。"
    )
    if (programmes or awards) and not question:
        lines.append(_next_step(goal, english))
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
    if not (
        isinstance(latest, HumanMessage)
        or (isinstance(latest, ToolMessage) and latest.name == "explore_catalogue")
    ):
        return None
    text = message_text(latest).strip().casefold() if isinstance(latest, HumanMessage) else ""
    if text.rstrip(".?!。？！") in {
        "show my saved funding comparisons",
        "show my funding comparisons",
        "list saved funding comparisons",
        "查看我的资助比较",
        "查看已保存的资助比较",
    }:
        return ("list_saved_catalogue", {"scope": "funding_comparisons", "limit": 3}), None
    if text in BEGINNER_PROMPTS:
        return None, ASK_COUNTRY[not english]
    if text.rstrip(".?!。？！") in {"can i apply", "am i eligible", "我可以申请吗", "我能申请吗"}:
        return None, (
            "[Offline demo] Eligibility is unconfirmed. Check the programme’s official "
            "entry requirements for your qualification, citizenship and intake. "
            "Nothing was saved or started."
            if english
            else "[离线演示] 申请资格待核实，请根据学校官网核对学历、国籍和入学批次要求。"
            "尚未保存或开始申请。"
        )
    try:
        goal = discovery_goal(messages)
    except UniversityNotRecognized:
        return None, (
            "[Offline demo] I couldn’t match that university in the local directory. "
            "Check its official name or try another spelling in Explore."
            if english
            else "[离线演示] 本地目录中未匹配到这所学校。请核对学校全名，或在探索页尝试其他写法。"
        )
    except UniversityChoiceRequired:
        return None, (
            "[Offline demo] I can check one university at a time. "
            "Which university should I check? Include its full name and country."
            if english
            else "[离线演示] 你想先查哪所大学？请写出学校全名和所在国家。"
        )
    except UniversityIndexUnavailable:
        return None, (
            "[Offline demo] I couldn’t load university names. Try the search again in Explore."
            if english
            else "[离线演示] 暂时无法读取大学名称，请在探索页重试。"
        )
    if isinstance(latest, ToolMessage):
        return None, _read_reply(latest, goal, english)
    if goal:
        if goal.any_destination and not goal.subjects:
            return None, ASK_SUBJECT[not english]
        if not goal.country and not goal.any_destination:
            return None, ASK_COUNTRY[not english]
        return ("explore_catalogue", {"request": goal.query().model_dump(mode="json")}), None
    return None
