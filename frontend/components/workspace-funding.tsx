'use client'

import {useState, type ReactNode} from 'react'
import {costResult, moneyText, type Estimate} from '@/lib/funding-costs'
import {useCatalogueDay} from '@/lib/use-catalogue-day'
import {ComparisonCheck} from './comparison-check'
import {ComparisonReminder} from './comparison-reminder'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {comparisonDetails, readComparisons, saveComparison, workspaceSnapshot, type FundingChecks, type SavedComparison} from '@/lib/funding-comparisons'
import {linkedOpportunities, type Lead} from '@/lib/funding-routes'
import type {DiscoveryModel} from './use-discovery'
import {degreeLabels} from '@/lib/catalogue'
import {ApiError} from '@/lib/workspace-api'
import {useFundingDraft} from './funding-draft'
import {SourceLink} from './funding-editor'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'
import savedStyles from './workspace-funding.module.css'

function SavedCosts({estimate, hasAward}: {estimate: Estimate; hasAward:boolean}) {
  const {currency} = estimate
  const result = costResult(estimate, {amount: '', minimum: '', currency, period: 'year'}, hasAward)
  if (!result.knownBefore || result.invalid.length) return null
  const label = result.complete ? copy('First year without funding', '无资助首年费用')
    : copy('First year without funding, at least', '无资助首年费用至少')
  return <>
    <p>{label} · {moneyText(result.before, currency)}</p>
    {hasAward && <p>{copy('First year if awarded', '获奖后首年费用')} · {result.funded
      ? moneyText(result.after, currency) : copy('Coverage incomplete', '资助范围待核实')}</p>}
  </>
}

export function SaveComparison({lead, checks, invalid, hasExample}: {
  lead: Lead; checks: FundingChecks; invalid: boolean; hasExample: boolean
}) {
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
      {hasExample && <p>{copy('Fee examples come from current listings. Only amounts in the cost editor can be saved as your estimate.',
        '费用示例来自当前目录。个人估算只保存费用编辑区中的金额。')}</p>}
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

export type RenderPreparation = (item: SavedComparison) => ReactNode

export function MatchComparisons({onCompare, renderPreparation}: {
  onCompare: () => void; renderPreparation: RenderPreparation
}) {
  const comparisons = useCatalogueRead(readComparisons)
  if (comparisons.loading) return <p role="status">{copy('Reading funding comparisons…', '正在读取资助比较…')}</p>
  if (comparisons.error) return <p role="alert">{copy('Could not read workspace comparisons.', '无法读取工作区比较。')}{' '}
    <button type="button" className="outline-button" onClick={() => void comparisons.load()}>{copy('Retry', '重试')}</button></p>
  if (!comparisons.data?.length) return null
  return <WorkspaceComparisons items={comparisons.data} onCompare={onCompare} placement="matches" renderPreparation={renderPreparation}/>
}

export type ComparisonBookmarks = Pick<DiscoveryModel, 'entries' | 'savedItem' | 'blocked' | 'saveBookmark' | 'context'>

function LinkedBookmarks({item, model}: {item: SavedComparison; model: ComparisonBookmarks}) {
  if (model.context.error) return null
  const links = linkedOpportunities(item.snapshot, model.entries)
  if (!links.length) return null
  return <div className={styles.actions}>
    {links.map(link => {
      const programme = link.kind === 'programme'
      const active = Boolean(model.savedItem(link.opportunity_id))
      return <button type="button" className="outline-button" key={link.opportunity_id}
        disabled={active || model.blocked} onClick={() => void model.saveBookmark(link)}>
        {active ? programme ? copy('Programme bookmarked', '已收藏项目') : copy('Award bookmarked', '已收藏奖学金')
          : programme ? copy('Bookmark programme', '收藏项目') : copy('Bookmark award', '收藏奖学金')}
      </button>
    })}
  </div>
}

export function WorkspaceComparisons({items, bookmarks, onCompare, renderPreparation, reminders, placement = 'saved'}: {
  bookmarks?: ComparisonBookmarks
  placement?: 'tracker' | 'matches' | 'saved'
  items: SavedComparison[]
  onCompare: () => void
  renderPreparation?: RenderPreparation
  reminders?: (item: SavedComparison) => ReactNode
}) {
  const today = useCatalogueDay()
  const {draft, setTarget} = useFundingDraft()
  const full = draft?.leads.length === 3
  if (!items.length) return null
  return <section className={savedStyles.comparisons}>
    <h2>{copy('Workspace funding comparisons', '工作区资助比较')} · {items.length}</h2>
    <p>{placement === 'matches'
      ? copy('Profile matching uses bookmarked courses or awards. A funding comparison alone cannot be assessed.',
        '项目匹配需要单独收藏的课程或奖学金。仅保存资助比较无法进行评估。')
      : copy('Recheck dates and eligibility before applying.', '申请前请再次核实日期和申请资格。')}</p>
    {full && <p>{copy('Three options are open. Remove one in Explore to reopen another.', '已有三个选项，请先在探索中移除一个。')}</p>}
    {items.map(item => {
      const {route, award, intake, note, openQuestions, nextCheck} = item.snapshot
      const {title, awardTitle, version, estimates} = comparisonDetails(item)
      return <article key={item.comparison_id} className={savedStyles.card}
        id={placement === 'saved' ? 'saved-comparison-' + item.comparison_id : undefined}
        tabIndex={placement === 'saved' ? -1 : undefined} style={{scrollMarginTop: '6rem'}}>
        <div>
          <h3>{route.university} · {title}</h3>
          <p>{[degreeLabels[route.level] || route.level, route.campus, intake].filter(Boolean).join(' · ')}</p>
          <p><strong>{awardTitle || copy('No award selected', '未选择奖项')}</strong></p>
          <p className={savedStyles.estimateStatus}>{estimates}</p>
          {placement === 'saved' && item.snapshot.estimate && !item.snapshot.estimateNeedsReview &&
            <SavedCosts estimate={item.snapshot.estimate} hasAward={Boolean(award)}/>}
          {placement === 'saved' && note && <p>{copy('Note', '备注')} · {note}</p>}
          <ComparisonCheck snapshot={item.snapshot} when={today} prominent/>
          <div className={savedStyles.sources}>
            <SourceLink className={savedStyles.source} name={copy('Programme source', '项目来源')} {...route}/>
            {award && <SourceLink className={savedStyles.source} name={copy('Award source', '奖项来源')} {...award}/>}
          </div>
          {bookmarks && <LinkedBookmarks item={item} model={bookmarks}/>}
          <ComparisonReminder id={item.comparison_id} when={today}/>
          {reminders?.(item)}
          <details><summary>{copy('Saved version details', '保存版本详情')}</summary>
            <p>{copy('Saved', '已保存')} · {version}</p>
          </details>
          <details><summary>{copy('Original check and open questions', '保存时的核实计划和待核实问题')}</summary>
            <p>{nextCheck}</p>
            <ul>{openQuestions.map(question => <li key={question}>{question}</li>)}</ul>
          </details>
        </div>
        <button type="button" className={`outline-button ${savedStyles.reopen}`} disabled={full} onClick={() => {
          setTarget({comparison: item})
          onCompare()
        }}>{copy('Reopen comparison', '重新打开比较')}</button>
        {renderPreparation?.(item)}
      </article>
    })}
  </section>
}
