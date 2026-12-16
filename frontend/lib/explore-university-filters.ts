import {nextCatalogueDeadline, type Opportunity, type University} from './catalogue'
import type {ExploreUniversity} from './explore-catalogue'
import type {Money} from './opportunity-facts'
import type {ProfileIntent} from './profile-intent'

export type UniversityCard = {
  match: ExploreUniversity
  university: University
  entries: Opportunity[]
  programmes: ExploreUniversity['matching_programmes']
}

export function universityCards(matches: ExploreUniversity[], entries: Opportunity[]): UniversityCard[] {
  const programmes = entries.filter(entry => entry.kind === 'programme')
  return matches.flatMap(match => {
    if (!match.university) return []
    const matchingIds = new Set(match.matching_opportunity_ids ?? match.matching_programmes.map(row => row.opportunity_id).filter(Boolean))
    return [{match, university: match.university, programmes: match.matching_programmes,
      entries: programmes.filter(entry => entry.university_id === match.university?.university_id
        && (!match.programme_contributed_match || matchingIds.has(entry.opportunity_id)))}]
  })
}

export function annualTuition(entry: Opportunity): Money[] {
  return [...entry.fees, ...(entry.catalogue?.costs ?? [])].flatMap(fee => {
    const amount = Number(fee.money?.amount)
    const annual = ['year', 'academic_year'].includes(fee.period)
    const tuition = fee.fee_category === 'tuition'
      || (!fee.fee_category && /tuition|学费/i.test(fee.description))
    return annual && tuition && fee.money?.currency && fee.money.amount !== null && fee.money.amount.trim() !== ''
      && Number.isFinite(amount) && amount >= 0
      ? [{amount: String(amount), currency: fee.money.currency}] : []
  })
}

export function applicationClose(entry: Opportunity, today: string) {
  const deadlines = (entry.catalogue.deadlines ?? []).filter(row =>
    row.phase !== 'opening' && (!row.event || row.event === 'application'
      || (entry.kind === 'scholarship' && row.event === 'funding_application')))
  return nextCatalogueDeadline({...entry, catalogue: {...entry.catalogue, deadlines}}, today)?.date
}

export function universityDeadline(card: UniversityCard, today: string): string | null {
  return card.entries.map(entry => applicationClose(entry, today))
    .filter((value): value is string => Boolean(value && value >= today)).sort()[0] ?? null
}

export type UniversityFilters = {
  intake: string[]
  maxTuition: number | null
  currency: string
  closing: number
  withinBudget: boolean
  budget: ProfileIntent['budget']
  sort: 'az' | 'close' | 'country'
  today: string
}

export function filterUniversityCards(cards: UniversityCard[], filters: UniversityFilters,
  label: (name: string) => string = name => name): UniversityCard[] {
  const {intake, maxTuition, currency, closing, withinBudget, budget, sort, today} = filters
  const needsProgramme = intake.length > 0 || maxTuition !== null || closing > 0 || withinBudget
  function matches(entry: Opportunity) {
    if (intake.length && !intake.some(year => (entry.target.intake ?? '').includes(year))) return false
    const fees = annualTuition(entry)
    if (maxTuition !== null && !fees.some(fee => fee.currency === currency && Number(fee.amount) <= maxTuition)) return false
    if (withinBudget && (!budget || budget.period !== 'year'
      || !fees.some(fee => fee.currency === budget.currency && Number(fee.amount) <= budget.amount))) return false
    if (closing) {
      const date = applicationClose(entry, today)
      const days = date ? (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000 : NaN
      if (!Number.isFinite(days) || days < 0 || days > closing) return false
    }
    return true
  }
  const rows = needsProgramme ? cards.flatMap(card => {
    const entries = card.entries.filter(matches)
    const ids = new Set(entries.map(item => item.opportunity_id))
    const programmes = card.programmes.filter(row => row.opportunity_id
      ? ids.has(row.opportunity_id)
      : row.intake && intake.includes(row.intake) && maxTuition === null && !closing && !withinBudget)
    const count = entries.length + programmes.filter(row => !row.opportunity_id).length
    if (!count) return []
    return [{...card, entries, programmes, match: {...card.match, programme_contributed_match: true,
      matching_programmes: programmes, matching_programme_count: count}}]
  }) : [...cards]
  return rows.sort((a, b) => {
    const name = () => label(a.university.name).localeCompare(label(b.university.name))
    if (sort === 'country') return a.university.country.localeCompare(b.university.country) || name()
    if (sort === 'close') return (universityDeadline(a, today) ?? '9999')
      .localeCompare(universityDeadline(b, today) ?? '9999') || name()
    return name()
  })
}

export function subjectChoices(raw: string, facets: string[]) {
  if (!raw) return []
  if (facets.includes(raw)) return [raw]
  return raw.split(raw.includes('|') ? '|' : ',').filter(Boolean)
}
