import {programmeReference, requiresPhdProject} from './programme-references'
import {calendarDay} from './calendar-day'
import {sourceCalendarDay, cataloguePassed, compareCatalogueDates, type SourceDate} from './catalogue-clock'
import {z} from 'zod/v4'
import type {Opportunity} from './catalogue'
import type {ExploreScholarship} from './explore-catalogue'
import {publicHttps, scholarshipCallState, type ScholarshipDetail} from './catalogue-content'
import {additionalProgrammes, annualTuition, applicationWindow, type UniversityCard} from './explore-university-filters'
import {awardLevel} from './profile-intent'
import type {ResponseOf, ReviewedFeesSchema, ScholarshipDirectorySchema} from './response-schemas'
import {budgetMaximum, costResult, costs, emptyEstimate, estimateSchema, fundingTiming, minorUnits,
  type Estimate, type Limit} from './funding-costs'

export type Directory = ResponseOf<typeof ScholarshipDirectorySchema>
const calendarDate = z.iso.date()
export const closingSchema = z.strictObject({
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/).nullable(),
  timezone: z.string().max(128).regex(/\S/).nullable(),
}).refine(value => value.time !== null || value.timezone !== null)
const sourceSchema = z.object({
  closing: closingSchema.optional(),
  title: z.string().min(1), url: z.string(), checked: z.string(), deadline: z.string(),
  terms: z.array(z.string()), id: z.string(),
})
const displayName = z.string().min(1).max(1000).regex(/\S/).optional()
const awardEvidence = sourceSchema.extend({linked: z.boolean()})
export const awardSchema = awardEvidence.extend({titleZh:displayName, titleEn:displayName})
export type Award = z.infer<typeof awardSchema>
export const routeSchema = sourceSchema.extend({
  universityZh:displayName,
  titleZh:displayName,
  languages:z.array(z.string().min(1).max(1000).regex(/\S/)).min(1).max(64).optional(),
  referenceDate:calendarDate.optional(),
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
export type ReviewedFees = ResponseOf<typeof ReviewedFeesSchema>
// Only current listings can offer fee shortcuts. A saved version keeps the
// original source text and the amounts the applicant explicitly included.
export type ListedRoute = Route & {fees?: ReviewedFees}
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

function awardFor(entry: Opportunity, when: string | Date): Award[] {
  const close = applicationWindow(entry, when)
  if (close?.passed) return []
  return [{
    title: entry.name, id: entry.opportunity_id, linked: true, url: entry.target.candidate_url,
    checked: entry.catalogue.checked_at.slice(0, 10), deadline: close?.date ?? '',
    ...(close?.closing && {closing: close.closing}),
    terms: [...(entry.scholarship?.benefits.map(item => item.description) ?? []),
      ...entry.scholarship?.conditions ?? [], entry.catalogue.application_method, entry.catalogue.coverage_note].filter(Boolean),
  }]
}

type RouteIdentity = Pick<Route, 'universityId' | 'title' | 'level' | 'campus' | 'intake' | 'url'>

function routeIdentity(route: RouteIdentity, id?: string | null, source?: string | null) {
  return JSON.stringify([route.universityId, id, route.title, route.level, route.campus, route.intake, source, route.url])
}

export function linkedOpportunities({route, award}: Pick<Lead, 'route' | 'award'>, entries: Opportunity[]) {
  const programme = entries.find(entry => entry.kind === 'programme' && entry.university_id === route.universityId &&
    entry.target.candidate_url === route.url && entry.name === route.title &&
    (!entry.target.campus || entry.target.campus === route.campus) &&
    (!entry.target.intake || entry.target.intake === route.intake) &&
    routeIdentity(route, entry.opportunity_id) === route.id)
  if (!programme) return []
  const scholarship = award?.linked && route.linked.some(link => link.id === award.id && link.url === award.url)
    && entries.find(entry => entry.kind === 'scholarship' && entry.opportunity_id === award.id &&
      entry.target.candidate_url === award.url &&
      (programme.catalogue.funding_ids.includes(entry.opportunity_id) ||
        entry.catalogue.programme_ids.includes(programme.opportunity_id)))
  return scholarship ? [programme, scholarship] : [programme]
}

export function routeChoices(cards: UniversityCard[], entries: Opportunity[], degrees: string[], when: string | Date) {
  const awards = entries.filter(entry => entry.kind === 'scholarship')
  const result: ListedRoute[] = []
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
      const close = indexedRow && applicationWindow(indexedRow, when)
      if (close?.passed || (offer && offer.admission_close < today)) continue
      const deadline = offer?.admission_close ?? close?.date
      const campus = indexedRow?.target.campus || row.campus || ''
      const linked = indexedRow ? awards.filter(award =>
        indexedRow.catalogue.funding_ids.includes(award.opportunity_id) ||
        award.catalogue.programme_ids.includes(indexedRow.opportunity_id)
      ).flatMap(award => awardFor(award, when)) : []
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
        const id = routeIdentity({universityId: university.university_id, title, level, campus, intake, url},
          row.opportunity_id, indexedRow ? null : row.source_key)
        const review = offer && row.source_url
          ? {course: row.source_url, alternateName: row.name_zh ?? title,
            awardUrl: offer.award_url, awardZh: offer.award_zh,
            nextCheck: offer.next_check, nextCheckZh: offer.next_check_zh,
            terms: offer.terms, termsZh: offer.terms_zh,
            timeZone: offer.time_zone, batches: offer.admission_batches} : undefined
        const reference = programmeReference(url, [level])
        result.push({id,
          ...(university.name_zh && {universityZh:university.name_zh}),
          ...(row.name_zh && {titleZh:row.name_zh}),
          ...(row.languages?.length && {languages:row.languages}),
          ...(reference && {referenceDate:reference.checked}),
          ...(review ? {review, fees: offer?.fees} : {}), universityId: university.university_id, university: university.name,
          country: university.country, supportedTuition, aliases: row.campus_aliases ?? [], location: university.city ?? '', campus, title, level, intake, url,
          checked: indexedRow?.catalogue.checked_at.slice(0, 10) || row.checked_on || '',
          deadline: deadline || '', ...(close?.closing && {closing: close.closing}), linked, hasDirectory: Boolean(university.scholarship_directory_count),
          tuition: prices.flatMap(price => price.amount === null ? [] : [{amount: price.amount, currency: price.currency}]),
          terms: indexedRow ? [...indexedRow.catalogue.requirements.map(rule => rule.text), indexedRow.catalogue.application_method,
            ...indexedRow.catalogue.costs.map(fee => fee.note)].filter(Boolean) : row.admissions_note ? [row.admissions_note] : []})
      }
    }
  }
  return [...new Map(result.map(item => [item.id, item])).values()]
}

export function reviewedAwardRoute(routes: Route[], item: ExploreScholarship) {
  const course = item.reviewed_programme
  if (!course || item.applicant_scope || item.destination_is_external || !item.closes_on) return
  const matches = routes.filter(route =>
    route.universityId === item.university_id && route.title === course.name && route.level === course.qualification &&
    route.intake === course.intake && route.url === course.url && route.review?.awardUrl === item.url &&
    route.linked.some(award => award.url === item.url && award.title === item.title && award.deadline === item.closes_on))
  return matches.length === 1 ? matches[0] : undefined
}

function degreeConflict(title: string, degree: string) {
  const master = /\b(?:master(?:['’]?s)?|msc|mres|mphil|mba)\b|硕士/i.test(title)
  const doctorate = /\b(?:ph\.?\s?d|doctoral|doctorate)\b|博士(?:生|研究生|项目|学位|奖学金)/i.test(title)
  const bachelor = /\b(?:bachelor(?:['’]?s)?|undergraduate|bsc|beng)\b|本科/i.test(title)
  if (master || doctorate || bachelor) {
    if (degree === 'master') return !master && (doctorate || !/\b(?:post)?graduate\b/i.test(title))
    if (degree === 'phd') return !doctorate && (master || !/\b(?:post)?graduate\b/i.test(title))
    if (degree === 'bachelor') return !bachelor
    return false
  }
  const level = awardLevel(title)
  return (level === 'bachelor' && ['master', 'phd'].includes(degree)) ||
    (level === 'postgraduate' && degree === 'bachelor')
}

export function directoryAwards(route: Route, directory: Directory, today: string | Date, intake: string) {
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
    // Programme-specific awards enter via route.linked only. Directory entries
    // cannot extend them to another course or restore them after closing.
    if (row.reviewed_programme || route.review?.awardUrl === row.url) continue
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
    if (row.applicant_scope || row.destination_is_external || detail?.destination_is_external || !publicHttps(row.url)
      || scholarshipCallState(row.call_status ?? undefined, close, today, linked?.closing) !== 'unverified'
      || scholarshipCallState(detail?.call_status, null, today) !== 'unverified'
      || (excludedYear && intake.includes(excludedYear))
      || (requiresPhdProject(row.url) && route.level !== 'phd')
      || degreeConflict(row.title + ' ' + (row.title_en ?? ''), route.level)) {
      blocked.add(id)
      continue
    }
    const terms = [...(linked?.terms ?? []), row.scope_note, detail?.scope_note,
      ...[facts?.benefit, facts?.eligibility, facts?.application_route, facts?.selection_basis,
        facts?.application_window, facts?.route]
        .filter((text): text is string => typeof text === 'string'),
      row.not_expected_for_new_entrants_in ? 'Not expected for new entrants in ' + row.not_expected_for_new_entrants_in : '']
      .filter((term): term is string => Boolean(term))
    const key = linked?.id ?? JSON.stringify([row.title, row.url, row.source_url])
    options.set(key, {id: key, title: row.title, url: row.url, linked: Boolean(linked),
      ...(row.title_en && row.title_en !== row.title && {titleEn:row.title_en}),
      ...(row.title_zh && row.title_zh !== row.title && {titleZh:row.title_zh}),
      checked: row.checked_on || detail?.checked_on || directory.checked_on || linked?.checked || '',
      ...(linked?.closing && {closing: linked.closing}),
      deadline: close || linked?.deadline || '', terms: Array.from(new Set(terms))})
  }
  for (const linked of route.linked) if (!options.has(linked.id)) options.set(linked.id, linked)
  return Array.from(options.values()).filter(item => !blocked.has(identity(item)))
}

export function awardChanged(before: Award, current: Award) {
  return JSON.stringify(awardEvidence.parse(before)) !== JSON.stringify(awardEvidence.parse(current))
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

export function changeIntake(lead: Lead, intake: string): Lead {
  const {lines, years, later, renewed, upfront, prerequisite, deposit, decision, payment} = lead.estimate
  const entered = [years, later, renewed, upfront, prerequisite, deposit, decision, payment].some(Boolean) || costs.some(key => {
    const line = lines[key]
    return line.cost || line.benefit || line.coverage !== 'unknown'
  })
  return entered && lead.intake.trim() !== intake.trim()
    ? {...lead, intake, estimateNeedsReview:true} : {...lead, intake}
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
  const candidate: Route = previous.tuitionWithheld ? {...current, tuition: [], tuitionWithheld: true} : current
  const substantive = (route: Route) => JSON.stringify(routeSchema.omit({universityZh:true, titleZh:true}).parse(route))
  return substantive(previous) !== substantive(candidate)
}

export function refreshLead(lead: Lead, route: Route, award: Award | null): Lead {
  if (route.id !== lead.route.id || award?.id !== lead.award?.id) return lead
  if (!routeChanged(lead.route, route) && (!lead.award || !award || !awardChanged(lead.award, award))) return lead
  return {...lead, route, award, estimateNeedsReview: true,
    sourceHistory: [...lead.sourceHistory ?? [], leadSnapshotSchema.parse(lead)]}
}

type DatedSource = Pick<Award, 'deadline' | 'closing'>
type ComparisonDates = {
  route: DatedSource & Partial<Pick<Route, 'referenceDate' | 'url' | 'level'>> & {review?: (Pick<NonNullable<Route['review']>, 'timeZone' | 'batches'> & {awardUrl?: string}) | null}
  award: DatedSource & (Pick<Award, 'linked' | 'url'> | {reviewed: boolean}) | null
}

export function sourceDeadline(source?: DatedSource | null) {
  return [source?.deadline, source?.closing?.time, source?.closing?.timezone].filter(Boolean).join(' ')
}

export function actionDate(lead: Lead, action: {kind: string; date: string}) {
  if (action.kind === 'admission' && action.date === lead.route.deadline) return sourceDeadline(lead.route)
  if (action.kind === 'funding') return sourceDeadline(lead.award)
  return action.date
}

function sourceDate(date: string | undefined, source?: DatedSource | null, zone?: string | null): SourceDate {
  return {date: date ?? '', time: source?.closing?.time ?? null, timezone: source?.closing?.timezone ?? zone ?? null}
}

// Derive current checks from the original evidence. Never parse the translated
// reminder text or include a personal deposit date in public exports.
export function publicComparisonTiming({route, award}: ComparisonDates, when: string | Date) {
  const zone = route.review?.timeZone
  const today = calendarDay(when, zone)
  const admission = calendarDate.safeParse(route.deadline).data
  const funding = calendarDate.safeParse(award?.deadline).data
  const batch = route.review?.batches.find(date => date >= today && admission && date < admission)
  const admissionDate = sourceDate(admission, route, zone)
  const reviewed = award && ('reviewed' in award ? award.reviewed : award.linked && award.url === route.review?.awardUrl)
  const fundingDate = sourceDate(funding, award, reviewed ? zone : null)
  const batchDate = sourceDate(batch, null, zone)
  const admissionPassed = Boolean(admission && cataloguePassed(admissionDate, when))
  const fundingPassed = Boolean(funding && cataloguePassed(fundingDate, when))
  const closes = [
    {kind: 'batch', source: batchDate, passed: false},
    {kind: 'admission', source: admissionDate, passed: admissionPassed},
    {kind: 'funding', source: fundingDate, passed: fundingPassed},
  ] as const
  const first = closes.filter(({source, passed}) => source.date && !passed)
    .sort((a,b) => compareCatalogueDates(a.source, b.source)).at(0)
  const next = first && {kind: first.kind, date: first.source.date}
  return {batch, admission, funding, today, next, nextDate: first?.source, admissionPassed, fundingPassed,
    admissionDate, fundingDate, batchDate}
}

export function leadTiming(lead: Lead, when: string | Date) {
  const {batch, admissionDate, fundingDate, batchDate} = publicComparisonTiming(lead, when)
  const admission = batch ? batchDate : admissionDate
  const timing = fundingTiming(admission, fundingDate, lead.estimate, when)
  const check = timing.first
  const day = check?.kind === 'admission' ? sourceCalendarDay(admission, when)
    : check?.kind === 'funding' ? sourceCalendarDay(fundingDate, when) : calendarDay(when)
  return {...timing, check, batch, day}
}

export function deviceLeadChecks(leads: Lead[], when: string | Date) {
  return leads.flatMap(lead => {
    const {check, elapsed, day} = leadTiming(lead, when)
    const reminder = elapsed[0] ?? check
    return reminder ? [{lead, ...reminder, overdue: elapsed.length > 0,
      dueToday: !elapsed.length && (day === null ? null : reminder.date === day),
      next: elapsed.length ? check : undefined}] : []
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
