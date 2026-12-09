"""Synthetic provider event framing and local-only safety; no live model calls."""

import json
import tempfile

from study_abroad.infrastructure.local_activity import (
    MAX_SUMMARY_DISPLAY,
    MAX_SUMMARY_FRAME,
    JsonlSummaryReader,
    SummaryObserver,
    observe_activity,
)


def test_jsonl_summary_reader_handles_partial_utf8_and_skips_oversize_frames():
    observed = []
    with observe_activity(observed.append, summaries=True), tempfile.TemporaryFile() as stream:
        summary = SummaryObserver("synthetic", "Provider reasoning summary")
        reader = JsonlSummaryReader(summary)
        event = (
            json.dumps(
                {
                    "type": "item.completed",
                    "item": {"id": "first", "type": "reasoning", "text": "Public 摘要"},
                },
                ensure_ascii=False,
            ).encode()
            + b"\n"
        )
        split = event.index("摘".encode()) + 1
        stream.write(event[:split])
        stream.flush()
        reader.drain(stream)
        assert observed == []
        stream.write(event[split:])
        stream.flush()
        reader.drain(stream)
        assert observed[0]["text"] == "Public 摘要"
        # Oversize and invalid frames cannot corrupt the next recognized frame.
        stream.write(b"x" * (MAX_SUMMARY_FRAME + 1) + b"\nnot-json\n[]\n")
        stream.write(event.replace(b"first", b"second"))
        stream.flush()
        reader.drain(stream)
        summary.finish()
    assert [e["text"] for e in observed] == ["Public 摘要", "Public 摘要"]


def test_summary_stream_redacts_split_credentials_and_uses_authoritative_final():
    observed = []
    with observe_activity(observed.append, summaries=True):
        summary = SummaryObserver("synthetic", "Provider-returned reasoning")
        summary.publish(0, "Public line\npassword=split", final=False)
        summary.publish(0, "Public line\npassword=split-secret\nnext\x1b\r\u202e", final=False)
        summary.publish(0, "Final public line\npassword=split-secret\nnext\x1b\r\u202e")
        summary.publish(0, "duplicate must be ignored")
        summary.finish()
    assert observed[0]["text"] == "Public line\n"
    assert observed[-1]["phase"] == "finish"
    assert observed[-1]["text"].startswith("Final public line")
    raw = json.dumps(observed, ensure_ascii=False)
    assert "split-secret" not in raw and "password=" not in raw
    assert "duplicate" not in raw and "[REDACTED]" in raw
    assert all(c not in raw for c in ("\x1b", "\r", "\u202e"))
    assert "\\\\u001b" in raw and "\\\\u202e" in raw


def test_summary_display_is_bounded_and_final_slots_survive_update_flood():
    observed = []
    with observe_activity(observed.append, summaries=True):
        summary = SummaryObserver("synthetic", "Provider reasoning summary")
        for i in range(100):
            summary.publish(0, f"Public update {i}\n", final=False)
        summary.publish(0, "Authoritative final")
        for i in range(1, 100):
            summary.publish(i, "\x1b" * 30000)
        summary.finish()
    assert any(e["text"] == "Authoritative final" and e["phase"] == "finish" for e in observed)
    assert len(observed) <= 32
    assert sum(len(e["text"]) for e in observed) <= 2 * MAX_SUMMARY_DISPLAY
    assert all(len(e["text"]) <= 6000 for e in observed)
    assert all("\x1b" not in e["text"] for e in observed)
    assert any("[truncated]" in e["text"] for e in observed)


def test_unfinished_private_key_is_redacted_and_observation_is_opt_in():
    observed = []
    with observe_activity(observed.append):
        summary = SummaryObserver("synthetic", "Provider summary")
        summary.publish(0, "not captured")
        summary.finish()
    assert observed == []
    with observe_activity(observed.append, summaries=True):
        summary = SummaryObserver("synthetic", "Provider summary")
        summary.publish(
            0, "Public\n-----BEGIN PRIVATE KEY-----\nsynthetic-key-material\n", final=False
        )
        summary.finish()
    assert "synthetic-key-material" not in json.dumps(observed)
    assert observed[0]["text"] == "Public\n[REDACTED]"
