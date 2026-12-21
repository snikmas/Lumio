"""Read-only, turn-local discovery filters for the offline assistant."""

import re
from dataclasses import dataclass, replace
from decimal import Decimal
from functools import cache
from typing import Literal

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from study_abroad.agent.directory_tools import DirectoryQuery
from study_abroad.agent.message_content import message_text
from study_abroad.application.catalogue_matching import (
    COUNTRIES,
    SUBJECTS,
    UNIVERSITY_ALIASES,
    country_key,
    search_key,
)
from study_abroad.application.programme_filters import programme_languages
from study_abroad.infrastructure.sources.maintained_catalogue import universities

type Degree = Literal["bachelor", "master", "phd"]
type Budget = int | Literal["full", "unclear", "unknown"]

ASK_COUNTRY = (
    "[Offline demo] Which country would you like to study in?",
    "[离线演示] 你想去哪个国家留学？",
)
ASK_AWARDS = ("Would you like to find scholarships?", "你想继续寻找奖学金吗？")
DIRECTORY_HEADER = ("[Offline demo · indexed sources]", "[离线演示 · 本地来源记录]")
ASK_SUBJECT = (
    "[Offline demo] We can search across countries. What would you like to study?",
    "[离线演示] 暂时不用选国家。可以在探索页打开「大学」，按目标学位和学科筛选本地项目。"
    "你想学什么专业？",
)
_DEGREES: dict[Degree, str] = {
    "bachelor": r"\b(?:bachelor(?:'s|s)?|undergrad(?:uate)?s?|bsc|beng)\b|本科|学士",
    "master": r"\b(?:master(?:'s|s)?|msc|meng)\b|硕士|读研",
    "phd": r"\b(?:ph\.?d|doctorate|doctoral)\b|博士|读博",
}
_COUNTRY = {search_key(alias): values[0] for values in COUNTRIES.values() for alias in values}
_SUBJECT = {
    search_key(alias): name for name, aliases in SUBJECTS.items() for alias in (name, *aliases)
}
_SUBJECT["计算机"] = "Computer Science"


def _aliases(options: dict[str, str]) -> re.Pattern[str]:
    # Prefer the complete subject (e.g. data science) over embedded general terms.
    names = "|".join(re.escape(name) for name in sorted(options, key=len, reverse=True))
    return re.compile(rf"(?<![a-z])(?:{names})(?![a-z])")


class UniversityChoiceRequired(Exception):
    """A single Explore search cannot express the named alternatives."""


class UniversityNotRecognized(Exception):
    """An explicit school target must not be discarded in a wider search."""


class UniversityIndexUnavailable(Exception):
    """The local university name index could not be loaded."""


@dataclass(frozen=True)
class School:
    name: str
    name_zh: str | None
    country: str


@cache
def _schools() -> tuple[re.Pattern[str], dict[str, set[School]]]:
    try:
        profiles = universities()
    except (OSError, ValueError) as error:
        raise UniversityIndexUnavailable from error
    names: dict[str, set[School]] = {}
    for profile in profiles:
        school = School(profile.name, profile.name_zh, profile.country)
        aliases = [
            profile.name.removeprefix("The "),
            profile.name,
            profile.name_zh,
            *profile.aliases,
            *UNIVERSITY_ALIASES.get(profile.name, ()),
        ]
        # Shorten only a distinct name confirmed by the university's own domain.
        short = profile.name.removesuffix(" University")
        domain_labels = {domain.partition(".")[0] for domain in profile.official_domains}
        if (
            short != profile.name
            and short.isalpha()
            and short != profile.city
            and short.casefold() in domain_labels
        ):
            aliases.append(short)
            if profile.name_zh:
                aliases.append(profile.name_zh.removesuffix("大学"))
        for alias in aliases:
            if alias and not any(c.isdigit() for c in alias):
                names.setdefault(search_key(alias).replace("’", "'"), set()).add(school)
    pattern = "|".join(
        rf"(?<![a-z]){re.escape(name)}(?![a-z])" if name.isascii() else re.escape(name)
        for name in sorted(names, key=len, reverse=True)
    )
    return re.compile(pattern), names


_UNMATCHED_TARGET = re.compile(
    r"\b(?:university|institute|college) of [a-z]|"
    r"(?:^(?!find |show |list |recommend |suggest |help |i |we |can |is |are |how )|"
    r"\b(?:apply to|applying to|switch to|go to|study at|attend|at|considering) )"
    r"(?!(?:the |an? |any |some |which |what ))[a-z][a-z'-]+(?: [a-z'-]+){0,3} "
    r"(?:university|college|institute)\b|"
    r"(?:^(?!我|帮我|请|推荐)|申请|就读于|报考|换成|目标是|想去)(?![哪一这那该某])"
    r"[\u4e00-\u9fff]{2,12}(?<![的所上读找在个])(?:大学|学院)"
)
_CURRENT_ENROLMENT = re.compile(
    r"\bi(?:'m| am)? (?:currently )?(?:study|studying|studied|enrolled) at\b|"
    r"\bi (?:graduated|am graduating) from\b|(?:目前|现在)?就读于|毕业于"
)


def _named_school(text: str) -> tuple[School | None, str]:
    pattern, names = _schools()
    matches = list(pattern.finditer(text))
    remaining = pattern.sub(" ", text).strip()
    if _UNMATCHED_TARGET.search(remaining):
        raise UniversityNotRecognized
    if not matches:
        return None, text
    candidates = {school for match in matches for school in names[match[0]]}
    if len(candidates) != 1:
        raise UniversityChoiceRequired
    if _CURRENT_ENROLMENT.search(text):
        return None, ""
    if re.search(r"\b(?:don't|wouldn't) want\b|不想申请", remaining):
        return None, ""
    location = country_key(remaining.strip(" ,、()")) in COUNTRIES
    if (
        remaining
        and not location
        and not _FUNDING.search(remaining)
        and not re.search(
            r"\b(?:apply|applying|admissions?|study|studying|attend|get into|go to|considering|"
            r"target|instead|what about|how about|programmes?|programs?|courses?|scholarships?|"
            r"bachelor|master|phd|undergraduate|intake|requirements?)\b"
            r"|申请|报考|就读|想去|想上|想读|考虑|目标|换成|入学|本科|硕士|博士|奖学金|专业|项目",
            remaining,
        )
    ):
        return None, ""
    return candidates.pop(), remaining


_COUNTRIES = _aliases(_COUNTRY)
_SUBJECTS = _aliases(_SUBJECT)
_FUNDING = re.compile(
    r"\b(?:scholarships?|grants?|bursar(?:y|ies)|funding|funded|financial aid|awards?)\b"
    r"|奖学金|奖助学金|资助|全奖|助学金"
)
_DECLINE = re.compile(
    r"\b(?:no|without|don't need|do not need|don't want)\s+(?:a |any )?(?:scholarship|funding)"
    r"|(?:不要|不需要|不考虑|不找)(?:奖学金|资助)|(?:self[- ]funded|自费)"
)
_YES = re.compile(
    r"(?:yes|yeah|sure|yep|ok(?:ay)?)(?:,? please)?|好(?:的|啊)?|可以|是(?:的)?|要|想|需要"
)
_NO = re.compile(r"no(?:,? thanks)?|不用了?|不要|不需要|不想")
_NUMBER = r"(?<![\d.,])\d{1,9}(?:,\d{3})*(?:\.\d{1,2})?\s*[k万]?(?!\d|[.,]\d)"
_MONEY = re.compile(
    rf"(?:\b(?:cny|rmb)|人民币)\s*({_NUMBER})|({_NUMBER})\s*(?:cny|rmb|yuan|元|人民币)"
)
_YEARLY = re.compile(
    r"\b(?:yearly|annual(?:ly)?|per year|a year|each year)\b|/\s*year|每年|一年|年预算|/年"
)


def _budget(text: str) -> Budget | None:
    if re.search(r"full(?:y)?[- ](?:fund(?:ing|ed)|scholarships?)|全额资助|全额奖学金|全奖", text):
        return "full"
    if text in {
        "not sure",
        "i'm not sure",
        "i am not sure",
        "unknown",
        "skip",
        "i don't know",
        "不确定",
        "我不确定",
        "不知道",
        "跳过",
    }:
        return "unknown"
    values = list(_MONEY.finditer(text))
    if not values and not re.search(r"\bbudget\b|预算|\b(?:usd|gbp|eur)\b|[$€£¥]", text):
        return None
    if (
        len(values) != 1
        or not _YEARLY.search(text)
        or re.search(
            r"\b(?:total|month|tuition only|usd|gbp|eur)\b|[$€£]"
            r"|每月|总预算|只算学费|美元|日元|欧元",
            text,
        )
        or len(re.findall(_NUMBER, re.sub(r"\b20[2-9]\d\b", "", text))) != 1
    ):
        return "unclear"
    raw = (values[0][1] or values[0][2]).replace(",", "").strip()
    multiplier = 10_000 if raw.endswith("万") else 1000 if raw.endswith("k") else 1
    amount = Decimal(raw.rstrip("万k")) * multiplier
    return int(amount) if amount == int(amount) and amount <= 1_000_000_000 else "unclear"


def _languages(text: str) -> tuple[str, ...]:
    # Avoid inferring the language of instruction from a nationality or test score.
    explicit = (
        re.fullmatch(r"[a-z]+|英文|英语|中文|汉语", text)
        or re.search(r"\btaught\b|\bin [a-z]+$|\bmedium\b|授课|教学|全英", text)
        or re.search(r"\benglish\b|英文|英语", text)
        and not re.search(r"\b(?:speak|ielts|test|score|citizen|native)\b|成绩|雅思|水平", text)
    )
    if not explicit:
        return ()
    if text == "cn":
        return ()
    return tuple(sorted(programme_languages([text.replace("全英", "英文")])))


@dataclass(frozen=True)
class StudyGoal:
    country: str = ""
    school: School | None = None
    any_destination: bool = False
    degrees: tuple[Degree, ...] = ()
    subjects: tuple[str, ...] = ()
    languages: tuple[str, ...] = ()
    funding: bool | None = None
    budget: Budget | None = None
    intake: str | None = None

    def query(self) -> DirectoryQuery:
        # Award-level filters cannot enforce a subject or teaching language.
        # Use the programme search for those, then show only its own linked terms.
        awards = self.funding and not (self.subjects or self.languages or self.budget is not None)
        levels: list[Literal["bachelor", "postgraduate"]] = []
        if awards:
            if "bachelor" in self.degrees:
                levels.append("bachelor")
            if any(degree != "bachelor" for degree in self.degrees):
                levels.append("postgraduate")
        return DirectoryQuery(
            tab="scholarships" if awards else "universities",
            query=self.school.name if self.school else "",
            country=self.country,
            degrees=list(self.degrees),
            subjects=list(self.subjects),
            languages=list(self.languages),
            award_levels=levels,
            limit=3,
        )


def _refine(text: str, goal: StudyGoal, asked_awards: bool) -> StudyGoal | None:
    text = text.rstrip(".?!。？！ ")
    text = search_key(re.sub(r"\bUS\b", "USA", text)).replace("’", "'")
    if re.search(
        r"https?://|^/|^(?:inspect|status|save|preview|portal-review)\b|"
        r"^(?:list|get)(?:$| (?:my |saved )?applications?\b| [0-9a-f-]{36}$)",
        text,
    ):
        return None
    if asked_awards and _NO.fullmatch(text):
        return replace(goal, funding=False)
    if asked_awards and _YES.fullmatch(text.split(",", 1)[0]):
        goal = replace(goal, funding=True)
        if _YES.fullmatch(text):
            return goal
    text = re.split(r"\binstead of\b|而不是", text, maxsplit=1)[0]
    school, text = _named_school(text)
    anywhere = re.search(
        r"\b(?:anywhere|any country|across countries|no country|"
        r"haven't (?:picked|chosen) a country)\b"
        r"|还没选国家|没想好去哪个国家|不限国家|哪个国家都行",
        text,
    )
    countries = list(
        dict.fromkeys(
            _COUNTRY[m[0]]
            for m in _COUNTRIES.finditer(text)
            if not text[: m.start()].endswith(("from ", "来自"))
            and not text[m.end() :].startswith(("籍", "人"))
        )
    )
    if not school and not countries and (aliases := COUNTRIES.get(country_key(text))):
        countries = [aliases[0]]
    target = school or goal.school
    if target:
        if countries and countries != [target.country]:
            raise UniversityChoiceRequired
        if not goal.school and goal.country and target.country not in goal.country.split(","):
            raise UniversityChoiceRequired
    degrees = tuple(degree for degree, pattern in _DEGREES.items() if re.search(pattern, text))
    subjects = tuple(dict.fromkeys(_SUBJECT[m[0]] for m in _SUBJECTS.finditer(text)))
    languages = _languages(text)
    budget = _budget(text)
    intake = re.search(r"(?<!\d)20[2-9]\d(?![\d,]\d|[k万])", text)
    decline = bool(_DECLINE.search(text))
    funding = bool(_FUNDING.search(text))
    if (
        len(subjects) > 10
        or re.search(r"\b(?:not|except|exclude|excluding|avoid)\b|不要|不想|不考虑|不是|排除", text)
        and not decline
        and budget != "unknown"
        or not (
            school
            or countries
            or anywhere
            or degrees
            or subjects
            or languages
            or funding
            or decline
            or budget is not None
            or intake
        )
    ):
        return None
    destination = ",".join(countries) or ("" if anywhere else goal.country)
    return StudyGoal(
        country=target.country if target else destination,
        school=target,
        any_destination=not (target or countries) and (bool(anywhere) or goal.any_destination),
        degrees=degrees or goal.degrees,
        subjects=subjects or goal.subjects,
        languages=languages or goal.languages,
        funding=False if decline else True if funding or budget == "full" else goal.funding,
        budget=budget if budget is not None else goal.budget,
        intake=intake[0] if intake else goal.intake,
    )


def _asked_about_awards(reply: str) -> bool:
    lines = reply.splitlines()
    # Older replies put the question last. A listing can quote the same words.
    return (
        len(lines) >= 2
        and lines[0] in DIRECTORY_HEADER
        and (lines[1] in ASK_AWARDS or lines[-1] in ASK_AWARDS)
    )


def discovery_goal(messages: list[BaseMessage]) -> StudyGoal | None:
    """Reuse only consecutive discovery turns in the current, bounded chat context."""
    turns: list[tuple[str, bool]] = []
    for index in range(len(messages) - 1, -1, -1):
        human = messages[index]
        if not isinstance(human, HumanMessage):
            continue
        previous = messages[index - 1] if index else None
        continuing = isinstance(previous, AIMessage) and (
            previous.additional_kwargs.get("explore_filters")
            or message_text(previous) in ASK_COUNTRY
            or message_text(previous) in ASK_SUBJECT
        )
        turns.append(
            (
                message_text(human),
                bool(continuing and previous and _asked_about_awards(message_text(previous))),
            )
        )
        if not continuing:
            break
    goal: StudyGoal | None = None
    for text, asked_awards in reversed(turns):
        goal = _refine(text, goal or StudyGoal(), asked_awards)
    return goal
