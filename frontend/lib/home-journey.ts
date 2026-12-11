import * as responses from './response-schemas'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {api} from './workspace-api'

export const homeJourneyStages = ['choose', 'prepare', 'submit', 'waiting', 'result'] as const
export type HomeJourneyStage = responses.ResponseOf<typeof responses.HomeJourneyStageSchema>

export type HomeJourneyRequirement = responses.ResponseOf<typeof responses.HomeJourneyRequirementSchema>

export type HomeJourneyTask = responses.ResponseOf<typeof responses.HomeJourneyTaskSchema>

export type HomeJourneyApplication = responses.ResponseOf<typeof responses.HomeJourneyApplicationSchema>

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
    void api('/home/journey', responses.HomeJourneyApplicationListSchema).then(applications => {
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
