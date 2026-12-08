"""Regression cases for sourced routes, historical funding and catalogue fragments."""

import pytest
from test_browser_workspace import client, runtime

from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.programme_directory import (
    read_academic_units,
    read_programme_directory,
)
from study_abroad.infrastructure.sources.scholarship_details import read_scholarship_details
from study_abroad.infrastructure.sources.university_enrichment import university_enrichments


def profile(key):
    return next(p for p in universities() if p.university_id == identity(f"university:{key}"))


def test_dalian_fee_categories_are_not_degrees_or_current_international_offers():
    directory = read_programme_directory(profile("cn-dalian-technology"))
    rows = [p for p in directory.programmes if p.source_key.startswith("major-settings-2024-")]
    assert {"哲学", "经济学", "计算机科学与技术"} <= {p.name for p in rows}
    assert {"Undergraduates", "(Architecture)", "(Art Design)"}.isdisjoint(
        p.name for p in directory.programmes
    )
    sources = {s.key: s for s in directory.sources}
    for row in rows:
        assert sources[row.source_key].audience == "general"
        assert row.languages == []
        assert row.url is None  # The shared table is bibliography, not an individual course page.
        assert "Historical2024" in row.admissions_note
    second_degree = next(
        p for p in rows
        if p.name == "计算机科学与技术" and p.source_key.endswith("second-bachelor")
    )
    assert "Second-bachelor route" in second_degree.admissions_note


def test_sjtu_wrapped_major_cells_are_not_research_groups_or_fragment_degrees():
    directory = read_programme_directory(profile("cn-shanghai-jiao-tong"))
    rows = {p.name: p for p in directory.programmes if p.source_key == "directory-ec8cbb580960"}
    assert "Mechanical Engineering" in rows
    assert "Power Engineering and Engineering Thermophysics" in rows
    assert {"Mechanical", "Engineering", "Technology", "Solid Mechanics"}.isdisjoint(rows)
    assert rows["Mechanical Engineering"].level == "master"
    assert rows["Mechanical Engineering"].additional_levels == ["phd"]
    # The table and introductory offering sentence differ; do not guess a degree.
    assert rows["Computer Science and Technology"].level is None
    assert "May2027" in rows["Mechanical Engineering"].admissions_note


def test_nnu_english_list_does_not_inherit_chinese_taught_fees_or_headings():
    directory = read_programme_directory(profile("cn-nanjing-normal"))
    assert {"硕士专业", "博士专业"}.isdisjoint(p.name for p in directory.programmes)
    psychology = next(p for p in directory.programmes if p.name == "应用心理")
    assert psychology.level == "master"
    assert psychology.languages == ["English"]
    assert psychology.url is None
    assert "Chinese-taught" in psychology.admissions_note
    assert "no English-programme fee" in psychology.admissions_note
    assert "18,200" not in psychology.admissions_note


def test_indiana_course_url_preserves_the_specific_qualification_not_just_a_title():
    directory = read_programme_directory(profile("indiana"))
    accounting = next(
        p for p in directory.programmes
        if p.name == "Accounting (Bachelor of Science)" and p.unit == "Kelley School of Business"
    )
    assert str(accounting.url) == (
        "https://academics.iu.edu/degrees/bloomington/"
        "bachelor-of-science-in-business/accounting.html"
    )
    assert "Bachelor of Science in Business" in accounting.admissions_note
    assert accounting.languages == []
    assert accounting.name_zh.startswith("会计")


def test_historical_tibet_awards_and_cupl_policy_are_not_current_open_calls():
    tibet = read_scholarship_details(profile("cn-tibet"))
    assert any("国家奖学金" in a.title for a in tibet)
    for award in tibet:
        assert award.published_title_years == ["2020"]
        assert "historical" in award.call_status
        assert "Nationality eligibility and current availability unverified" in award.scope_note
    cupl = read_scholarship_details(profile("cn-china-political-science-law"))
    beijing = next(
        a for a in cupl
        if (a.title, str(a.url), str(a.source_url)) == (
            "北京来华留学生政府奖学金",
            "https://sis.cupl.edu.cn/info/1027/3429.htm",
            "https://sis.cupl.edu.cn/info/1027/3429.htm",
        )
    )
    assert "policy" in beijing.call_status
    assert beijing.reviewed_facts["benefit"]


def test_corrected_named_routes_are_exposed_through_the_public_directory_api(tmp_path):
    with client(runtime(tmp_path)) as c:
        key = identity("university:cn-nanjing-normal")
        response = c.get(f"/api/catalogue/universities/{key}/programme-directory")
        assert response.status_code == 200
        rows = response.json()["data"]["programmes"]
        psychology = next(p for p in rows if p["name"] == "应用心理")
        assert psychology["languages"] == ["English"]
        assert not any(p["name"] in {"硕士专业", "博士专业"} for p in rows)


@pytest.mark.parametrize(
    "key,field,expected",
    [
        ("cn-nanjing-agricultural", "about_url", "https://www.njau.edu.cn/xxjj_1033/list.htm"),
        ("cn-nanjing-agricultural", "admissions_url", "https://zsgz.njau.edu.cn/"),
        ("cn-china-pharmaceutical", "admissions_url",
         "https://gjc.cpu.edu.cn/_upload/article/files/56/8d/32d93f8a46dfa4f1c237676a9192/"
         "b2b2dfb2-b1d5-4b8e-b738-80e5c62fcc91.pdf"),
        ("cn-anhui", "admissions_url", None),
        ("cn-xiamen", "admissions_url", "https://admissions.xmu.edu.cn/index.htm"),
        ("cn-shandong", "admissions_url", "https://www.istudy.sdu.edu.cn/"),
        ("cn-shandong", "student_life_url", "https://www.sdu.edu.cn/sfdh/zxxs.htm"),
        ("cn-china-petroleum-east", "admissions_url", "https://zhaosheng.upc.edu.cn"),
        ("cn-sun-yat-sen", "contact_url", None),
        ("cn-southwest-finance-economics", "contact_url",
         "https://office.swufe.edu.cn/bszn/xndh.htm"),
        ("cn-northwestern-polytechnical", "admissions_url",
         "https://studyat.nwpu.edu.cn/ADMISSIONS1.htm"),
        ("cn-shaanxi-normal", "about_url", "https://www.snnu.edu.cn/xxgk/xxjj.htm"),
        ("cn-shaanxi-normal", "admissions_url", None),
        ("cn-shaanxi-normal", "student_life_url", "https://www.snnu.edu.cn/fktd/zxxs.htm"),
        ("cn-xinjiang", "admissions_url", "https://www.xju.edu.cn/zsjy/lxszs.htm"),
    ],
)
def test_reviewed_navigation_is_a_real_destination_or_an_explicit_gap(key, field, expected):
    enrichment = university_enrichments()[identity(f"university:{key}")]
    matches = [fact for fact in enrichment.facts if fact.field == field]
    gap = f"Not verified in this bounded snapshot: {field}."
    if expected is None:
        assert matches == []
        assert gap in enrichment.gaps
    else:
        assert [fact.value for fact in matches] == [expected]
        assert gap not in enrichment.gaps
        assert "转换链接错误" not in matches[0].value


def test_dalian_qualified_iot_preserves_unqualified_historical_cessation_warning():
    rows = read_programme_directory(profile("cn-dalian-technology")).programmes
    iot = next(p for p in rows if p.name == "物联网工程（中外合作办学）")
    assert "code080905;" in iot.admissions_note
    assert "纳米材料与技术、物联网工程专业于2014年停止招生" in iot.admissions_note
    assert "footnote uses the unqualified name" in iot.admissions_note
    assert "does not establish whether" in iot.admissions_note
    assert "subsequently reopened or is currently closed" in iot.admissions_note


@pytest.mark.parametrize(
    "names,path",
    [
        (["化工学院", "人工智能学院 AI HUB", "医学部",
          "大连理工大学白俄罗斯国立大学联合学院"], "dllszxq.htm"),
        (["软件学院", "大连理工大学-立命馆大学国际信息与软件学院", "集成电路学院"],
         "kfqxq.htm"),
        (["大连理工大学莱斯特国际学院", "化工海洋与生命学院",
          "大连理工大学昆士兰科技国际工学院"], "pjxq.htm"),
    ],
)
def test_dalian_units_link_to_their_actual_campus_directory(names, path):
    directory = read_academic_units(profile("cn-dalian-technology"))
    sources = {s.key: s for s in directory.sources}
    units = {u.name: u for u in directory.units}
    for name in names:
        unit = units[name]
        assert str(sources[unit.source_key].url) == f"https://www.dlut.edu.cn/xbxy/{path}"
        assert unit.url is None
        assert unit.parent is None


def test_nnu_unit_cards_exclude_stale_footer_and_independent_colleges():
    directory = read_academic_units(profile("cn-nanjing-normal"))
    names = {u.name for u in directory.units}
    assert {
        "能源科学与工程学院", "南京师范大学麦考瑞大学联合学院", "秉文农学院",
        "金陵女子学院/社会学院/会计学院",
        "计算机与电子信息学院 / 人工智能学院",
    } <= names
    assert "能源与机械工程学院" not in names
    assert not any("中北" in name or "泰州" in name for name in names)
    sources = {s.key: s for s in directory.sources}
    for unit in directory.units:
        assert str(sources[unit.source_key].url) == "https://www.njnu.edu.cn/xysz.htm"
        assert unit.kind == "other" and unit.parent is None and unit.url is None


def test_bupt_budget_units_retain_grouping_and_dated_non_admissions_scope():
    directory = read_academic_units(profile("cn-beijing-posts-telecommunications"))
    names = {u.name for u in directory.units}
    assert {
        "计算机学院（国家示范性软件学院）", "网络教育学院（继续教育学院）",
        "玛丽女王海南学院", "体育部",
    } <= names
    assert "国家示范性软件学院" not in names
    source = directory.sources[0]
    assert "April2026" in source.scope
    assert "not proof of open programmes or international admissions" in source.scope
    assert source.coverage == "partial"
    assert all(u.kind == "other" and u.parent is None and u.url is None for u in directory.units)


def test_sjtu_school_380_alias_is_one_unit_with_all_three_source_locators():
    directory = read_academic_units(profile("cn-shanghai-jiao-tong"))
    names = [unit.name for unit in directory.units]
    full = "上海交通大学上海高级金融学院"
    assert names.count(full) == 1
    assert "上海高级金融学院" not in names
    unit = next(u for u in directory.units if u.name == full)
    source = next(s for s in directory.sources if s.key == unit.source_key)
    assert "published aliases 上海高级金融学院 and 上海交通大学上海高级金融学院" in source.scope
    expected = {
        "d8d74d1e6301d41c3be40e75bd8061c8.pdf#page=7",
        "34e4ac2d52cfe1310f9264eee4caa89a.pdf#page=12",
        "e5089f10e617b8423efcd1beb77d99ad.pdf#page=12",
    }
    assert all(locator in source.scope for locator in expected)
    mba = next(
        p for p in read_programme_directory(profile("cn-shanghai-jiao-tong")).programmes
        if p.unit == full
    )
    assert mba.unit in names
