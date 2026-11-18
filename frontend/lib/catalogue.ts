import type {CatalogueViewState} from './catalogue-view-state'
import type {Evidence, Target} from './workspace-api'

type Money = {amount: string | null; currency: string}
type SourcedDeadline = {label: string; source_text: string; date: string | null; time: string | null; timezone: string | null; applicable_scope: string; evidence_ids: string[]}
type Fee = {evidence_state?: string; description: string; money: Money; period: string; note: string; academic_year?: string | null}
type Benefit = {description: string; money?: Money | null; tuition_percent?: string | null; period?: string}
export type CatalogueRequirement = {requirement_id: string; text: string; evidence_ids: string[]; document_kind: string | null; applicable_scope?: string}

export type Opportunity = {
  opportunity_id: string
  university_id: string | null
  kind: 'programme' | 'scholarship'
  name: string
  target: Target & {qualification?: string | null; campus?: string | null; study_mode?: string | null}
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

export type Capability = {available: boolean; reason: string | null; intake?: string | null; intake_note?: string | null}
export type University = {
  university_id: string
  name: string
  name_zh?: string | null
  aliases?: string[]
  country: string
  city?: string | null
  programme_directory_url?: string
  funding_directory_url?: string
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

export const providerLabels: Record<string, string> = {university: '校内奖学金', government: '政府奖学金', external: '外部机构资助', consortium: '联合项目资助'}
export const benefitLabels: Record<string, string> = {full: '全额资助（含生活费）', partial: '部分资助', tuition_discount: '学费优惠', unknown: '资助范围待核实'}
export const fundingLabels: Record<string, string> = {unknown: '资助情况待核实', information_available: '有资助信息，资格待核实', partial_tuition: '部分学费减免', full_tuition: '全额学费', tuition_and_living: '学费与明确的生活资助'}
export const degreeLabels: Record<string, string> = {bachelor: '本科', master: '硕士', phd: '博士'}

const countryLabels: Record<string, string> = {
  'United Kingdom': '英国', Ireland: '爱尔兰', Netherlands: '荷兰', Germany: '德国', Switzerland: '瑞士',
  Italy: '意大利', Sweden: '瑞典', Finland: '芬兰', 'United States': '美国', Canada: '加拿大',
  'Hong Kong': '中国香港', Singapore: '新加坡', Japan: '日本', Australia: '澳大利亚', 'New Zealand': '新西兰',
}
const periodLabels: Record<string, string> = {
  academic_year: '每学年', semester: '每学期', subject: '每学科', once: '一次性', programme: '整个项目',
}

export const unknown = '待核实'
export const filters = {query: '', country: '', degree: '', subject: '', intake: '', funding: '', provider: '', benefit: ''}
export type CatalogueFilters = Pick<CatalogueViewState, keyof typeof filters>

export function countryLabel(country: string) {
  return countryLabels[country] || country
}

function normalizedSearch(value?: string | null) {
  return (value ?? '').normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
}

export function filterOpportunities(entries: Opportunity[], catalogue: Opportunity[], universities: University[], view: CatalogueFilters) {
  const byId = new Map(catalogue.map(item => [item.opportunity_id, item]))
  const byUniversityId = new Map(universities.map(university => [university.university_id, university]))
  const query = normalizedSearch(view.query)

  return entries.filter(item => {
    const {target} = item
    if (view.country && target.country !== view.country) return false
    if (view.degree && target.qualification !== view.degree) return false
    if (view.intake && target.intake !== view.intake) return false
    if (view.subject && item.catalogue.subject !== view.subject && !item.catalogue.programme_ids.some(id => byId.get(id)?.catalogue.subject === view.subject)) return false

    const awards = item.catalogue.funding_ids.flatMap(id => byId.get(id) ?? [])
    if (!([item, ...awards].some(({catalogue}) =>
      (!view.provider || catalogue.provider_category === view.provider) &&
      (!view.benefit || catalogue.benefit_type === view.benefit) &&
      (!view.funding || catalogue.funding_state === view.funding)
    ))) return false

    const university = byUniversityId.get(item.university_id ?? '')
    const searchValues = [
      item.name, target.institution, target.programme, target.campus,
      target.country, countryLabel(target.country ?? ''), item.catalogue.subject,
      university?.name, university?.name_zh, ...(university?.aliases ?? []), ...awards.map(award => award.name),
    ]
    return !query || normalizedSearch(searchValues.join(' ')).includes(query)
  })
}

export function formatMoney(money: Money) {
  return money.amount == null ? `${money.currency || unknown} · 金额${unknown}` : `${money.currency || unknown} ${money.amount}`
}

export function feeTerms(fee: Fee) {
  // Unavailable estimates can carry a placeholder billing period in saved records.
  const period = fee.money.amount == null && fee.evidence_state === 'unavailable'
    ? null
    : periodLabels[fee.period] || fee.period || unknown
  return [formatMoney(fee.money), period, fee.academic_year].filter(Boolean).join(' · ')
}

export function benefitTerms(benefit: Benefit) {
  const value = benefit.money ? formatMoney(benefit.money) : benefit.tuition_percent != null ? `学费 ${benefit.tuition_percent}%` : ''
  return [value || `金额或比例${unknown}`, periodLabels[benefit.period ?? ''] || benefit.period || `期限${unknown}`].join(' · ')
}

export function checkDate(value?: string) {
  return value?.slice(0, 10) || unknown
}

export function staleDate(value: string) {
  return Number.isFinite(Date.parse(value)) && Date.now() - Date.parse(value) > 30 * 86400000
}

export function normalizeOpportunity(item: Opportunity): Opportunity {
  if (item.catalogue) return item
  return {
    ...item,
    catalogue: {
      subject: item.target.programme || '未分类',
      checked_at: item.evidence[0]?.checked_at || '',
      funding_state: 'unknown',
      funding_ids: [],
      programme_ids: [],
      costs: item.fees || [],
      requirements: [],
      application_method: '可在手动样例流程中准备此旧版样例。',
      deadline: null,
      coverage_note: '此条目来自旧版样例。',
    },
  }
}

export function savedOpportunity(item: SavedItem) {
  return item.current ?? item.snapshot
}

export function normalizeSaved(item: SavedItem): SavedItem {
  return {...item, snapshot: normalizeOpportunity(item.snapshot), current: item.current && normalizeOpportunity(item.current)}
}
