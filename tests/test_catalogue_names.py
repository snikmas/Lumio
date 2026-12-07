"""Bilingual public names use synthetic source files and isolated registries."""

import json
from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from study_abroad.api import discovery as discovery_api
from study_abroad.application import catalogue_explore, discovery
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources import catalogue_names as names
from study_abroad.infrastructure.sources import maintained_catalogue
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.programme_directory import (
    DirectoryProgramme,
    DirectorySource,
    read_programme_directory,
)
from study_abroad.infrastructure.sources.scholarship_directory import (
    ListedScholarship,
    read_scholarship_directory,
)


@pytest.fixture
def source_data(tmp_path, monkeypatch):
    monkeypatch.setattr(names, "REGISTRY_PATH", tmp_path / "names.json")
    profile = universities()[0].model_copy(
        update={
            "university_id": identity("university:synthetic"),
            "official_domains": ["example.edu"],
        }
    )
    programme = DirectoryProgramme(
        name="海洋工学 MSc 2027",
        level="master",
        unit=None,
        languages=[],
        url="https://example.edu/ocean",
        source_key="courses",
    )
    award = ListedScholarship(
        title="架空テスト奨学金 ABC 2027",
        url="https://example.edu/award",
        source_url="https://example.edu/funding",
        applicant_scope="domestic_only",
        closes_on=date(2027, 2, 3),
    )
    programmes = tmp_path / "programmes"
    programmes.mkdir()
    (programmes / "synthetic.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "key": "synthetic",
                "sources": [
                    {
                        "key": "courses",
                        "label": "Synthetic courses",
                        "url": "https://example.edu/courses",
                        "checked_on": "2026-11-27",
                        "coverage": "partial",
                        "scope": "Synthetic list",
                    }
                ],
                "programmes": [programme.model_dump(mode="json")],
            }
        )
    )
    scholarships = tmp_path / "scholarships"
    scholarships.mkdir()
    (scholarships / "synthetic.json").write_text(
        json.dumps(
            {
                "university_id": "synthetic",
                "checked_on": "2026-11-27",
                "sources": [
                    {
                        "url": str(award.source_url),
                        "coverage": "partial",
                        "note": "Synthetic list",
                    }
                ],
                "awards": [award.model_dump(mode="json")],
            }
        )
    )
    item = Opportunity(
        opportunity_id=uuid4(),
        university_id=profile.university_id,
        kind="scholarship",
        name=award.title,
        target={"candidate_url": award.url, "country": "Japan"},
        fees=[],
        evidence=[],
        unknowns=["Synthetic eligibility unknown"],
        bookmark_note="Keep me",
        bookmark_revision=3,
    )
    source = DirectorySource(
        key="courses",
        label="Synthetic courses",
        url="https://example.edu/courses",
        checked_on="2026-11-27",
        coverage="partial",
        scope="Synthetic list",
    )
    records = [
        names.programme_record("synthetic", programme, {"courses": source}),
        names.scholarship_record("synthetic", award),
        names.opportunity_record(item),
    ]
    outputs = [
        {
            "id": records[0]["id"],
            "original": programme.name,
            "en": "Ocean Engineering MSc 2027",
            "zh": "海洋工程 MSc 2027",
        },
        {
            "id": records[1]["id"],
            "original": award.title,
            "en": "Synthetic Test Scholarship ABC 2027",
            "zh": "合成测试奖学金 ABC 2027",
        },
    ]
    monkeypatch.setattr(
        names, "source_records", lambda: sorted(records, key=lambda r: r["reference"])
    )
    names.export_names(tmp_path / "export", 1)
    translated = tmp_path / "output-000.json"
    translated.write_text(json.dumps(outputs))
    names.import_names(tmp_path / "export/manifest.json", [str(translated)], names.REGISTRY_PATH)
    return SimpleNamespace(
        profile=profile,
        item=item,
        programmes=programmes,
        scholarships=scholarships,
        records=records,
        outputs=outputs,
        manifest=tmp_path / "export/manifest.json",
        translated=translated,
    )


def test_source_bound_load_search_and_saved_facts(source_data):
    data = source_data
    programme = read_programme_directory(data.profile, data.programmes).programmes[0]
    award = read_scholarship_directory(data.profile, data.scholarships).awards[0]
    assert (programme.name, programme.name_en, programme.name_zh) == (
        "海洋工学 MSc 2027",
        "Ocean Engineering MSc 2027",
        "海洋工程 MSc 2027",
    )
    assert award.title == data.item.name
    assert award.title_en == "Synthetic Test Scholarship ABC 2027"
    assert award.closes_on == date(2027, 2, 3) and award.applicant_scope == "domestic_only"
    service = discovery.DiscoveryService(None, catalogue=[data.item], university_profiles=[])
    for query in (data.item.name, "Synthetic Test Scholarship", "合成测试奖学金"):
        found = service.search(q=query)
        assert [row.opportunity_id for row in found] == [data.item.opportunity_id]
        assert found[0].name == data.item.name
    saved = service.view(data.item)
    assert saved["status"] == "current"
    assert saved["note"] == "Keep me" and saved["revision"] == 3
    original = data.item.model_dump(
        mode="json",
        exclude={
            *discovery.DISPLAY_FIELDS,
            *discovery.BOOKMARK_FIELDS,
        },
    )
    assert {
        key: value
        for key, value in saved["snapshot"].items()
        if key not in discovery.DISPLAY_FIELDS
    } == original
    assert saved["snapshot"]["name_zh"] == "合成测试奖学金 ABC 2027"
    assert Opportunity.model_validate(original).name_en is None


@pytest.mark.parametrize("locales", [("en",), ("zh",), ("en", "zh")])
@pytest.mark.parametrize(
    "registry_state",
    ["missing", "other_university", "wrong_id", "wrong_original", "changed_source", "valid"],
)
def test_directory_source_labels_preserved_without_matching_registry(
    source_data, locales, registry_state
):
    data = source_data
    programme_path = data.programmes / "synthetic.json"
    award_path = data.scholarships / "synthetic.json"
    programme_data = json.loads(programme_path.read_text())
    award_data = json.loads(award_path.read_text())
    source_labels = {"en": "Source-supplied English label", "zh": "来源中文名称"}
    for locale in locales:
        programme_data["programmes"][0][f"name_{locale}"] = source_labels[locale]
        award_data["awards"][0][f"title_{locale}"] = source_labels[locale]

    if registry_state == "missing":
        names.REGISTRY_PATH.unlink()
    elif registry_state == "changed_source":
        programme_data["sources"][0]["url"] = "https://example.edu/replacement-courses"
        award_data["sources"][0]["url"] = "https://example.edu/replacement-funding"
        award_data["awards"][0]["source_url"] = "https://example.edu/replacement-funding"
    elif registry_state != "valid":
        registry = json.loads(names.REGISTRY_PATH.read_text())
        programme = DirectoryProgramme.model_validate(programme_data["programmes"][0])
        award = ListedScholarship.model_validate(award_data["awards"][0])
        sources = {
            row["key"]: DirectorySource.model_validate(row) for row in programme_data["sources"]
        }
        other_records = [
            names.programme_record("other-university", programme, sources),
            names.scholarship_record("other-university", award),
        ]
        other_references = {
            original["reference"]: other["reference"]
            for original, other in zip(data.records[:2], other_records, strict=True)
        }
        for row in registry["records"]:
            if row["reference"] not in other_references:
                continue
            if registry_state == "other_university":
                row["reference"] = other_references[row["reference"]]
            elif registry_state == "wrong_id":
                row["id"] = "stale-" + row["id"]
            else:
                row["original"] = "Changed registry original"
        names.REGISTRY_PATH.write_text(json.dumps(registry))

    programme_path.write_text(json.dumps(programme_data))
    award_path.write_text(json.dumps(award_data))
    original_files = (programme_path.read_bytes(), award_path.read_bytes())
    programme = read_programme_directory(data.profile, data.programmes).programmes[0]
    award = read_scholarship_directory(data.profile, data.scholarships).awards[0]
    for index, (loaded, raw, field) in enumerate(
        [
            (programme, programme_data["programmes"][0], "name"),
            (award, award_data["awards"][0], "title"),
        ]
    ):
        assert getattr(loaded, field) == raw[field]
        assert str(loaded.url) == raw["url"]
        for locale in ("en", "zh"):
            expected = (
                data.outputs[index][locale]
                if registry_state == "valid"
                else raw[f"{field}_{locale}"]
            )
            assert getattr(loaded, f"{field}_{locale}") == expected
    assert str(award.source_url) == award_data["awards"][0]["source_url"]

    # Generic title enrichment must copy even when no registry label matches.
    original_award = ListedScholarship.model_validate(award_data["awards"][0])
    before = original_award.model_dump(mode="json")
    enriched = names.enrich(
        original_award, names.scholarship_record("synthetic", original_award), field="title"
    )
    assert (enriched.title_en, enriched.title_zh) == (award.title_en, award.title_zh)
    enriched.title_en = "Edited returned label"
    assert original_award.model_dump(mode="json") == before

    # The programme loader's default deep copy must not mutate cached source rows.
    programme.name_en = "Edited returned label"
    programme.languages.append("English")
    reread = read_programme_directory(data.profile, data.programmes).programmes[0]
    expected_en = (
        data.outputs[0]["en"]
        if registry_state == "valid"
        else programme_data["programmes"][0]["name_en"]
    )
    assert reread.name_en == expected_en and reread.languages == []
    assert (programme_path.read_bytes(), award_path.read_bytes()) == original_files


def test_original_or_source_change_cannot_reuse_translation(source_data):
    item = source_data.item
    changed = item.model_copy(update={"name": "別の奨学金 ABC 2027"})
    assert names.enrich_opportunity(changed).name_en is None
    moved = item.model_copy(
        update={
            "target": item.target.model_copy(
                update={
                    "candidate_url": "https://example.edu/other-award",
                }
            )
        }
    )
    assert names.enrich_opportunity(moved).name_zh is None
    unrelated = item.model_copy(update={"opportunity_id": uuid4()})
    assert names.enrich_opportunity(unrelated).name_en is None
    assert names.coverage() == {
        "programme_translated": 1,
        "scholarship_translated": 2,
        "stale_bindings": 0,
    }


def test_persisted_snapshot_labels_are_bound_to_saved_original_and_source(source_data, monkeypatch):
    saved = Opportunity.model_validate(names.enrich_opportunity(source_data.item).model_dump())
    assert saved.name_translation_reference == names.opportunity_record(saved)["reference"]
    monkeypatch.setattr(names, "labels", lambda _: {})
    assert names.enrich_opportunity(saved).name_zh == "合成测试奖学金 ABC 2027"
    for changed in (
        saved.model_copy(update={"name": "別の奨学金 ABC 2027"}),
        saved.model_copy(update={"opportunity_id": uuid4()}),
        saved.model_copy(
            update={
                "target": saved.target.model_copy(
                    update={
                        "candidate_url": "https://example.edu/changed",
                    }
                )
            }
        ),
    ):
        resolved = names.enrich_opportunity(changed)
        assert resolved.name_en is None and resolved.name_zh is None
        assert resolved.name_translation_reference is None
        assert resolved.fees == saved.fees and resolved.unknowns == saved.unknowns


def test_display_only_changes_do_not_mark_bookmarks_changed(source_data, monkeypatch):
    item = source_data.item
    current = names.enrich_opportunity(item)
    service = discovery.DiscoveryService(None, catalogue=[current], university_profiles=[])
    monkeypatch.setattr(discovery, "enrich_opportunity", lambda snapshot: snapshot)
    assert service.view(item)["status"] == "current"
    snapshot = current.model_copy(update={"name_zh": "旧显示标签"})
    assert service.view(snapshot)["status"] == "current"
    snapshot = current.model_copy(update={"unknowns": ["Source fact changed"]})
    assert service.view(snapshot)["status"] == "changed"


def test_directory_cache_tracks_registry_and_original_revisions(source_data):
    data = source_data
    first = read_scholarship_directory(data.profile, data.scholarships)
    assert first.awards[0].title_en == "Synthetic Test Scholarship ABC 2027"
    data.outputs[1]["en"] = "Revised Synthetic Test Scholarship ABC 2027"
    data.translated.write_text(json.dumps(data.outputs))
    names.import_names(data.manifest, [str(data.translated)], names.REGISTRY_PATH)
    refreshed = read_scholarship_directory(data.profile, data.scholarships)
    assert refreshed.awards[0].title_en == "Revised Synthetic Test Scholarship ABC 2027"
    path = data.scholarships / "synthetic.json"
    changed = json.loads(path.read_text())
    changed["awards"][0]["title"] = "別の奨学金 ABC 2027"
    path.write_text(json.dumps(changed))
    updated = read_scholarship_directory(data.profile, data.scholarships)
    assert updated.awards[0].title == "別の奨学金 ABC 2027"
    assert updated.awards[0].title_en is None and updated.awards[0].title_zh is None


def test_export_dedup_bounded_import_and_stale_manifest(source_data, tmp_path):
    exported = tmp_path / "export"
    batches = [json.loads(path.read_text()) for path in sorted(exported.glob("input-*.json"))]
    assert len(batches) == 2 and all(len(batch) == 1 for batch in batches)
    assert sum(row["original"] == source_data.item.name for batch in batches for row in batch) == 1
    old = names.REGISTRY_PATH.read_bytes()
    source_data.records[0]["original"] = "Updated source"
    with pytest.raises(ValueError, match="stale"):
        names.import_names(source_data.manifest, [str(source_data.translated)], names.REGISTRY_PATH)
    assert names.REGISTRY_PATH.read_bytes() == old


@pytest.mark.parametrize("row_url", [None, "https://example.edu/ocean"])
def test_programme_source_url_change_invalidates_runtime_labels_and_export(
    tmp_path,
    monkeypatch,
    row_url,
):
    monkeypatch.setattr(names, "DATA", tmp_path)
    monkeypatch.setattr(names, "REGISTRY_PATH", tmp_path / "names.json")
    monkeypatch.setattr(maintained_catalogue, "entries", lambda: [])
    profile = universities()[0].model_copy(
        update={
            "university_id": identity("university:synthetic"),
            "official_domains": ["example.edu"],
        }
    )
    directory = tmp_path / "programme_directory"
    directory.mkdir()
    path = directory / "synthetic.json"
    payload = {
        "schema_version": 1,
        "key": "synthetic",
        "sources": [
            {
                "key": "courses",
                "label": "Synthetic courses",
                "url": "https://example.edu/old-list",
                "checked_on": "2026-11-27",
                "coverage": "partial",
                "scope": "Synthetic list",
            }
        ],
        "programmes": [
            {
                "name": "Ocean Engineering",
                "level": "master",
                "unit": None,
                "languages": [],
                "url": row_url,
                "source_key": "courses",
            }
        ],
    }
    path.write_text(json.dumps(payload))
    records = names.source_records()
    exported = tmp_path / "export"
    names.export_names(exported, 100)
    output = tmp_path / "output.json"
    output.write_text(
        json.dumps(
            [
                {
                    "id": records[0]["id"],
                    "original": records[0]["original"],
                    "en": "Ocean Engineering",
                    "zh": "海洋工程",
                }
            ]
        )
    )
    names.import_names(exported / "manifest.json", [str(output)], names.REGISTRY_PATH)
    before = read_programme_directory(profile, directory).programmes[0]
    assert before.name_zh == "海洋工程"
    registry = names.REGISTRY_PATH.read_bytes()

    payload["sources"][0]["url"] = "https://example.edu/replacement-list"
    path.write_text(json.dumps(payload))
    updated = names.source_records()
    assert updated[0]["reference"] != records[0]["reference"]
    assert (updated[0]["id"], updated[0]["original"]) == (
        records[0]["id"],
        records[0]["original"],
    )
    after = read_programme_directory(profile, directory).programmes[0]
    assert after.name == before.name and after.url == before.url
    assert after.name_en is None and after.name_zh is None
    with pytest.raises(ValueError, match="stale"):
        names.import_names(exported / "manifest.json", [str(output)], names.REGISTRY_PATH)
    assert names.REGISTRY_PATH.read_bytes() == registry

    # The same canonical translation can be reviewed/imported against a fresh binding.
    names.export_names(exported, 100)
    names.import_names(exported / "manifest.json", [str(output)], names.REGISTRY_PATH)
    assert read_programme_directory(profile, directory).programmes[0].name_zh == "海洋工程"


@pytest.mark.parametrize(
    "change",
    ["missing", "extra", "duplicate", "original", "blank", "number", "acronym", "unchanged"],
)
def test_invalid_import_never_replaces_registry(source_data, change):
    outputs = source_data.outputs.copy()
    outputs[1] = dict(outputs[1])
    if change == "missing":
        outputs.pop()
    elif change == "extra":
        outputs.append({**outputs[1], "id": "0" * 64})
    elif change == "duplicate":
        outputs.append(outputs[1])
    elif change == "original":
        outputs[1]["original"] += "!"
    elif change == "blank":
        outputs[1]["zh"] = " "
    elif change == "number":
        outputs[1]["en"] = "Synthetic Test Scholarship ABC 2028"
    elif change == "acronym":
        outputs[0] = {**outputs[0], "zh": "海洋工程 2027"}
    else:
        outputs[1]["en"] = outputs[1]["original"]
    old = names.REGISTRY_PATH.read_bytes()
    source_data.translated.write_text(json.dumps(outputs))
    with pytest.raises(ValueError):
        names.import_names(source_data.manifest, [str(source_data.translated)], names.REGISTRY_PATH)
    assert names.REGISTRY_PATH.read_bytes() == old


@pytest.mark.parametrize("placeholder", ["---", "…", "★"])
def test_punctuation_placeholder_import_is_atomic(tmp_path, monkeypatch, placeholder):
    monkeypatch.setattr(names, "REGISTRY_PATH", tmp_path / "names.json")
    records = [
        names.source_record("scholarship", "synthetic", "https://example.edu", original)
        for original in ("Valid Award", "Synthetic Award")
    ]
    monkeypatch.setattr(names, "source_records", lambda: records)
    names.REGISTRY_PATH.write_text('{"schema_version": 1, "records": []}\n')
    original_registry = names.REGISTRY_PATH.read_bytes()
    names.export_names(tmp_path / "export", 100)
    outputs = [
        {
            "id": record["id"],
            "original": record["original"],
            "en": record["original"] if index == 0 else placeholder,
            "zh": "合成奖学金",
        }
        for index, record in enumerate(records)
    ]
    output = tmp_path / "output.json"
    output.write_text(json.dumps(outputs))
    with pytest.raises(ValueError, match="Missing English display text"):
        names.import_names(tmp_path / "export/manifest.json", [str(output)], names.REGISTRY_PATH)
    assert names.REGISTRY_PATH.read_bytes() == original_registry
    assert not names.REGISTRY_PATH.with_suffix(".json.tmp").exists()


@pytest.mark.parametrize("locale", ["en", "zh"])
@pytest.mark.parametrize(
    "placeholder",
    ["null", "none", "undefined", "n/a", "NULL", "None", "UNDEFINED", "N/A",
     " \tnUlL\n", "\u00a0none\u00a0", "ｕｎｄｅｆｉｎｅｄ", "Ｎ／Ａ"],
)
def test_machine_placeholder_import_preserves_registry(tmp_path, monkeypatch, locale, placeholder):
    monkeypatch.setattr(names, "REGISTRY_PATH", tmp_path / "names.json")
    records = [
        names.source_record("scholarship", "synthetic", "https://example.edu", original)
        for original in ("Valid Award", "Synthetic Award")
    ]
    monkeypatch.setattr(names, "source_records", lambda: records)
    names.export_names(tmp_path / "export", 100)
    outputs = [
        {"id": record["id"], "original": record["original"],
         "en": record["original"], "zh": "合成奖学金"}
        for record in records
    ]
    output = tmp_path / "output.json"
    output.write_text(json.dumps(outputs))
    manifest = tmp_path / "export/manifest.json"
    names.import_names(manifest, [str(output)], names.REGISTRY_PATH)
    original_registry = names.REGISTRY_PATH.read_bytes()
    outputs[1][locale] = placeholder
    output.write_text(json.dumps(outputs))

    with pytest.raises(ValueError, match=f"Placeholder {locale}:"):
        names.import_names(manifest, [str(output)], names.REGISTRY_PATH)

    assert names.REGISTRY_PATH.read_bytes() == original_registry
    assert not names.REGISTRY_PATH.with_suffix(".json.tmp").exists()


@pytest.mark.parametrize("retain_source_name", [False, True])
@pytest.mark.parametrize(
    ("en", "zh"),
    [
        ("Null Family Scholarship", "Null 家族奖学金"),
        ("None Such Scholarship", "None Such 奖学金"),
        ("Undefined Behaviour Award", "Undefined Behaviour 奖项"),
        ("N/A Foundation Scholarship", "N/A 基金会奖学金"),
        ("Nullity Research Award", "空值研究奖"),
    ],
)
def test_placeholder_words_within_legitimate_names_are_preserved(en, zh, retain_source_name):
    original = en if retain_source_name else "Synthetic Award"
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    output = {"id": record["id"], "original": original, "en": en, "zh": zh}

    assert names.validate_outputs([record], [output]) == [
        {"reference": record["reference"], **output}
    ]


@pytest.mark.parametrize("original", ["null", "None", "UNDEFINED", "n/a", "Ｎｕｌｌ", " null "])
def test_placeholder_like_source_name_is_preserved_verbatim(original):
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    output = {"id": record["id"], "original": original, "en": original, "zh": "合成奖学金"}

    assert names.validate_outputs([record], [output]) == [
        {"reference": record["reference"], **output}
    ]


@pytest.mark.parametrize("en", ["NULL", " null ", "none", "Ｎｕｌｌ"])
def test_placeholder_source_exception_requires_verbatim_label(en):
    record = names.source_record("scholarship", "synthetic", "https://example.edu", "null")
    output = {"id": record["id"], "original": "null", "en": en, "zh": "合成奖学金"}

    with pytest.raises(ValueError, match="Placeholder en:"):
        names.validate_outputs([record], [output])


def test_placeholder_like_source_name_does_not_bypass_chinese_guard():
    record = names.source_record("scholarship", "synthetic", "https://example.edu", "null")
    output = {"id": record["id"], "original": "null", "en": "null", "zh": "null"}

    with pytest.raises(ValueError, match="Missing Chinese display label"):
        names.validate_outputs([record], [output])


@pytest.mark.parametrize(
    ("original", "en", "zh"),
    [
        ("SCIENZE DELLA TERRA", "Earth Sciences", "地球科学"),
        ("ARTS ET SCIENCES", "Arts and Sciences", "艺术与科学"),
        ("AI Scholarship", "AI Scholarship", "人工智能奖学金"),
        ("BA History", "BA History", "历史学文学学士"),
        ("MA FAMILY SCHOLARSHIP", "Ma Family Scholarship", "马氏家族奖学金"),
        ("BA Family Award", "Ba Family Award", "巴氏家族奖"),
        ("MA History", "MA History", "历史学文学硕士"),
        ("HISTORY MA", "History MA", "历史学文学硕士"),
        ("History (MA)", "History (MA)", "历史学文学硕士"),
        ("MA Family Therapy", "MA Family Therapy", "家庭治疗文学硕士"),
        ("MA FAMILY SCHOLARSHIP (MA)", "Ma Family Scholarship (MA)", "马氏家族文学硕士奖学金"),
        ("2027", "2027", "2027奖项"),
        ("★", "★", "星标奖项"),
        ("$100", "$100", "$100奖项"),
        ("Synthetic (ABC) Scholarship", "Synthetic (ABC) Scholarship", "合成 (ABC) 奖学金"),
        ("$10,000 Synthetic Award", "$10000 Synthetic Award", "$10,000 合成奖学金"),
    ],
)
def test_import_accepts_translated_uppercase_words_and_equivalent_facts(original, en, zh):
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    rows = names.validate_outputs(
        [record], [{"id": record["id"], "original": original, "en": en, "zh": zh}]
    )
    assert rows[0]["en"] == en and rows[0]["zh"] == zh


def test_mojibake_punctuation_accepts_clean_labels_without_modifying_original():
    original = "Physics of the Earthâ€™s Interior, Ocean and Atmosphere"
    original_bytes = original.encode("utf-8")
    en = "Physics of the Earth’s Interior, Ocean and Atmosphere"
    zh = "地球内部、海洋与大气物理学"
    record = names.source_record("programme", "synthetic", "https://example.edu", original)
    output = {"id": record["id"], "original": original, "en": en, "zh": zh}
    rows = names.validate_outputs([record], [output])
    assert rows == [{"reference": record["reference"], **output}]
    assert rows[0]["en"] == en and rows[0]["zh"] == zh
    assert record["original"].encode("utf-8") == original_bytes
    assert output["original"].encode("utf-8") == original_bytes
    assert rows[0]["original"].encode("utf-8") == original_bytes


@pytest.mark.parametrize(
    "punctuation",
    [
        "â€˜", "â€™", "â€œ", "â€\x9d", "â€“", "â€”",
        "â\x80\x98", "â\x80\x99", "â\x80\x9c", "â\x80\x9d",
        "â\x80\x93", "â\x80\x94",
    ],
)
def test_encoded_smart_quotes_and_dashes_are_not_currency(punctuation):
    assert names.currency_tokens(f"Synthetic{punctuation} Award") == {}
    assert names.currency_tokens(f"Synthetic{punctuation} €100 EUR Award") == {"€": 1, "EUR": 1}


@pytest.mark.parametrize(
    ("original_title", "clean_title"),
    [("Synthetic Award", "Synthetic Award"), ("Syntheticâ€™s Award", "Synthetic’s Award")],
)
def test_genuine_euro_amount_is_preserved_alongside_punctuation(original_title, clean_title):
    original = f"{original_title} €100"
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    en, zh = f"{clean_title} €100", "合成奖学金 €100"
    rows = names.validate_outputs(
        [record], [{"id": record["id"], "original": original, "en": en, "zh": zh}]
    )
    assert rows[0]["en"] == en and rows[0]["zh"] == zh


@pytest.mark.parametrize("title", ["Synthetic Award", "Syntheticâ€™s Award"])
@pytest.mark.parametrize("locale", ["en", "zh"])
@pytest.mark.parametrize("changed_amount", ["100", "$100", "EUR 100", "€101"])
def test_missing_or_changed_euro_amount_is_rejected_with_or_without_mojibake(
    title, locale, changed_amount
):
    original = f"{title} €100"
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    clean_title = title.replace("â€™", "’")
    output = {
        "id": record["id"], "original": original,
        "en": f"{clean_title} €100", "zh": "合成奖学金 €100",
    }
    display_title = clean_title if locale == "en" else "合成奖学金"
    output[locale] = f"{display_title} {changed_amount}"
    with pytest.raises(ValueError, match=f"Changed number/currency in {locale}"):
        names.validate_outputs([record], [output])


def test_unrecognized_mojibake_like_text_does_not_hide_currency():
    assert names.currency_tokens("Synthetic â€x €100 Award") == {"€": 2}


@pytest.mark.parametrize("degree", ["Doctor of Philosophy (PhD)", "Master of Arts (MA)"])
def test_english_title_preserves_source_indigenous_name(degree):
    original = (
        "Indigenous Knowledges iʔ sqilxʷ aʔ cmiy̓ t smypnwíłnsəlx (IGS Theme)"
        f" — Okanagan ({degree})"
    )
    record = names.source_record("programme", "synthetic", "https://example.edu", original)
    zh = f"原住民知识（IGS主题）— 奥肯那根 {degree}"
    rows = names.validate_outputs(
        [record], [{"id": record["id"], "original": original, "en": original, "zh": zh}]
    )
    assert rows == [{"reference": record["reference"], "id": record["id"],
                     "original": original, "en": original, "zh": zh}]


@pytest.mark.parametrize(
    ("original", "en", "error"),
    [
        ("Synthetic Award", "Synthetic ʷ Award", "Non-English display label"),
        ("Synthetic ᵝ Award", "Synthetic ᵝ Award", "Non-English display label"),
        ("Synthetic Ω Award", "Synthetic Ω Award", "Non-English display label"),
        ("Synthetic Я Award", "Synthetic Я Award", "Non-English display label"),
        ("Synthetic 漢字 Award", "Synthetic 漢字 Award", "Non-English display label"),
        ("Synthetic テスト Award", "Synthetic テスト Award", "Untranslated Japanese"),
        ("Synthetic 々 Award", "Synthetic 々 Award", "Non-English display label"),
        ("ʷ", "ʷ", "Missing English display text"),
    ],
)
def test_english_modifier_exception_is_source_bound_and_latin_only(original, en, error):
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    with pytest.raises(ValueError, match=error):
        names.validate_outputs(
            [record], [{"id": record["id"], "original": original, "en": en, "zh": "合成奖学金"}]
        )


@pytest.mark.parametrize(
    ("original", "en", "zh"),
    [
        ("Synthetic 100 Award", "Synthetic 1000 Award", "合成 100 奖学金"),
        ("$10,000 Synthetic Award", "USD 10,000 Synthetic Award", "$10,000 合成奖学金"),
        ("$10,000 Synthetic Award", "$10,000 Synthetic Award", "美元 10,000 合成奖学金"),
        ("$10,000 Synthetic Award", "$10,000 USD Synthetic Award", "$10,000 合成奖学金"),
        ("CAD 100 Synthetic Award", "USD 100 Synthetic Award", "CAD 100 合成奖学金"),
        ("Synthetic Award", "合成奖学金", "合成奖学金"),
        ("Synthetic Award", "Synthetic Award", "テスト奨学金"),
        ("Synthetic (ABC) Award", "Synthetic Award", "合成 (ABC) 奖学金"),
        ("MA History", "History", "历史学文学硕士"),
        ("History MA", "History MA", "历史学"),
        ("History (MA)", "History", "历史学文学硕士"),
        ("MA Family Therapy", "Family Therapy", "家庭治疗文学硕士"),
        ("MA FAMILY SCHOLARSHIP (MA)", "Ma Family Scholarship", "马氏家族文学硕士奖学金"),
        ("Synthetic Award", "---", "合成奖学金"),
        ("SCIENZE DELLA TERRA", "Earth Sciences", "SCIENZE DELLA TERRA"),
    ],
)
def test_import_rejects_changed_amount_currency_language_and_explicit_acronyms(original, en, zh):
    record = names.source_record("scholarship", "synthetic", "https://example.edu", original)
    with pytest.raises(ValueError):
        names.validate_outputs(
            [record], [{"id": record["id"], "original": original, "en": en, "zh": zh}]
        )


def test_api_explore_and_catalogue_return_original_and_both_names(
    source_data, tmp_path, monkeypatch
):
    data = source_data
    directory = read_scholarship_directory(data.profile, data.scholarships)
    programmes = read_programme_directory(data.profile, data.programmes)
    monkeypatch.setattr(discovery, "entries", lambda: [data.item])
    monkeypatch.setattr(discovery, "universities", lambda: [data.profile])
    monkeypatch.setattr(catalogue_explore, "read_scholarship_directory", lambda _: directory)
    monkeypatch.setattr(catalogue_explore, "read_programme_directory", lambda _, **kw: programmes)
    runtime = SimpleNamespace(
        applications=SimpleNamespace(path=tmp_path / "synthetic.sqlite3"),
        route="fixture",
        policy={},
    )
    app = FastAPI()
    app.include_router(discovery_api.create_discovery_router(runtime))
    with TestClient(app) as api:
        seen = []
        for query in (data.item.name, "Synthetic Test Scholarship", "合成测试奖学金"):
            response = api.get(
                "/api/catalogue/explore", params={"tab": "scholarships", "query": query}
            )
            assert response.status_code == 200
            row = response.json()["data"]["items"][0]
            assert row["title"] == data.item.name
            assert row["title_en"] == "Synthetic Test Scholarship ABC 2027"
            assert row["title_zh"] == "合成测试奖学金 ABC 2027"
            assert row["applicant_scope"] == "domestic_only"
            seen.append(row["id"])
            catalogue = api.get("/api/catalogue", params={"q": query}).json()["data"]
            assert [entry["opportunity_id"] for entry in catalogue["entries"]] == [
                str(data.item.opportunity_id)
            ]
        assert len(set(seen)) == 1
        for query in ("海洋工学", "Ocean Engineering", "海洋工程"):
            page = api.get(
                "/api/catalogue/explore", params={"tab": "universities", "query": query}
            ).json()["data"]
            row = page["items"][0]["matching_programmes"][0]
            assert row["name"] == "海洋工学 MSc 2027"
            assert row["name_en"] == "Ocean Engineering MSc 2027"
            assert row["name_zh"] == "海洋工程 MSc 2027"
