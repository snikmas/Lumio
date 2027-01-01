"""Discovery from a blank local profile, without saved comparison examples."""

from pathlib import Path

import pytest
from test_catalogue_memory_tools import runtime, send

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.catalogue_explore import explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.catalogue_data import identity


@pytest.mark.parametrize("subject", ["Computer Science", "计算机科学与技术"])
def test_bilingual_degree_search_and_wren_share_exact_routes(tmp_path: Path, subject: str) -> None:
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    service = DiscoveryService(BrowserWorkspace(rt))
    result = explore(
        service,
        tab="universities",
        country="China",
        degree="bachelor",
        subject=subject,
        language="english",
        limit=100,
    )
    offers = {
        group["university"]["university_id"]: row
        for group in result["items"]
        for row in group["matching_programmes"]
        if row.get("tuition_waiver")
    }
    hit = str(identity("university:cn-harbin-technology"))
    npu = str(identity("university:cn-northwestern-polytechnical"))
    assert offers.keys() == {hit, npu}
    for school, row in offers.items():
        assert row["levels"] == ["bachelor"] and row["intake"] == "2027/2028"
        assert row["languages"] == ["English"]
        assert "preparation_route" not in row and row["opportunity_id"] is None
        args = {
            "university_id": school,
            "kind": "programme",
            "level": "bachelor",
            "name": row["name"],
            "url": row["url"],
        }
        detail = send(rt, chat, "Check this course", "get_directory_detail", args)
        assert detail["data"]["record"] == row
        invalid = send(
            rt, chat, "Verify degree", "get_directory_detail", {**args, "level": "master"}
        )
        assert invalid["error"]["code"] == "opportunity_not_found"
    harbin = offers[hit]["tuition_waiver"]
    assert harbin["annual_tuition_cny"] == 26000
    assert harbin["fees"]["annual_insurance_cny"] == [1000]
    assert harbin["fees"]["monthly_room_cny"] == [800, 1000]
    assert harbin["fees"]["self_funded_application_cny"] == 500
    assert harbin["award_close"] == "2027-04-20" < harbin["admission_close"] == "2027-05-31"
    assert "20 students" in harbin["next_check"] and harbin["time_zone"] is None
    assert offers[hit]["source_url"].endswith(".xls")
    xian = offers[npu]["tuition_waiver"]
    assert xian["annual_tuition_cny"] == 25000
    assert xian["fees"]["annual_insurance_cny"] == [800, 1800]
    assert xian["fees"]["annual_triple_room_cny"] == 5400
    assert xian["fees"]["application_cny"] == 600
    assert xian["fees"]["refundable_deposit_cny"] == 3000
    assert xian["admission_batches"][0] == "2026-12-31"
    assert xian["admission_batches"][-1] == xian["award_close"] == "2027-05-20"
    assert xian["time_zone"] == "Asia/Shanghai"
    assert rt.applications.list() == []
