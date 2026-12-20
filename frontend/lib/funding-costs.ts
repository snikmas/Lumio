import {z} from 'zod/v4'
import {calendarDay} from './calendar-day.ts'
import {cataloguePassed, compareCatalogueDates, type SourceDate} from './catalogue-clock.ts'

export const costs = ['tuition', 'housing', 'food', 'insurance', 'travel', 'other'] as const
export type Expense = typeof costs[number]
const coverage = z.enum(['unknown', 'direct', 'partial', 'excluded', 'repaid'])
export type Coverage = z.infer<typeof coverage>
export const moneyPattern = /^\d{1,10}(?:\.\d{1,2})?$/
export const amountText = z.union([z.literal(''), z.string().regex(moneyPattern)])
const lineSchema = z.object({cost: amountText, coverage, benefit: amountText})
export const estimateSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.record(z.enum(costs), lineSchema),
  years: z.string().regex(/^(?:[1-9]|1\d|20)?$/),
  later: amountText,
  renewed: amountText,
  upfront: amountText,
  prerequisite: z.union([z.literal(''), z.iso.date()]),
  deposit: z.union([z.literal(''), z.iso.date()]),
  decision: z.union([z.literal(''), z.iso.date()]),
  payment: z.union([z.literal(''), z.iso.date()]),
})
export type Estimate = z.infer<typeof estimateSchema>
export type CostLine = Estimate['lines'][Expense]
export type Limit = {amount: string; minimum: string; currency: string; period: 'year' | 'month' | 'total'}
export type BudgetGroup = 'now' | 'win' | 'unknown' | 'over'

const emptyLine = (): CostLine => ({cost: '', coverage: 'unknown', benefit: ''})
export function emptyEstimate(currency: string): Estimate {
  return {currency, years: '', later: '', renewed: '', upfront: '',
    prerequisite: '', deposit: '', decision: '', payment: '',
    lines: {tuition: emptyLine(), housing: emptyLine(), food: emptyLine(), insurance: emptyLine(),
      travel: emptyLine(), other: emptyLine()}}
}

export function minorUnits(raw: string) {
  if (!moneyPattern.test(raw)) return null
  const [whole, decimal = ''] = raw.split('.')
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
}

export function moneyText(amount: number, currency: string) {
  return currency + ' ' + (amount / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})
}

export function budgetMaximum(limit: Limit) {
  const max = minorUnits(limit.amount)
  const min = minorUnits(limit.minimum)
  if (!/^[A-Z]{3}$/.test(limit.currency) || max === null || (limit.minimum !== '' && (min === null || min > max))) return null
  return max * (limit.period === 'month' ? 12 : 1)
}

export function costResult(plan: Estimate, limit: Limit, hasAward: boolean) {
  const missing: Expense[] = []
  const unclear: Expense[] = []
  const invalid: Expense[] = []
  let before = 0, after = 0, reimbursed = 0
  let knownBefore = false, knownAfter = false
  for (const key of costs) {
    const {cost, coverage, benefit} = plan.lines[key]
    const amount = minorUnits(cost)
    const part = minorUnits(benefit)
    if (amount === null) {
      missing.push(key)
      if (cost) invalid.push(key)
    } else {
      knownBefore = true
      before += amount
    }
    if (!hasAward) continue
    if (coverage === 'direct' || amount === 0 && coverage === 'unknown') {
      knownAfter = true
      continue
    }
    if (coverage === 'unknown') {
      unclear.push(key)
      continue
    }
    if (coverage === 'partial' || coverage === 'repaid') {
      if (part === null || (amount !== null && part > amount)) {
        if (benefit) invalid.push(key)
        unclear.push(key)
        continue
      }
      if (coverage === 'repaid') reimbursed += part
      if (amount !== null) after += amount - part
    } else if (amount !== null) after += amount
    if (amount === null) unclear.push(key)
    else knownAfter = true
  }
  const complete = !missing.length && !invalid.length
  const funded = hasAward && complete && !unclear.length
  const years = Number(plan.years)
  const later = years === 1 ? 0 : years > 1 ? minorUnits(plan.later) : null
  const renewed = years === 1 ? 0 : years > 1 ? minorUnits(plan.renewed) : null
  const fullBefore = complete && later !== null ? before + later : null
  const fullAfter = funded && renewed !== null ? after + renewed : null
  const notRenewed = funded && later !== null ? after + later : null
  const degree = limit.period === 'total'
  const compareBefore = degree ? fullBefore : complete ? before : null
  const compareAfter = degree ? fullAfter : funded ? after : null
  const ceiling = limit.currency === plan.currency ? budgetMaximum(limit) : null
  const comparable = ceiling !== null && compareBefore !== null
  const best = hasAward && !(comparable && compareBefore <= ceiling) ? compareAfter : compareBefore
  let group: BudgetGroup = 'unknown'
  if (comparable && compareBefore <= ceiling) group = 'now'
  else if (comparable && best !== null) group = best <= ceiling ? 'win' : 'over'
  const gap = ceiling !== null && best !== null ? Math.max(0, best - ceiling) : null
  const minimum = minorUnits(limit.minimum)
  const crossesRange = comparable && best !== null && minimum !== null && best <= ceiling
    && best > minimum * (limit.period === 'month' ? 12 : 1)
  function shortfall(firstYear: number, remaining: number | null, total: number | null) {
    if (total !== null || invalid.length || ceiling === null || (degree && remaining === null)) return null
    const floor = degree && remaining !== null ? firstYear + remaining : firstYear
    return floor > ceiling ? floor - ceiling : null
  }
  const minimumUnfundedGap = shortfall(before, later, compareBefore)
  const minimumGap = hasAward ? shortfall(after, renewed, compareAfter) : minimumUnfundedGap
  return {group, before, after, complete, funded, knownBefore, knownAfter, missing, unclear, invalid,
    fullBefore, fullAfter, notRenewed, reimbursed, gap, minimumUnfundedGap, minimumGap, crossesRange, ceiling, best,
    unfundedGap: comparable ? Math.max(0, compareBefore - ceiling) : null}
}

export type CostResult = ReturnType<typeof costResult>

export type PersonalTasks = Pick<Estimate, 'prerequisite' | 'deposit'>

export function personalTasks(plan: PersonalTasks | null | undefined, when: string | Date) {
  const today = calendarDay(when)
  return (['prerequisite', 'deposit'] as const).flatMap(kind => {
    const date = plan?.[kind]
    return date ? [{kind, source: {date, time: null, timezone: null}, passed: date < today}] : []
  }).sort((a,b) => compareCatalogueDates(a.source, b.source))
}

export function fundingTiming(admission: string | SourceDate, funding: string | SourceDate, plan: Estimate, when: string | Date) {
  const published = (kind: 'admission' | 'funding', value: string | SourceDate) => {
    const source = typeof value === 'string' ? {date: value, time: null, timezone: null} : value
    return {kind, source, passed: cataloguePassed(source, when)}
  }
  const actions = [
    ...personalTasks(plan, when),
    published('admission', admission),
    published('funding', funding),
  ].filter(event => event.source.date).sort((a, b) => compareCatalogueDates(a.source, b.source))
  const elapsed = []
  let first
  for (const {kind, source, passed} of actions) {
    const action = {kind, date: source.date}
    if (passed) elapsed.push(action)
    else first ??= action
  }
  return {
    first, elapsed,
    beforeDecision: Boolean(plan.deposit && plan.decision && plan.deposit < plan.decision),
    beforePayment: Boolean(plan.deposit && plan.payment && plan.deposit < plan.payment),
  }
}
