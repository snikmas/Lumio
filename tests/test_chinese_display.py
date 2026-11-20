"""Display translations retain authoritative terms even when a model drops a placeholder."""

import re

import pytest

from study_abroad.infrastructure import chinese_translation as chinese


def test_checked_terms_dates_and_numbers_survive_unreliable_translation(monkeypatch):
    monkeypatch.setattr(chinese, "installed", lambda: True)
    monkeypatch.setattr(chinese, "_load_model", lambda: (None, None))
    monkeypatch.setattr(chinese, "_infer", lambda *_: "参考")
    original = (
        "The University of Manchester requires IELTS 7.0 before 1 January 2027 at 17:00 GMT. "
        "查看 https://example.org/课程?id=12 and `record_123`."
    )
    (translated,) = chinese.translate_display([original])
    for value in (
        "曼彻斯特大学",
        "IELTS",
        "7.0",
        "2027年1月1日",
        "17:00",
        "GMT",
        "https://example.org/课程?id=12",
        "`record_123`",
    ):
        assert value in translated
    assert "The University" not in translated


@pytest.mark.skipif(not chinese.installed(), reason="installed by the local setup command")
def test_installed_pack_translates_previously_unseen_text_and_mixed_script():
    english = "The university offers academic support throughout the semester."
    answer, name, mixed = chinese.translate_display(
        [
            english,
            "MSc in Environmental Economics",
            "请在 15 December 2026 之前提交 Your official academic transcript.",
        ]
    )
    assert "学术支持" in answer and not re.search("[a-z]", answer)
    assert "硕士" in name and "经济" in name
    assert "2026年12月15日" in mixed and "正式成绩单" in mixed
    assert not re.search(r"[\ue000-\uf8ff]", mixed)


def test_negative_submission_date_and_missing_negation(monkeypatch):
    monkeypatch.setattr(chinese, "installed", lambda: True)
    monkeypatch.setattr(chinese, "_load_model", lambda: (None, None))
    monkeypatch.setattr(chinese, "_infer", lambda *_: "可以申请。")
    negative, uncertain = chinese.translate_display(
        ["Please do not submit before 15 December 2026.", "Do not apply without approval."]
    )
    assert negative == "请勿在2026年12月15日之前提交。"
    assert "限制条件需核对" in uncertain and "可以申请" not in uncertain
