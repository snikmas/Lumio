import {calendarDay} from './calendar-day'
import {z} from 'zod/v4'
import type {Opportunity} from './catalogue'
import {publicHttps, scholarshipCallState, type ScholarshipDetail} from './catalogue-content'
import {additionalProgrammes, annualTuition, applicationClose, type UniversityCard} from './explore-university-filters'
import {awardLevel} from './profile-intent'
import type {ResponseOf, ScholarshipDirectorySchema} from './response-schemas'
import {budgetMaximum, costResult, costs, emptyEstimate, estimateSchema, fundingTiming, minorUnits,
  type Estimate, type Limit} from './funding-costs'

export type Directory = ResponseOf<typeof ScholarshipDirectorySchema>
const calendarDate = z.iso.date()
const sourceSchema = z.object({
  title: z.string().min(1), url: z.string(), checked: z.string(), deadline: z.string(),
  terms: z.array(z.string()), id: z.string(),
})
export const awardSchema = sourceSchema.extend({linked: z.boolean()})
export type Award = z.infer<typeof awardSchema>
export const routeSchema = sourceSchema.extend({
  university: z.string(), universityId: z.string().min(1), country: z.string(),
  aliases: z.array(z.string()), level: z.string(), campus: z.string(), intake: z.string(), location: z.string(),
  tuition: z.array(z.object({amount: z.string(), currency: z.string()})),
  review: z.object({
    course: z.url({protocol: /^https$/}), awardUrl: z.url({protocol: /^https$/}),
    alternateName: z.string().min(1), awardZh: z.string().min(1),
    nextCheck: z.string().min(1), nextCheckZh: z.string().min(1),
    terms: z.string().min(1), termsZh: z.string().min(1),
    timeZone: z.literal('Asia/Shanghai').nullable(),
    batches: z.array(calendarDate).max(24).refine(dates => dates.every((d,i) => !i || d > dates[i-1])),
  }).optional(),
  tuitionWithheld: z.literal(true).optional(),
  supportedTuition: z.boolean(), hasDirectory: z.boolean(), linked: z.array(awardSchema),
})
export type Route = z.infer<typeof routeSchema>
const leadSnapshotSchema = z.object({
  route: routeSchema, award: awardSchema.nullable(), estimate: estimateSchema,
  intake: z.string().max(80), note: z.string().max(240),
})
const leadSchema = leadSnapshotSchema.extend({
  programmeOffset: z.number().int().min(0).max(1_000_000).optional(),
  sourceHistory: z.array(leadSnapshotSchema).optional(),
  estimateNeedsReview: z.boolean().optional(),
})
export type Lead = z.infer<typeof leadSchema>
export const savedLeads = z.array(leadSchema).max(12)
export const storageKey = 'lumio.funding-leads.v1'

function awardFor(entry: Opportunity, today: string): Award {
  return {
    title: entry.name, id: entry.opportunity_id, linked: true, url: entry.target.candidate_url,
    checked: entry.catalogue.checked_at.slice(0, 10), deadline: applicationClose(entry, today) ?? '',
    terms: [...(entry.scholarship?.benefits.map(item => item.description) ?? []),
      ...entry.scholarship?.conditions ?? [], entry.catalogue.application_method, entry.catalogue.coverage_note].filter(Boolean),
  }
}

export function routeChoices(cards: UniversityCard[], entries: Opportunity[], degrees: string[], when: string | Date) {
  const awards = entries.filter(entry => entry.kind === 'scholarship')
  const result: Route[] = []
  for (const {university, programmes, entries: indexed, match} of cards) {
    const restricted = new Set(match.restricted_opportunity_ids)
    for (const row of [...programmes, ...additionalProgrammes(programmes, indexed, match)]) {
      if (row.applicant_scope || (row.opportunity_id && restricted.has(row.opportunity_id))) continue
      const indexedRow = indexed.find(entry => entry.opportunity_id === row.opportunity_id)
      const url = indexedRow?.target.candidate_url || row.url || row.source_url || university.programme_directory_url
      if (!url || !publicHttps(url)) continue
      const offer = !indexedRow && !row.opportunity_id && row.levels.length === 1 &&
        row.levels[0] === 'bachelor' && row.intake && row.checked_on && row.source_url &&
        publicHttps(row.source_url) && row.tuition_waiver && publicHttps(row.tuition_waiver.award_url)
        ? row.tuition_waiver : undefined
      const today = calendarDay(when, offer?.time_zone)
      const deadline = offer?.admission_close ?? (indexedRow && applicationClose(indexedRow, today))
      if (deadline && deadline < today) continue
      const campus = indexedRow?.target.campus || row.campus || ''
      const linked = indexedRow ? awards.filter(award =>
        indexedRow.catalogue.funding_ids.includes(award.opportunity_id) ||
        award.catalogue.programme_ids.includes(indexedRow.opportunity_id)
      ).map(award => awardFor(award, today)).filter(award => !award.deadline || award.deadline >= today) : []
      if (offer && offer.award_close >= today) {
        linked.push({id: JSON.stringify([row.source_key, offer.award, offer.award_url]),
          title: offer.award, linked: true, url: offer.award_url, checked: row.checked_on ?? '',
          deadline: offer.award_close, terms: [offer.award_zh,
            'Tuition waiver only. Competitive award subject to annual review.',
            '仅免学费，需竞争评选并通过年度审核。']})
      }
      const prices = offer ? [{currency: 'CNY', amount: String(offer.annual_tuition_cny)}]
        : indexedRow ? annualTuition(indexedRow) : []
      const year = indexedRow?.target.intake?.match(/20\d{2}/)?.[0]
      const supportedTuition = Boolean(offer) || Boolean(year && year >= today.slice(0, 4) && indexedRow?.catalogue.costs.some(fee =>
        fee.evidence_state === 'supported' && fee.fee_category === 'tuition'
        && fee.academic_year?.startsWith(year) && ['year','academic_year'].includes(fee.period)
        && /international|overseas|国际生/i.test(fee.student_category ?? '')
        && fee.money.amount != null))
      for (const level of row.levels.length ? row.levels : ['']) {
        if (degrees.length && !degrees.includes(level)) continue
        const intake = indexedRow?.target.intake || row.intake || ''
        const title = indexedRow?.name || row.name
        const id = JSON.stringify([university.university_id, row.opportunity_id, title, level, campus, intake,
          indexedRow ? null : row.source_key, url])
        const review = offer && row.source_url
          ? {course: row.source_url, alternateName: row.name_zh ?? title,
            awardUrl: offer.award_url, awardZh: offer.award_zh,
            nextCheck: offer.next_check, nextCheckZh: offer.next_check_zh,
            terms: offer.terms, termsZh: offer.terms_zh,
            timeZone: offer.time_zone, batches: offer.admission_batches} : undefined
        result.push({id, ...(review ? {review} : {}), universityId: university.university_id, university: university.name,
          country: university.country, supportedTuition, aliases: row.campus_aliases ?? [], location: university.city ?? '', campus, title, level, intake, url,
          checked: indexedRow?.catalogue.checked_at.slice(0, 10) || row.checked_on || '',
          deadline: deadline || '', linked, hasDirectory: Boolean(university.scholarship_directory_count),
          tuition: prices.flatMap(price => price.amount === null ? [] : [{amount: price.amount, currency: price.currency}]),
          terms: indexedRow ? [...indexedRow.catalogue.requirements.map(rule => rule.text), indexedRow.catalogue.application_method,
            ...indexedRow.catalogue.costs.map(fee => fee.note)].filter(Boolean) : row.admissions_note ? [row.admissions_note] : []})
      }
    }
  }
  return [...new Map(result.map(item => [item.id, item])).values()]
}

export function directoryAwards(route: Route, directory: Directory, today: string, intake: string) {
  const options = new Map<string, Award>()
  const blocked = new Set<string>()
  const identity = (item: {title: string; url: string}) =>
    JSON.stringify([item.title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(), item.url.replace(/\/+$/, '')])
  const detailKey = (item: {title: string; url: string; source_url: string}) =>
    JSON.stringify([item.title, item.url, item.source_url])
  const details = new Map<string, ScholarshipDetail | null>()
  for (const item of directory.details ?? []) {
    const key = detailKey(item)
    details.set(key, details.has(key) ? null : item)
  }
  const matches = new Map(route.linked.map(award => [identity(award), award]))
  for (const row of directory.awards) {
    // The school's general award page also covers other tiers and degree levels.
    // Keep the exact programme tier, including its earlier closing date.
    if (route.review?.awardUrl === row.url) continue
    const id = identity(row)
    const detail = details.get(detailKey(row))
    const facts = detail?.reviewed_facts
    const linked = matches.get(id)
    const dates = new Set([row.closes_on, facts?.application_deadline_iso, facts?.closes_on, linked?.deadline].flatMap(value => {
      const parsed = calendarDate.safeParse(value)
      return parsed.success ? [parsed.data] : []
    }))
    if (dates.size > 1) {
      blocked.add(id)
      continue
    }
    const close = Array.from(dates)[0]
    const excludedYear = row.not_expected_for_new_entrants_in?.match(/20\d{2}/)?.[0]
    const level = awardLevel(row.title + ' ' + (row.title_en ?? ''))
    if (row.applicant_scope || row.destination_is_external || detail?.destination_is_external || !publicHttps(row.url)
      || scholarshipCallState(row.call_status ?? undefined, close, today) !== 'unverified'
      || scholarshipCallState(detail?.call_status, null, today) !== 'unverified'
      || (excludedYear && intake.includes(excludedYear))
      || (level === 'bachelor' && ['master', 'phd'].includes(route.level))
      || (level === 'postgraduate' && route.level === 'bachelor')) {
      blocked.add(id)
      continue
    }
    const terms = [...(linked?.terms ?? []), row.scope_note, detail?.scope_note,
      ...[facts?.benefit, facts?.eligibility, facts?.application_route, facts?.selection_basis]
        .filter((text): text is string => typeof text === 'string'),
      row.not_expected_for_new_entrants_in ? 'Not expected for new entrants in ' + row.not_expected_for_new_entrants_in : '']
      .filter((term): term is string => Boolean(term))
    const key = linked?.id ?? JSON.stringify([row.title, row.url, row.source_url])
    options.set(key, {id: key, title: row.title, url: row.url, linked: Boolean(linked),
      checked: row.checked_on || detail?.checked_on || directory.checked_on || linked?.checked || '',
      deadline: close || linked?.deadline || '', terms: Array.from(new Set(terms))})
  }
  for (const linked of route.linked) if (!options.has(linked.id)) options.set(linked.id, linked)
  return Array.from(options.values()).filter(item => !blocked.has(identity(item)))
}

export function awardChanged(before: Award, current: Award) {
  return JSON.stringify(awardSchema.parse(before)) !== JSON.stringify(awardSchema.parse(current))
}

export function startLead(route: Route, currency: string): Lead {
  const quotes = new Map(route.tuition.map(quote => [quote.currency + quote.amount, quote]))
  const price = quotes.size === 1 ? [...quotes.values()][0] : null
  const estimate = emptyEstimate(price?.currency || currency)
  if (route.supportedTuition && price && minorUnits(price.amount) !== null) estimate.lines.tuition.cost = price.amount
  const award = route.hasDirectory && !route.review ? null : route.linked[0] ?? null
  if (route.review) estimate.years = '4'
  applyWaiver(estimate, route, award)
  return {route, award, estimate, intake: route.intake, note: ''}
}

function applyWaiver(estimate: Estimate, route: Route, award: Award | null) {
  if (!route.review || !award?.linked || !route.linked.some(item => item.id === award.id && !awardChanged(item, award))) return
  for (const key of costs) estimate.lines[key].coverage = key === 'tuition' ? 'direct' : 'excluded'
}

export function switchAward(lead: Lead, award: Award | null): Lead {
  const clean = emptyEstimate(lead.estimate.currency)
  for (const key of costs) clean.lines[key].cost = lead.estimate.lines[key].cost
  applyWaiver(clean, lead.route, award)
  const sourceHistory = lead.award && (!award || awardChanged(lead.award, award))
    ? [...lead.sourceHistory ?? [], leadSnapshotSchema.parse(lead)] : lead.sourceHistory
  return {...lead, award, sourceHistory, estimate: {...clean, years: lead.estimate.years, later: lead.estimate.later,
    deposit: lead.estimate.deposit}}
}

export function routeChanged(previous: Route, current: Route) {
  const candidate = previous.tuitionWithheld ? {...current, tuition: [], tuitionWithheld: true} : current
  return JSON.stringify(routeSchema.parse(previous)) !== JSON.stringify(routeSchema.parse(candidate))
}

export function refreshLead(lead: Lead, route: Route, award: Award | null): Lead {
  if (route.id !== lead.route.id || award?.id !== lead.award?.id) return lead
  if (!routeChanged(lead.route, route) && (!lead.award || !award || !awardChanged(lead.award, award))) return lead
  return {...lead, route, award, estimateNeedsReview: true,
    sourceHistory: [...lead.sourceHistory ?? [], leadSnapshotSchema.parse(lead)]}
}

export function leadTiming(lead: Lead, when: string | Date) {
  const today = calendarDay(when, lead.route.review?.timeZone)
  const local = calendarDay(when)
  const admission = calendarDate.safeParse(lead.route.deadline)
  const funding = calendarDate.safeParse(lead.award?.deadline)
  const batch = lead.route.review?.batches.find(date => date >= today)
  const timing = fundingTiming(batch ?? (admission.success ? admission.data : ''), funding.success ? funding.data : '', lead.estimate, local, today)
  const check = timing.elapsed[0] ?? timing.first
  return {...timing, check, batch, day: check && ['deposit','prerequisite'].includes(check.kind) ? local : today}
}

export function deviceLeadChecks(leads: Lead[], when: string | Date) {
  return leads.flatMap(lead => {
    const {check, day: today} = leadTiming(lead, when)
    return check ? [{lead, ...check, overdue: check.date < today, dueToday: check.date === today}] : []
  }).sort((a, b) => a.date.localeCompare(b.date))
}

export function leadKey(lead: Lead) {
  return JSON.stringify([lead.route.id, lead.intake.trim(), lead.award?.id])
}

function citiesIn(input: string) {
  return input.split(/[,，]/).map(city => city.trim().toLowerCase()).filter(Boolean)
}

export function cityFit(route: Route, cities: string) {
  const wanted = citiesIn(cities)
  if (!wanted.length) return 0
  if ([route.campus, ...route.aliases].some(name => wanted.includes(name.trim().toLowerCase()))) return 0
  if (wanted.includes(route.location.trim().toLowerCase())) return 1
  return 2
}

export function suggestions(routes: Route[], limit: Limit, cities: string, firm: boolean, countries: string[], today: string | Date) {
  const maximum = budgetMaximum(limit)
  const candidates = routes.filter(route => !firm || cityFit(route, cities) === 0)
  function priceRank(route: Route) {
    if (maximum === null || limit.period === 'total' || !route.supportedTuition) return 1
    const amounts = route.tuition.flatMap(price => {
      const units = price.currency === limit.currency ? minorUnits(price.amount) : null
      return units === null ? [] : [units]
    })
    if (!amounts.length || new Set(amounts).size > 1) return 1
    return Math.min(...amounts) <= maximum ? 0 : 2
  }
  const rank = (route: Route) => route.linked.length ? 0 : route.hasDirectory ? 1 : 2
  const preference = (route: Route) => countries.includes(route.country) ? countries.indexOf(route.country) : countries.length
  const next = (route: Route) => [route.review?.batches.find(date => date >= calendarDay(today,route.review?.timeZone)) ?? route.deadline, ...route.linked.map(item => item.deadline)].filter(Boolean).sort()[0] || '9999'
  candidates.sort((a, b) => priceRank(a) - priceRank(b) || cityFit(a, cities) - cityFit(b, cities)
    || rank(a) - rank(b) || preference(a) - preference(b) || next(a).localeCompare(next(b)))
  const schools = new Map<string, Route>()
  for (const item of candidates) if (!schools.has(item.universityId)) schools.set(item.universityId, item)
  const preferred = Array.from(schools.values())
  const distinct = preferred.filter((item, index) => preferred.findIndex(match => match.country === item.country) === index)
  return (countries.length > 1 ? [...new Set([...distinct, ...preferred])] : preferred).slice(0, 3)
}

export function compareLeads(leads: Lead[], limit: Limit, today: string | Date) {
  const order = {now: 0, win: 1, unknown: 2, over: 3}
  return leads.map((lead, index) => {
    const result = costResult(lead.estimate, limit, Boolean(lead.award))
    const timing = leadTiming(lead, today)
    return {lead, index, result, timing}
  }).sort((a, b) => Number(Boolean(a.timing.elapsed.length)) - Number(Boolean(b.timing.elapsed.length))
    || order[a.result.group] - order[b.result.group]
    || (a.result.group === 'unknown' ? 0 : (a.result.best ?? Number.MAX_SAFE_INTEGER) - (b.result.best ?? Number.MAX_SAFE_INTEGER))
    || (a.timing.first?.date ?? '9999').localeCompare(b.timing.first?.date ?? '9999'))
}

export function coverageCounts(plans: Estimate[], key: 'travel' | 'insurance') {
  const count = (mode: string) => plans.filter(plan => plan.lines[key].coverage === mode).length
  return {excluded: count('excluded'), unknown: count('unknown'), reimbursed: count('repaid')}
}
