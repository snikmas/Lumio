'use client'

import {useEffect, useState} from 'react'
import * as responses from '@/lib/response-schemas'
import {api} from '@/lib/workspace-api'

export function AssessmentOpportunities({value, onChange, disabled = false, single = false}: {
  value: string[]; onChange: (ids: string[]) => void; disabled?: boolean; single?: boolean
}) {
  const [saved, setSaved] = useState<responses.ResponseOf<typeof responses.SavedItemListSchema>>([])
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
  return <fieldset disabled={disabled || loading}>
    <legend>{single ? 'Course or award (optional)' : 'Saved courses or awards (up to four)'}</legend>
    {loading && <p role="status">Loading saved options…</p>}
    {error && <p role="alert">Saved options could not be read. {error} <button type="button" onClick={() => setReload(value => value + 1)}>Retry saved options</button></p>}
    {!loading && !error && !saved.length && <p>No saved courses or awards. Save one in Explore to use its sourced requirements.</p>}
    {saved.map(item => <label key={item.opportunity_id}>
      <input type={single ? 'radio' : 'checkbox'} name={single ? 'writing-target' : undefined}
        checked={value.includes(item.opportunity_id)} disabled={!value.includes(item.opportunity_id) && !single && value.length >= 4}
        onChange={event => onChange(event.target.checked ? single ? [item.opportunity_id] : [...value, item.opportunity_id] : value.filter(id => id !== item.opportunity_id))}/>
      {(item.current ?? item.snapshot).name}{item.stale ? ' · saved source changed' : ''}
    </label>)}
    {single && <button type="button" onClick={() => onChange([])}>Use a custom target</button>}
  </fieldset>
}
