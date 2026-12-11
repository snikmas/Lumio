"""Provider errors and retained nullable receipts keep their public behavior."""

import json

import pytest
from test_gmail_pilot import connected, grant

from study_abroad.application.chat_display import chinese_readback
from study_abroad.infrastructure.gmail_provider import GmailError


@pytest.mark.parametrize("expires_in", ["invalid", "3600", True, None])
@pytest.mark.parametrize("operation", ["exchange", "refresh"])
def test_malformed_oauth_expiry_uses_safe_error_and_stops_refresh(
    tmp_path, monkeypatch, expires_in, operation
):
    _, _, pilot, provider, store, now = connected(tmp_path)
    original = getattr(provider, operation)

    def malformed(*args, **kwargs):
        tokens = original(*args, **kwargs)
        tokens["expires_in"] = expires_in
        return tokens

    monkeypatch.setattr(provider, operation, malformed)
    if operation == "exchange":
        pilot.disconnect()
        provider.calls.clear()
        with pytest.raises(GmailError) as error:
            grant(pilot)
        assert pilot.pending is None
        assert store.values == {}
        assert "profile" not in provider.calls
    else:
        for saved in store.values.values():
            saved["expires"] = now[0] - 1
        with pilot.transaction(write=False) as (tx, _):
            meta = tx.get("connection")
        with pytest.raises(GmailError) as error:
            pilot.token(meta)
        assert pilot.status()["state"] == "gmail_reconnect_required"
    assert error.value.code == "gmail_scope_or_grant_mismatch"


@pytest.mark.parametrize(
    ("name", "result", "expected"),
    [
        (
            "preview_preparation",
            {
                "ok": False,
                "kind": "clarification",
                "data": {"application_id": None, "fields": ["source_url", "intake"]},
            },
            "请提供项目的官方网页链接。",
        ),
        (
            "preview_preparation",
            {"ok": False, "error": {"code": "application_not_found"}, "data": None},
            "找不到这份申请。",
        ),
        (
            "preview_preparation",
            {"ok": True, "data": {"draft": {}}, "error": None},
            "核对后可输入「确认保存申请」。",
        ),
    ],
)
def test_nullable_retained_receipts_keep_chinese_readback(name, result, expected):
    previous = {"type": "tool", "data": {"name": name, "content": json.dumps(result)}}
    translated = chinese_readback("[fixture] Previous result", previous, fixture=True)
    assert translated is not None
    assert expected in translated
