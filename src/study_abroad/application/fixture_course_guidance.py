"""Answer specific course questions from the same dated evidence as the directory."""

import re
from datetime import date
from functools import lru_cache
from importlib.resources import files
from typing import Literal

from pydantic import BaseModel, HttpUrl, TypeAdapter


class _Label(BaseModel):
    en: str
    zh: str


class _Point(_Label):
    topic: Literal["tuition", "language", "requirements", "registration"]
    source: HttpUrl


class _Guide(BaseModel):
    school: _Label
    title: _Label
    intake: str
    level: Literal["bachelor", "master"]
    checked: date
    points: list[_Point]


@lru_cache(maxsize=1)
def _guides() -> list[_Guide]:
    source = files("study_abroad.domain").joinpath("programme_references.json")
    return TypeAdapter(list[_Guide]).validate_json(source.read_bytes())


def course_guidance(question: str, english: bool) -> str | None:
    topics = {
        "tuition": r"tuition|fees?|cost|学费|费用",
        "language": r"english|language|ielts|英语|英文|授课|雅思",
        "requirements": r"requirements?|prerequisite|ielts|entry|雅思|先修|要求|条件",
        "registration": r"deadline|register|registration|studielink|osiris|注册|截止",
    }
    requested = {key for key, pattern in topics.items() if re.search(pattern, question)}
    if not requested:
        return None
    # Never transfer one course's fee across schools, years or degree levels.
    matches = [
        guide
        for guide in _guides()
        if (guide.school.en.casefold() in question or guide.school.zh in question)
        and (guide.title.en.casefold() in question or guide.title.zh in question)
    ]
    if len(matches) != 1:
        return None
    guide = matches[0]
    if set(re.findall(r"20[0-9]{2}", question)) - {guide.intake}:
        return None
    wrong_level = r"master|msc|硕士" if guide.level == "bachelor" else r"bachelor|bsc|本科"
    if re.search(wrong_level + r"|phd|doctoral|博士", question):
        return None
    points = [
        point
        for point in guide.points
        if point.topic in requested
        or (point.topic == "requirements" and "language" in requested and "IELTS" in point.en)
    ]
    if not points:
        return None
    level = "本科" if guide.level == "bachelor" else "硕士"
    header = (
        f"{guide.school.en} · {guide.title.en} · {guide.level}’s · {guide.intake} entry"
        if english
        else f"{guide.school.zh} · {guide.title.zh} · {level} · {guide.intake} 年入学"
    )
    checked = f"Checked {guide.checked}" if english else f"核对日期 {guide.checked}"
    sources = dict.fromkeys(str(point.source) for point in points)
    details = [point.en if english else point.zh for point in points]
    return "\n\n".join([header, *details, checked, *sources])
