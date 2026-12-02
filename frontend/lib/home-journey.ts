import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {api, type ApplicationKind, type Target} from './workspace-api'

export const homeJourneyStages = ['choose', 'prepare', 'submit', 'waiting', 'result'] as const
export type HomeJourneyStage = typeof homeJourneyStages[number]

export type HomeJourneyRequirement = {
  requirement_id: string
  text: string
  complete: boolean
}

export type HomeJourneyTask =
  | (Omit<HomeJourneyRequirement, 'complete'> & {kind: 'requirement'})
  | {kind: 'follow_up' | 'submission_review'; requirement_id: null; text: string}

export type HomeJourneyApplication = {
  application_id: string
  version: number
  target: Target
  application_kind?: ApplicationKind
  scholarship_name?: string | null
  stage: HomeJourneyStage
  closed: boolean
  requirements: HomeJourneyRequirement[]
  tasks: HomeJourneyTask[]
  applicant_reported: boolean
  submission: {
    state: 'not_submitted' | 'simulated_success' | 'failed' | 'outcome_unknown' | 'human_handoff'
      | 'applicant_reported' | 'institution_acknowledged'
    provenance?: 'fixture' | 'applicant_report' | 'institution_receipt_entered_by_applicant'
    receipt: string | null
    recorded_at: string | null
  } | null
  follow_up_at: string | null
  result: {text: string; recorded_at: string} | null
}

type Read = {
  revision: string
  attempt: number
  status: 'ready' | 'error'
  applications: HomeJourneyApplication[]
}

const emptyApplications: HomeJourneyApplication[] = []
const visibleRefreshInterval = 5 * 60 * 1000
const minimumRefreshInterval = 1000

export function useHomeJourney(revision = '', enabled = true) {
  const [read, setRead] = useState<Read | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [backgroundRevision, setBackgroundRevision] = useState(0)
  const lastReadStarted = useRef(0)
  const refresh = useCallback(() => setAttempt(value => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    let active = true
    lastReadStarted.current = Date.now()
    void api<HomeJourneyApplication[]>('/home/journey').then(applications => {
      if (active) setRead({revision, attempt, status: 'ready', applications})
    }).catch(() => {
      if (active) setRead({revision, attempt, status: 'error', applications: emptyApplications})
    })
    return () => {active = false}
  }, [revision, attempt, backgroundRevision, enabled])

  useEffect(() => {
    if (!enabled) return
    function revalidate() {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastReadStarted.current < minimumRefreshInterval) return
      setBackgroundRevision(value => value + 1)
    }
    document.addEventListener('visibilitychange', revalidate)
    window.addEventListener('focus', revalidate)
    const timer = window.setInterval(revalidate, visibleRefreshInterval)
    return () => {
      document.removeEventListener('visibilitychange', revalidate)
      window.removeEventListener('focus', revalidate)
      window.clearInterval(timer)
    }
  }, [enabled])

  const status: 'loading' | 'ready' | 'error' = enabled && read && read.revision === revision && read.attempt === attempt
    ? read.status : 'loading'
  const applications = status === 'ready' ? read!.applications : emptyApplications
  const ongoing = useMemo(() => applications.filter(item => !item.closed), [applications])
  const actionable = useMemo(() => ongoing.filter(item => item.tasks.length > 0), [ongoing])
  return {status, applications, ongoing, actionable, refresh}
}

export type HomeJourney = ReturnType<typeof useHomeJourney>
