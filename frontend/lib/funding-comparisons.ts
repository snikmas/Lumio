import {z} from 'zod/v4'
import {emptyEstimate, estimateSchema} from './funding-costs'
import {awardSchema, closingSchema, routeSchema, type Lead} from './funding-routes'
import {currentLanguage} from './language'
import {api, json} from './workspace-api'

export {publicComparisonTiming} from './funding-routes'

const path = '/funding-comparisons'
const snapshotSchema = z.object({
  route: routeSchema.omit({tuitionWithheld: true}), award: awardSchema.nullable(),
  intake: z.string().max(80), programmeOffset: z.int().min(0).max(1_000_000),
  openQuestions: z.array(z.string().min(1)).min(1), nextCheck: z.string().min(1),
  estimate: estimateSchema.nullable(), estimateNeedsReview: z.boolean(), note: z.string().max(240).nullable(),
})
const comparisonSchema = z.object({
  comparison_id: z.string().regex(/^[a-f0-9]{64}$/), saved_at: z.iso.datetime({offset: true}), snapshot: snapshotSchema,
})
export type SavedComparison = z.infer<typeof comparisonSchema>
export type FundingChecks = Pick<SavedComparison['snapshot'], 'openQuestions' | 'nextCheck'>

export function comparisonDetails(item: SavedComparison) {
  const {route, award, estimate, estimateNeedsReview} = item.snapshot
  const language = currentLanguage()
  const chinese = language === 'zh-CN'
  const time = new Date(item.saved_at).toLocaleString(language, {dateStyle: 'medium', timeStyle: 'long'})
  const estimates = estimateNeedsReview ? (chinese ? '估算待复核' : 'Estimates need review')
    : estimate ? (chinese ? '含估算费用' : 'Includes estimates') : (chinese ? '未含估算费用' : 'No estimates')
  return {
    title: chinese && (route.review?.alternateName || route.titleZh) || route.title,
    awardTitle: chinese && award?.linked && route.review && award.url === route.review.awardUrl
      ? route.review.awardZh : (chinese ? award?.titleZh : award?.titleEn) || award?.title,
    estimates,
    version: [time, estimates, item.comparison_id.slice(0, 10)].join(' · '),
  }
}

export function workspaceSnapshot(lead: Lead, checks: FundingChecks, includeNote: boolean, includeCosts: boolean) {
  // Project the current selection only. Older source snapshots may contain
  // previous notes and amounts even when the visible fields are blank.
  const {route, award, intake, programmeOffset = 0} = lead
  return snapshotSchema.safeParse({
    route: {...route, tuition: includeCosts ? route.tuition : []}, award, intake, programmeOffset,
    openQuestions: checks.openQuestions, nextCheck: checks.nextCheck,
    note: includeNote ? lead.note : null, estimate: includeCosts ? lead.estimate : null,
    estimateNeedsReview: includeCosts && Boolean(lead.estimateNeedsReview),
  })
}

export function saveComparison(snapshot: SavedComparison['snapshot']) {
  return api(path, comparisonSchema, json({
    snapshot, includeNote: snapshot.note !== null, includeCosts: snapshot.estimate !== null,
  }))
}

export function readComparisons() {
  return api(path, z.array(comparisonSchema))
}

const closeDate = z.union([z.literal(''), z.iso.date()])
const homeDatesSchema = z.object({
  comparison_id: comparisonSchema.shape.comparison_id,
  university: z.string().min(1), title: z.string().min(1), intake: z.string(),
  award: z.string().min(1).nullable(), admission: closeDate, funding: closeDate.nullable(),
  admission_clock: closingSchema.optional(), funding_clock: closingSchema.optional(),
  reviewed_award: z.boolean().optional(),
  title_zh: z.string().min(1).optional(), award_zh: z.string().min(1).optional(),
  prerequisite: z.iso.date().optional(), deposit: z.iso.date().optional(),
  batches: z.array(z.iso.date()).max(24).nullable(), time_zone: z.literal('Asia/Shanghai').nullable(),
}).refine(({admission, batches}) => !batches || batches.every((date, index) =>
  date <= admission && (!index || batches[index-1] < date)
)).transform(({comparison_id, university, title, intake, title_zh, award_zh, award, admission, funding, batches, time_zone, admission_clock, funding_clock, reviewed_award, prerequisite, deposit}) => ({
  comparison_id, university, title, intake, title_zh, award_zh,
  estimate: {prerequisite: prerequisite ?? '', deposit: deposit ?? ''},
  route: {deadline: admission, closing: admission_clock, review: batches ? {batches, timeZone: time_zone} : undefined},
  award: award ? {title: award, deadline: funding ?? '', closing: funding_clock, reviewed: reviewed_award === true} : null,
}))

export type SavedComparisonDates = z.infer<typeof homeDatesSchema>

export function readComparisonDates() {
  return api(path + '/dates', z.array(homeDatesSchema))
}

export function reopenComparison({snapshot}: SavedComparison, currency: string): Lead {
  const {route, award, intake, programmeOffset, note, estimate, estimateNeedsReview} = snapshot
  return {
    route: estimate ? route : {...route, tuitionWithheld: true}, award, intake, programmeOffset,
    note: note ?? '', estimate: estimate ?? emptyEstimate(currency), estimateNeedsReview,
  }
}

export function comparisonDateLabel(item: SavedComparisonDates) {
  const zh = currentLanguage() !== 'en'
  const title = zh && item.title_zh || item.title
  const award = zh && item.award_zh || item.award?.title
  return [item.university, title, item.intake, award].filter(Boolean).join(' · ')
}
