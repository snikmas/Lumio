"""Redact a single review across the current and earlier SQLite graph snapshots."""

from pathlib import Path

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from langgraph.checkpoint.sqlite import SqliteSaver

from study_abroad.agent.chat import ChatError
from study_abroad.domain.json_data import JsonObject


def rewrite_review(
    saver: SqliteSaver,
    sessions: Path,
    identifier: str,
    question_id: str,
    *,
    remove_content: bool,
    legacy_reply_id: str | None,
    receipt: JsonObject | None,
    automatic_title: str | None,
) -> None:
    # Preserve the human turn boundary even when nothing remains visible. Removing
    # that boundary could reactivate a proposal made before the file question.
    def replace(message: BaseMessage) -> BaseMessage | None:
        if isinstance(message, HumanMessage) and message.id == question_id:
            meta = message.additional_kwargs
            if not (
                meta.get("file_review")
                or meta.get("review_receipt")
                or meta.get("review_content_only")
            ):
                raise ChatError("context_conflict", "This message changed. Reload the chat.")
            if remove_content and receipt:
                return HumanMessage(
                    content="Review content removed",
                    id=question_id,
                    additional_kwargs={"file_review_once": True, "review_receipt": receipt},
                )
            if not remove_content and not meta.get("review_receipt"):
                return HumanMessage(
                    content=message.content,
                    id=question_id,
                    additional_kwargs={"file_review_once": True, "review_content_only": True},
                )
            return HumanMessage(
                content="", id=question_id, additional_kwargs={"file_review_once": True}
            )
        if (
            isinstance(message, AIMessage)
            and message.additional_kwargs.get("file_review_once")
            and (
                message.additional_kwargs.get("file_review_question_id") == question_id
                or (
                    legacy_reply_id
                    and message.id == legacy_reply_id
                    and not message.additional_kwargs.get("file_review_question_id")
                )
            )
        ):
            if remove_content:
                return None
            return AIMessage(
                content=message.content,
                id=message.id,
                additional_kwargs={
                    "file_review_once": True,
                    "file_review_question_id": question_id,
                },
            )
        return message

    db = saver.conn
    if remove_content and automatic_title:
        db.execute("ATTACH DATABASE ? AS history_sessions", (str(sessions),))
    # SQLite backups copy unused space on database pages, including old cell data.
    db.execute("PRAGMA secure_delete=ON")
    with db:
        db.execute("BEGIN IMMEDIATE")
        if remove_content and automatic_title:
            db.execute(
                "UPDATE history_sessions.chat_sessions SET title='File review' "
                "WHERE session_id=? AND title=? AND title_source='pending'",
                (identifier, automatic_title),
            )
        # A file turn is written by graph.update_state on the root thread. The
        # messages channel also has a replay log, independent of the snapshots.
        queries = [
            (
                "SELECT rowid,type,checkpoint FROM checkpoints "
                "WHERE thread_id=? AND checkpoint_ns=''",
                "UPDATE checkpoints SET type=?,checkpoint=? WHERE rowid=?",
                True,
            ),
            (
                "SELECT rowid,type,value FROM writes "
                "WHERE thread_id=? AND checkpoint_ns='' AND channel='messages'",
                "UPDATE writes SET type=?,value=? WHERE rowid=?",
                False,
            ),
        ]
        changed = False
        for query, update, snapshot in queries:
            for key, codec, raw in db.execute(query, (identifier,)):
                if question_id.encode() not in raw and not (
                    legacy_reply_id and legacy_reply_id.encode() in raw
                ):
                    continue
                payload = saver.serde.loads_typed((codec, raw))
                if snapshot:
                    if not isinstance(payload, dict) or not isinstance(
                        payload.get("channel_values"), dict
                    ):
                        raise ChatError("session_storage_error", "Unrecognized chat snapshot.")
                    items = payload["channel_values"].get("messages", [])
                else:
                    items = payload
                if not isinstance(items, list) or not all(
                    isinstance(m, BaseMessage) for m in items
                ):
                    raise ChatError("session_storage_error", "Unrecognized chat message format.")
                replaced = [result for m in items if (result := replace(m)) is not None]
                if replaced == items:
                    continue
                if snapshot:
                    payload["channel_values"]["messages"] = replaced
                    changed = True
                else:
                    payload = replaced
                db.execute(update, (*saver.serde.dumps_typed(payload), key))
        if not changed:
            raise ChatError("context_conflict", "This review changed. Reload the chat.")
