import {cataloguePassed, compareCatalogueDates, type CatalogueDate} from './catalogue-clock.ts'
export {catalogueDay, cataloguePassed, compareCatalogueDates} from './catalogue-clock.ts'
import type * as responses from './response-schemas'
import {localizedLabels, t, currentLanguage} from './language.ts'
import type {CatalogueViewState} from './catalogue-view-state'

type Money = {amount: string | null; currency: string}

type Fee = responses.ResponseOf<typeof responses.FeeSchema>
type Benefit = responses.ResponseOf<typeof responses.BenefitSchema>
export type CatalogueRequirement = responses.ResponseOf<typeof responses.CatalogueRequirementSchema>

export type Opportunity = responses.ResponseOf<typeof responses.OpportunitySchema>

export type Capability = responses.ResponseOf<typeof responses.CapabilitySchema>
export type University = responses.ResponseOf<typeof responses.UniversitySchema>
export type Catalogue = responses.ResponseOf<typeof responses.CatalogueSchema>
export type SavedItem = responses.ResponseOf<typeof responses.SavedItemSchema>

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
  hk: ["Hong Kong, China", "中国香港", "香港", "Hong Kong", "Hong Kong SAR China"],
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
  academic_year: '每学年', year: '每年', semester: '每学期', subject: '每学科', once: '一次性', programme: '整个项目',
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

function applicationDates(item: Opportunity): CatalogueDate[] {
  const scope = item.catalogue?.applicable_scope
  if (!scope) return []
  const evidence = new Set(item.evidence?.map(source => source.evidence_id))
  return (item.catalogue?.deadlines ?? []).flatMap<CatalogueDate>(deadline => {
    // A dossier may also retain dates for alternative intakes. Match the reminder scope.
    if (deadline.applicable_scope !== scope || deadline.evidence_state !== 'supported') return []
    if (deadline.event !== 'application' && deadline.event !== 'funding_application') return []
    if (!deadline.evidence_ids.length || !deadline.evidence_ids.every(id => evidence.has(id))) return []
    const date = deadline.date
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return []
    const parsed = new Date(`${date}T00:00:00Z`)
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) return []
    // The Helsinki dossier predates structured phases. Match is_opening in deadline_notifications.py.
    const phase = deadline.phase ?? (deadline.label?.toLowerCase() === 'application window opens' ? 'opening' : 'closing')
    const event = item.kind === 'scholarship' ? 'funding_application' : deadline.event
    return [{...deadline, date, event, phase}]
  }).sort(compareCatalogueDates)
}

export function catalogueClosings(item: Opportunity) {
  return applicationDates(item).filter(date => date.phase !== 'opening')
}

export function nextCatalogueDeadline(item: Opportunity, when: string | Date = new Date()) {
  const dates = catalogueClosings(item)
  return dates.find(row => !cataloguePassed(row, when)) ?? dates.at(-1) ?? null
}

export function catalogueMilestones(item: Opportunity, when: Date | string) {
  const dates = applicationDates(item)
  return ['application', 'funding_application'].flatMap(event => {
    const relevant = dates.filter(row => row.event === event)
    const opening = relevant.find(row => row.phase === 'opening' && !cataloguePassed(row, when))
    const closes = relevant.filter(row => row.phase !== 'opening')
    const closing = closes.find(row => !cataloguePassed(row, when)) ?? closes.at(-1)
    return [opening, closing].flatMap(row => row ? [row] : [])
  }).sort(compareCatalogueDates)
}

export function sortByCatalogueDeadline(items: Opportunity[], when: string | Date = new Date()) {
  const order = items.map(item => {
    const deadline = nextCatalogueDeadline(item, when)
    const rank = !deadline ? 2 : cataloguePassed(deadline, when) ? 1 : 0
    return {item, rank, deadline}
  })
  return order.sort((a, b) => a.rank - b.rank
    || (a.deadline && b.deadline ? compareCatalogueDates(a.deadline, b.deadline) : 0)
    || a.item.name.localeCompare(b.item.name)).map(row => row.item)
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
  return [value || (currentLanguage() === "en" ? "Amount unverified" : t("金额或比例{0}", t(unknown))), periodLabels[benefit.period ?? ''] || benefit.period || t("期限{0}", t(unknown))].join(' · ')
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
