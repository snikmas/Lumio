"""Offline Chinese display translations. The original text stays in its source record."""

import calendar
import re
import sys
from collections.abc import Sequence
from functools import cache
from pathlib import Path
from threading import Lock
from typing import Protocol

from study_abroad.domain.academic_display import academic_names


class TranslationResult(Protocol):
    @property
    def hypotheses(self) -> list[list[str]]: ...


class TranslationModel(Protocol):
    def translate_batch(
        self, source: list[list[str]], *, beam_size: int, max_decoding_length: int
    ) -> Sequence[TranslationResult]: ...


class Tokenizer(Protocol):
    def encode(self, text: str, *, out_type: type[str]) -> list[str]: ...


MODEL_DIR = Path(sys.prefix) / "share" / "zhidu" / "translate-en_zh-1_9"
_MODEL_LOCK = Lock()
# Match verbatim tokens before natural-language text, including Chinese in a URL.
_MONTHS = {month: i for i, month in enumerate(calendar.month_name) if month}
_MONTH_PATTERN = "|".join(_MONTHS)
_DATE = re.compile(
    rf"\b(?:(\d{{1,2}}) ({_MONTH_PATTERN})|({_MONTH_PATTERN})(?: (\d{{1,2}}),?)?) (\d{{4}})\b",
    re.IGNORECASE,
)


def _calendar_date(match: re.Match[str]) -> str:
    day = match[1] or match[4]
    month = _MONTHS[(match[2] or match[3]).title()]
    return f"{match[5]}年{month}月" + (f"{int(day)}日" if day else "")


_VERBATIM = re.compile(
    r"(https?://[^\s<>`，。；）】]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|"
    r"`[^`\n]*`|<[^>\n]+>|\b[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\b|"
    r"\b\w+(?:_\w+)+\b|\b[A-Za-z]+-[0-9]+\b|[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+|\n+)"
)
_NUMERIC = re.compile(r"\d+(?:[.,:/–-]\d+)*")
_GLOSSARY = {
    **academic_names(),
    "official academic transcript": "正式成绩单",
    "academic transcript": "成绩单",
    "entry requirements": "入学要求",
    "admission requirements": "录取要求",
    "letters of recommendation": "推荐信",
    "saved programme": "已保存的项目",
    "programme": "项目",
    "transcript": "成绩单",
    "Please check": "请核对",
    "Your": "你的",
}
_TERMS = re.compile(
    r"(?<![a-zA-Z])(?:"
    + "|".join(map(re.escape, sorted(_GLOSSARY, key=len, reverse=True)))
    + r")(?![a-zA-Z])"
)


def installed() -> bool:
    return all(
        (MODEL_DIR / name).is_file() and (MODEL_DIR / name).stat().st_size > 0
        for name in (
            "model/model.bin",
            "model/config.json",
            "model/shared_vocabulary.json",
            "sentencepiece.model",
        )
    )


@cache
def _load_model() -> tuple[TranslationModel, Tokenizer]:
    return _load_from(MODEL_DIR)


def _load_from(directory: Path) -> tuple[TranslationModel, Tokenizer]:
    from ctranslate2 import Translator
    from sentencepiece import SentencePieceProcessor

    return (
        Translator(str(directory / "model"), device="cpu", compute_type="int8", intra_threads=2),
        SentencePieceProcessor(model_file=str(directory / "sentencepiece.model")),
    )


def _infer(text: str, model: TranslationModel, tokenizer: Tokenizer) -> str:
    tokens = tokenizer.encode(text.strip(), out_type=str)
    inputs = [tokens[i : i + 100] for i in range(0, len(tokens), 100)]
    outputs = model.translate_batch(inputs, beam_size=4, max_decoding_length=240)
    decoded = "".join("".join(row.hypotheses[0]).replace("▁", " ").strip() for row in outputs)
    return re.sub(r"[\ue000-\uf8ff]", "", decoded)


def verify_model(directory: Path = MODEL_DIR) -> None:
    """Exercise actual tokenization and inference once during setup, without networking."""
    model, tokenizer = _load_from(directory)
    result = _infer("Hello, welcome to the university.", model, tokenizer)
    if not result.strip() or not re.search(r"[\u3400-\u9fff]", result):
        raise ValueError(
            "Offline translation smoke check failed; rerun Lumio setup to repair the pack."
        )


def _sentence(text: str, model: TranslationModel, tokenizer: Tokenizer) -> str:
    if not re.search(r"[a-z]", text):
        return text
    if text.strip() in _GLOSSARY:
        return text.replace(text.strip(), _GLOSSARY[text.strip()])
    # These instructions reverse their meaning if the translator drops a negation.
    submit = re.fullmatch(
        r"(?:please )?(?:do not|don't|must not) submit (before|after) (.+?)[.!]?",
        text.strip(),
        re.I,
    )
    if submit and (date := _DATE.fullmatch(submit[2])):
        bound = "之前" if submit[1].lower() == "before" else "之后"
        return f"请勿在{_calendar_date(date)}{bound}提交。"
    # Substitute checked terms in context. Accept the model's reordering only
    # if it kept every placeholder exactly once and introduced no extra figures.
    matches = sorted(
        [(m.start(), m.end(), _calendar_date(m)) for m in _DATE.finditer(text)]
        + [(m.start(), m.end(), _GLOSSARY[m[0]]) for m in _TERMS.finditer(text)]
        + [
            (m.start(), m.end(), m[0])
            for m in re.finditer(r"\d+(?:[.,:/–-]\d+)*|\b[A-Z]{2,}\b", text)
        ],
        key=lambda item: (item[0], -item[1]),
    )
    fragments, replacements = [], []
    end = 0
    for start, stop, value in matches:
        if start >= end:
            fragments.append(text[end:start])
            replacements.append(value)
            end = stop
    fragments.append(text[end:])

    def interleave(values: list[str]) -> str:
        return "".join(x + y for x, y in zip(fragments, [*values, ""], strict=True))

    markers = [str(918273000 + i) for i in range(len(replacements))]
    if not any(re.search("[a-z]", fragment) for fragment in fragments):
        return interleave(replacements)
    candidate = _infer(interleave(markers), model, tokenizer)
    if sorted(_NUMERIC.findall(candidate)) == sorted(markers):
        restored = dict(zip(markers, replacements, strict=True))
        translated = _NUMERIC.sub(lambda m: restored[m[0]], candidate)
    else:
        translated = "".join(
            (_infer(part, model, tokenizer) if re.search("[a-z]", part) else part) + value
            for part, value in zip(fragments, [*replacements, ""], strict=True)
        ).strip()
    if re.search(r"\b(?:not|never|cannot|without|unless|no)\b|n['’]t\b", text, re.I):
        if not re.search(r"[不未无非勿禁免否]|除非|至少|最迟|最早|至多", translated):
            return "本句的限制条件需核对。原文：" + text
    return text[: len(text) - len(text.lstrip())] + translated + text[len(text.rstrip()) :]


def _prose(text: str, model: TranslationModel, tokenizer: Tokenizer) -> str:
    return "".join(
        _sentence(sentence, model, tokenizer) for sentence in re.split(r"(?<=[.!?])(?=\s)", text)
    )


def translate_display(texts: list[str]) -> list[str]:
    if not installed():
        return texts
    # One CPU inference at a time. No workspace text is logged or persisted.
    with _MODEL_LOCK:
        model, tokenizer = _load_model()
        translated = []
        for text in texts:
            for original, chinese in academic_names().items():
                text = text.replace(f"{chinese}（{original}）", chinese)
                text = text.replace(f"{chinese} ({original})", chinese)
            output = []
            for index, part in enumerate(_VERBATIM.split(text)):
                if index % 2:
                    output.append(part)
                    continue
                output.append(_prose(part, model, tokenizer))
            translated.append("".join(output))
        return translated
