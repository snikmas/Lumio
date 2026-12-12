'use client'

import {useState} from 'react'
import type * as responses from '@/lib/response-schemas'
import {AssessmentOpportunities} from './assessment-opportunities'
import styles from './writing-workspace.module.css'

export type WritingBrief = responses.ResponseOf<typeof responses.WritingBriefSchema>
export function WritingBriefEditor({brief, version, disabled, onSave}: {
  brief: WritingBrief | null; version: number; disabled: boolean; onSave: (brief: WritingBrief) => Promise<boolean>
}) {
  const [target, setTarget] = useState(brief?.target_label ?? '')
  const [prompt, setPrompt] = useState(brief?.prompt ?? '')
  const [limit, setLimit] = useState(brief?.word_limit?.toString() ?? '')
  const [source, setSource] = useState(brief?.source_url ?? '')
  const [ids, setIds] = useState<string[]>(brief?.opportunity_id ? [brief.opportunity_id] : [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const validLimit = !limit || (/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 20000)

  async function save() {
    if (disabled || saving || !prompt.trim() || (!ids.length && !target.trim()) || !validLimit) return
    setSaving(true)
    setError('')
    try {
      const ok = await onSave({opportunity_id: ids[0] ?? null, target_label: target.trim() || 'Selected catalogue target',
        kind: ids.length ? brief?.kind === 'scholarship' ? 'scholarship' : 'programme' : 'custom',
        prompt, word_limit: limit ? Number(limit) : null, source_url: source.trim()})
      if (!ok) setError('The writing brief was not confirmed saved. Check the workspace error and reload the draft before retrying if the outcome is unknown.')
    } finally {setSaving(false)}
  }

  return <div className={styles.toolBody} aria-label="Writing brief">
    <h3>Official prompt · brief v{version}</h3>
    <p>Save the actual question, target and word limit. AI feedback and outlines use this saved brief and the saved draft version.</p>
    <fieldset disabled={disabled || saving}>
      <AssessmentOpportunities value={ids} onChange={setIds} single disabled={disabled || saving}/>
      <label className={styles.field}>Target label {ids.length ? '(resolved from the catalogue when saved)' : '(required)'}<input maxLength={200} value={target} onChange={event => setTarget(event.target.value)}/></label>
      <label className={styles.field}>Exact official prompt<textarea rows={6} maxLength={8000} value={prompt} onChange={event => setPrompt(event.target.value)}/></label>
      <label className={styles.field}>Word limit (optional)<input type="number" min={1} max={20000} step={1} value={limit} onChange={event => setLimit(event.target.value)}/></label>
      <label className={styles.field}>Official source URL (optional)<input type="url" maxLength={2000} value={source} onChange={event => setSource(event.target.value)}/></label>
      {!validLimit && <p role="alert">Enter a whole-number word limit from 1 to 20000.</p>}
      <button type="button" className="outline-button" disabled={!prompt.trim() || (!ids.length && !target.trim()) || !validLimit} onClick={() => void save()}>Save writing brief</button>
    </fieldset>
    {disabled && <p>Save the current text and resolve any conflict before changing the brief.</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}
