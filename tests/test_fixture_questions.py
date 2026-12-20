"""Real offline chat, application records, deadline verification and inquiry handoffs."""

from uuid import UUID, uuid4

import pytest
from deadline_notification_fixtures import data, save_application
from test_browser_workspace import FIXTURES, act, client, create, runtime, view
from test_hit_resume import request

from study_abroad.application.portal_pilot import PortalPilot
from study_abroad.application.runtime import open_workflow

QUESTIONS = {
    "en": (
        "Which deadline is closest?",
        "Please draft an email asking about my application deadline. Do not send anything.",
    ),
    "zh-CN": ("最近的截止日期是哪个？", "请帮我起草一封询问申请截止日期的邮件，不要发送。"),
}


def ask(api, chat, language, question):
    options = {"reply_language": "en"} if language == "en" else {}
    act(api, chat, "message", message=question, **options)
    current = view(api, chat)
    reply = current["messages"][-1]
    assert reply["role"] == "ai"
    assert "task selection" not in reply["text"]
    assert "Explore" not in reply["text"]
    assert "workflow_selection_required" not in reply["text"]
    assert "准备任务" not in reply["text"]
    return reply


@pytest.mark.parametrize("language", QUESTIONS)
def test_empty_and_ambiguous_questions_do_not_pick_an_application(tmp_path, language):
    rt = runtime(tmp_path)
    with client(rt) as api:
        chat = create(api)
        for question in QUESTIONS[language]:
            reply = ask(api, chat, language, question)
            assert ("no saved applications" if language == "en" else "还没有已保存的申请") in reply[
                "text"
            ]
            assert "application_form" not in reply
        save_application(rt)
        with open_workflow(tmp_path, FIXTURES) as workflow:
            PortalPilot(workflow).start(request())
        for question in QUESTIONS[language]:
            reply = ask(api, chat, language, question)
            assert (
                "Choose a saved application" if language == "en" else "选择一份已保存的申请"
            ) in reply["text"]
            assert "application_form" not in reply
            assert view(api, chat)["selected_application_id"] is None


@pytest.mark.parametrize(
    "language, question",
    [
        ("en", "When is the deadline for this application?"),
        ("en", "What is the deadline for this application?"),
        ("zh-CN", "这份申请的截止日期是哪天？"),
        ("en", "When is my application deadline for Manchester?"),
        ("zh-CN", "曼彻斯特大学的申请截止日期是哪天？"),
    ],
)
def test_conversational_deadlines_stay_with_the_selected_application(tmp_path, language, question):
    rt = runtime(tmp_path)
    identifier, _ = save_application(rt)
    with client(rt) as api:
        chat = create(api)
        act(api, chat, "select", application_id=str(identifier))
        reply = ask(api, chat, language, question)
        assert reply["application_form"] == {"application_id": str(identifier), "kind": "deadline"}
        other = (
            "When is my application deadline for Edinburgh?"
            if language == "en"
            else "爱丁堡大学的申请截止日期是哪天？"
        )
        assert "application_form" not in ask(api, chat, language, other)
        if language == "en":
            chester = "When is my application deadline for Chester?"
            assert "application_form" not in ask(api, chat, language, chester)


@pytest.mark.parametrize("language", QUESTIONS)
def test_selected_manchester_questions_use_only_recorded_dates_and_send_nothing(tmp_path, language):
    rt = runtime(tmp_path)
    identifier, source = save_application(rt)
    app = str(identifier)
    deadline, inquiry = QUESTIONS[language]
    with client(rt) as api:
        chat = create(api)
        act(api, chat, "select", application_id=app)
        assert view(api, chat)["workflow_selection_required"]
        unknown = ask(api, chat, language, deadline)
        assert ("No deadline is confirmed" if language == "en" else "尚未确认截止日期") in unknown[
            "text"
        ]
        assert "23:15" not in unknown["text"]
        assert unknown["application_form"] == {"application_id": app, "kind": "deadline"}
        before = data(api.get(f"/api/applications/{app}/gmail"))
        draft = ask(api, chat, language, inquiry)
        assert ("No email has been sent" if language == "en" else "尚未发送任何邮件") in draft[
            "text"
        ]
        assert draft["application_form"] == {"application_id": app, "kind": "inquiry"}
        assert data(api.get(f"/api/applications/{app}/gmail")) == before
        assert [item["role"] for item in view(api, chat)["messages"]] == ["human", "ai"] * 2
        path = f"/api/deadline-notifications/applications/{app}"
        data(
            api.put(
                path,
                json={
                    "expected_version": data(api.get(path))["version"],
                    "evidence_id": str(source.evidence_id),
                    "date": "2026-11-20",
                    "time": "23:15:30",
                    "timezone": "Asia/Shanghai",
                    "applicant_confirmed": True,
                },
            )
        )
        recorded = ask(api, chat, language, deadline)
        assert "2026-11-20 23:15:30+08:00 (Asia/Shanghai)" in recorded["text"]
        assert ("Recheck" if language == "en" else "重新核对") in recorded["text"]
        assert ("has passed" if language == "en" else "日期已过") in recorded["text"]


@pytest.mark.parametrize("language", QUESTIONS)
def test_multiple_applications_keep_deadline_and_inquiry_bound_to_selected_case(tmp_path, language):
    with open_workflow(tmp_path, FIXTURES) as workflow:
        pilot = PortalPilot(workflow)
        admission = pilot.start(request())["application_id"]
        scholarship = pilot.start(request(admission=UUID(admission)))["application_id"]
    rt = runtime(tmp_path)
    deadline, inquiry = QUESTIONS[language]
    with client(rt) as api:
        chat = create(api)
        for app, date, other in (
            (admission, "2027-05-31", "2027-04-20"),
            (scholarship, "2027-04-20", "2027-05-31"),
        ):
            act(api, chat, "select", application_id=app)
            assert not any(item.get("application_form") for item in view(api, chat)["messages"])
            reply = ask(api, chat, language, deadline)
            assert date in reply["text"] and other not in reply["text"]
            assert ("time zone" if language == "en" else "时区仍待核实") in reply["text"]
            assert reply["application_form"] == {"application_id": app, "kind": "deadline"}
            draft = ask(api, chat, language, inquiry)
            assert draft["application_form"] == {"application_id": app, "kind": "inquiry"}
            assert view(api, chat)["selected_application_id"] == app
            assert data(api.get(f"/api/applications/{app}/gmail"))["drafts"] == []


@pytest.mark.parametrize(
    ("language", "question", "expected"),
    [
        ("en", "As a Chinese national, can I apply for the HIT scholarship?", "citizenship"),
        ("zh-CN", "我是中国籍高中生，能申请哈工大国际学生奖学金吗？", "国籍"),
        ("zh-CN", "怎么核实奖学金申请资格？", "确认前请按无资助计算预算"),
        ("en", "How do I compare two programmes?", "prerequisite"),
        ("en", "Delft Computer Science and Engineering tuition and English track?", "€20,563"),
        ("zh-CN", "代尔夫特理工大学计算机科学与工程本科可以全英文上课吗？学费多少？", "全英文"),
        ("en", "Manchester Mechanical Engineering Design fees for 2027?", "£40,300"),
        ("zh-CN", "谢菲尔德高级机械工程硕士雅思要求", "6.5"),
        ("zh-CN", "怎么对比两个项目？", "授课语言"),
        ("en", "How can I ask a potential supervisor about places and funding?", "Unsent"),
        ("zh-CN", "如何向意向导师询问招生名额和经费？仅需草稿。", "未发送"),
    ],
)
def test_general_study_questions_need_no_application(tmp_path, language, question, expected):
    with client(runtime(tmp_path)) as api:
        reply = ask(api, create(api), language, question)
        assert expected in reply["text"]
        assert "application_form" not in reply


@pytest.mark.parametrize(
    ("language", "question"), [("en", "When should I follow up?"), ("zh-CN", "哪天应该跟进？")]
)
def test_follow_up_reads_only_the_selected_application(tmp_path, language, question):
    rt = runtime(tmp_path)
    identifier, _ = save_application(rt)
    with client(rt) as api:
        chat = create(api)
        act(api, chat, "select", application_id=str(identifier))
        missing = ask(api, chat, language, question)
        assert ("No follow-up" if language == "en" else "暂无跟进日期") in missing["text"]
        row, = data(api.get("/api/home/journey"))
        for operation, value in [("applicant_reported", True), ("follow_up", "2099-01-15")]:
            row = data(api.put(
                f"/api/applications/{identifier}/lifecycle",
                json={
                    "action_id": str(uuid4()), "expected_version": row["version"],
                    "operation": operation, "value": value,
                },
            ))
        reply = ask(api, chat, language, question)
        assert "2099-01-15" in reply["text"]
        assert "application_form" not in reply
        assert data(api.get("/api/home/journey"))[0]["version"] == row["version"]



def test_course_guidance_stays_scoped_to_exact_course_degree_and_intake() -> None:
    from study_abroad.application.fixture_course_guidance import course_guidance

    for text in (
        "delft computer science and engineering tuition for 2028",
        "delft computer science and engineering master tuition",
        "delft mechanical engineering tuition",
        "computer science and engineering fees",
    ):
        assert course_guidance(text, True) is None
    reply = course_guidance("delft computer science and engineering english tuition", True)
    assert reply and "English-only" in reply and "€20,563" in reply
    assert "https://www.tudelft.nl/" in reply and "2026-12-20" in reply
