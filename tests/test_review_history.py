"""Review history changes only after a separate, current confirmation for each part."""

from uuid import uuid4

import pytest
from test_browser_workspace import act, client, create, runtime, view
from test_file_review import QUESTION, review, upload


def _add(c, rt, chat, reference, text=QUESTION):
    act(
        c,
        chat,
        "message",
        message=text,
        reply_language="en",
        file_review=review(rt.route, [reference]),
    )
    question, reply = view(c, chat)["messages"][-2:]
    return f"/api/chats/{chat}/file-reviews/{question['id']}", reply["text"]


def _removal(preview, part):
    return {"part": part, "confirmed": True, "revision": preview["revision"]}


def _history(rt, chat):
    with rt._checkpointer() as saver:
        return b"".join(
            row[0]
            for row in saver.conn.execute(
                "SELECT checkpoint FROM checkpoints WHERE thread_id=? "
                "UNION ALL SELECT value FROM writes WHERE thread_id=?",
                (chat, chat),
            )
        )


@pytest.mark.parametrize("first", ["content", "receipt"])
def test_review_export_and_separate_removals_first_or_last(tmp_path, first):
    rt = runtime(tmp_path)
    ref = upload(rt)
    with client(rt) as c:
        chat, other = create(c), create(c)
        path, answer = _add(c, rt, chat, ref)
        other_path, _ = _add(c, rt, other, ref)
        assert QUESTION not in view(c, chat)["title"]
        assert c.get(path.replace(chat, other)).status_code == 404
        act(c, chat, "message", message="list")
        remaining = view(c, chat)["messages"][2:]
        preview = c.get(path).json()["data"]
        assert preview["receipt"]["versions"] == [1] and preview["receipt"]["reply_recorded"]
        assert preview["question"] == QUESTION and preview["reply"] == answer
        assert preview["dependencies"]["originals"] == 1
        assert "private-name" not in str(preview)
        body = _removal(preview, first)
        assert c.post(path + "/remove", json={**body, "confirmed": False}).status_code == 409
        assert c.post(path + "/remove", json={**body, "confirmed": 1}).status_code == 422
        assert c.post(path + "/remove", json={**body, "part": "both"}).status_code == 422
        assert c.post(other_path + "/remove", json=body).status_code == 409
        assert c.post(path + "/remove", json=body).status_code == 200
        assert c.post(path + "/remove", json=body).status_code == 409
    rt = runtime(tmp_path)
    with client(rt) as c:
        preview = c.get(path).json()["data"]
        data = _history(rt, chat)
        messages = view(c, chat)["messages"]
        if first == "content":
            assert QUESTION.encode() not in data and answer.encode() not in data
            assert preview["question"] is None and preview["reply"] is None
            assert preview["receipt"]["destination"] == "fixture"
            assert messages[0]["review_history"] == "receipt"
            assert messages[1:] == remaining
            second = "receipt"
        else:
            assert preview["question"] == QUESTION and preview["reply"] == answer
            assert preview["receipt"] is None
            assert messages[0]["review_history"] == "content"
            assert messages[2:] == remaining
            second = "content"
        assert ref["document_id"].encode() not in data
        assert c.post(path + "/remove", json=_removal(preview, second)).status_code == 200
        assert c.get(path).status_code == 404
        assert c.get(other_path).json()["data"]["question"] == QUESTION
        assert view(c, chat)["messages"] == remaining
        assert QUESTION.encode() not in _history(rt, chat)
        assert answer.encode() not in _history(rt, chat)
        assert c.get("/api/documents").json()["data"][0]["document_id"] == ref["document_id"]
        act(c, chat, "message", message="list")
        assert len(view(c, chat)["messages"]) > len(remaining)


def test_stale_preview_and_legacy_question_title(tmp_path):
    rt = runtime(tmp_path)
    ref = upload(rt)
    with client(rt) as c:
        chat = create(c)
        path, _ = _add(c, rt, chat, ref)
        with rt.store.connection() as db:
            db.execute(
                "UPDATE chat_sessions SET title=?,title_source='pending' WHERE session_id=?",
                (QUESTION, chat),
            )
        preview = c.get(path).json()["data"]
        assert preview["dependencies"]["automatic_title"]
        next_path, _ = _add(c, rt, chat, ref, "Review a second time")
        assert c.post(path + "/remove", json=_removal(preview, "content")).status_code == 409
        new = c.get(path).json()["data"]
        assert c.post(path + "/remove", json=_removal(new, "content")).status_code == 200
        assert view(c, chat)["title"] == "File review"
        assert c.get(next_path).json()["data"]["question"] == "Review a second time"
        assert c.get(path.rsplit("/", 1)[0] + "/" + str(uuid4())).status_code == 404
