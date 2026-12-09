import hashlib
import json
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.university_enrichment import (
    DATA_PATH,
    OfficialPhotoReference,
    UniversityEnrichment,
    UniversityPhoto,
    read_university_enrichment,
    university_enrichments,
)

PUBLIC = Path(__file__).resolve().parents[1] / "frontend" / "public"


def test_all_catalogue_institutions_have_offline_enrichment_and_explicit_gaps():
    catalogue = {p.university_id: p for p in universities()}
    rows = university_enrichments()
    assert rows.keys() == catalogue.keys()
    for university_id, row in rows.items():
        assert row.university_id == university_id
        assert row.name == catalogue[university_id].name
        assert row.sources, row.key
        assert 3 <= len(row.photos) <= 5, row.key
        assert {"description", "institution_type"} <= {fact.field for fact in row.facts}
        sources = {source.key: source for source in row.sources}
        for fact in row.facts:
            source = sources[fact.source_key]
            assert source.status == "retrieved"
            if source.kind == "reference":
                assert fact.field in {"description", "founded_year", "institution_type"}
                assert fact.method == "reference-page-review"
            else:
                assert source.kind == "official"
                host = source.url.host
                assert any(
                    host == domain or host.endswith("." + domain)
                    for domain in catalogue[university_id].official_domains
                ), (row.key, source.url)


def test_every_ready_asset_is_distinct_local_image_with_matching_hash_and_bytes():
    for row in university_enrichments().values():
        hashes = set()
        titles = set()
        for photo in row.photos:
            if photo.storage == "remote_reference":
                assert photo.local_path is None and photo.license_url is None
                assert photo.rights_status in {"unknown", "all_rights_reserved"}
                continue
            path = PUBLIC / photo.local_path.lstrip("/")
            assert path.is_file(), photo.local_path
            data = path.read_bytes()
            signature = b"\x89PNG\r\n\x1a\n" if path.suffix == ".png" else b"\xff\xd8\xff"
            assert data.startswith(signature), photo.local_path
            assert len(data) == photo.bytes
            assert hashlib.sha256(data).hexdigest() == photo.sha256
            assert photo.sha256 not in hashes and photo.title not in titles
            hashes.add(photo.sha256)
            titles.add(photo.title)
            assert photo.author and photo.subject_evidence and photo.license_url
            assert photo.status == "ready"


def test_cached_enrichment_is_deeply_read_only_and_unknown_uuid_is_absent():
    rows = university_enrichments()
    row = next(iter(rows.values()))
    assert read_university_enrichment(row.university_id) is row
    assert read_university_enrichment(str(row.university_id)) is row
    assert read_university_enrichment(uuid4()) is None
    with pytest.raises(TypeError):
        rows[row.university_id] = row
    with pytest.raises(ValidationError, match="frozen"):
        row.name = "Changed"
    if row.photos:
        with pytest.raises(ValidationError, match="frozen"):
            row.photos[0].author = "Changed"
    assert isinstance(row.photos, tuple)
    assert isinstance(row.sources, tuple)
    assert isinstance(row.facts, tuple)


def test_unattributed_and_blocked_profile_facts_are_rejected():
    row = next(row for row in university_enrichments().values() if row.facts)
    data = row.model_dump(mode="json")
    data["facts"][0]["source_key"] = "missing"
    with pytest.raises(ValueError, match="retrieved official source"):
        UniversityEnrichment.model_validate(data)
    data = row.model_dump(mode="json")
    key = data["facts"][0]["source_key"]
    for source in data["sources"]:
        if source["key"] == key:
            source["status"] = "blocked"
    with pytest.raises(ValueError, match="retrieved official source"):
        UniversityEnrichment.model_validate(data)


def test_wrong_uuid_duplicate_photo_and_cross_university_path_are_rejected(tmp_path):
    row = next(row for row in university_enrichments().values() if row.photos)
    data = row.model_dump(mode="json")
    data["photos"].append(data["photos"][0])
    with pytest.raises(ValueError, match="Duplicate photo"):
        UniversityEnrichment.model_validate(data)
    data = row.model_dump(mode="json")
    data["photos"][0]["local_path"] = "/universities/gallery/other/photo.jpg"
    with pytest.raises(ValueError, match="belong to its university"):
        UniversityEnrichment.model_validate(data)
    snapshot = json.loads(DATA_PATH.read_text())
    entry = snapshot["universities"].pop(str(row.university_id))
    snapshot["universities"][str(identity("university:wrong-key"))] = entry
    path = tmp_path / "enrichment.json"
    path.write_text(json.dumps(snapshot))
    with pytest.raises(ValueError, match="stable catalogue identity"):
        university_enrichments(path)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("local_path", "/universities/gallery/../outside.jpg"),
        ("source_page", "https://example.com/wiki/File:Wrong.jpg"),
        ("image_url", "https://example.com/photo.jpg"),
        ("license_url", "https://example.com/permission"),
        ("license", "All rights reserved"),
    ],
)
def test_ready_photo_requires_safe_local_path_and_reusable_commons_metadata(field, value):
    photo = next(row.photos[0] for row in university_enrichments().values() if row.photos)
    data = photo.model_dump(mode="json")
    data[field] = value
    with pytest.raises(ValueError):
        UniversityPhoto.model_validate(data)


def _reference_snapshot(field="description", value="Public research university"):
    row = next(iter(university_enrichments().values()))
    data = row.model_dump(mode="json")
    data["photos"] = []
    data["sources"] = [{
        "key": "reference",
        "url": "https://en.wikipedia.org/wiki/University",
        "kind": "reference",
        "status": "retrieved",
        "checked_at": "2026-12-05T00:00:00+08:00",
        "detail": "Test reference, never admissions evidence.",
    }]
    data["facts"] = [{
        "field": field,
        "value": value,
        "source_key": "reference",
        "excerpt": "Reference background assertion.",
        "method": "reference-page-review",
    }]
    return data


@pytest.mark.parametrize(
    ("field", "value"),
    [("description", "Research university"), ("founded_year", 1900),
     ("institution_type", "public university")],
)
def test_reference_background_preserves_source_kind_and_method(field, value):
    row = UniversityEnrichment.model_validate(_reference_snapshot(field, value))
    exported = row.model_dump(mode="json")
    assert exported["sources"][0]["kind"] == "reference"
    assert exported["facts"][0]["method"] == "reference-page-review"
    assert exported["facts"][0]["field"] == field
    assert exported["facts"][0]["value"] == value


@pytest.mark.parametrize(
    "field",
    ["address", "official_website", "about_url", "campus_url", "student_life_url",
     "contact_url", "admissions_url", "campus_overview", "student_life_overview"],
)
def test_reference_cannot_support_other_profile_or_admissions_fields(field):
    is_url = field.endswith("_url") or field == "official_website"
    value = "https://www.manchester.ac.uk/" if is_url else "Campus text"
    with pytest.raises(ValueError, match="three background fields"):
        UniversityEnrichment.model_validate(_reference_snapshot(field, value))


@pytest.mark.parametrize(
    "url",
    ["https://evilwikipedia.org/", "https://en.wikipedia.org.evil.example/",
     "https://example.com/", "http://en.wikipedia.org/wiki/University"],
)
def test_reference_rejects_unapproved_or_spoofed_hosts(url):
    data = _reference_snapshot()
    data["sources"][0]["url"] = url
    with pytest.raises(ValueError, match="approved HTTPS"):
        UniversityEnrichment.model_validate(data)


def test_reference_cannot_masquerade_as_official_or_use_an_official_method():
    data = _reference_snapshot()
    data["sources"][0]["kind"] = "official"
    with pytest.raises(ValueError, match="labelled reference"):
        UniversityEnrichment.model_validate(data)
    data = _reference_snapshot()
    data["facts"][0]["method"] = "official-page-review"
    with pytest.raises(ValueError, match="three background fields"):
        UniversityEnrichment.model_validate(data)


def _remote_photo():
    row = next(iter(university_enrichments().values()))
    profile = next(p for p in universities() if p.university_id == row.university_id)
    base = "https://" + profile.official_domains[0]
    return row, {
        "storage": "remote_reference", "status": "remote_reference",
        "id": "test-remote", "title": "Official campus view",
        "alt": "Campus building", "author": "Photographer not credited",
        "source_page": base + "/about", "image_url": base + "/campus.jpg",
        "rights_status": "unknown", "rights_note": "Reference only, no reuse permission.",
        "sha256": "a" * 64, "bytes": 20000,
        "checked_at": "2026-12-05T00:00:00+08:00",
        "subject_evidence": "Official campus-gallery context.",
        "verification": "Image visually checked.",
    }


def test_official_remote_photo_is_explicitly_not_a_free_local_asset():
    row, photo = _remote_photo()
    data = row.model_dump(mode="json")
    data["photos"] = [photo]
    accepted = UniversityEnrichment.model_validate(data).photos[0]
    assert isinstance(accepted, OfficialPhotoReference)
    assert accepted.storage == "remote_reference"
    assert accepted.local_path is None and accepted.license_url is None
    assert accepted.rights_status == "unknown"
    for field, value in [
        ("local_path", "/universities/gallery/unlicensed.jpg"),
        ("license_url", "https://creativecommons.org/licenses/by/4.0/"),
        ("status", "ready"),
    ]:
        with pytest.raises(ValueError):
            OfficialPhotoReference.model_validate({**photo, field: value})


@pytest.mark.parametrize("field", ["source_page", "image_url"])
def test_remote_photos_reject_external_and_spoofed_hosts(field):
    row, photo = _remote_photo()
    data = row.model_dump(mode="json")
    urls = [
        "https://example.com/campus.jpg",
        str(photo[field]).replace(".ac.uk", ".ac.uk.evil.example"),
    ]
    for url in urls:
        data["photos"] = [{**photo, field: url}]
        with pytest.raises(ValueError, match="verified institution hosts"):
            UniversityEnrichment.model_validate(data)


def test_source_keys_are_unique_and_album_is_capped_at_five():
    row = next(iter(university_enrichments().values()))
    data = row.model_dump(mode="json")
    data["sources"].append(data["sources"][0])
    with pytest.raises(ValueError, match="Source keys must be unique"):
        UniversityEnrichment.model_validate(data)
    data = row.model_dump(mode="json")
    data["photos"] = [data["photos"][0]] * 6
    with pytest.raises(ValueError):
        UniversityEnrichment.model_validate(data)


def test_official_sources_and_url_values_require_the_actual_institution_host():
    row = next(iter(university_enrichments().values()))
    data = row.model_dump(mode="json")
    data["sources"] = [{
        "key": "official", "url": "https://example.com/",
        "kind": "official", "status": "retrieved",
        "checked_at": "2026-12-05T00:00:00+08:00", "detail": "Wrong institution.",
    }]
    data["facts"] = []
    with pytest.raises(ValueError, match="institution's verified hosts"):
        UniversityEnrichment.model_validate(data)
    profile = next(p for p in universities() if p.university_id == row.university_id)
    data["sources"][0]["url"] = "https://" + profile.official_domains[0] + "/"
    data["facts"] = [{
        "field": "contact_url", "value": "https://example.com/contact",
        "source_key": "official", "excerpt": "Contact", "method": "official-page-review",
    }]
    with pytest.raises(ValueError, match="URL fact values"):
        UniversityEnrichment.model_validate(data)


@pytest.mark.parametrize("field", ["source_page", "image_url"])
def test_remote_photo_urls_reject_http_and_credentials(field):
    _, photo = _remote_photo()
    for url in [
        str(photo[field]).replace("https://", "http://", 1),
        str(photo[field]).replace("https://", "https://user:password@", 1),
    ]:
        with pytest.raises(ValueError, match="HTTPS URLs with no credentials"):
            OfficialPhotoReference.model_validate({**photo, field: url})


@pytest.mark.parametrize(
    "url",
    ["https://user:password@en.wikipedia.org/wiki/University",
     "https://user@www.wikidata.org/wiki/Q1"],
)
def test_source_urls_reject_credentials_even_on_approved_hosts(url):
    data = _reference_snapshot()
    data["sources"][0]["url"] = url
    with pytest.raises(ValueError, match="no credentials"):
        UniversityEnrichment.model_validate(data)


def test_published_founding_dates_keep_scope_and_brief_evidence():
    for row in university_enrichments().values():
        for fact in row.facts:
            assert len(fact.excerpt) <= 240
            if fact.field == "founded_year":
                assert fact.scope


def test_combined_official_facts_keep_all_retrieved_citations():
    row = next(iter(university_enrichments().values()))
    profile = next(p for p in universities() if p.university_id == row.university_id)
    base = "https://" + profile.official_domains[0]
    data = row.model_dump(mode="json")
    data["sources"] = [
        {
            "key": key, "url": base + "/" + key, "kind": "official",
            "status": "retrieved", "checked_at": "2026-12-05T00:00:00+08:00",
            "detail": "Official profile/history evidence.",
        }
        for key in ("profile", "history")
    ]
    data["facts"] = [{
        "field": "description", "value": "Institutional status and founding history.",
        "source_key": "profile", "additional_source_keys": ["history"],
        "excerpt": "Paraphrased source evidence: institutional status/history.",
        "method": "official-page-review",
    }]
    accepted = UniversityEnrichment.model_validate(data)
    assert accepted.facts[0].additional_source_keys == ("history",)
    data["sources"][1]["status"] = "blocked"
    with pytest.raises(ValueError, match="retrieved source references"):
        UniversityEnrichment.model_validate(data)
    data["sources"][1]["status"] = "retrieved"
    data["facts"][0]["additional_source_keys"] = ["missing"]
    with pytest.raises(ValueError, match="retrieved source references"):
        UniversityEnrichment.model_validate(data)
    data["facts"][0]["additional_source_keys"] = ["history"]
    data["sources"][1].update(
        kind="reference", url="https://en.wikipedia.org/wiki/University"
    )
    with pytest.raises(ValueError, match="official/reference distinction"):
        UniversityEnrichment.model_validate(data)


@pytest.mark.parametrize(
    ("key", "rejected_ids"),
    [
        ("cn-tianjin", {"adc57b32f6439b9ede96"}),
        ("cn-qinghai", {"e4c2ddc2f3ea762d0716", "7ad36e3be18592a518b2"}),
    ],
)
def test_other_institutions_photos_do_not_satisfy_the_album_minimum(key, rejected_ids):
    row = next(row for row in university_enrichments().values() if row.key == key)
    assert 3 <= len(row.photos) <= 5
    assert not rejected_ids.intersection(photo.id for photo in row.photos)


def test_nanjing_normal_history_does_not_use_the_museum_opening_as_foundation():
    row = next(row for row in university_enrichments().values() if row.key == "cn-nanjing-normal")
    facts = {fact.field: fact for fact in row.facts}
    founded = facts["founded_year"]
    assert founded.value == 1902
    assert "lineage" in founded.scope
    assert "1952" in founded.scope and "1984" in founded.scope
    assert "2025" not in str(facts["description"].value)
    assert "1902" in facts["description"].excerpt
    assert "1952" in facts["description"].excerpt
    assert "1984" in facts["description"].excerpt


def test_covers_preserve_the_nine_field_licensed_local_contract():
    covers = json.loads((PUBLIC / "universities/gallery/covers.json").read_text())
    rows = university_enrichments()
    assert set(covers) == {
        str(uid) for uid, row in rows.items()
        if any(photo.storage == "local" for photo in row.photos)
    }
    for uid, row in rows.items():
        if str(uid) not in covers:
            assert all(photo.storage == "remote_reference" for photo in row.photos)
            continue
        photo = next(photo for photo in row.photos if photo.storage == "local")
        cover = covers[str(uid)]
        assert set(cover) == {
            "image", "imageAlt", "sourceUrl", "credit", "license",
            "licenseUrl", "university", "fileTitle", "localEdits",
        }
        assert cover["image"] == photo.local_path
        assert cover["imageAlt"] == photo.alt
        assert cover["sourceUrl"] == str(photo.source_page)
        assert cover["licenseUrl"] == str(photo.license_url)
        assert photo.rights_status == "reusable_licensed"
