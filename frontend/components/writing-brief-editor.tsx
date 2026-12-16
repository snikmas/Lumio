'use client'

import {useState} from 'react'
import type * as responses from '@/lib/response-schemas'
import {currentLanguage} from '../lib/language'
import {AssessmentOpportunities, type WritingTarget} from './assessment-opportunities'
import styles from './writing-workspace.module.css'

export type WritingBrief = responses.ResponseOf<typeof responses.WritingBriefSchema>
export type BriefEdit = {
  baseVersion: number
  target: string
  selected: WritingTarget | null
  prompt: string
  limit: string
  unit: 'words' | 'characters' | 'unknown'
  source: string
}

function validSource(url: string) {
  if (!url) return true
  return /^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url)
    && !/[\s\\\x00-\x1f]/.test(url) && URL.canParse(url)
}

function initialEdit(brief: WritingBrief | null, version: number): BriefEdit {
  return {
    baseVersion: version,
    target: brief?.target_label ?? '',
    selected: brief?.opportunity_id && brief.kind !== 'custom'
      ? {opportunity_id: brief.opportunity_id, name: brief.target_label, kind: brief.kind} : null,
    prompt: brief?.prompt ?? '',
    limit: brief?.word_limit?.toString() ?? '',
    unit: brief?.limit_unit ?? 'unknown',
    source: brief?.source_url ?? '',
  }
}

type BriefProps = {
  disabled: boolean
  onSave: (brief: WritingBrief) => Promise<boolean>
} & ({
  newDraft: {title: string; setTitle: (value: string) => void}
} | {
  newDraft?: undefined
  brief: WritingBrief | null
  version: number
  edit: BriefEdit | null
  onEdit: (edit: BriefEdit | null) => void
})

export function WritingBriefEditor(props: BriefProps) {
  const {newDraft, disabled, onSave} = props
  const [newEdit, setNewEdit] = useState(() => initialEdit(null, 0))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const original = props.newDraft ? newEdit : initialEdit(props.brief, props.version)
  const current = props.newDraft ? newEdit : props.edit ?? original
  const {target, selected, prompt, limit, unit, source} = current
  const stale = !props.newDraft && current.baseVersion !== props.version
  const validLimit = !limit || (/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 20000)
  const validUrl = validSource(source.trim())
  const ready = (!newDraft || newDraft.title.trim() !== '') && prompt.trim() !== ''
    && (selected !== null || target.trim() !== '') && validLimit && validUrl && !stale
  const en = currentLanguage() === 'en'

  const update = (patch: Partial<BriefEdit>) => {
    const next = {...current, ...patch}
    setError('')
    if (props.newDraft) setNewEdit(next)
    else {
      const changed = next.baseVersion !== original.baseVersion
        || next.selected?.opportunity_id !== original.selected?.opportunity_id
        || (!next.selected && next.target !== original.target)
        || next.prompt !== original.prompt || next.limit !== original.limit || next.unit !== original.unit || next.source !== original.source
      props.onEdit(changed ? next : null)
    }
  }

  async function save() {
    if (disabled || saving || !ready) return
    setSaving(true)
    setError('')
    try {
      const ok = await onSave({
        opportunity_id: selected?.opportunity_id ?? null,
        target_label: selected ? Array.from(selected.name).slice(0, 200).join('') : target.trim(),
        kind: selected?.kind ?? 'custom',
        prompt, word_limit: limit ? Number(limit) : null, limit_unit: unit === 'unknown' ? null : unit, source_url: source.trim(),
      })
      if (!ok && !newDraft) setError(en ? 'Check the workspace error before retrying. Your brief is still here.' : '保存失败，请查看工作区提示后重试。已保留你的修改。')
    } finally {setSaving(false)}
  }

  return <div className={styles.toolBody} aria-label={en ? 'Writing brief' : '写作要求'}>
    {props.newDraft ? <p>{en ? 'Save the question now. You can write your response later.' : '先保存题目，稍后再撰写文稿。'}</p>
      : <h3>{en ? 'Official prompt · brief' : '官方题目 · 写作要求'} v{props.version}</h3>}
    {stale && <p role="alert">{en
      ? 'A newer brief was saved. Copy any edits you need, then discard these changes to view the newer brief.'
      : '写作要求已有新版本。请先复制你需要的修改，然后放弃当前修改以查看新版本。'}</p>}
    <fieldset disabled={disabled || saving}>
      {newDraft && <label className={styles.field}>{en ? 'Draft title' : '文稿标题'}
        <input maxLength={120} required value={newDraft.title} onChange={event => newDraft.setTitle(event.target.value)}/>
      </label>}
      <AssessmentOpportunities value={selected} onChange={value => update({selected: value})} single disabled={disabled || saving}/>
      {!selected && <label className={styles.field}>{en ? 'Target label (required)' : '申请目标（必填）'}
        <input required maxLength={200} value={target} onChange={event => update({target: event.target.value})}/></label>}
      <label className={styles.field}>{en ? 'Exact official prompt' : '官方题目原文'}
        <textarea required rows={6} maxLength={8000} value={prompt} onChange={event => update({prompt: event.target.value})}/></label>
      <label className={styles.field}>{en ? 'Length limit (optional)' : '字数上限（选填）'}
        <input type="number" min={1} max={20000} step={1} value={limit} onChange={event => update({limit: event.target.value})}/></label>
      <label className={styles.field}>{en ? 'Institution counting unit' : '院校字数计量单位'}
        <select value={unit} onChange={event => {
          const value = event.target.value
          if (value === 'words' || value === 'characters' || value === 'unknown') update({unit: value})
        }}><option value="unknown">{en ? 'Not specified / verify' : '未明确 / 待核实'}</option>
          <option value="words">{en ? 'Words (estimate)' : '词（估算）'}</option>
          <option value="characters">{en ? 'Characters including spaces' : '字符（含空格）'}</option></select></label>
      <label className={styles.field}>{en ? 'Official source URL (optional)' : '官方来源链接（选填）'}
        <input type="url" aria-invalid={!validUrl} maxLength={2000} value={source} onChange={event => update({source: event.target.value})}/></label>
      {!validUrl && <p role="alert">{en ? 'Use an HTTP or HTTPS link without sign-in details.' : '请输入不含登录信息的 HTTP 或 HTTPS 链接。'}</p>}
      {!validLimit && <p role="alert">{en ? 'Enter a whole-number length limit from 1 to 20000.' : '字数上限须为 1 至 20000 之间的整数。'}</p>}
      <button type="button" className={newDraft ? 'primary-button' : 'outline-button'} disabled={!ready} onClick={() => void save()}>
        {newDraft ? (en ? 'Save prompt and create draft' : '保存题目并创建文稿') : (en ? 'Save writing brief' : '保存写作要求')}
      </button>
      {!props.newDraft && props.edit && <button type="button" className="outline-button" onClick={() => {
        if (window.confirm(en ? 'Discard your changes to the writing brief?' : '放弃对写作要求的修改？')) {
          props.onEdit(null)
          setError('')
        }
      }}>{en ? 'Discard brief edits' : '放弃写作要求的修改'}</button>}
    </fieldset>
    {!newDraft && disabled && <p>{en ? 'Save the current text and resolve any conflict before changing the brief.' : '请先保存正文并解决版本冲突，再编辑写作要求。'}</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}
