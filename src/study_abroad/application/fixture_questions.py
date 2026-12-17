"""Read-only replies for the offline demo's application questions."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from langchain_core.messages import AIMessage

from study_abroad.application.errors import ApplicationNotFound, ApplicationStorageError
from study_abroad.application.hit_portal_route import deadline_sources, provisional_date
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.workflow_policy import deadline_source_needs_review
from study_abroad.domain.academic_display import chinese_name
from study_abroad.domain.models import Application
from study_abroad.domain.workflow import PreparationRecord
from study_abroad.infrastructure.persistence.preparation_workflows import (
    WorkspacePreparationRepository,
)

if TYPE_CHECKING:
    from study_abroad.application.tool_runtime import WorkspaceApplications


def _intent(text: str) -> Literal["inquiry", "deadline"] | None:
    text = text.casefold()
    if re.search(r"\b(?:draft|write|compose)\b|起草|拟一|拟封|写", text) and re.search(
        r"\b(?:e-?mail|inquiry|enquiry)\b|邮件|咨询信|询问信", text
    ):
        return "inquiry"
    if re.fullmatch(
        r"(?:which deadline is (?:the )?closest|(?:what(?:’s|'s| is)|when(?:’s|'s| is)) "
        r"(?:(?:my|the) )?(?:next |closest |application )?deadline"
        r"(?: for (?:this|my|the) application)?|"
        r"最近的截止日期是哪个|(?:这份|我的|本次)?申请什么时候截止|"
        r"(?:最近的|(?:这份|我的|本次)?申请的?)?截止(?:日期|时间)(?:是什么时候|是哪天|是几号)?)",
        text.strip(" .!?。！？"),
    ):
        return "deadline"
    return None


def _deadline(app: Application, state: PreparationRecord, english: bool) -> str:
    if state.deadline is None:
        lead = provisional_date(app)
        if lead:
            return (
                f"The guide lists {lead}. Confirm the closing time and time zone."
                if english
                else f"指南列出的日期为 {lead}，具体截止时间和时区仍待核实。"
            )
        return (
            "No deadline is confirmed. Check the official source for the date, time and time zone."
            if english
            else "尚未确认截止日期。请查阅官方来源，核对日期、时间和时区。"
        )

    date = state.deadline.isoformat(sep=" ")
    if state.deadline_timezone:
        date += f" ({state.deadline_timezone})"
    source = next(
        (s for s in deadline_sources(app) if s.evidence_id == state.deadline_evidence_id), None
    )
    now = datetime.now(UTC)
    parts = [f"The recorded deadline is {date}." if english else f"已记录的截止时间为 {date}。"]
    if state.deadline <= now:
        parts.append("This date has passed." if english else "该日期已过。")
    if state.confirmed_deadline is None or deadline_source_needs_review(state, source, now):
        parts.append("Recheck the official source." if english else "请重新核对官方来源。")
    return (" " if english else "").join(parts)


def application_reply(
    applications: WorkspaceApplications, text: str, selected: str | None, english: bool
) -> AIMessage | None:
    kind = _intent(text)
    qualifier = None
    if kind is None:
        question = text.strip(" .!?。！？")
        if match := re.fullmatch(r"(.+?) for (.{2,100})", question, re.IGNORECASE):
            if _intent(match[1]) == "deadline":
                qualifier = match[2]
        elif match := re.fullmatch(r"([\u4e00-\u9fff]{2,30}?)的?(申请截止.*)", question):
            if _intent(match[2]) == "deadline":
                qualifier = match[1]
        if qualifier:
            kind = "deadline"
    if not kind:
        return None
    try:
        if not selected:
            if not applications.list():
                return AIMessage(
                    content=(
                        "You have no saved applications. Save a programme as an application first."
                        if english
                        else "还没有已保存的申请。请先选择项目并保存申请。"
                    )
                )
            return AIMessage(
                content=(
                    "Choose a saved application under Wren’s name, then ask again."
                    if english
                    else "请在小渡名称下方选择一份已保存的申请，再提问。"
                )
            )
        with WorkspacePreparationRepository(applications).transaction(write=False) as tx:
            app = tx.application(UUID(selected))
            if qualifier:
                institution = app.draft.target.institution or ""
                names = (institution.casefold(), chinese_name(institution).casefold())
                term = qualifier.strip().casefold()
                if term.isascii():
                    matches_school = bool(re.search(rf"\b{re.escape(term)}\b", names[0]))
                else:
                    matches_school = term in (names[1], names[1].removesuffix("大学"))
                if not term or not matches_school:
                    return AIMessage(
                        content=(
                            "Check the institution and select its application before asking again."
                            if english
                            else "请核对学校名称，选择对应的申请后再询问。"
                        )
                    )
            if kind == "deadline":
                answer = _deadline(app, tx.preparation(app.application_id), english)
            else:
                answer = (
                    "Write your inquiry in the local draft form. No email has been sent."
                    if english
                    else "可在本机的咨询邮件表单中起草邮件。尚未发送任何邮件。"
                )
    except (ApplicationNotFound, ApplicationStorageError, PreparationWorkflowError):
        return AIMessage(
            content=(
                "I couldn’t read the application. Check your saved records and try again."
                if english
                else "暂时无法读取申请。请检查已保存的记录后重试。"
            )
        )
    target = app.draft.target
    kind_label = (
        ("Scholarship application" if english else "奖学金申请")
        if app.draft.application_kind == "scholarship"
        else ("Admission application" if english else "入学申请")
    )
    label = " · ".join(
        value if english else chinese_name(value)
        for value in (target.institution, target.programme, kind_label)
        if value
    )
    return AIMessage(
        content=f"{label}\n\n{answer}",
        additional_kwargs={"application_form": {"application_id": selected, "kind": kind}},
    )
