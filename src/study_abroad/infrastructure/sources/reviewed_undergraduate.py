"""Individually checked English bachelor's routes, separate from portal automation."""

from uuid import UUID

from study_abroad.domain.catalogue_views import ProgrammeView, TuitionWaiverView
from study_abroad.infrastructure.sources.catalogue_data import identity

_HIT = identity("university:cn-harbin-technology")
_NPU = identity("university:cn-northwestern-polytechnical")
_HIT_MAJORS = (
    "https://studyathit.hit.edu.cn/_upload/article/files/96/2d/cc4244394e8f9d67e13e22595fe3/"
    "ad8c6e47-3334-424d-95cd-db91debaf9a2.xls"
)


def reviewed_bachelor(university_id: UUID) -> ProgrammeView | None:
    offer: TuitionWaiverView
    if university_id == _HIT:
        guide = "https://studyathit.hit.edu.cn/18337/list.htm"
        majors = _HIT_MAJORS
        scope = "2027/28 international bachelor's list, English row 93. CSCA subjects in F76–F93."
        offer = {
            "annual_tuition_cny": 26000,
            "fees": {
                "annual_insurance_cny": [1000],
                "application_cny": 600,
                "self_funded_application_cny": 500,
                "monthly_room_cny": [800, 1000],
            },
            "admission_close": "2027-05-31",
            "award": "HIT International Students Scholarship · Elite",
            "award_zh": "哈尔滨工业大学国际学生奖学金 · Elite",
            "award_url": "https://studyathit.hit.edu.cn/18367/list.htm",
            "award_close": "2027-04-20",
            "admission_batches": [],
            "time_zone": None,
            "next_check": "Check CSCA maths and physics. The English class needs 20 students.",
            "next_check_zh": "核实 CSCA 数学和物理要求，确认英文班能否达到 20 人开班门槛。",
            "terms": (
                "Insurance CNY 1,000 per year. Housing CNY 800–1,000 per month, excluding "
                "utilities and internet. Check billable months. Applying for funding costs CNY 600 "
                "versus CNY 500 for direct self-funding. HIT prohibits simultaneous scholarship "
                "applications. Check the scope before applying. Self-funded admission is separate."
            ),
            "terms_zh": (
                "保险每年 1,000 元。住宿每月 800–1,000 元，水电网费另计，请确认收费月数。"
                "奖学金申请费 600 元，直接自费申请费 500 元。哈工大禁止同时申请多项奖学金，"
                "请先核实适用范围。落选后不能假定自动转为自费。"
            ),
        }
    elif university_id == _NPU:
        guide = "https://studyat.nwpu.edu.cn/info/1089/2124.htm"
        majors = "https://studyat.nwpu.edu.cn/info/1089/1651.htm"
        scope = "2027 international undergraduate guide, School of Computer Science, English."
        offer = {
            "annual_tuition_cny": 25000,
            "fees": {
                "annual_insurance_cny": [800, 1800],
                "application_cny": 600,
                "self_funded_application_cny": 600,
                "annual_triple_room_cny": 5400,
                "refundable_deposit_cny": 3000,
            },
            "admission_close": "2027-05-20",
            "award": "NPU President Scholarship · First Prize",
            "award_zh": "西北工业大学校长奖学金 · 一等奖",
            "award_url": "https://studyat.nwpu.edu.cn/info/1011/2120.htm",
            "award_close": "2027-05-20",
            "admission_batches": ["2026-12-31", "2027-02-28", "2027-04-15", "2027-05-20"],
            "time_zone": "Asia/Shanghai",
            "next_check": "Check CSCA maths and physics. Major may fill before the final batch.",
            "next_check_zh": "核实 CSCA 数学和物理要求及下一批次名额，专业招满可提前关闭。",
            "terms": (
                "Triple room CNY 5,400 and insurance CNY 800–1,800 per year. Application fee "
                "CNY 600. Check proof of funds. After pre-admission the First Prize deposit is "
                "CNY 3,000, usually returned in November or December after in-person registration. "
                "No registration means no refund. Self-funded students deposit full tuition."
            ),
            "terms_zh": (
                "三人间每年 5,400 元，保险每年 800–1,800 元。申请费 600 元。请核实资金证明。"
                "预录取后，一等奖押金为 3,000 元，通常于线下报到后 11 至 12 月退还，未报到不退。"
                "自费生押金为全额学费。"
            ),
        }
    else:
        return None
    title = "Computer Science and Technology (English)"
    return {
        "name": title,
        "name_en": title,
        "name_zh": "计算机科学与技术（英文授课）",
        "levels": ["bachelor"],
        "languages": ["English"],
        "campus": None,
        "url": guide,
        "source_key": "international-cs-bachelor-2027",
        "source_url": majors,
        "applicant_scope": None,
        "admissions_note": offer["next_check"],
        "checked_on": "2026-12-17",
        "source_scope": scope,
        "opportunity_id": None,
        "intake": "2027/2028",
        "tuition_waiver": offer,
    }
