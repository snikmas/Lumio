'use client'

import {useEffect, useState} from 'react'
import {api} from '@/lib/workspace-api'
import type {Catalogue, Opportunity, SavedItem} from '@/lib/catalogue'
import type {BriefForm} from '@/lib/writing-brief'
import styles from './writing-workspace.module.css'

export function WritingBriefEditor({value, onChange, disabled}: {
  value: BriefForm; onChange: (value: BriefForm) => void; disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'catalogue' | 'saved'>('catalogue')
  const [items, setItems] = useState<Opportunity[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    const timer = setTimeout(() => {
      const request = scope === 'saved'
        ? api<SavedItem[]>('/saved').then(rows => rows.flatMap(row => row.current ? [row.current] : []).filter(item => `${item.name} ${item.target.institution}`.toLowerCase().includes(query.toLowerCase())))
        : api<Catalogue>(`/catalogue?limit=25&q=${encodeURIComponent(query)}`).then(result => result.entries)
      void request.then(rows => {if (active) setItems(rows)})
        .catch(() => {if (active) {setItems([]); setError('Could not load targets. Retry the search, or enter a custom target.')}})
        .finally(() => {if (active) setLoading(false)})
    }, 250)
    return () => {active = false; clearTimeout(timer)}
  }, [query, scope])
  function choose(id: string) {
    const item = items.find(entry => entry.opportunity_id === id)
    onChange(item ? {...value, opportunity_id: item.opportunity_id, kind: item.kind, target_label: item.name.slice(0, 200)}
      : {...value, opportunity_id: null, kind: 'custom', target_label: ''})
  }
  return <fieldset className={styles.briefEditor} disabled={disabled}>
    <legend>Writing brief</legend>
    <label className={styles.field}>Find a course or award<select value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="catalogue">Current catalogue</option><option value="saved">Saved courses and awards</option></select></label>
    <label className={styles.field}>Search targets<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} placeholder="Course, award or institution"/></label>
    {loading && <p role="status">Loading targets…</p>}
    {error && <p role="alert">{error}</p>}
    <label className={styles.field}>Course or award<select value={value.opportunity_id ?? ''} onChange={event => choose(event.target.value)}>
      <option value="">Custom target (enter manually)</option>
      {value.opportunity_id && !items.some(item => item.opportunity_id === value.opportunity_id) && <option value={value.opportunity_id}>{value.target_label}</option>}
      {items.map(item => <option key={item.opportunity_id} value={item.opportunity_id}>{item.name} · {item.kind === 'scholarship' ? 'Award' : 'Course'} · {item.target.institution}</option>)}
    </select></label>
    <p>{scope === 'catalogue' ? 'Up to 25 matches. Refine your search to find another target.' : 'Only saved opportunities still in the current catalogue are selectable.'}</p>
    {!value.opportunity_id && <label className={styles.field}>Custom target<input value={value.target_label} maxLength={200} onChange={event => onChange({...value, target_label: event.target.value})} placeholder="Programme or award name"/></label>}
    <label className={styles.field}>Official prompt<textarea rows={5} maxLength={8000} value={value.prompt} onChange={event => onChange({...value, prompt: event.target.value})} placeholder="Paste the exact application question"/></label>
    <label className={styles.field}>Word limit (optional)<input inputMode="numeric" value={value.word_limit} onChange={event => onChange({...value, word_limit: event.target.value})} placeholder="Leave blank if not specified"/></label>
    <label className={styles.field}>Prompt source (optional)<input type="url" maxLength={2000} value={value.source_url} onChange={event => onChange({...value, source_url: event.target.value})} placeholder="https://…"/></label>
  </fieldset>
}
