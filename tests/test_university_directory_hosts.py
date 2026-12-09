"""Verified university domain changes do not broaden other institutions' trust."""

import pytest
from pydantic import HttpUrl

from study_abroad.infrastructure.sources.china_catalogue import china_universities, identity
from study_abroad.infrastructure.sources.programme_directory import (
    PROGRAMME_SOURCE_HOSTS,
    check_official_urls,
)
from study_abroad.infrastructure.sources.scholarship_directory import DIRECTORY_HOSTS


def test_tsinghua_external_admissions_host_is_exact_and_institution_scoped():
    good = HttpUrl(
        "https://international.join-tsinghua.edu.cn/Admission1/Freshmen_Scholarships1.htm"
    )
    spoof = HttpUrl("https://international.join-tsinghua.edu.cn.example.org/")
    for hosts in (PROGRAMME_SOURCE_HOSTS, DIRECTORY_HOSTS):
        check_official_urls(("tsinghua.edu.cn",), [good], exact_hosts=hosts["cn-tsinghua"])
        with pytest.raises(ValueError, match="official HTTPS hosts"):
            check_official_urls(
                ("pku.edu.cn",), [good], exact_hosts=hosts.get("cn-peking", frozenset())
            )
        with pytest.raises(ValueError, match="official HTTPS hosts"):
            check_official_urls(("tsinghua.edu.cn",), [spoof], exact_hosts=hosts["cn-tsinghua"])


def test_tibet_domain_migration_retains_identity_and_announcement_evidence():
    rows = {p.university_id: p for p in china_universities()}
    tibet = rows[identity("university:cn-tibet")]
    assert {"utibet.edu.cn", "xzu.edu.cn"} <= set(tibet.official_domains)
    evidence = next(s for s in tibet.evidence if "xzu.edu.cn" in s.excerpt)
    assert str(evidence.url) == "https://www.utibet.edu.cn/"
    assert evidence.checked_at.date().isoformat() == "2026-12-05"
    check_official_urls(tuple(tibet.official_domains), [HttpUrl("https://www.xzu.edu.cn/")])
    peking = rows[identity("university:cn-peking")]
    with pytest.raises(ValueError, match="official HTTPS hosts"):
        check_official_urls(tuple(peking.official_domains), [HttpUrl("https://www.xzu.edu.cn/")])


@pytest.mark.parametrize(
    "host", ["academics.iu.edu", "exdd-academics.webapps.iu.edu"]
)
def test_indiana_published_degree_hosts_are_exact_and_institution_scoped(host):
    allowed = PROGRAMME_SOURCE_HOSTS["indiana"]
    check_official_urls(("indiana.edu",), [HttpUrl(f"https://{host}/")], exact_hosts=allowed)
    for rejected in (
        f"https://{host}.example.org/",
        f"https://unrelated.{host}/",
        f"http://{host}/",
        f"https://credentials@{host}/",
    ):
        with pytest.raises(ValueError, match="official HTTPS hosts"):
            check_official_urls(("indiana.edu",), [HttpUrl(rejected)], exact_hosts=allowed)
    with pytest.raises(ValueError, match="official HTTPS hosts"):
        check_official_urls(
            ("mcgill.ca",), [HttpUrl(f"https://{host}/")],
            exact_hosts=PROGRAMME_SOURCE_HOSTS.get("mcgill", frozenset()),
        )
