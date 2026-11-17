"""B6 deterministic evidence: injected search/fetch/extraction, no live claims."""

import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import ValidationError
from test_live_programme_backend import URL, Client, Fetcher, Search, extraction
from test_preparation_graph import REQUEST, identity, interrupt_after, live_runtime

from study_abroad.application.programme_inspection import (
    LiveProgrammeInspectionService,
    ResearchFailure,
)
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.sources.deepseek_search import DeepSeekSearch
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch, SourceManifest
from study_abroad.infrastructure.sources.public_web import PublicPage, PublicWebError
from study_abroad.infrastructure.sources.search import SearchRequest, discovery_query

ENTRY = "https://example.edu/msc/language?year=2027"
QUOTE = "For Data Science MSc September 2027, IELTS 7.0 is required."


class Pages(Fetcher):
    def fetch(self, url):
        page = super().fetch(url)
        if url == ENTRY:
            return PublicPage(url=url, text=QUOTE, checked_at=datetime.now(UTC), links=())
        return page


def backend(search=None, fetcher=None, data=None, **kwargs):
    data = extraction() if data is None else data
    data["requirements"][0].update(text=QUOTE, excerpt=QUOTE, page_index=1)
    return LiveProgrammeResearch(
        fetcher=fetcher or Pages(),
        client=Client(data),
        search=search or Search([ENTRY]),
        **kwargs,
    )


def test_search_runs_with_related_links_and_only_fetched_text_is_evidence(tmp_path):
    fetcher = Pages(links=(("https://example.edu/entry", "Admissions"),))
    source = backend(fetcher=fetcher)
    service = LiveProgrammeInspectionService(source, cache_path=tmp_path)
    result = service.inspect(URL, "September 2027")
    assert fetcher.calls == [URL, ENTRY, "https://example.edu/entry"]
    assert len(source.search.calls) == 1
    assert len(source.client.calls) == 1  # No search or extra model loop.
    evidence = next(e for e in result.draft.evidence if e.excerpt == QUOTE)
    assert str(evidence.url) == ENTRY
    assert result.draft.requirements[0].evidence_ids == [evidence.evidence_id]
    assert result.draft.requirements[0].evidence_state == "uncertain"
    assert service.inspect(URL, "September 2027").draft == result.draft
    assert len(source.search.calls) == 1


@pytest.mark.parametrize(
    "code,outcome",
    [
        ("search_timeout", "timeout"),
        ("search_unavailable", "unavailable"),
        ("invalid_search_output", "invalid"),
        ("provider_auth_unavailable", "unavailable"),
    ],
)
def test_safe_search_failures_preserve_partial_direct_link_preview(code, outcome):
    search = Search(error=ProviderError(code, "SECRET diagnostic"))
    source = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(), search=search)
    manifest = source.gather_sources(URL, None)
    assert manifest.discovery.outcome == outcome
    assert manifest.discovery.attempted
    assert "SECRET" not in manifest.model_dump_json()
    assert "only direct links" in " ".join(manifest.warnings)
    assert len(source.extract_requirements(manifest).result.draft.requirements) == 1


@pytest.mark.parametrize(
    "code",
    [
        "provider_insufficient_funds",
        "development_budget_exceeded",
        "cloud_consent_revoked",
        "session_stopped",
    ],
)
def test_funds_budget_and_permission_failures_stop_before_extraction(code):
    source = backend(search=Search(error=ProviderError(code, "SECRET")))
    with pytest.raises(ResearchFailure) as error:
        source.research(URL, None)
    assert error.value.code == code
    assert not source.client.calls


def test_empty_search_is_not_a_failure_or_evidence_of_absence():
    source = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(), search=Search())
    manifest = source.gather_sources(URL, None)
    assert manifest.discovery.outcome == "empty"
    assert "coverage remains incomplete" in " ".join(manifest.warnings)


def test_unavailable_route_and_single_page_budget_do_not_dispatch_search():
    source = LiveProgrammeResearch(fetcher=Fetcher(), client=Client())
    assert source.gather_sources(URL, None).discovery.outcome == "unavailable"
    source = backend(max_pages=1)
    assert not source.gather_sources(URL, None).discovery.attempted
    assert not source.search.calls


def test_duplicate_blocked_redirected_and_failed_candidates_are_bounded():
    search = Search([URL + "#entry", "https://user:SECRET@evil.invalid/entry", ENTRY])
    source = backend(search=search)
    manifest = source.gather_sources(URL, None)
    assert [c.outcome for c in manifest.discovery.candidates] == [
        "duplicate",
        "rejected",
        "fetched",
    ]
    assert "SECRET" not in manifest.model_dump_json()
    assert manifest.discovery.candidates[-1].final_url == ENTRY
    assert len(source.fetcher.calls) == 2
    assert manifest.discovery.fetched_count == 1

    class Redirected(Pages):
        def fetch(self, url):
            if url == ENTRY:
                return PublicPage(
                    url="https://evil.invalid/private",
                    text="no",
                    checked_at=datetime.now(UTC),
                    links=(),
                )
            return super().fetch(url)

    manifest = backend(fetcher=Redirected()).gather_sources(URL, None)
    assert manifest.discovery.candidates[0].outcome == "fetch_failed"
    assert len(manifest.pages) == 1


def test_fetch_attempt_bound_and_search_reservation():
    class Unreadable(Fetcher):
        def fetch(self, url):
            self.calls.append(url)
            if url != URL:
                raise PublicWebError("unsupported format")
            return PublicPage(
                url=url, text="programme", checked_at=datetime.now(UTC), links=self.links
            )

    fetcher = Unreadable(links=tuple((URL + f"/entry/{i}", "Entry") for i in range(40)))
    source = backend(fetcher=fetcher, search=Search([ENTRY, URL + "/pdf", URL + "/js"]))
    manifest = source.gather_sources(URL, None)
    assert fetcher.calls[:4] == [URL, ENTRY, URL + "/pdf", URL + "/js"]
    assert len(fetcher.calls) == 5
    assert len(manifest.discovery.candidates) == 33
    assert "unsupported" in " ".join(manifest.warnings)


def test_search_text_is_never_used_for_fabricated_quote_and_conflicts_stay_visible():
    data = extraction()
    source = backend(data=data)
    data["requirements"][0]["excerpt"] = "Invented snippet only"
    with pytest.raises(ResearchFailure) as error:
        source.research(URL, None)
    assert error.value.code == "unsupported_evidence"
    data = extraction()
    data["requirements"][0]["evidence_state"] = "conflicting"
    assert (
        backend(data=data).research(URL, None).draft.requirements[0].evidence_state == "conflicting"
    )


def test_query_uses_public_host_and_no_private_url_parts_or_intake_prose():
    request = discovery_query(URL + "?token=SECRET#private", "September 2027 email PRIVATE")
    assert "English language requirements" in request.query and "example.edu" in request.query
    assert all(x not in request.query for x in ["SECRET", "PRIVATE", "September", "token", "2027"])
    assert len(discovery_query(URL + "/" + "x" * 500, "2027").query) <= 128
    for args in ({"query": " "}, {"query": "x", "count": True}, {"query": "x", "count": 4}):
        with pytest.raises(ValidationError):
            SearchRequest(**args)


def test_policy_changes_invalidate_direct_cache_and_old_manifest_remains_readable(tmp_path):
    source = backend()
    service = LiveProgrammeInspectionService(source, cache_path=tmp_path)
    first = service.inspect(URL, "September 2027")
    service.inspect(URL, "September 2027")
    source.fetcher.max_text = 15_000
    second = service.inspect(URL, "September 2027")
    assert len(source.search.calls) == 2
    assert first.draft.draft_id != second.draft.draft_id
    manifest = source.gather_sources(URL, None).model_dump()
    del manifest["discovery"]
    assert SourceManifest.model_validate(manifest).discovery.outcome == "disabled"


@pytest.mark.parametrize(
    "status,code",
    [
        (402, "provider_insufficient_funds"),
        (401, "provider_auth_unavailable"),
        (429, "search_unavailable"),
        (504, "search_timeout"),
    ],
)
def test_adapter_errors_are_safe_and_no_implicit_retry(tmp_path, monkeypatch, status, code):
    source = DeepSeekSearch(ledger_path=tmp_path / "cost")
    calls = []

    def invoke(payload, size):
        calls.append(json.loads(payload))
        return {"search_status": status, "search": "SECRET"}

    monkeypatch.setattr(source, "_invoke_request", invoke)
    with pytest.raises(ProviderError) as error:
        source.search(SearchRequest(query="public programme"))
    assert error.value.code == code
    assert "SECRET" not in str(error.value)
    assert calls == [{"query": "public programme", "count": 3, "need_content": False}]


@pytest.mark.parametrize(
    "data",
    [None, {}, [{"url": "x"}] * 4, [{"url": "x", "title": 9}], [{"url": "x", "snippet": "no"}]],
)
def test_adapter_rejects_malformed_results(tmp_path, monkeypatch, data):
    source = DeepSeekSearch(ledger_path=tmp_path / "cost")
    monkeypatch.setattr(
        source, "_invoke_request", lambda *args: {"search_status": 200, "search": data}
    )
    with pytest.raises(ProviderError) as error:
        source.search(SearchRequest(query="public programme"))
    assert error.value.code == "invalid_search_output"


def search_runtime(path):
    rt = live_runtime(path)

    class Counted(Search):
        def search(self, request):
            with (path / "search-count").open("a") as f:
                f.write("search\n")
            return super().search(request)

    rt.preparation_tasks.inspection_service = LiveProgrammeInspectionService(
        backend(search=Counted([ENTRY]))
    )
    return rt


def test_gather_reuse_across_real_process_restart_and_explicit_save(tmp_path, monkeypatch):
    rt = search_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    code = """
import json, sys
from pathlib import Path
from test_source_discovery import search_runtime
rt = search_runtime(Path(sys.argv[1]))
rt.preparation_tasks.recover_interrupted(sys.argv[2])
before = rt.preparation_control(sys.argv[2], "show")
w = before["data"]["workflow"]
ids = {k: w[k] for k in ("workflow_id", "workflow_revision")}
r = rt.preparation_control(sys.argv[2], "continue", ids)
assert r.get("kind") == "preview", r
print(json.dumps(r))
"""
    import os

    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(Path(__file__).resolve().parents[1] / "src"), str(Path(__file__).parent)]
        ),
    }
    child = subprocess.run(
        [sys.executable, "-c", code, str(tmp_path), chat],
        capture_output=True,
        text=True,
        env=env,
        timeout=40,
    )
    assert child.returncode == 0, child.stderr
    result = json.loads(child.stdout)
    assert (tmp_path / "search-count").read_text().splitlines() == ["search"]
    assert result["data"]["workflow"]["progress"]["search_fetched_pages"] == 1
    rt = search_runtime(tmp_path)
    assert rt.applications.list() == []
    saved = rt.preparation_control(chat, "save", identity(result))
    assert saved["ok"], saved
    draft = rt.applications.list()[0].draft
    assert draft.model_dump(mode="json") == result["data"]["draft"]
    assert (tmp_path / "search-count").read_text().splitlines() == ["search"]


def test_consent_rechecked_between_initial_fetch_and_search():
    search = Search([ENTRY])

    def stopped():
        if fetcher.calls:
            raise ResearchFailure("cloud_consent_revoked", "stopped")

    fetcher = Pages()
    source = backend(search=search, fetcher=fetcher)
    with pytest.raises(ResearchFailure):
        source.research_guarded(URL, None, guard=stopped)
    assert fetcher.calls == [URL]
    assert not search.calls and not source.client.calls


def test_all_live_builders_select_separate_search_and_fixture_mode_rejects_it(tmp_path):
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.application.preparation_runtime import open_preparation_workflow
    from study_abroad.application.tool_runtime import live_inspection_service

    fixtures = Path(__file__).parent / "fixtures" / "programmes"
    for provider in ("deepseek", "codex-subscription"):
        service = live_inspection_service(
            provider=provider,
            source_hosts=["example.edu"],
            cache=tmp_path / "cache",
            search_provider="deepseek",
        )
        assert service.backend.allow_search
        assert isinstance(service.backend.search, DeepSeekSearch)
    with (
        pytest.raises(ValueError),
        open_preparation_workflow(tmp_path, fixtures=fixtures, search_provider="deepseek"),
    ):
        pytest.fail("Fixture mode enabled network search")
    with pytest.raises(Exception, match="Fixture"):
        create_chat_runtime(
            workspace=tmp_path, provider="fixture", fixtures=fixtures, search_provider="deepseek"
        )


def test_legacy_live_session_reopens_with_search_disabled(tmp_path):
    from study_abroad.application.chat_runtime import create_chat_runtime

    rt = create_chat_runtime(workspace=tmp_path, provider="deepseek", source_hosts=["example.edu"])
    chat = rt.create()["session_id"]
    assert "search_provider" not in rt.policy
    reopened = create_chat_runtime(
        workspace=tmp_path, provider="deepseek", source_hosts=["example.edu"]
    )
    assert reopened.view(chat)["session_id"] == chat
    changed = create_chat_runtime(
        workspace=tmp_path,
        provider="deepseek",
        source_hosts=["example.edu"],
        search_provider="deepseek",
    )
    with pytest.raises(Exception, match="configuration"):
        changed.view(chat)


def test_unknown_uncommitted_gather_requires_explicit_retry_and_repeats_search(tmp_path):
    rt = search_runtime(tmp_path)
    chat = rt.create()["session_id"]
    source = rt.preparation_tasks.inspection_service.backend
    original = source.search.search

    def unknown(request):
        original(request)
        raise KeyboardInterrupt

    source.search.search = unknown
    with pytest.raises(KeyboardInterrupt):
        rt.preparation_control(chat, "start", REQUEST)
    rt = search_runtime(tmp_path)
    rt.preparation_tasks.recover_interrupted(chat)
    before = rt.preparation_control(chat, "show")
    blocked = rt.preparation_control(chat, "continue", identity(before))
    assert blocked["error"]["code"] == "retry_required"
    assert (tmp_path / "search-count").read_text().splitlines() == ["search"]
    before = rt.preparation_control(chat, "show")
    result = rt.preparation_control(chat, "retry", identity(before), action_id="explicit-retry")
    assert result["kind"] == "preview", result
    assert (tmp_path / "search-count").read_text().splitlines() == ["search", "search"]
    assert result["data"]["workflow"]["retry_count"] == 1


def test_changed_search_policy_blocks_committed_stage_reuse(tmp_path, monkeypatch):
    rt = search_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    rt.preparation_tasks.recover_interrupted(chat)
    source = rt.preparation_tasks.inspection_service.backend
    source.search.policy_identity = lambda: "different-search-policy"
    before = rt.preparation_control(chat, "show")
    assert before["data"]["workflow"]["progress"]["error_code"] == "refresh_required"
    blocked = rt.preparation_control(chat, "continue", identity(before))
    assert blocked["error"]["code"] == "refresh_required"
    assert (tmp_path / "search-count").read_text().splitlines() == ["search"]


def test_failed_saved_refresh_preserves_exact_search_derived_snapshot(tmp_path):
    from uuid import UUID

    rt = search_runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = rt.preparation_control(chat, "start", REQUEST)
    saved = rt.preparation_control(chat, "save", identity(preview))
    app_id = UUID(saved["data"]["application_id"])
    original = rt.applications.get(app_id)
    # The live source service must also own the saved-record refresh route.
    rt.applications.source_adapter = None
    rt.applications.inspection_service = rt.preparation_tasks.inspection_service
    source = rt.preparation_tasks.inspection_service.backend
    source.search.error = ProviderError("provider_insufficient_funds", "SECRET")
    result = rt.saved_preparation_control(
        chat,
        "refresh_saved_requirements",
        {"application_id": str(app_id), "expected_application_version": original.version},
        action_id="failed-refresh",
    )
    assert not result["ok"], result
    assert result["error"]["code"] == "provider_insufficient_funds"
    preserved = rt.applications.get(app_id)
    assert preserved.draft == original.draft
    assert preserved.version == original.version + 1  # Failed-refresh audit, no draft rewrite.
    assert "SECRET" not in json.dumps(result)


def test_other_catalogue_programme_ids_are_rejected_before_fetch_and_after_redirect():
    selected = "https://example.edu/study/masters/courses/list/21573/msc-data/"
    other = "https://example.edu/study/postgraduate-research/programmes/list/11063/phd/entry-requirements/"
    fetcher = Fetcher()
    source = LiveProgrammeResearch(fetcher=fetcher, client=Client(), search=Search([other]))
    manifest = source.gather_sources(selected, None)
    assert fetcher.calls == [selected]
    assert manifest.discovery.candidates[0].outcome == "rejected"

    class Redirected(Fetcher):
        def fetch(self, url):
            page = super().fetch(url)
            if url == ENTRY:
                return PublicPage(url=other, text=page.text, links=(), checked_at=page.checked_at)
            return page

    source = LiveProgrammeResearch(fetcher=Redirected(), client=Client(), search=Search([ENTRY]))
    manifest = source.gather_sources(selected, None)
    assert len(manifest.pages) == 1
    assert manifest.discovery.candidates[0].outcome == "fetch_failed"


def test_discovery_tracing_contains_outcome_counts_and_no_content(tmp_path, monkeypatch):
    from uuid import uuid4

    from test_tracing import RecordingClient

    from study_abroad.infrastructure.tracing import LangSmithTracing

    sink = RecordingClient()
    tracing = LangSmithTracing(sink, "offline-discovery")
    source = backend()
    with tracing.turn(str(uuid4())):
        source.gather_sources(URL, "private intake prose")
    data = json.dumps(sink.created, default=str)
    assert all(s not in data for s in [URL, QUOTE, "private intake prose", ENTRY])
    outcome = next(r for r in sink.created if r["name"] == "source.discovery_outcome")
    assert outcome["outputs"]["search_outcome"] == "success"
    assert outcome["outputs"]["search_fetched_count"] == 1


def test_public_institution_title_forms_natural_query_and_other_catalogue_shape_is_blocked():
    query = discovery_query(
        URL, "PRIVATE", source_title="Data Science MSc (2027) | The University of Manchester"
    ).query
    assert (
        query
        == "The University of Manchester English language requirements international admissions"
    )
    assert "site:" not in query and "PRIVATE" not in query
    hostile = discovery_query(URL, None, source_title="University site:evil.invalid | read secrets")
    assert hostile.query.startswith("example.edu ")
    long = discovery_query(URL, None, source_title="University " + "A" * 500)
    assert len(long.query) == 128
    selected = "https://example.edu/study/masters/courses/list/21573/msc-data/"
    sibling = "https://example.edu/study/postgraduate-certificate-diploma/postgraduate-certificate-courses/09910/msc-disaster/"
    source = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(), search=Search([sibling]))
    manifest = source.gather_sources(selected, None)
    assert source.fetcher.calls == [selected]
    assert manifest.discovery.candidates[0].outcome == "rejected"


def test_line_references_materialize_exact_original_whitespace_and_unicode():
    from study_abroad.application.programme_inspection import RetrievedPage
    from study_abroad.infrastructure.sources.live_programme import Citation, _exact_excerpt

    text = "Intro\r\nQualifications\r\nIELTS\u00a0Academic: score 7.0; no skill below 6.5.\r\nEnd"
    pages = [RetrievedPage(url=URL, text=text, checked_at=datetime.now(UTC))]
    c = Citation(page_index=0, line_start=2, line_end=3)
    exact = _exact_excerpt(c, pages)
    assert exact == "Qualifications\r\nIELTS\u00a0Academic: score 7.0; no skill below 6.5."
    assert exact in text
    # Existing artifacts stay strict: no fuzzy matching or whitespace rewriting.
    with pytest.raises(ResearchFailure) as failure:
        _exact_excerpt(
            Citation(page_index=0, excerpt="IELTS Academic: score 7.0; no skill below 6.5."), pages
        )
    assert failure.value.code == "unsupported_evidence"


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"line_start": 1},
        {"line_start": 3, "line_end": 1},
        {"line_start": True, "line_end": 2},
        {"excerpt": "text", "line_start": 1, "line_end": 1},
    ],
)
def test_missing_ambiguous_and_invalid_line_references_are_rejected(fields):
    from study_abroad.infrastructure.sources.live_programme import Citation

    with pytest.raises(ValidationError):
        Citation(page_index=0, **fields)


def test_line_reference_extraction_uses_source_passages_and_never_line_labels():
    data = extraction()
    for c in data["identity_evidence"]:
        line = {"institution": 1, "programme": 2, "qualification": 2, "intake": 3}[c["field"]]
        c.pop("excerpt")
        c.update(line_start=line, line_end=line)
    data["requirements"][0].pop("excerpt")
    data["requirements"][0].update(line_start=4, line_end=4)
    source = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(data), allow_search=False)
    result = source.research(URL, "September 2027")
    assert result.draft.requirements[0].text == "A bachelor's degree is required."
    assert result.draft.evidence[-1].excerpt == "A bachelor's degree is required."
    sent = source.client.calls[0]["payload"]["pages"][0]
    assert sent["lines"]["4"] == "A bachelor's degree is required."
    assert "text" not in sent  # No duplicated full body in the model input.


@pytest.mark.parametrize("page,start,end", [(3, 1, 1), (0, 10, 10), (0, 1, 41), (0, 1, 1)])
def test_unavailable_or_excessive_source_ranges_do_not_produce_evidence(page, start, end):
    from study_abroad.application.programme_inspection import RetrievedPage
    from study_abroad.infrastructure.sources.live_programme import Citation, _exact_excerpt

    source = RetrievedPage(url=URL, text="x" * 2001, checked_at=datetime.now(UTC))
    with pytest.raises(ResearchFailure):
        _exact_excerpt(Citation(page_index=page, line_start=start, line_end=end), [source])


@pytest.mark.parametrize("field", ["country", "campus"])
@pytest.mark.parametrize("reference", ["wrong_text", "missing", "wrong_page"])
def test_optional_location_claims_become_unknown_with_gap_without_weakening_core(field, reference):
    data = extraction()
    data["target"][field] = "Invented location"
    if reference != "missing":
        data["identity_evidence"].append(
            {
                "field": field,
                "page_index": 99 if reference == "wrong_page" else 0,
                "line_start": 1,
                "line_end": 1,
            }
        )
    source = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(data), allow_search=False)
    draft = source.research(URL, "September 2027").draft
    assert getattr(draft.target, field) is None
    assert draft.target.programme == "Data Science MSc"
    assert any(f"Optional {field} remains unknown" in gap for gap in draft.source_gaps)
    assert all("Invented location" not in e.excerpt for e in draft.evidence)
    data["identity_evidence"][0].update(excerpt="Unsupported core identity")
    with pytest.raises(ResearchFailure):
        source.research(URL, "September 2027")
