'use client'

import {useEffect, useId, useState} from 'react'
import * as responses from '@/lib/response-schemas'
import {api} from '@/lib/workspace-api'

type SavedItem = responses.ResponseOf<typeof responses.SavedItemSchema>
export type WritingTarget = Pick<SavedItem['snapshot'], 'opportunity_id' | 'name' | 'kind'>
type Selection =
  | {single: true; value: WritingTarget | null; onChange: (target: WritingTarget | null) => void}
  | {single?: false; value: string[]; onChange: (ids: string[]) => void}

export function AssessmentOpportunities(props: Selection & {disabled?: boolean}) {
  const {disabled, single, value, onChange} = props
  const group = useId()
  const [saved, setSaved] = useState<SavedItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    void api('/saved', responses.SavedItemListSchema).then(result => {if (current) setSaved(result)})
      .catch(cause => {if (current) setError(cause instanceof Error ? cause.message : 'Saved options could not be read.')})
      .finally(() => {if (current) setLoading(false)})
    return () => {current = false}
  }, [reload])
  if (single && !loading && !error && !saved.length && !value) return null
  return <fieldset disabled={disabled || loading}>
    <legend>{single ? 'Course or award (optional)' : 'Saved courses or awards (up to four)'}</legend>
    {loading && <p role="status">Loading saved options…</p>}
    {error && <p role="alert">Saved options could not be read. {error} <button type="button" onClick={() => setReload(value => value + 1)}>Retry saved options</button></p>}
    {!single && !loading && !error && !saved.length && <p>No saved courses or awards. Save one in Explore to use its sourced requirements.</p>}
    {saved.map(item => {
      const {name, kind} = item.current ?? item.snapshot
      const id = item.opportunity_id
      return <label key={id}>
        {single
          ? <input type="radio" name={group} checked={value?.opportunity_id === id}
              onChange={() => onChange({opportunity_id: id, name, kind})}/>
          : <input type="checkbox" checked={value.includes(id)} disabled={!value.includes(id) && value.length >= 4}
              onChange={event => onChange(event.target.checked ? [...value, id] : value.filter(key => key !== id))}/>}
        {name}{item.stale ? ' · saved source changed' : ''}
      </label>
    })}
    {single && value && <>
      {!loading && !saved.some(item => item.opportunity_id === value.opportunity_id) && <p>Current target · {value.name}</p>}
      <button type="button" className="outline-button" onClick={() => onChange(null)}>Use a custom target</button>
    </>}
  </fieldset>
}
