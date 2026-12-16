'use client'

import {useEffect, useRef, useState} from 'react'
import * as responses from './response-schemas'
import {api, ApiError, json} from './workspace-api'

export type Assessment = responses.ResponseOf<typeof responses.AssessmentSchema>
export type AssessmentKind = Assessment['kind']
const empty = {entries: [], total_count: 0, next_offset: null}
type Listing = responses.ResponseOf<typeof responses.AssessmentListingSchema>

export function useAssessments(kind: AssessmentKind, draftId?: string) {
  const [listing, setListing] = useState<Listing>(empty)
  const [selected, setSelected] = useState<Assessment | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const mounted = useRef(true)
  const read = useRef(0)
  const listRead = useRef(0)
  const mutating = useRef(false)

  function remember(value: Assessment) {
    setSelected(value)
    setListing(previous => ({...previous, entries: [value, ...previous.entries.filter(item => item.assessment_id !== value.assessment_id)]}))
  }

  async function history(offset = 0, selectLatest = false) {
    const request = ++listRead.current
    const selectionRead = read.current
    setLoading(true)
    setHistoryError('')
    const query = new URLSearchParams({kind, limit: '20', offset: String(offset)})
    if (draftId) query.set('draft_id', draftId)
    try {
      const result = await api(`/assessments?${query}`, responses.AssessmentListingSchema)
      if (!mounted.current || request !== listRead.current) return
      setListing(previous => offset ? {...result, entries: [...previous.entries, ...result.entries.filter(item => !previous.entries.some(saved => saved.assessment_id === item.assessment_id))]} : result)
      if (selectLatest && selectionRead === read.current) setSelected(result.entries[0] ?? null)
    } catch (cause) {
      if (mounted.current && request === listRead.current) setHistoryError(cause instanceof Error ? cause.message : 'Assessment history could not be read.')
    } finally {
      if (mounted.current && request === listRead.current) setLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    void history(0, true)
    return () => {mounted.current = false; read.current++; listRead.current++}
  }, [kind, draftId])

  async function refresh(identifier = selected?.assessment_id) {
    if (!identifier || mutating.current) return
    const request = ++read.current
    setBusy(true)
    setError('')
    try {
      const result = await api(`/assessments/${identifier}`, responses.AssessmentSchema)
      if (mounted.current && request === read.current) {remember(result); setUncertain(false)}
    } catch (cause) {
      if (mounted.current && request === read.current) setError(cause instanceof Error ? cause.message : 'The saved assessment could not be read.')
    } finally {
      if (mounted.current && request === read.current) setBusy(false)
    }
  }

  async function stop() {
    if (!selected || stopping) return
    const request = ++read.current
    setStopping(true)
    setError('')
    try {
      const result = await api(`/assessments/${selected.assessment_id}/cancel`, responses.AssessmentSchema,
        json({action_id: crypto.randomUUID(), expected_fingerprint: selected.fingerprint}))
      if (!mounted.current || request !== read.current) return
      remember(result)
      setUncertain(false)
      void history()
    } catch (cause) {
      if (!mounted.current || request !== read.current) return
      setError(cause instanceof Error ? cause.message : 'Could not confirm cancellation.')
      setUncertain(true)
    } finally {
      if (mounted.current && request === read.current) {
        setStopping(false)
        setBusy(false)
        setRunning(false)
        mutating.current = false
      }
    }
  }

  async function mutate(path: string, body: object, isRun: boolean) {
    if (mutating.current || uncertain) return
    mutating.current = true
    setRunning(isRun)
    const request = ++read.current
    setBusy(true)
    setError('')
    try {
      const result = await api(path, responses.AssessmentSchema, json({action_id: crypto.randomUUID(), ...body}))
      if (mounted.current && request === read.current) {
        remember(result)
        void history()
      }
    } catch (cause) {
      if (mounted.current && request === read.current) {
        setError(cause instanceof Error ? cause.message : 'The assessment request failed.')
        if (cause instanceof ApiError && cause.code === 'assessment_stale') setSelected(previous => previous ? {...previous, stale: true} : previous)
        // Read the durable run before any new dispatch after a lost response.
        setUncertain(isRun && (!(cause instanceof ApiError) || ['outcome_unknown', 'connection_failed'].includes(cause.code)))
      }
    } finally {
      if (mounted.current && request === read.current) {
        mutating.current = false
        setBusy(false)
        setRunning(false)
      }
    }
  }

  return {listing, selected, loading, busy: busy || stopping, stop, running, stopping, error, historyError, uncertain, history, refresh,
    preview: (opportunityIds: string[]) => mutate('/assessments/preview', {kind, opportunity_ids: opportunityIds, draft_id: draftId ?? null}, false),
    run: () => selected?.status === 'preview' ? mutate(`/assessments/${selected.assessment_id}/run`, {expected_fingerprint: selected.fingerprint, consent: true}, true) : Promise.resolve(),
  }
}
