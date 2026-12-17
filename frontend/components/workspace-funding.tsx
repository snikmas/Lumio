'use client'

import {useState} from 'react'
import {saveComparison, workspaceSnapshot, type FundingChecks, type SavedComparison} from '@/lib/funding-comparisons'
import type {Lead} from '@/lib/funding-routes'
import {degreeLabels} from '@/lib/catalogue'
import {ApiError} from '@/lib/workspace-api'
import {useFundingDraft} from './funding-draft'
import {SourceLink} from './funding-editor'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

export function SaveComparison({lead, checks, invalid}: {lead: Lead; checks: FundingChecks; invalid: boolean}) {
  const [expanded, setExpanded] = useState<Lead | null>(null)
  const [includeCosts, setCosts] = useState(false)
  const [includeNote, setNote] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<Lead | null>(null)
  const [error, setError] = useState('')
  function close() {
    setCosts(false)
    setNote(false)
    setError('')
    setExpanded(null)
  }
  async function save() {
    const payload = workspaceSnapshot(lead, checks, includeNote && Boolean(lead.note), includeCosts)
    if (!payload.success || (includeCosts && invalid)) {
      setError(copy('Check the dates, amounts and currency before saving.', '保存前请核实日期、金额和币种。'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await saveComparison(payload.data)
      setSaved(lead)
      close()
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError(err.code === 'outcome_unknown'
        ? copy('Save unconfirmed. Check Saved before trying again.', '保存结果未确认，请先查看收藏再重试。')
        : copy('Could not save this comparison. Check the sources and retry.', '无法保存此比较，请核实来源后重试。'))
    } finally {
      setBusy(false)
    }
  }
  return <div>
    {expanded !== lead ? <button type="button" disabled={busy} onClick={() => {
      close()
      setSaved(null)
      setExpanded(lead)
    }}>
      {copy('Save to workspace', '保存到工作区')}
    </button> : <div className={styles.coverage}>
      <p>{copy('Keep this programme, award, sources, open questions and next check in Saved. Wren can read these details. Your budget stays here.', '将此项目、奖项、来源、待核实问题和下一步保存到收藏。小渡可读取这些信息。预算不会保存。')}</p>
      <ul>{checks.openQuestions.map(question => <li key={question}>{question}</li>)}</ul>
      <p>{copy('Optional details stay in the local workspace and its backups. Wren cannot read them.', '以下可选信息仅保存在本地工作区及备份中，小渡无法读取。')}</p>
      <label className={styles.check}><input type="checkbox" disabled={busy || !lead.note} checked={includeNote && Boolean(lead.note)}
        onChange={event => setNote(event.target.checked)}/>{copy('Include my note', '包含我的备注')}</label>
      <label className={styles.check}><input type="checkbox" disabled={busy} checked={includeCosts}
        onChange={event => setCosts(event.target.checked)}/>{copy('Include costs, coverage and timing', '包含费用、资助范围和时间')}</label>
      <p>{copy('Edits save a separate copy. Earlier saves stay unchanged.', '编辑后另存一份，保留原有记录。')}</p>
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <button type="button" disabled={busy} className={styles.primary} onClick={() => void save()}>{copy('Save comparison', '保存比较')}</button>
        <button type="button" disabled={busy} onClick={close}>{copy('Cancel', '取消')}</button>
      </div>
    </div>}
    {saved === lead && <p role="status">{copy('Comparison saved. Find it in Saved.', '比较已保存，可在收藏中查看。')}</p>}
  </div>
}

export function WorkspaceComparisons({items, onCompare}: {items: SavedComparison[]; onCompare: () => void}) {
  const {draft, setTarget} = useFundingDraft()
  const full = draft?.leads.length === 3
  if (!items.length) return null
  return <section className={styles.comparisons}>
    <h2>{copy('Workspace funding comparisons', '工作区资助比较')} · {items.length}</h2>
    <p>{copy('Recheck dates and eligibility before applying.', '申请前请再次核实日期和申请资格。')}</p>
    {full && <p>{copy('Three options are open. Remove one in Explore to reopen another.', '已有三个选项，请先在探索中移除一个。')}</p>}
    {items.map(item => {
      const {route, award, intake, note, estimate, openQuestions, nextCheck} = item.snapshot
      return <article key={item.comparison_id} className={styles.device}>
        <div>
          <h3>{route.university} · {route.title}</h3>
          <p>{[degreeLabels[route.level] || route.level, route.campus, intake].filter(Boolean).join(' · ')}</p>
          <p><strong>{award?.title || copy('No award selected', '未选择奖项')}</strong></p>
          <p>{copy('Saved', '已保存')} · {new Date(item.saved_at).toLocaleString()} · {estimate ? copy('Costs included', '已含费用') : copy('Costs excluded', '未含费用')}</p>
          {note && <p>{copy('Note', '备注')} · {note}</p>}
          <div className={styles.sources}>
            <SourceLink name={copy('Programme source', '项目来源')} {...route}/>
            {award && <SourceLink name={copy('Award source', '奖项来源')} {...award}/>}
          </div>
          <p><strong>{copy('Next', '下一步')}</strong> · {nextCheck}</p>
          <details><summary>{copy('Open questions', '待核实问题')}</summary>
            <ul>{openQuestions.map(question => <li key={question}>{question}</li>)}</ul>
          </details>
        </div>
        <button type="button" className="outline-button" disabled={full} onClick={() => {
          setTarget({comparison: item})
          onCompare()
        }}>{copy('Reopen comparison', '重新打开比较')}</button>
      </article>
    })}
  </section>
}
