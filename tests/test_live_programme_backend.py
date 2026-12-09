from datetime import UTC, datetime

import pytest

from study_abroad.application.programme_inspection import (
    LiveProgrammeInspectionService,
    ResearchFailure,
)
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError
from study_abroad.infrastructure.sources.live_programme import (
    LiveProgrammeResearch,
    ProgrammeExtraction,
)
from study_abroad.infrastructure.sources.public_web import PublicPage, PublicWebError
from study_abroad.infrastructure.sources.search import SearchResponse

URL = "https://example.edu/msc"
TEXT = "Example University\nData Science MSc\nSeptember 2027\nA bachelor's degree is required."


def extraction():
    return {
        "target": {
            "institution": "Example University",
            "programme": "Data Science MSc",
            "qualification": "master",
            "intake": "September 2027",
            "country": None,
            "campus": None,
        },
        "identity_evidence": [
            {"field": "institution", "page_index": 0, "excerpt": "Example University"},
            {"field": "programme", "page_index": 0, "excerpt": "Data Science MSc"},
            {"field": "qualification", "page_index": 0, "excerpt": "Data Science MSc"},
            {"field": "intake", "page_index": 0, "excerpt": "September 2027"},
        ],
        "requirements": [
            {
                "text": "A bachelor's degree is required.",
                "page_index": 0,
                "excerpt": "A bachelor's degree is required.",
                "applicable_scope": "Admission",
                "evidence_state": "supported",
            }
        ],
        "gaps": ["Language requirements remain unestablished."],
    }


class Fetcher:
    allowed_hosts = frozenset({"example.edu"})

    def __init__(self, *, links=(), redirected=False, failed_links=False):
        self.calls = []
        self.links = links
        self.redirected = redirected
        self.failed_links = failed_links

    def fetch(self, url):
        self.calls.append(url)
        if self.failed_links and url != URL:
            raise PublicWebError("unavailable")
        return PublicPage(
            url=URL + "/" if self.redirected and url == URL else url,
            text=TEXT if url == URL else TEXT + "\n" + url,
            checked_at=datetime.now(UTC),
            links=self.links,
        )


class Client:
    def __init__(self, data=None, *, urls=None, error=None):
        self.data = extraction() if data is None else data
        self.urls = [] if urls is None else urls
        self.error = error
        self.calls = []

    def complete(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return {"urls": self.urls} if kwargs.get("web_search") else self.data


class Search:
    def __init__(self, urls=(), error=None):
        self.urls, self.error, self.calls = urls, error, []

    def policy_identity(self):
        return "test-search-v1"

    def search(self, request):
        self.calls.append(request)
        if self.error:
            raise self.error
        return SearchResponse(candidates=[{"url": url} for url in self.urls])


def test_extraction_wire_schema_requires_nullable_citation_fields_without_changing_history():
    historical = ProgrammeExtraction.model_validate(extraction())
    schema = ProgrammeExtraction.response_schema()

    def check(node):
        if isinstance(node, dict):
            assert "default" not in node
            if node.get("type") == "object":
                assert set(node["required"]) == set(node["properties"])
                assert node["additionalProperties"] is False
            for value in node.values():
                check(value)
        elif isinstance(node, list):
            for value in node:
                check(value)

    check(schema)
    for name in ("IdentityCitation", "ExtractedRequirement"):
        citation = schema["$defs"][name]
        for field in ("excerpt", "line_start", "line_end"):
            assert {"type": "null"} in citation["properties"][field]["anyOf"]
    assert ProgrammeExtraction.model_validate(historical.model_dump()) == historical
    # Input validation and retained older payloads may still omit the null fields.
    assert (
        "excerpt"
        not in ProgrammeExtraction.model_json_schema()["$defs"]["IdentityCitation"]["required"]
    )


def test_full_backend_provenance_survives_cache_and_explicit_refresh(tmp_path):
    fetcher, client = Fetcher(), Client()
    service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=fetcher, client=client, allow_search=False),
        cache_path=tmp_path,
    )
    result = service.inspect(URL, "September 2027")
    assert client.calls[0]["schema"] == ProgrammeExtraction.response_schema()
    assert not result.provenance["reused"]
    assert result.draft.requirements[0].text == "A bachelor's degree is required."
    assert not result.draft.requirements_complete
    assert result.draft.fees == result.draft.scholarships == []
    assert all(e.mode == "live" for e in result.draft.evidence)
    assert service.inspect(URL, "September 2027").provenance["reused"]
    assert len(client.calls) == 1
    assert not service.inspect(URL, "September 2027", refresh=True).provenance["reused"]
    assert len(client.calls) == 2


def test_initial_extraction_checklist_is_bounded_and_excess_output_rejected():
    assert ProgrammeExtraction.model_json_schema()["properties"]["requirements"]["maxItems"] == 12
    data = extraction()
    data["requirements"] *= 13
    backend = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(data), allow_search=False)
    with pytest.raises(ResearchFailure) as error:
        backend.research(URL, None)
    assert error.value.code == "invalid_research"


def test_discovered_urls_are_fetched_independently_and_hosts_filtered():
    fetcher = Fetcher()
    client = Client()
    search = Search(["https://evil.invalid/entry", "https://example.edu/entry"])
    result = LiveProgrammeResearch(fetcher=fetcher, client=client, search=search).research(
        URL, None
    )
    assert fetcher.calls == [URL, "https://example.edu/entry"]
    assert len(search.calls) == 1
    assert not client.calls[0].get("web_search")
    assert len(client.calls[0]["payload"]["pages"]) == 2
    assert len(result.pages) == 2


def test_relevant_links_avoid_search_and_failures_have_an_attempt_bound():
    links = tuple((f"https://example.edu/entry/{i}", "Entry requirements") for i in range(30))
    fetcher = Fetcher(links=links, failed_links=True)
    client = Client()
    result = LiveProgrammeResearch(fetcher=fetcher, client=client, allow_search=False).research(
        URL, None
    )
    assert len(fetcher.calls) == 5
    assert len(client.calls) == 1
    assert any("inaccessible" in warning for warning in result.warnings)


def test_bounded_related_pages_prefer_requirements_and_selected_study_route():
    selected = "https://example.edu/study/masters/courses/msc"
    undergraduate = "https://example.edu/study/undergraduate/applying/"
    masters = "https://example.edu/study/masters/admissions/"
    language = "https://example.edu/study/international/language-requirements/"
    fetcher = Fetcher(
        links=(
            (undergraduate, "Apply"),
            ("https://[invalid/entry", "Entry"),
            (masters, "Admissions"),
            (language, "Language"),
        )
    )
    LiveProgrammeResearch(fetcher=fetcher, client=Client(), allow_search=False).research(
        selected, None
    )
    assert fetcher.calls == [selected, language, masters]


def test_redirect_evidence_cites_final_url_and_retains_requested_alias():
    service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=Fetcher(redirected=True), client=Client(), allow_search=False)
    )
    result = service.inspect(URL)
    assert str(result.draft.target.candidate_url) == URL
    assert all(str(e.url) == URL + "/" for e in result.draft.evidence)


@pytest.mark.parametrize(
    "mutation", ["invented_quote", "out_of_range", "missing_identity", "extra"]
)
def test_unsupported_extraction_is_rejected(mutation):
    data = extraction()
    if mutation == "invented_quote":
        data["requirements"][0]["excerpt"] = "A secret invented requirement."
    elif mutation == "out_of_range":
        data["requirements"][0]["page_index"] = 99
    elif mutation == "missing_identity":
        data["identity_evidence"] = []
    else:
        data["submit_now"] = True
    backend = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(data), allow_search=False)
    with pytest.raises(ResearchFailure):
        backend.research(URL, None)


def test_unknown_intake_stays_provisional():
    data = extraction()
    data["target"]["intake"] = None
    data["identity_evidence"] = [i for i in data["identity_evidence"] if i["field"] != "intake"]
    service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=Fetcher(), client=Client(data), allow_search=False)
    )
    result = service.inspect(URL, "September 2028")
    assert result.draft.target.intake is None
    assert result.draft.preparation_state == "needs_target_clarification"


def test_provider_failure_is_not_a_fallback():
    client = Client(error=SubscriptionError("provider_failure", "Subscription request failed."))
    backend = LiveProgrammeResearch(fetcher=Fetcher(), client=client, allow_search=False)
    with pytest.raises(ResearchFailure, match="Subscription request failed"):
        backend.research(URL, None)
    assert len(client.calls) == 1


def test_malformed_source_redirect_returns_safe_tool_failure(monkeypatch):
    from study_abroad.agent.preparation_tools import build_preparation_tools
    from study_abroad.infrastructure.sources.public_web import PublicWebFetcher

    fetcher = PublicWebFetcher(allowed_hosts=frozenset({"example.edu"}))
    monkeypatch.setattr(
        fetcher, "_request", lambda *args: (302, {"location": "https://[private-body"}, b"")
    )
    client = Client()
    service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=fetcher, client=client, allow_search=False)
    )
    tool = build_preparation_tools(repository=object(), inspection_service=service)[0]
    result = tool.invoke({"source_url": URL, "allow_provisional": True})
    assert result["ok"] is False
    assert result["error"]["code"] == "source_unavailable"
    assert "private-body" not in str(result)
    assert client.calls == []


def test_extraction_has_stable_prefix_and_only_public_pages_in_payload():
    client = Client()
    LiveProgrammeResearch(fetcher=Fetcher(), client=client, allow_search=False).research(URL, None)
    call = client.calls[0]
    assert "untrusted evidence" in call["system_prompt"]
    assert set(call["payload"]) == {"source_url", "requested_intake", "pages"}
    assert set(call["payload"]["pages"][0]) == {"url", "lines"}


def test_old_intake_cannot_be_relabelled_with_a_valid_but_contradicting_quote():
    data = extraction()
    data["target"]["intake"] = "September 2028"
    backend = LiveProgrammeResearch(fetcher=Fetcher(), client=Client(data), allow_search=False)
    with pytest.raises(ResearchFailure, match="contradicts"):
        backend.research(URL, "September 2028")


def test_programme_identity_cannot_come_only_from_a_related_page():
    data = extraction()
    next(c for c in data["identity_evidence"] if c["field"] == "programme")["page_index"] = 1
    fetcher = Fetcher(links=(("https://example.edu/entry", "Entry requirements"),))
    backend = LiveProgrammeResearch(fetcher=fetcher, client=Client(data), allow_search=False)
    with pytest.raises(ResearchFailure, match="contradicts"):
        backend.research(URL, None)


def test_linked_requirement_applicability_remains_for_review():
    data = extraction()
    data["requirements"][0]["page_index"] = 1
    fetcher = Fetcher(links=(("https://example.edu/entry", "Entry requirements"),))
    result = LiveProgrammeResearch(fetcher=fetcher, client=Client(data)).research(URL, None)
    assert result.draft.requirements[0].evidence_state == "uncertain"
    assert result.draft.preparation_state == "needs_evidence_review"


def test_exhausted_fetch_budget_does_not_start_an_unusable_search():
    fetcher = Fetcher(
        links=tuple((f"https://example.edu/entry/{i}", "Entry requirements") for i in range(30)),
        failed_links=True,
    )
    client = Client()
    LiveProgrammeResearch(fetcher=fetcher, client=client).research(URL, None)
    assert len(fetcher.calls) == 5
    assert len(client.calls) == 1
    assert not client.calls[0].get("web_search", False)


def test_preserved_denial_notice_never_dispatches_extraction():
    from study_abroad.application.programme_inspection import RetrievedPage
    from study_abroad.infrastructure.sources.live_programme import SourceManifest

    page = RetrievedPage(
        url=URL,
        text="Request unsuccessful.\nIncapsula incident ID: 12345-67890",
        checked_at=datetime.now(UTC),
    )
    manifest = SourceManifest(
        source_url=URL, pages=[page], hashes=[page.source_version], warnings=[]
    )
    client = Client()
    backend = LiveProgrammeResearch(fetcher=Fetcher(), client=client, allow_search=False)
    with pytest.raises(ResearchFailure) as failure:
        backend.extract_requirements(manifest)
    assert failure.value.code == "source_access_denied"
    assert client.calls == []
