"""Match reviewed catalogue terms without changing stored labels or identities."""

import re
from collections.abc import Iterable, Mapping
from functools import lru_cache
from typing import NamedTuple
from unicodedata import normalize

from study_abroad.application.preparation_contracts import intake_identity, normalize_intake
from study_abroad.domain.profile import MONTH_NAMES

# These cover the indexed destinations and legacy labels accepted by Profile.
# Keep the browser's catalogue.ts terms and directional subject families aligned.
COUNTRIES = {
    "cn": ("China", "中国", "Mainland China", "中国大陆", "PRC"),
    "gb": ("United Kingdom", "英国", "UK", "Great Britain"),
    "ie": ("Ireland", "爱尔兰"),
    "nl": ("Netherlands", "荷兰"),
    "de": ("Germany", "德国"),
    "ch": ("Switzerland", "瑞士"),
    "it": ("Italy", "意大利"),
    "se": ("Sweden", "瑞典"),
    "fi": ("Finland", "芬兰"),
    "us": ("United States", "美国", "USA", "United States of America"),
    "ca": ("Canada", "加拿大"),
    "hk": ("Hong Kong", "中国香港", "香港", "Hong Kong SAR China"),
    "sg": ("Singapore", "新加坡"),
    "jp": ("Japan", "日本"),
    "au": ("Australia", "澳大利亚"),
    "nz": ("New Zealand", "新西兰"),
}

# Catalogue display labels and Profile's reviewed subject IDs/aliases.
SUBJECTS = {
    "Computer Science": ("计算机科学", "computing", "CS"),
    "Artificial Intelligence": (
        "人工智能",
        "artificial-intelligence",
        "AI",
        "机器学习",
        "Machine Learning",
    ),
    "Data Science": ("数据科学", "data-science", "数据分析", "Data Analytics"),
    "Engineering": ("工程与技术", "Technology"),
    "Environmental Studies": ("环境与可持续发展", "environment", "Sustainability", "ESG"),
    "Economics and Finance": (
        "经济与金融",
        "economics-finance",
        "Economics",
        "Finance",
        "经济学",
        "金融学",
    ),
    "Business and Management": (
        "商业与管理",
        "business-management",
        "Business",
        "Management",
        "商科",
    ),
    "Social Sciences": ("社会科学", "social-sciences", "社会学", "Sociology"),
    "Humanities": ("人文与语言", "Languages"),
    "Medicine and Health": ("医学与健康", "medicine-health", "Medicine", "Health"),
    "Public Health": ("公共卫生",),
    "Life Sciences": (
        "生命科学",
        "life-sciences",
        "Biology",
        "生物",
        "Biological Sciences",
        "Biological Science",
    ),
    "Arts and Design": ("艺术与设计", "arts-design", "Arts", "Design"),
    "Interdisciplinary": ("跨学科方向", "交叉学科", "复合方向"),
    "Nursing": ("护理", "护理学"),
    "Adult Nursing": ("成人护理",),
    "History": ("历史学",),
    "Mechanical Engineering": ("机械工程",),
    "Psychology": ("心理学",),
    "Education": ("教育学",),
    "Environmental Science": ("环境科学", "Environmental Sciences"),
    "Architecture": ("建筑学",),
    "Chemistry": ("化学",),
    "Arts, Humanities and Social Sciences": ("艺术、人文与社会科学",),
    "Science": ("理学",),
    "Law": ("法学",),
    "Commerce": ("商学",),
    "Pharmacology": ("药理学",),
    "Veterinary Science": ("兽医学",),
    "Public Policy": ("公共政策",),
    "Mathematics": ("数学",),
    "Astrophysics": ("天体物理学",),
    "Global Health": ("全球健康",),
    "Music Business": ("音乐产业",),
    "Aerospace Engineering": ("航空航天工程",),
    "Design and Media": ("设计与媒体",),
    "Sustainable Energy": ("可持续能源",),
    "International Relations": ("国际关系",),
    "Communication Studies": ("传播学",),
    "Anthropology": ("人类学",),
    "Agricultural Sciences": ("农业科学",),
    "Peace and Development Studies": ("和平与发展研究",),
    "Creative Writing": ("创意写作",),
    "Earth Observation and Geoinformatics": ("地球观测与地理信息学",),
    "All eligible taught postgraduate subjects": ("符合条件的授课型研究生学科",),
    "Eligible UK master’s programmes": ("符合条件的英国硕士项目",),
    "Eligible postgraduate academic disciplines": ("符合条件的研究生学科",),
    "Eligible KTH master’s programmes": ("符合条件的 KTH 硕士项目",),
}

# Families are directional: a general subject can include these narrower catalogue subjects.
SUBJECT_FAMILIES = {
    "nursing": {"adult nursing"},
    "engineering": {"mechanical engineering", "aerospace engineering"},
    "environmental studies": {"environmental science"},
    "medicine and health": {"public health", "global health"},
    "arts and design": {"arts, humanities and social sciences", "design and media"},
    "humanities": {"arts, humanities and social sciences"},
    "social sciences": {"arts, humanities and social sciences"},
}


def search_key(value: str | None) -> str:
    return " ".join(normalize("NFKC", value or "").casefold().split())


def _aliases(groups: Mapping[str, tuple[str, ...]]) -> dict[str, str]:
    return {
        search_key(alias): search_key(key)
        for key, aliases in groups.items()
        for alias in (key, *aliases)
    }


COUNTRY_KEYS = _aliases(COUNTRIES)
SUBJECT_KEYS = _aliases(SUBJECTS)


def country_key(value: str | None) -> str:
    key = search_key(value)
    return COUNTRY_KEYS.get(key, key)


@lru_cache(maxsize=256)
def _destinations(country: str) -> frozenset[str]:
    return frozenset(country_key(name) for name in country.split(",") if name.strip())


def country_matches(country: str, destination: str | None) -> bool:
    choices = _destinations(country)
    return not choices or country_key(destination) in choices


def country_label(value: str) -> str:
    aliases = COUNTRIES.get(country_key(value))
    return aliases[1] if aliases else value


def subject_key(value: str | None) -> str:
    key = search_key(value)
    return SUBJECT_KEYS.get(key, key)


def subject_matches(subject: str, value: str | None) -> bool:
    wanted, raw = subject_key(subject), search_key(subject)
    candidate = subject_key(value)
    if raw in SUBJECT_KEYS:
        return wanted == candidate or candidate in SUBJECT_FAMILIES.get(wanted, ())
    return bool(raw and raw in search_key(value))


def query_matches(query: str, values: Iterable[str | None]) -> bool:
    return search_key(query) in " ".join(search_key(value) for value in values if value)


def university_matches(
    query: str, name: str, name_zh: str | None = None, aliases: Iterable[str] = ()
) -> bool:
    return query_matches(query, (name, name_zh, *aliases))


class IntakeKey(NamedTuple):
    identity: str
    start_year: str | None = None
    edition_base: str | None = None


def intake_key(value: str | None) -> IntakeKey | None:
    key = search_key(value)
    if key in {"", "unknown", "unverified", "to be confirmed", "待核实", "未知", "待定"}:
        return None
    # The current catalogue explicitly labels an edition and a commencement window.
    # Their original text remains visible and an exact selection still matches it.
    edition = re.fullmatch(r"(.+)\s+\(edition \d+\)", key)
    if edition:
        base = intake_key(edition[1])
        return IntakeKey(key, base.start_year, base.identity) if base else None
    window = re.fullmatch(r"((?:19|20|21)\d{2}) r\d+: .+ commencement window", key)
    if window:
        return IntakeKey(key, window[1])
    try:
        identity = intake_identity(normalize_intake(key))
    except ValueError:
        return IntakeKey(key)
    chinese_month = re.fullmatch(r"(\d{4})年(\d{1,2})月(?:入学)?", identity)
    if chinese_month:
        year, month = chinese_month.groups()
        return IntakeKey(f"{MONTH_NAMES[int(month) - 1].lower()} {year}", year)
    identity = identity.replace("fall ", "autumn ")
    chinese_term = re.fullmatch(
        r"(?:(\d{4})年?(春季|秋季)(?:入学)?|(春季|秋季)\s*(\d{4}))", identity
    )
    if chinese_term:
        year = chinese_term[1] or chinese_term[4]
        term = "spring" if "春季" in identity else "autumn"
        return IntakeKey(f"{term} {year}", year)
    year = re.search(r"\b\d{4}\b", identity)
    return IntakeKey(identity, year[0] if year else None)


def intake_matches(requested: str | None, indexed: str | None) -> bool:
    """Match a year against a known start year; require specific scopes to agree."""
    wanted, actual = intake_key(requested), intake_key(indexed)
    return bool(
        wanted
        and actual
        and (
            wanted.identity in (actual.identity, actual.edition_base)
            or wanted.identity == wanted.start_year == actual.start_year
        )
    )
