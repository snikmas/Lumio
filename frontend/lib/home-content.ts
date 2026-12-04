import type {HomeJourneyApplication} from './home-journey'

export type HomeApplicationState = HomeJourneyApplication['stage'] | 'closed'

export function homeApplicationState(application: Pick<HomeJourneyApplication, 'stage' | 'closed'>): HomeApplicationState {
  // A recorded result also closes preparation; retain its more useful status.
  return application.stage === 'result' ? 'result' : application.closed ? 'closed' : application.stage
}

export type HomeDeadline = {
  application_id: string
  version: number
  deadline: string | null
  deadline_timezone?: string | null
  deadline_passed?: boolean
  deadline_needs_review: boolean
  deadline_source_needs_review: boolean
  deadline_source: string | null
}

/** Keep the recorded calendar date/time, never convert it to the viewer's zone. */
export function homeDeadlineParts(value: string, timezone?: string | null) {
  const offset = value.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0]
  return {
    date: value.slice(0, 10),
    time: value.match(/T(\d{2}:\d{2}(?::\d{2})?)/)?.[1] ?? null,
    timezone: timezone || (offset === 'Z' ? 'UTC' : offset ? `UTC${offset}` : null),
  }
}

/** Plan is the recorded deadline projection; drafts themselves have no date field. */
export function homeUpcomingDeadlines(
  records: readonly HomeDeadline[],
  applications: readonly Pick<HomeJourneyApplication, 'application_id' | 'version' | 'stage' | 'closed'>[],
  now: Date,
) {
  const active = new Map(applications.filter(application => !application.closed && application.stage !== 'result')
    .map(application => [application.application_id, application.version]))
  const localDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return records.flatMap(record => {
    if (!record.deadline || record.deadline_passed || active.get(record.application_id) !== record.version) return []
    const date = record.deadline
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      // Date-only records have no instant: retain their calendar day through today.
      const parsed = Date.parse(`${date}T00:00:00Z`)
      if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date || date < localDay) return []
      return [{...record, deadline: date, order: Date.parse(`${date}T23:59:59Z`)}]
    }
    // Without an offset, a clock time cannot truthfully be called upcoming.
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(date)) return []
    const instant = Date.parse(date)
    return Number.isFinite(instant) && instant > now.getTime() ? [{...record, deadline: date, order: instant}] : []
  }).sort((left, right) => left.order - right.order)
}
