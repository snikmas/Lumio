import {z} from 'zod/v4'
import {emptyEstimate, estimateSchema} from './funding-costs'
import {awardSchema, routeSchema, type Lead} from './funding-routes'
import {api, json} from './workspace-api'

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

export function readComparisonCount() {
  return api(path + '/count', z.int().nonnegative())
}

export function reopenComparison({snapshot}: SavedComparison, currency: string): Lead {
  const {route, award, intake, programmeOffset, note, estimate, estimateNeedsReview} = snapshot
  return {
    route: estimate ? route : {...route, tuitionWithheld: true}, award, intake, programmeOffset,
    note: note ?? '', estimate: estimate ?? emptyEstimate(currency), estimateNeedsReview,
  }
}
