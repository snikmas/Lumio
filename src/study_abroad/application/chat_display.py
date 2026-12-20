"""Chinese readback of deterministic replies, including previously saved fixture turns."""

import json

from pydantic import TypeAdapter

from study_abroad.application.readback_views import ReadbackDocument, ReadbackReceipt
from study_abroad.application.session_views import SerializedMessage
from study_abroad.domain.academic_display import (
    ClarificationDisplay,
    SavedApplicationsDisplay,
    StatusDisplay,
    catalogue_reply,
    chinese_name,
    clarification_reply,
    intake_label,
    saved_applications_reply,
    status_reply,
)


def chinese_readback(text: str, previous: SerializedMessage, *, fixture: bool) -> str | None:
    if not isinstance(text, str):
        return None
    if text == "Pending work stopped.":
        return "已停止待处理的任务。"
    if text in {"Stopped before the next model call.", "Stopped before publishing the reply."}:
        return "已停止本次回复。"
    if previous.get("type") != "tool":
        if fixture and text.startswith("[fixture]"):
            if "separate inspection" in text:
                return clarification_reply({"reason": "scope_conflict"})
            return "请先核对项目链接和入学时间。可在「对话详情」中查看离线命令。"
        return None

    try:
        message = previous["data"]
        result = TypeAdapter(ReadbackReceipt).validate_json(
            TypeAdapter(str).validate_python(message["content"])
        )
        name = message.get("name")
        data = result.get("data") or {}
        # Only reinterpret receipts and the offline model's known templates.
        if not result.get("ok"):
            error = result.get("error") or {}
            if fixture or text.startswith((error.get("message") or "\0", f"{error.get('code')}:")):
                if result.get("kind") == "clarification":
                    return clarification_reply(
                        TypeAdapter(ClarificationDisplay).validate_python(data)
                    )
                explanations = {
                    "application_not_found": "找不到这份申请。请重新选择已保存的申请。",
                    "saved_change_confirmation_required": "请先核对本次变更，申请尚未更改。",
                    "document_not_found": "找不到这份文档。请核对文档及其所属申请。",
                    "document_unavailable": "文档原件暂不可用。请恢复或重新登记原件。",
                    "context_conflict": "所选申请已变化。请重新选择申请并读取最新版本。",
                    "application_conflict": "申请记录已更新。请重新读取后核对本次操作。",
                    "outcome_unknown": "操作结果尚未确定。请先查看申请记录和操作回执。",
                    "workflow_selection_required": "请选择要更改的准备任务，或开始新任务。",
                    "target_choice_required": "请先选择要处理的具体申请或准备任务。",
                    "catalogue_reference_read_only": "目录参考仅供查阅。请先选择要更改的申请。",
                    "preparation_review_required": "请先核对研究预览，再确认是否保存申请。",
                }
                return explanations.get(
                    error.get("code", ""), "本次操作未完成。请展开原始回复查看原因。"
                )
        elif name in {"update_preferences", "forget_preferences"} and text.startswith(
            "Proposed preference change: "
        ):
            labels = {
                "degree_goal": "学位目标",
                "subject_goal": "学科目标",
                "destinations": "目的地",
                "intake_goal": "入学时间",
                "study_preferences": "学习偏好",
                "budget": "预算",
            }
            patch = data["proposal"]["patch"]
            lines = []
            for key, value in patch.items():
                if key == "degree_goal" and isinstance(value, str):
                    value = {"phd": "博士", "master": "硕士", "bachelor": "本科"}.get(value, value)
                if isinstance(value, list):
                    value = "、".join(str(v) for v in value)
                if isinstance(value, dict):
                    value = json.dumps(value, ensure_ascii=False)
                lines.append(f"- {labels.get(key, key)}：{value or '未设置'}")
            return "\n".join(["建议修改以下偏好：", *lines])
        elif name == "research_job" and text.startswith(("Research job ", "Application saved: ")):
            if data.get("application_id"):
                return f"已保存申请，记录编号为 {data['application_id']}。"
            states = {
                "queued": "排队中",
                "running": "进行中",
                "completed": "已完成",
                "failed": "失败",
                "cancelled": "已取消",
                "interrupted": "已中断",
                "awaiting_clarification": "等待补充信息",
            }
            state = states.get(data.get("state", ""), data.get("state") or "待核对")
            note = (
                " 已发出的请求可能仍会完成，后续结果不会自动发布。"
                if data.get("dispatched_work_may_finish")
                else ""
            )
            return f"研究任务状态：{state}。前往探索页查看进度，核对预览后可保存为申请。{note}"
        elif name == "catalogue_bookmark" and text == "Saved catalogue action completed.":
            return "收藏操作已完成。"
        elif name in {
            "attach_application_document",
            "refresh_saved_requirements",
        } and text.startswith("Application "):
            if name == "attach_application_document":
                return (
                    f"已将文档关联到申请（申请版本 {data['application_version']}）。"
                    "仍需核对文档是否符合要求。"
                )
            return (
                f"已重新核对并保存申请要求（申请版本 {data['application_version']}）。"
                "资格和材料仍需确认。"
            )
        elif fixture:
            if name == "list_applications" and text.startswith(("本机", "[fixture]")):
                return saved_applications_reply(
                    TypeAdapter(SavedApplicationsDisplay).validate_python(data)
                )
            if name == "get_catalogue_detail" and text.startswith("[离线体验]"):
                return catalogue_reply(data["record"])
            if name == "get_application_status":
                return status_reply(TypeAdapter(StatusDisplay).validate_python(data))
            if text.startswith("[fixture]") and name in {
                "inspect_programme",
                "preview_preparation",
            }:
                target = (data.get("draft") or {}).get("target") or {}
                context = data.get("context") or {}
                parts = [
                    chinese_name(target.get("institution")),
                    chinese_name(target.get("programme")),
                    intake_label(context.get("requested_intake") or target.get("intake")),
                ]
                title = " · ".join(filter(None, parts))
                note = " 这是一份暂定预览。" if context.get("provisional") else ""
                return f"准备预览：{title}。{note} 核对后可输入「确认保存申请」。"
            if text.startswith("[fixture]"):
                if name == "save_application":
                    return "已保存申请，可在「申请」页查看。"
                if name == "get_application":
                    target = (
                        data.get("application", {}).get("draft") or data.get("draft") or {}
                    ).get("target", {})
                    title = " · ".join(
                        filter(
                            None,
                            (
                                chinese_name(target.get("institution")),
                                chinese_name(target.get("programme")),
                            ),
                        )
                    )
                    if title:
                        return "已保存的申请：" + title
                if name in {"list_application_documents", "get_document_metadata"}:
                    kinds = {
                        "identity": "身份证明",
                        "transcript": "成绩单",
                        "language_test": "语言成绩",
                        "statement": "个人陈述",
                        "cv": "简历",
                        "other": "其他材料",
                    }
                    rows = (
                        data["documents"]
                        if name == "list_application_documents"
                        else [TypeAdapter(ReadbackDocument).validate_python(data)]
                    )
                    lines = [
                        f"{kinds.get(row['kind'], '文档')} · 版本 {row['document_version']} · "
                        + ("已关联" if row["association"] == "attached" else "未关联")
                        for row in rows
                    ]
                    if name == "list_application_documents":
                        lines.insert(0, f"这份申请已关联 {data['total_count']} 份文档。")
                    return "\n".join(lines)
                if name == "preparation_workflow" and "workflows" in data:
                    tasks = [
                        " / ".join(chinese_name(part) for part in row["label"].split(" / "))
                        for row in data["workflows"]
                    ]
                    return "\n".join([f"本页有 {len(tasks)} 项准备任务。", *tasks])
                return "已读取操作结果。请展开原始回复查看明细。"
    except (AttributeError, KeyError, TypeError, ValueError):
        # An old or incomplete receipt must remain readable as it was recorded.
        return None
    return None
