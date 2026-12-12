'use client'

import {useState} from 'react'
import type * as responses from '@/lib/response-schemas'
import {currentLanguage} from '../lib/language'
import {AssessmentOpportunities, type WritingTarget} from './assessment-opportunities'
import styles from './writing-workspace.module.css'

export type WritingBrief = responses.ResponseOf<typeof responses.WritingBriefSchema>

function validSource(url: string) {
  if (!url) return true
  return /^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url)
    && !/[\s\\\x00-\x1f]/.test(url) && URL.canParse(url)
}

export function WritingBriefEditor({brief, version, disabled, onSave, newDraft}: {
  newDraft?: {title: string; setTitle: (value: string) => void}
  brief: WritingBrief | null; version: number; disabled: boolean; onSave: (brief: WritingBrief) => Promise<boolean>
}) {
  const [target, setTarget] = useState(brief?.target_label ?? '')
  const [prompt, setPrompt] = useState(brief?.prompt ?? '')
  const [limit, setLimit] = useState(brief?.word_limit?.toString() ?? '')
  const [source, setSource] = useState(brief?.source_url ?? '')
  const [selected, setSelected] = useState<WritingTarget | null>(
    brief?.opportunity_id && brief.kind !== 'custom'
      ? {opportunity_id: brief.opportunity_id, name: brief.target_label, kind: brief.kind} : null
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const validLimit = !limit || (/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 20000)

  const validUrl = validSource(source.trim())
  const ready = (!newDraft || newDraft.title.trim() !== '') && prompt.trim() !== ''
    && (selected !== null || target.trim() !== '') && validLimit && validUrl
  const en = currentLanguage() === 'en'

  async function save() {
    if (disabled || saving || !ready) return
    setSaving(true)
    setError('')
    try {
      const ok = await onSave({
        opportunity_id: selected?.opportunity_id ?? null,
        target_label: selected ? Array.from(selected.name).slice(0, 200).join('') : target.trim(),
        kind: selected?.kind ?? 'custom',
        prompt, word_limit: limit ? Number(limit) : null, source_url: source.trim(),
      })
      if (!ok && !newDraft) setError('Check the workspace error before retrying. Your brief is still here.')
    } finally {setSaving(false)}
  }

  return <div className={styles.toolBody} aria-label="Writing brief">
    {newDraft ? <p>{en ? 'Save the question now. You can write your response later.' : '先保存题目，稍后再撰写文稿。'}</p>
      : <h3>Official prompt · brief v{version}</h3>}
    <fieldset disabled={disabled || saving}>
      {newDraft && <label className={styles.field}>{en ? 'Draft title' : '文稿标题'}
        <input maxLength={120} required value={newDraft.title} onChange={event => newDraft.setTitle(event.target.value)}/>
      </label>}
      <AssessmentOpportunities value={selected} onChange={setSelected} single disabled={disabled || saving}/>
      {!selected && <label className={styles.field}>Target label (required)<input required maxLength={200} value={target} onChange={event => setTarget(event.target.value)}/></label>}
      <label className={styles.field}>Exact official prompt<textarea rows={6} maxLength={8000} value={prompt} onChange={event => setPrompt(event.target.value)}/></label>
      <label className={styles.field}>Word limit (optional)<input type="number" min={1} max={20000} step={1} value={limit} onChange={event => setLimit(event.target.value)}/></label>
      <label className={styles.field}>Official source URL (optional)<input type="url" aria-invalid={!validUrl} maxLength={2000} value={source} onChange={event => setSource(event.target.value)}/></label>
      {!validUrl && <p role="alert">{en ? 'Use an HTTP or HTTPS link without sign-in details.' : '请输入不含登录信息的 HTTP 或 HTTPS 链接。'}</p>}
      {!validLimit && <p role="alert">Enter a whole-number word limit from 1 to 20000.</p>}
      <button type="button" className={newDraft ? 'primary-button' : 'outline-button'} disabled={!ready} onClick={() => void save()}>
        {newDraft ? (en ? 'Save prompt and create draft' : '保存题目并创建文稿') : 'Save writing brief'}
      </button>
    </fieldset>
    {!newDraft && disabled && <p>Save the current text and resolve any conflict before changing the brief.</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}
