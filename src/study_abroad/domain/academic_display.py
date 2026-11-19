"""Chinese display names for public academic records. Original fields remain authoritative."""

import json
import re
from functools import cache
from pathlib import Path


@cache
def _vocabulary(filename: str) -> dict[str, str]:
    return json.loads(Path(__file__).with_name(filename).read_text(encoding="utf-8"))


def academic_names() -> dict[str, str]:
    return _vocabulary("academic_names.zh.json")


def requirement_translations() -> dict[str, str]:
    return _vocabulary("catalogue_requirements.zh.json")


def bilingual_name(value: str | None) -> str:
    if not value:
        return ""
    chinese = academic_names().get(value)
    return f"{chinese}（{value}）" if chinese and chinese != value else value


def intake_label(value: str | None) -> str:
    if not value:
        return "入学时间待确认"
    months = (
        "January February March April May June July August September October November December"
    ).split()
    match = re.fullmatch(r"([A-Za-z]+) (\d{4})", value)
    if match and match[1].title() in months:
        return f"{match[2]}年{months.index(match[1].title()) + 1}月"
    match = re.fullmatch(r"AY\s*(\d{4}/(?:\d{4}|\d{2}))", value, flags=re.I)
    return f"{match[1]} 学年" if match else value


def saved_applications_reply(data: dict) -> str:
    if not data["applications"]:
        return (
            "本机还没有保存的申请。到探索页面选择项目，开始准备并核对预览，就可以保存第一份申请。"
        )
    rows = []
    for row in data["applications"]:
        target = row["target"]
        institution = bilingual_name(target.get("institution")) or "院校待确认"
        fields = (
            f"**{institution}**",
            bilingual_name(target.get("programme")) or "项目待确认",
            intake_label(target.get("intake")),
        )
        rows.append("- " + " · ".join(fields))
    return "\n".join(
        [f"本机已保存 {data['total_count']} 份申请。", *rows, "在「申请」页可以查看完整记录。"]
    )


def catalogue_reply(record: dict) -> str:
    labels = [
        bilingual_name(record.get("target", {}).get("institution")),
        bilingual_name(record["name"]),
    ]
    lines = ["[离线体验] " + " · ".join(filter(None, labels))]
    for requirement in (record.get("catalogue") or {}).get("requirements", []):
        original = requirement["text"]
        translated = requirement_translations().get(original)
        lines.append("- " + (translated or f"要求原文（中文释义待核实）：{original}"))
    if len(lines) == 1:
        lines.append("当前目录没有核对过的具体要求。请查看来源与适用范围。")
    return "\n".join(lines)


def status_reply(data: dict) -> str:
    progress = data["progress"]
    match = re.fullmatch(
        r"Saved preparation; (\d+) of (\d+) supplied initial requirements "
        r"have supported evidence\. "
        r"Applicant fulfilment and submission readiness are unassessed\.",
        progress,
    )
    if match:
        progress = (
            f"已保存申请准备记录，{match[2]} 项初步要求中有 {match[1]} 项有来源支持。"
            "尚未评估材料是否符合要求或能否提交。"
        )
    step = data["next_action"]["description"]
    steps = _vocabulary("status_steps.zh.json")
    next_step = steps.get(
        step, step if re.search(r"[一-鿿]", step) else f"请核对申请记录中的待办事项。原文：{step}"
    )
    return f"{progress}\n下一步：{next_step}"


def clarification_reply(data: dict) -> str:
    fields = data.get("fields", [])
    if data.get("reason") == "scope_conflict":
        if "application_id" in fields:
            return "来源中的项目与已保存的申请不同。请单独核对该来源，或先核实已保存的项目。"
        return (
            "此次核对的范围与已保存的申请不同。请选择单独核对（separate inspection），"
            "或重新核对已保存的范围（recheck saved scope）。"
        )
    questions = []
    if "source_url" in fields:
        questions.append("请提供项目的官方网页链接。")
    if "intake" in fields:
        questions.append(
            "你计划哪一批入学？例如 2027 年 9 月（September 2027）；也可以先按入学时间待定核对。"
        )
    return " ".join(questions) or "请补充申请信息。原始问题：" + data.get("question", "")
