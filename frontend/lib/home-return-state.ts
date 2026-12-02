import type {SavedKind} from './catalogue-view-state'

type SavedRead<T> = {data: readonly T[] | null; loading: boolean; error: boolean}
type SavedLead = {current: {kind: 'programme' | 'scholarship'} | null; snapshot: {kind: 'programme' | 'scholarship'}}

/** A read failure is not an empty workspace; any known saved lead remains useful. */
export function homeReturnState(journey: 'loading' | 'error' | 'ready', hasApplication: boolean,
  opportunities: SavedRead<SavedLead>, universities: SavedRead<unknown>) {
  if (journey !== 'ready') return {kind: journey === 'error' ? 'journey-error' : 'journey-loading'} as const
  if (hasApplication) return {kind: 'application'} as const
  const kinds = new Set<SavedKind>(opportunities.data?.map(item => (item.current ?? item.snapshot).kind))
  if (universities.data?.length) kinds.add('all')
  if (kinds.size) return {kind: 'saved', section: kinds.size === 1 ? kinds.values().next().value! : 'all',
    retained: opportunities.error || universities.error || opportunities.loading || universities.loading} as const
  if (opportunities.error || universities.error) return {kind: 'saved-error'} as const
  if (opportunities.data === null || universities.data === null || opportunities.loading || universities.loading) return {kind: 'saved-loading'} as const
  return {kind: 'fresh'} as const
}
