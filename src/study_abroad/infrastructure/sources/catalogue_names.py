"""Persisted public display names; offline import, never request-time translation."""

import argparse
import glob
import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Mapping, Sequence
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import BaseModel, TypeAdapter

if TYPE_CHECKING:
    from study_abroad.domain.workflow import Opportunity
    from study_abroad.infrastructure.sources.programme_directory import (
        DirectoryProgramme,
        DirectorySource,
    )
    from study_abroad.infrastructure.sources.scholarship_directory import ListedScholarship

_name_rows = TypeAdapter(list[dict[str, str]])

DATA = Path(__file__).with_name("data")
REGISTRY_PATH = DATA / "catalogue_names.json"


def job_id(kind: str, original: str) -> str:
    return hashlib.sha256(f"{kind}\0{original}".encode()).hexdigest()


def source_record(
    kind: str, namespace: str | UUID, locator: str | list[str | None], original: str
) -> dict[str, str]:
    binding = [kind, str(namespace), locator, original]
    reference = hashlib.sha256(
        json.dumps(binding, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
    return {
        "reference": reference,
        "kind": kind,
        "id": job_id(kind, original),
        "original": original,
    }


def programme_record(
    namespace: str, row: "DirectoryProgramme", sources: Mapping[str, "DirectorySource"]
) -> dict[str, str]:
    return source_record(
        "programme",
        f"programmes:{namespace}",
        [row.source_key, str(sources[row.source_key].url), str(row.url) if row.url else None],
        row.name,
    )


def scholarship_record(namespace: str, row: "ListedScholarship") -> dict[str, str]:
    return source_record(
        "scholarship", f"scholarships:{namespace}", [str(row.source_url), str(row.url)], row.title
    )


def opportunity_record(item: "Opportunity") -> dict[str, str]:
    return source_record(
        item.kind, f"opportunity:{item.opportunity_id}", str(item.target.candidate_url), item.name
    )


def registry_revision() -> tuple[int, int] | None:
    if not REGISTRY_PATH.exists():
        return None
    stat = REGISTRY_PATH.stat()
    return (stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=2)
def _registry(path: Path, revision: tuple[int, int] | None) -> dict[str, dict[str, str]]:
    if revision is None:
        return {}
    payload = json.loads(path.read_text())
    if payload["schema_version"] != 1:
        raise ValueError("Unsupported public-name registry version")
    rows = _name_rows.validate_python(payload["records"])
    result = {row["reference"]: row for row in rows}
    if len(rows) != len(result):
        raise ValueError("Duplicate public-name source reference")
    return result


def labels(record: Mapping[str, str]) -> dict[str, str]:
    row = _registry(REGISTRY_PATH, registry_revision()).get(record["reference"])
    if row is None or row["id"] != record["id"] or row["original"] != record["original"]:
        return {}
    return {"en": row["en"], "zh": row["zh"]}


def enrich[NameModel: BaseModel](
    item: NameModel, record: Mapping[str, str], field: str = "name"
) -> NameModel:
    translated = labels(record)
    # Fresh directory fields are source data, not cached machine translations.
    # Saved opportunities have separate binding invalidation below.
    if not translated:
        return item.model_copy()
    return item.model_copy(
        update={f"{field}_{locale}": translated.get(locale) for locale in ("en", "zh")}
    )


def enrich_opportunity(item: "Opportunity") -> "Opportunity":
    record = opportunity_record(item)
    translated = labels(record)
    # Saved labels survive registry removal only with their original source binding.
    # A copied/edited original, source URL or identity cannot inherit those labels.
    if not translated and item.name_translation_reference == record["reference"]:
        return item
    return item.model_copy(
        update={
            "name_en": translated.get("en"),
            "name_zh": translated.get("zh"),
            "name_translation_reference": record["reference"] if translated else None,
        }
    )


def source_records() -> list[dict[str, str]]:
    # Imports are deliberately offline/lazy: source loaders use this module too.
    from study_abroad.infrastructure.sources.maintained_catalogue import entries
    from study_abroad.infrastructure.sources.programme_directory import DirectorySnapshot
    from study_abroad.infrastructure.sources.scholarship_directory import ScholarshipDirectory

    records: list[dict[str, str]] = []
    for path in sorted((DATA / "programme_directory").glob("*.json")):
        snapshot = DirectorySnapshot.model_validate_json(path.read_bytes())
        sources = {source.key: source for source in snapshot.sources}
        records.extend(programme_record(snapshot.key, row, sources) for row in snapshot.programmes)
    for path in sorted((DATA / "scholarship_directory").glob("*.json")):
        scholarships = ScholarshipDirectory.model_validate_json(path.read_bytes())
        records.extend(
            scholarship_record(scholarships.university_id, row) for row in scholarships.awards
        )
    records.extend(opportunity_record(item) for item in entries())
    # Identical source records can share a binding; never dedup application records by label.
    return sorted(
        {row["reference"]: row for row in records}.values(), key=lambda row: row["reference"]
    )


def export_names(output: Path, batch_size: int) -> dict[str, int]:
    if not 1 <= batch_size <= 500:
        raise ValueError("batch-size must be between 1 and 500")
    records = source_records()
    jobs_by_id = {
        row["id"]: {key: row[key] for key in ("id", "kind", "original")} for row in records
    }
    output.mkdir(parents=True, exist_ok=True)
    (output / "manifest.json").write_text(
        json.dumps({"schema_version": 1, "records": records}, ensure_ascii=False, indent=2) + "\n"
    )
    jobs = sorted(jobs_by_id.values(), key=lambda row: row["id"])
    for index, start in enumerate(range(0, len(jobs), batch_size)):
        (output / f"input-{index:03d}.json").write_text(
            json.dumps(jobs[start : start + batch_size], ensure_ascii=False, indent=2) + "\n"
        )
    return {"source_records": len(records), "unique_names": len(jobs)}


# Only known degree codes and explicitly parenthesized abbreviations are mechanically
# protected. Uppercase subject words are not evidence of an acronym.
# Reviewed Chinese degree expansions are equivalent to their source codes.
DEGREE_CODES = {
    "BA": "文学学士",
    "BSc": "理学学士",
    "BSC": "理学学士",
    "MA": "文学硕士",
    "MSc": "理学硕士",
    "MSC": "理学硕士",
    "PhD": "博士",
    "PHD": "博士",
    "DPhil": "博士",
    "MBA": "工商管理硕士",
    "LLB": "法学学士",
    "LLM": "法学硕士",
    "BEng": "工学学士",
    "MEng": "工学硕士",
    "BEd": "教育学学士",
    "MEd": "教育学硕士",
    "MPhil": "哲学硕士",
    "MFA": "艺术硕士",
    "MPH": "公共卫生硕士",
    "MD": "医学博士",
    "MRes": "研究型硕士",
}
CURRENCY_CODE = re.compile(
    r"(?<![A-Za-z])(?:USD|CAD|AUD|NZD|SGD|HKD|JPY|CNY|RMB|GBP|EUR|CHF|KRW|"
    r"INR|SEK|NOK|DKK|PLN|CZK|HUF|AED|SAR|THB|TWD|MYR|IDR|ZAR|PHP|VND)(?![A-Za-z])"
)

# UTF-8 smart quotes/dashes misdecoded as Windows-1252 or Latin-1, not currency.
# Comparison only: repair before NFKC expands e.g. the ™ in â€™.
# Windows-1252 leaves the undefined byte 0x9d as a control character here.
PUNCTUATION_MOJIBAKE = {
    "â€˜": "‘",
    "â€™": "’",
    "â€œ": "“",
    "â€\x9d": "”",
    "â€“": "–",
    "â€”": "—",
    "â\x80\x98": "‘",
    "â\x80\x99": "’",
    "â\x80\x9c": "“",
    "â\x80\x9d": "”",
    "â\x80\x93": "–",
    "â\x80\x94": "—",
}

# Exact machine sentinels only, not words embedded in legitimate public names.
MACHINE_PLACEHOLDERS = {"null", "none", "undefined", "n/a"}


def numeric_tokens(text: str) -> Counter[str]:
    text = unicodedata.normalize("NFKC", text)
    # Normalize unambiguous thousands separators, never a substring match.
    return Counter(
        token.replace(",", "") if re.fullmatch(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?", token) else token
        for token in re.findall(r"\d+(?:[.,]\d+)*", text)
    )


def currency_tokens(text: str) -> Counter[str]:
    for encoded, punctuation in PUNCTUATION_MOJIBAKE.items():
        text = text.replace(encoded, punctuation)
    text = unicodedata.normalize("NFKC", text)
    return Counter(
        [char for char in text if unicodedata.category(char) == "Sc"] + CURRENCY_CODE.findall(text)
    )


def protected_codes(text: str) -> set[str]:
    codes = set()
    for code in DEGREE_CODES:
        for match in re.finditer(rf"(?<![A-Za-z0-9]){code}(?![A-Za-z0-9])", text):
            # A family-named award is not a qualification, even in an all-caps list.
            # Keep genuine subjects such as "MA Family Therapy" protected.
            if re.match(
                r"(?:['’]s)?\s+family\s+(?:scholarship|bursary|award|foundation|fund|trust)\b",
                text[match.end() :],
                re.IGNORECASE,
            ):
                continue
            codes.add(code)
    # Explicit annotations remain protected even alongside a family name.
    codes.update(re.findall(r"\(([A-Z][A-Z0-9]{1,7})\)", text))
    return codes


def validate_outputs(
    records: Sequence[dict[str, str]], outputs: Sequence[dict[str, str]]
) -> list[dict[str, str]]:
    expected = {row["id"]: row for row in records}
    translated = {}
    for row in outputs:
        if set(row) != {"id", "original", "en", "zh"}:
            raise ValueError("Translation must have exactly id, original, en, zh")
        identifier = row["id"]
        if identifier in translated or identifier not in expected:
            raise ValueError(f"Duplicate or extra translation: {identifier}")
        source = expected[identifier]
        if row["original"] != source["original"] or identifier != job_id(
            source["kind"], row["original"]
        ):
            raise ValueError(f"Modified original: {identifier}")
        numbers = numeric_tokens(row["original"])
        currencies = currency_tokens(row["original"])
        codes = protected_codes(row["original"])
        for locale in ("en", "zh"):
            text = row[locale]
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"Empty {locale}: {identifier}")
            # Preserve a verbatim source name; the existing locale guards still apply.
            if text != row["original"] and (
                unicodedata.normalize("NFKC", text).strip().casefold() in MACHINE_PLACEHOLDERS
            ):
                raise ValueError(f"Placeholder {locale}: {identifier}")
            if numeric_tokens(text) != numbers or currency_tokens(text) != currencies:
                raise ValueError(f"Changed number/currency in {locale}: {identifier}")
            for code in codes:
                if re.search(rf"(?<![A-Za-z0-9]){re.escape(code)}(?![A-Za-z0-9])", text):
                    continue
                if locale == "zh" and code in DEGREE_CODES and DEGREE_CODES[code] in text:
                    continue
                raise ValueError(f"Changed degree code/acronym in {locale}: {identifier}")
            if re.search(r"[\u3040-\u30ff]", text):
                raise ValueError(f"Untranslated Japanese in {locale}: {identifier}")
            if (
                locale == "en"
                and any(char.isalpha() for char in row["original"])
                and not any(
                    char.isalpha() and "LATIN" in unicodedata.name(char, "") for char in text
                )
            ):
                raise ValueError(f"Missing English display text: {identifier}")
            # Some Latin phonetic modifiers (e.g. ʷ -> w) lack LATIN in their names.
            # Retain them only from the source, and only with an entirely Latin NFKC form.
            if locale == "en" and any(
                char.isalpha()
                and "LATIN" not in unicodedata.name(char, "")
                and not (
                    unicodedata.category(char) == "Lm"
                    and char in row["original"]
                    and all(
                        "LATIN" in unicodedata.name(base, "")
                        for base in unicodedata.normalize("NFKC", char)
                    )
                )
                for char in text
            ):
                raise ValueError(f"Non-English display label: {identifier}")
            if locale == "zh" and not re.search(r"[\u3400-\u9fff]", text):
                raise ValueError(f"Missing Chinese display label: {identifier}")
        translated[identifier] = row
    if expected.keys() != translated.keys():
        raise ValueError(f"Missing translations: {len(expected.keys() - translated.keys())}")
    return [{"reference": record["reference"], **translated[record["id"]]} for record in records]


def import_names(manifest_path: Path, patterns: Sequence[str], output: Path) -> dict[str, int]:
    manifest = json.loads(manifest_path.read_text())
    records = source_records()
    if manifest != {"schema_version": 1, "records": records}:
        raise ValueError("Source manifest is stale or modified; export again")
    paths = sorted({path for pattern in patterns for path in glob.glob(pattern)})
    if not paths:
        raise ValueError("No translation outputs found")
    outputs = []
    for path in paths:
        batch = json.loads(Path(path).read_text())
        if not isinstance(batch, list) or not 1 <= len(batch) <= 500:
            raise ValueError(f"Expected a batch of 1..500 translations: {path}")
        outputs.extend(_name_rows.validate_python(batch))
    rows = validate_outputs(records, outputs)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".tmp")
    temporary.write_text(
        json.dumps({"schema_version": 1, "records": rows}, ensure_ascii=False, indent=2) + "\n"
    )
    temporary.replace(output)
    return {"source_records": len(rows), "unique_names": len(outputs)}


def coverage() -> dict[str, int]:
    records = source_records()
    counts: Counter[str] = Counter()
    references = {row["reference"] for row in records}
    for row in records:
        counts[f"{row['kind']}_{'translated' if labels(row) else 'missing'}"] += 1
    counts["stale_bindings"] = len(
        _registry(REGISTRY_PATH, registry_revision()).keys() - references
    )
    return dict(counts)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("export")
    export.add_argument("--output", type=Path, required=True)
    export.add_argument("--batch-size", type=int, default=100)
    importer = sub.add_parser("import")
    importer.add_argument("--manifest", type=Path, required=True)
    importer.add_argument("--translations", nargs="+", required=True)
    importer.add_argument("--output", type=Path, default=REGISTRY_PATH)
    sub.add_parser("coverage")
    args = parser.parse_args()
    try:
        if args.command == "export":
            result = export_names(args.output, args.batch_size)
        elif args.command == "import":
            result = import_names(args.manifest, args.translations, args.output)
        else:
            result = coverage()
    except (ValueError, KeyError, TypeError) as error:
        parser.error(str(error))
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
