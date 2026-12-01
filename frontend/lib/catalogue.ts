import {localizedLabels, t, currentLanguage} from './language.ts'
import type {CatalogueViewState} from './catalogue-view-state'
import type {Evidence, Target} from './workspace-api'

type Money = {amount: string | null; currency: string}
type SourcedDeadline = {label: string; source_text: string; date: string | null; time: string | null; timezone: string | null; applicable_scope: string; evidence_ids: string[]}
type Fee = {evidence_state?: string; description: string; money: Money; period: string; note: string; academic_year?: string | null}
type Benefit = {description: string; money?: Money | null; tuition_percent?: string | null; period?: string | null}
export type CatalogueRequirement = {requirement_id: string; text: string; evidence_ids: string[]; document_kind: string | null; applicable_scope?: string}

export type Opportunity = {
  opportunity_id: string
  university_id: string | null
  kind: 'programme' | 'scholarship'
  name: string
  name_en?: string | null
  name_zh?: string | null
  name_translation_reference?: string | null
  target: Target & {qualification?: string | null; campus?: string | null; major?: string | null; study_mode?: string | null}
  fees: Fee[]
  evidence: Evidence[]
  unknowns: string[]
  mode: string
  scholarship?: {conditions: string[]; note: string; benefits: Benefit[]} | null
  catalogue: {
    scope?: string
    applicable_scope?: string | null
    deadlines?: SourcedDeadline[]
    funding_note?: string | null
    provider_category?: string | null
    provider_name?: string | null
    benefit_type?: string
    subject: string
    checked_at: string
    funding_state: string
    funding_ids: string[]
    programme_ids: string[]
    costs: Fee[]
    requirements: CatalogueRequirement[]
    application_method: string
    deadline: string | null
    coverage_note: string
  }
}

export type Capability = {available: boolean; reason: string | null; intake?: string | null; intake_note?: string | null; funding_checklist_available?: boolean}
export type University = {
  university_id: string
  name: string
  name_zh?: string | null
  aliases?: string[]
  country: string
  city?: string | null
  official_url?: string | null
  designations?: ("985" | "211")[]
  coverage_status?: "selected_programmes" | "institution_directory"
  evidence?: Evidence[]
  gaps?: string[]
  programme_directory_url?: string | null
  scholarship_directory_count?: number | null
  programme_directory_count?: number | null
  funding_directory_url?: string | null
  checked_at?: string
  coverage_note: string
  funding_coverage: string
  award_count: number
}
export type Catalogue = {
  entries: Opportunity[]
  coverage: string
  preparation_by_id: Record<string, Capability>
  next_offset: number | null
}
export type SavedItem = {
  opportunity_id: string
  snapshot: Opportunity
  current: Opportunity | null
  note: string
  revision: number
  status: string
  stale: boolean
}

export const providerLabels: Record<string, string> = localizedLabels({university: '校内奖学金', government: '政府奖学金', external: '外部机构资助', consortium: '联合项目资助'})
export const benefitLabels: Record<string, string> = localizedLabels({full: '全额资助（含生活费）', partial: '部分资助', tuition_discount: '学费优惠', unknown: '资助范围待核实'})
export const fundingLabels: Record<string, string> = localizedLabels({unknown: '资助情况待核实', information_available: '有资助信息，资格待核实', partial_tuition: '部分学费减免', full_tuition: '全额学费', tuition_and_living: '学费与明确的生活资助'})
export const degreeLabels: Record<string, string> = localizedLabels({bachelor: '本科', master: '硕士', phd: '博士'})

// The backend catalogue_matching.py uses these same indexed terms and subject families.
const countryTerms: Record<string, readonly string[]> = {
  cn: ["China", "中国", "Mainland China", "中国大陆", "PRC"],
  gb: ["United Kingdom", "英国", "UK", "Great Britain"],
  ie: ["Ireland", "爱尔兰"],
  nl: ["Netherlands", "荷兰"],
  de: ["Germany", "德国"],
  ch: ["Switzerland", "瑞士"],
  it: ["Italy", "意大利"],
  se: ["Sweden", "瑞典"],
  fi: ["Finland", "芬兰"],
  us: ["United States", "美国", "USA", "United States of America"],
  ca: ["Canada", "加拿大"],
  hk: ["Hong Kong", "中国香港", "香港", "Hong Kong SAR China"],
  sg: ["Singapore", "新加坡"],
  jp: ["Japan", "日本"],
  au: ["Australia", "澳大利亚"],
  nz: ["New Zealand", "新西兰"],
}

const subjectTerms: Record<string, readonly string[]> = {
  "Computer Science": ["计算机科学", "computing", "CS"],
  "Artificial Intelligence": ["人工智能", "artificial-intelligence", "AI", "机器学习", "Machine Learning"],
  "Data Science": ["数据科学", "data-science", "数据分析", "Data Analytics"],
  "Engineering": ["工程与技术", "Technology"],
  "Environmental Studies": ["环境与可持续发展", "environment", "Sustainability", "ESG"],
  "Economics and Finance": ["经济与金融", "economics-finance", "Economics", "Finance", "经济学", "金融学"],
  "Business and Management": ["商业与管理", "business-management", "Business", "Management", "商科"],
  "Social Sciences": ["社会科学", "social-sciences", "社会学", "Sociology"],
  "Humanities": ["人文与语言", "Languages"],
  "Medicine and Health": ["医学与健康", "medicine-health", "Medicine", "Health"],
  "Public Health": ["公共卫生"],
  "Life Sciences": ["生命科学", "life-sciences", "Biology", "生物", "Biological Sciences", "Biological Science"],
  "Arts and Design": ["艺术与设计", "arts-design", "Arts", "Design"],
  "Interdisciplinary": ["跨学科方向", "交叉学科", "复合方向"],
  "Nursing": ["护理", "护理学"],
  "Adult Nursing": ["成人护理"],
  "History": ["历史学"],
  "Mechanical Engineering": ["机械工程"],
  "Psychology": ["心理学"],
  "Education": ["教育学"],
  "Environmental Science": ["环境科学", "Environmental Sciences"],
  "Architecture": ["建筑学"],
  "Chemistry": ["化学"],
  "Arts, Humanities and Social Sciences": ["艺术、人文与社会科学"],
  "Science": ["理学"],
  "Law": ["法学"],
  "Commerce": ["商学"],
  "Pharmacology": ["药理学"],
  "Veterinary Science": ["兽医学"],
  "Public Policy": ["公共政策"],
  "Mathematics": ["数学"],
  "Astrophysics": ["天体物理学"],
  "Global Health": ["全球健康"],
  "Music Business": ["音乐产业"],
  "Aerospace Engineering": ["航空航天工程"],
  "Design and Media": ["设计与媒体"],
  "Sustainable Energy": ["可持续能源"],
  "International Relations": ["国际关系"],
  "Communication Studies": ["传播学"],
  "Anthropology": ["人类学"],
  "Agricultural Sciences": ["农业科学"],
  "Peace and Development Studies": ["和平与发展研究"],
  "Creative Writing": ["创意写作"],
  "Earth Observation and Geoinformatics": ["地球观测与地理信息学"],
  "All eligible taught postgraduate subjects": ["符合条件的授课型研究生学科"],
  "Eligible UK master’s programmes": ["符合条件的英国硕士项目"],
  "Eligible postgraduate academic disciplines": ["符合条件的研究生学科"],
  "Eligible KTH master’s programmes": ["符合条件的 KTH 硕士项目"],
}

const periodLabels: Record<string, string> = localizedLabels({
  academic_year: '每学年', semester: '每学期', subject: '每学科', once: '一次性', programme: '整个项目',
})

export const unknown = '待核实'
export const filters = {query: '', country: '', degree: '', subject: '', intake: '', funding: '', provider: '', benefit: ''}
export type CatalogueFilters = Pick<CatalogueViewState, keyof typeof filters>

function normalizedSearch(value?: string | null) {
  return (value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

function aliasIndex(terms: Record<string, readonly string[]>) {
  return new Map(Object.entries(terms).flatMap(([key, terms]) =>
    [key, ...terms].map(alias => [normalizedSearch(alias), key] as const),
  ))
}

const countryAliases = aliasIndex(countryTerms)
const subjectAliases = aliasIndex(subjectTerms)

function countryKey(country?: string | null) {
  const key = normalizedSearch(country)
  return countryAliases.get(key) ?? key
}

export function countryLabel(country: string) {
  const names = countryTerms[countryKey(country)]
  return names ? t(names[1]) : country
}

export function subjectLabel(subject: string) {
  const canonical = subjectAliases.get(normalizedSearch(subject))
  return canonical ? currentLanguage() === 'en' ? canonical : subjectTerms[canonical][0] : subject
}

function subjectKey(subject?: string | null) {
  const key = normalizedSearch(subject)
  return normalizedSearch(subjectAliases.get(key) ?? key)
}

const subjectFamilies: Record<string, readonly string[]> = {
  nursing: ['adult nursing'],
  engineering: ['mechanical engineering', 'aerospace engineering'],
  'environmental studies': ['environmental science'],
  'medicine and health': ['public health', 'global health'],
  'arts and design': ['arts, humanities and social sciences', 'design and media'],
  humanities: ['arts, humanities and social sciences'],
  'social sciences': ['arts, humanities and social sciences'],
}

function subjectMatches(subject: string, value?: string | null) {
  const raw = normalizedSearch(subject)
  if (!subjectAliases.has(raw)) return Boolean(raw && normalizedSearch(value).includes(raw))
  const wanted = subjectKey(subject)
  const candidate = subjectKey(value)
  return wanted === candidate || Boolean(subjectFamilies[wanted]?.includes(candidate))
}

function queryMatches(query: string, values: (string | null | undefined)[]) {
  return values.filter(Boolean).map(normalizedSearch).join(' ').includes(query)
}

export function universityMatchesQuery(university: University, query: string) {
  return queryMatches(normalizedSearch(query), [university.name, university.name_zh, ...(university.aliases ?? [])])
}

const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const monthAliases = new Map(months.flatMap(month => [[month, month], [month.slice(0, 3), month]]))
monthAliases.set('sept', 'september')
const seasons = new Set(['spring', 'summer', 'autumn', 'fall', 'winter'])
const unknownIntakes = new Set(['', 'unknown', 'unverified', 'to be confirmed', '待核实', '未知', '待定'])

type IntakeKey = {identity: string; startYear?: string; editionBase?: string}

function intakeKey(value?: string | null): IntakeKey | null {
  const raw = normalizedSearch(value)
  if (unknownIntakes.has(raw)) return null
  const window = raw.match(/^((?:19|20|21)\d{2}) r\d+: .+ commencement window$/)
  if (window) return {identity: raw, startYear: window[1]}

  const edition = raw.match(/^(.*)\s+\(edition \d+\)$/)
  if (edition) {
    const base = intakeKey(edition[1])
    return base && {identity: raw, startYear: base.startYear, editionBase: base.identity}
  }
  const label = raw.replace(/ (?:intake|entry|admission)$/, '')
  const academic = label.match(/^(?:ay\s*)?((?:19|20|21)\d{2})(?:\s*[-/]\s*(\d{2}|(?:19|20|21)\d{2})|\s+to\s+(\d{2}|(?:19|20|21)\d{2}))?$/)
  if (academic) {
    const year = academic[1]
    let end = academic[2] ?? academic[3]
    if (end?.length === 2) {
      const expanded = Number(year.slice(0, 2) + end)
      end = String(expanded < Number(year) ? expanded + 100 : expanded)
    }
    return {identity: [year, end].filter(Boolean).join('/'), startYear: year}
  }

  const chineseMonth = label.match(/^((?:19|20|21)\d{2})年([1-9]|1[0-2])月(?:入学)?$/)
  if (chineseMonth) return {identity: `${months[Number(chineseMonth[2]) - 1]} ${chineseMonth[1]}`, startYear: chineseMonth[1]}
  const chineseTerm = label.match(/^(?:((?:19|20|21)\d{2})年?(春季|秋季)(?:入学)?|(春季|秋季)\s*((?:19|20|21)\d{2}))$/)
  if (chineseTerm) {
    const year = chineseTerm[1] ?? chineseTerm[4]
    const term = (chineseTerm[2] ?? chineseTerm[3]) === '春季' ? 'spring' : 'autumn'
    return {identity: `${term} ${year}`, startYear: year}
  }

  const parts = label.split(' ')
  if (parts.length === 2) {
    const [word, year] = /^\d{4}$/.test(parts[0]) ? [parts[1], parts[0]] : parts
    const term = monthAliases.get(word) ?? (seasons.has(word) ? word.replace('fall', 'autumn') : null)
    if (term && /^(?:19|20|21)\d{2}$/.test(year)) {
      return {identity: `${term} ${year}`, startYear: year}
    }
  }
  const numbered = label.match(/^((?:round|term|semester|trimester) [1-9])\s*[-,/]?\s*((?:19|20|21)\d{2})$/)
  if (numbered) return {identity: `${numbered[1]} ${numbered[2]}`, startYear: numbered[2]}
  const named = raw.match(/^(?:early|regular|rolling) (?:admission|admissions|decision|action) ((?:19|20|21)\d{2})$/)
  return {identity: raw, startYear: named?.[1]}
}

function intakeMatches(requested: string, indexed?: string | null) {
  const wanted = intakeKey(requested)
  const actual = intakeKey(indexed)
  return Boolean(wanted && actual && (
    wanted.identity === actual.identity ||
    wanted.identity === actual.editionBase ||
    (wanted.startYear && wanted.identity === wanted.startYear && wanted.startYear === actual.startYear)
  ))
}

function programmeSearchFields(item: Opportunity, subjects: (string | null | undefined)[], chinese: Record<string, string>) {
  return [
    item.name, item.name_en, item.name_zh, Object.hasOwn(chinese, item.name) ? chinese[item.name] : null, item.target.programme,
    ...subjects.flatMap(subject => {
      const canonical = subjectAliases.get(normalizedSearch(subject))
      return [subject, ...(canonical ? [canonical, ...subjectTerms[canonical]] : [])]
    }),
  ]
}

function contextSearchFields(item: Opportunity, university: University | undefined, awards: Opportunity[], chinese: Record<string, string>) {
  const {target} = item
  return [
    target.institution, target.campus, university?.name, university?.name_zh, ...(university?.aliases ?? []),
    target.country, ...(countryTerms[countryKey(target.country)] ?? []),
    ...awards.flatMap(award => [award.name, award.name_en, award.name_zh, Object.hasOwn(chinese, award.name) ? chinese[award.name] : null]),
  ]
}

function searchHaystack(fields: (string | null | undefined)[]) {
  return fields.filter(Boolean).map(normalizedSearch).join(' ')
}

function termMatches(term: string, haystack: string) {
  // Bound short Latin aliases (AI, CS, UK) so they do not match inside words.
  return /^[a-z]{1,3}$/.test(term)
    ? new RegExp(`(^|[^a-z0-9])${term}($|[^a-z0-9])`).test(haystack)
    : haystack.includes(term)
}

export function filterOpportunities(entries: Opportunity[], catalogue: Opportunity[], universities: University[], view: CatalogueFilters, chinese: Record<string, string> = {}) {
  const byId = new Map(catalogue.map(item => [item.opportunity_id, item]))
  const byUniversityId = new Map(universities.map(university => [university.university_id, university]))
  const terms = normalizedSearch(view.query).split(' ').filter(Boolean)

  return entries.filter(item => {
    const {target} = item
    if (view.country && countryKey(target.country) !== countryKey(view.country)) return false
    if (view.degree && target.qualification !== view.degree) return false
    if (view.intake && !intakeMatches(view.intake, target.intake)) return false
    const subjects = [
      item.catalogue.subject,
      target.major,
      ...item.catalogue.programme_ids.map(id => byId.get(id)?.catalogue.subject),
    ]
    if (view.subject && !subjects.some(subject => subjectMatches(view.subject, subject))) return false

    const awards = item.catalogue.funding_ids.flatMap(id => byId.get(id) ?? [])
    if (!([item, ...awards].some(({catalogue}) =>
      (!view.provider || catalogue.provider_category === view.provider) &&
      (!view.benefit || catalogue.benefit_type === view.benefit) &&
      (!view.funding || catalogue.funding_state === view.funding)
    ))) return false

    const university = byUniversityId.get(item.university_id ?? '')
    const haystack = searchHaystack([
      ...programmeSearchFields(item, subjects, chinese),
      ...contextSearchFields(item, university, awards, chinese),
    ])
    return terms.every(term => termMatches(term, haystack))
  })
}

export function directoryOpportunity(opportunities: Opportunity[], title: string, sourceUrl?: string | null) {
  // Directory listings link to their official sources if their identity is ambiguous.
  if (!sourceUrl) return undefined
  const matches = opportunities.filter(item => item.name === title && item.target.candidate_url === sourceUrl)
  return matches.length === 1 ? matches[0] : undefined
}

// Explore already applied all filters. Require a programme field to contribute
// to the query so a school, country or linked award alone cannot suggest a match.
export function programmeSearchMatches(shown: Opportunity[], catalogue: Opportunity[], universities: University[], view: CatalogueFilters, chinese: Record<string, string> = {}) {
  const query = normalizedSearch(view.query)
  if (!query && !view.subject) return []
  const programmes = shown.filter(item => item.kind === 'programme')
  if (view.subject) return programmes
  const terms = query.split(' ')
  const byId = new Map(catalogue.map(item => [item.opportunity_id, item]))
  const byUniversity = new Map(universities.map(university => [university.university_id, university]))

  return programmes.filter(item => {
    const awards = item.catalogue.funding_ids.flatMap(id => byId.get(id) ?? [])
    const university = byUniversity.get(item.university_id ?? '')
    const context = searchHaystack(contextSearchFields(item, university, awards, chinese))
    const programme = searchHaystack(programmeSearchFields(item, [item.catalogue.subject, item.target.major], chinese))
    return terms.some(term => !termMatches(term, context) && termMatches(term, programme))
  })
}

// Only dated events tied to retained source evidence can drive shortlist ordering.
export function nextCatalogueDeadline(item: Opportunity, today = new Date().toISOString().slice(0, 10)) {
  const dated = (item.catalogue.deadlines ?? []).filter(deadline => {
    const date = deadline.date
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
    const parsed = new Date(`${date}T00:00:00Z`)
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date
      && deadline.evidence_ids.some(id => item.evidence?.some(source => source.evidence_id === id))
  }).sort((a, b) => a.date!.localeCompare(b.date!))
  return dated.find(deadline => deadline.date! >= today) ?? dated.at(-1) ?? null
}

export function sortByCatalogueDeadline(items: Opportunity[], today?: string) {
  return [...items].sort((a, b) => {
    const left = nextCatalogueDeadline(a, today)?.date
    const right = nextCatalogueDeadline(b, today)?.date
    return left && right ? left.localeCompare(right) || a.name.localeCompare(b.name)
      : left ? -1 : right ? 1 : a.name.localeCompare(b.name)
  })
}

export function formatMoney(money: Money) {
  return money.amount == null ? t("{0} · 金额{1}", money.currency || t(unknown), t(unknown)) : `${money.currency || t(unknown)} ${money.amount}`
}

export function feeTerms(fee: Fee) {
  // Unavailable estimates can carry a placeholder billing period in saved records.
  const period = fee.money.amount == null && fee.evidence_state === 'unavailable'
    ? null
    : periodLabels[fee.period] || fee.period || t(unknown)
  return [formatMoney(fee.money), period, fee.academic_year].filter(Boolean).join(' · ')
}

export function benefitTerms(benefit: Benefit) {
  const value = benefit.money ? formatMoney(benefit.money) : benefit.tuition_percent != null ? t("学费 {0}%", benefit.tuition_percent) : ''
  return [value || t("金额或比例{0}", t(unknown)), periodLabels[benefit.period ?? ''] || benefit.period || t("期限{0}", t(unknown))].join(' · ')
}

export function checkDate(value?: string) {
  return value?.slice(0, 10) || t(unknown)
}

export function staleDate(value: string) {
  return Number.isFinite(Date.parse(value)) && Date.now() - Date.parse(value) > 30 * 86400000
}

export function normalizeOpportunity(item: Opportunity): Opportunity {
  if (item.catalogue) return item
  return {
    ...item,
    catalogue: {
      subject: item.target.programme || t("未分类"),
      checked_at: item.evidence[0]?.checked_at || '',
      funding_state: 'unknown',
      funding_ids: [],
      programme_ids: [],
      costs: item.fees || [],
      requirements: [],
      application_method: t("可在手动样例流程中准备此旧版样例。"),
      deadline: null,
      coverage_note: t("此条目来自旧版样例。"),
    },
  }
}

export function savedOpportunity(item: SavedItem) {
  return item.current ?? item.snapshot
}

export function normalizeSaved(item: SavedItem): SavedItem {
  return {...item, snapshot: normalizeOpportunity(item.snapshot), current: item.current && normalizeOpportunity(item.current)}
}
