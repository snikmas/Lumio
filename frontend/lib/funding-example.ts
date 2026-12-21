import {budgetMaximum, costs, minorUnits, type Limit} from './funding-costs'
import type {Lead, ListedRoute} from './funding-routes'

export type FeeRange = {low: number; high: number}
export const exampleMonths = 12

// Published rates are CNY. Keep the arithmetic in minor units like personal estimates.
function range(values: number[], periods = 1): FeeRange {
  return {low: values[0] * periods * 100, high: values[values.length - 1] * periods * 100}
}

function addFees(housing: FeeRange, insurance: FeeRange, fixed: number): FeeRange {
  return {low: housing.low + insurance.low + fixed, high: housing.high + insurance.high + fixed}
}

// An illustration belongs to the current listing only. As soon as the student
// starts a personal calculation, the editor and card must use the same numbers.
export function fundingExample(lead: Lead, listing: ListedRoute | undefined, limit: Limit) {
  if (!listing?.review || !listing.fees || !listing.supportedTuition || lead.route.id !== listing.id ||
    lead.intake !== listing.intake || lead.estimateNeedsReview || listing.tuition.length !== 1) return null
  const {award, estimate, route} = lead
  if (award && (!award.linked || award.url !== listing.review.awardUrl ||
    !listing.linked.some(item => item.id === award.id))) return null
  const quote = listing.tuition[0]
  const tuition = minorUnits(quote.amount)
  if (quote.currency !== 'CNY' || tuition === null) return null
  if (!route.tuitionWithheld && estimate.currency !== quote.currency) return null
  for (const key of costs) {
    const line = estimate.lines[key]
    const expected = !award || route.tuitionWithheld ? 'unknown' : key === 'tuition' ? 'direct' : 'excluded'
    const amount = key === 'tuition' && !route.tuitionWithheld ? quote.amount : ''
    if (line.cost !== amount || line.coverage !== expected || line.benefit) return null
  }
  const fees = listing.fees
  if (Boolean(fees.annual_triple_room_cny) === Boolean(fees.monthly_room_cny)) return null
  const monthly = fees.monthly_room_cny && range(fees.monthly_room_cny)
  const housing = fees.monthly_room_cny ? range(fees.monthly_room_cny, exampleMonths)
    : fees.annual_triple_room_cny && range([fees.annual_triple_room_cny])
  if (!housing) return null
  const insurance = range(fees.annual_insurance_cny)
  const directFee = fees.self_funded_application_cny * 100
  const awardFee = fees.application_cny * 100
  return {
    tuition, monthly, housing, insurance, directFee, awardFee,
    deposit: award && fees.refundable_deposit_cny ? fees.refundable_deposit_cny * 100 : null,
    direct: addFees(housing, insurance, tuition + directFee),
    awarded: award ? addFees(housing, insurance, awardFee) : null,
    ceiling: limit.period !== 'total' && limit.currency === quote.currency ? budgetMaximum(limit) : null,
  }
}

export type FundingExample = NonNullable<ReturnType<typeof fundingExample>>
