"""Read-only replies for the offline demo's application questions."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from langchain_core.messages import AIMessage

from study_abroad.application.errors import ApplicationNotFound, ApplicationStorageError
from study_abroad.application.fixture_course_guidance import course_guidance
from study_abroad.application.hit_portal_route import deadline_sources, provisional_date
from study_abroad.application.home_journey import next_follow_up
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


def _intent(text: str) -> Literal["inquiry", "deadline", "follow_up"] | None:
    text = text.casefold()
    if re.search(r"\b(?:draft|write|compose)\b|起草|拟一|拟封|写", text) and re.search(
        r"\b(?:e-?mail|inquiry|enquiry)\b|邮件|咨询信|询问信", text
    ):
        return "inquiry"
    if re.fullmatch(
        r"when (?:should i|do i|can i|is (?:my|the)(?: next)?) follow[ -]?up(?: date)?"
        r"|(?:我)?(?:哪天|什么时候)(?:应该|该|需要)?跟进|(?:我的)?(?:下次)?跟进日期是(?:哪天|什么时候)",
        text.strip(" .!?。！？"),
    ):
        return "follow_up"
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


def _study_guidance(text: str, english: bool) -> str | None:
    question = text.casefold()
    if answer := course_guidance(question, english):
        return answer
    if re.search(r"supervisor|\bprofessor\b|导师", question) and re.search(
        r"ask|inquir|enquir|draft|询问|草稿|咨询", question
    ):
        return (
            "Unsent example — Dear Professor [name], I study [topic]. Your work on [specific "
            "project] relates to [my research]. Are you accepting students for [intake]? "
            "Could you point me to funding options, eligibility criteria and deadlines?"
            if english
            else "草稿（未发送）——[姓氏]教授您好！我的研究方向是[方向]，与您在[项目]上的工作相关。"
            "请问您[入学时间]是否有招生名额？能否告知可申请的资助、申请条件和截止时间？"
        )
    if re.search(r"scholarship|funding|bursary|奖学金|资助", question) and re.search(
        r"citizen|national|eligib|can i apply|qualify|国籍|中国籍|资格|能申请|能否申请|符合",
        question,
    ):
        return (
            "Eligibility is unconfirmed. Check the official award notice for citizenship, "
            "residency, degree and intake restrictions. An international student award may "
            "exclude domestic applicants. Give the funding office your citizenship, course and "
            "intake and ask for written confirmation. Budget without it until confirmed."
            if english
            else "申请资格尚未确认。请在当期奖学金公告中核对国籍、居住地、学历和入学批次要求。"
            "国际学生奖学金可能不接受本国学生。请向资助部门说明你的国籍、申请项目和入学批次，"
            "并请对方书面确认资格。确认前请按无资助计算预算。"
        )
    if re.search(r"compar|对比|比较|有何不同|区别", question) and re.search(
        r"how (?:do|can|should) i|prerequisite|teaching|怎么|如何|先修|授课|前置课程|教学方式",
        question,
    ) and re.search(r"course|program|prerequisite|teaching|项目|课程|先修|授课", question):
        return (
            "Check each course page for compulsory modules, teaching language and entry "
            "requirements. Match each prerequisite to your transcript. Compare lab hours, project "
            "supervision and how exams and coursework are weighted. Ask admissions if your "
            "degree meets any unclear requirement. This sample cannot verify the course pages."
            if english
            else "分别查看两个项目官网的必修课、授课语言和入学要求，逐项对照成绩单与先修课要求。"
            "再比较实验课时、项目指导方式、考试和课程作业的成绩占比。如不确定学位是否符合条件，请向招生办确认。离线样例无法核实课程网页。"
        )
    return None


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
        guidance = _study_guidance(text, english)
        return AIMessage(content=guidance) if guidance else None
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
            if kind == "follow_up":
                state = tx.preparation(app.application_id)
                date = next_follow_up(state)
                if state.archived or state.lifecycle.result:
                    answer = "This application is closed." if english else "这份申请已结束。"
                elif date:
                    answer = (
                        f"Next recorded follow-up: {date}."
                        if english
                        else f"下次跟进日期：{date}。"
                    )
                else:
                    answer = (
                        "No follow-up is recorded in the application. Check your personal "
                        "dates on Home or record a follow-up in Plan after submitting."
                        if english
                        else "申请记录中暂无跟进日期。请在首页查看个人核对日期，"
                        "或在提交后到申请计划记录跟进日期。"
                    )
            elif kind == "deadline":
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
    if kind == "follow_up":
        return AIMessage(content=f"{label}\n\n{answer}")
    return AIMessage(
        content=f"{label}\n\n{answer}",
        additional_kwargs={"application_form": {"application_id": selected, "kind": kind}},
    )
