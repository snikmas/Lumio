import {calendarDay} from './calendar-day'
import {catalogueDay, cataloguePassed, nextCatalogueDeadline, type Opportunity, type University} from './catalogue'
import type {ExploreProgramme, ExploreUniversity} from './explore-catalogue'
import {tuitionFees, type Money} from './opportunity-facts'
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

export function additionalProgrammes(programmes: ExploreProgramme[], indexed: Opportunity[],
  match: ExploreUniversity): ExploreProgramme[] {
  const included = new Set(programmes.map(row => row.opportunity_id))
  return indexed.filter(entry => !included.has(entry.opportunity_id)).map(entry => ({
    name: entry.name, opportunity_id: entry.opportunity_id, url: entry.target.candidate_url,
    intake: entry.target.intake ?? undefined, levels: entry.target.qualification ? [entry.target.qualification] : [], source_key: null,
    source_url: null, campus_aliases: match.indexed_campus_aliases?.[entry.opportunity_id], applicant_scope: match.restricted_opportunity_ids?.includes(entry.opportunity_id) ? 'restricted' : null,
    checked_on: entry.catalogue.checked_at.slice(0, 10), admissions_note: null, campus: entry.target.campus,
  }))
}

export function annualTuition(entry: Opportunity): Money[] {
  return tuitionFees(entry).flatMap(fee => {
    const amount = Number(fee.money?.amount)
    const annual = ['year', 'academic_year'].includes(fee.period)
    return annual && fee.money?.currency && fee.money.amount !== null && fee.money.amount.trim() !== ''
      && Number.isFinite(amount) && amount >= 0
      ? [{amount: String(amount), currency: fee.money.currency}] : []
  })
}

export function applicationWindow(entry: Opportunity, today: string | Date) {
  const deadlines = entry.kind === 'scholarship' ? entry.catalogue.deadlines
    : entry.catalogue.deadlines?.filter(row => row.event !== 'funding_application')
  const close = nextCatalogueDeadline({...entry, catalogue: {...entry.catalogue, deadlines}}, today)
  if (!close) return null
  const closing = close.time || close.timezone ? {time: close.time ?? null, timezone: close.timezone ?? null} : undefined
  return {date: close.date, closing, day: catalogueDay(close, today), passed: cataloguePassed(close, today)}
}

export function applicationClose(entry: Opportunity, today: string | Date) {
  const close = applicationWindow(entry, today)
  return close && !close.passed ? close.date : undefined
}

export function reviewedTuition(row: ExploreProgramme, today: string | Date): Money[] {
  const offer = row.tuition_waiver
  return !row.opportunity_id && !row.applicant_scope && offer && offer.admission_close >= calendarDay(today, offer.time_zone)
    ? [{amount: String(offer.annual_tuition_cny), currency: 'CNY'}] : []
}

export function listedTuition(card: UniversityCard, today: string | Date) {
  return [...card.entries.flatMap(annualTuition), ...card.programmes.flatMap(row => reviewedTuition(row, today))]
}

function reviewedDeadline(row: ExploreProgramme, today: string | Date) {
  const offer = row.tuition_waiver
  if (row.opportunity_id || row.applicant_scope || !offer) return undefined
  const day = calendarDay(today, offer.time_zone)
  if (offer.admission_close < day) return undefined
  return offer.admission_batches.find(date => date >= day) ?? offer.admission_close
}

export function universityDeadline(card: UniversityCard, today: string | Date): string | null {
  return [...card.entries.map(entry => applicationClose(entry, today)),
    ...card.programmes.map(row => reviewedDeadline(row, today))]
    .filter((value): value is string => Boolean(value)).sort()[0] ?? null
}

export type UniversityFilters = {
  intake: string[]
  maxTuition: number | null
  currency: string
  closing: number
  withinBudget: boolean
  budget: ProfileIntent['budget']
  sort: 'az' | 'close' | 'country' | 'match' | 'tuition-asc' | 'tuition-desc'
  query?: string
  today: string | Date
}

/** Keep the programme, deadline and price tied to the same listing, including when sorting. */
export function cardFacts(card: UniversityCard, filters: UniversityFilters) {
  const first = card.match.programme_contributed_match ? card.programmes[0]
    : card.programmes.find(row => row.tuition_waiver || row.preparation_route)
  const shown = first ? {...card, programmes: [first],
    entries: card.entries.filter(entry => entry.opportunity_id === first.opportunity_id)} : card
  const prices = listedTuition(shown, filters.today)
  const tuition = prices.find(price => price.currency === filters.currency) ?? prices[0]
  return {first, tuition, deadline: universityDeadline(shown, filters.today)}
}

function matchesProgramme(filters: UniversityFilters, cycle: string | null | undefined, fees: Money[], date: string | null | undefined, day: string) {
  const {intake, maxTuition, currency, closing, withinBudget, budget} = filters
  if (intake.length && !intake.some(year => year === cycle || year === cycle?.match(/\b20\d{2}\b/)?.[0])) return false
  if (maxTuition !== null && !fees.some(fee => fee.currency === currency && Number(fee.amount) <= maxTuition)) return false
  if (withinBudget && (!budget || budget.period !== 'year'
    || !fees.some(fee => fee.currency === budget.currency && Number(fee.amount) <= budget.amount))) return false
  if (closing) {
    const days = date ? (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000 : NaN
    if (!Number.isFinite(days) || days < 0 || days > closing) return false
  }
  return true
}

export function matchesOpportunityFilters(entry: Opportunity, filters: UniversityFilters) {
  const close = applicationWindow(entry, filters.today)
  return matchesProgramme(filters, entry.target.intake, annualTuition(entry), close?.passed ? null : close?.date,
    close?.day ?? calendarDay(filters.today))
}

export function filterUniversityCards(cards: UniversityCard[], filters: UniversityFilters,
  label: (name: string) => string = name => name): UniversityCard[] {
  const {intake, maxTuition, closing, withinBudget, sort, today} = filters
  const needsProgramme = intake.length > 0 || maxTuition !== null || closing > 0 || withinBudget
  const rows = needsProgramme ? cards.flatMap(card => {
    const entries = card.entries.filter(entry => matchesOpportunityFilters(entry, filters))
    const ids = new Set(entries.map(item => item.opportunity_id))
    const programmes = card.programmes.filter(row => row.opportunity_id
      ? ids.has(row.opportunity_id)
      : matchesProgramme(filters, row.intake, reviewedTuition(row, today), reviewedDeadline(row, today), calendarDay(today, row.tuition_waiver?.time_zone)))
    // Advanced filters can only match the directory preview and the indexed records.
    // Materialise both here so detail cannot page into a different, unfiltered set.
    programmes.push(...additionalProgrammes(programmes, entries, card.match))
    const count = programmes.length
    if (!count) return []
    return [{...card, entries, programmes, match: {...card.match, programme_contributed_match: true,
      matching_programmes: programmes, matching_programme_count: count, matching_opportunity_ids: [...ids]}}]
  }) : [...cards]
  const query = filters.query?.normalize('NFKC').trim().toLowerCase()
  function rank({university}: UniversityCard) {
    if (!query) return 0
    const names = [university.name, university.name_zh, university.city, ...university.aliases ?? []]
      .map(value => value?.normalize('NFKC').toLowerCase())
    if (names.includes(query)) return 0
    return names.some(value => value?.includes(query)) ? 1 : 2
  }
  const fees = new Map<UniversityCard, number>()
  if (sort === 'tuition-asc' || sort === 'tuition-desc') {
    for (const row of rows) {
      const {tuition} = cardFacts(row, filters)
      if (tuition?.currency === filters.currency) fees.set(row, Number(tuition.amount))
    }
  }
  return rows.sort((a, b) => {
    const name = () => label(a.university.name).localeCompare(label(b.university.name))
    if (sort === 'match') return rank(a) - rank(b) || name()
    if (sort === 'tuition-asc' || sort === 'tuition-desc') {
      const left = fees.get(a)
      const right = fees.get(b)
      if (left === undefined || right === undefined) return Number(left === undefined) - Number(right === undefined) || name()
      return (sort === 'tuition-asc' ? left - right : right - left) || name()
    }
    if (sort === 'country') return a.university.country.localeCompare(b.university.country) || name()
    if (sort === 'close') return (cardFacts(a, filters).deadline ?? '9999')
      .localeCompare(cardFacts(b, filters).deadline ?? '9999') || name()
    return name()
  })
}

export function subjectChoices(raw: string, facets: string[]) {
  if (!raw) return []
  if (facets.includes(raw)) return [raw]
  return raw.split(raw.includes('|') ? '|' : ',').filter(Boolean)
}
