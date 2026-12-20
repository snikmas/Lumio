'use client'

import {assessmentText} from '@/lib/sample-assessment'

import {type ReactNode, useEffect, useRef, useState} from 'react'
import {currentLanguage} from '@/lib/language'
import {useAssessments, type Assessment, type AssessmentKind} from '@/lib/use-assessments'
import {AssessmentOpportunities} from './assessment-opportunities'
import {AssessmentPreview} from './assessment-preview'
import {assessmentDate, assessmentStatus, assessmentTarget} from './assessment-identity'
import styles from './assessment-panel.module.css'

const titles = {
  writing_outline: ['AI outline', 'AI 写作提纲'],
  writing_review: ['AI writing feedback', 'AI 写作反馈'],
  matches: ['Compare saved options', '比较收藏的项目'],
  profile_review: ['Run a profile review', '审阅个人资料'],
}

function versionLabel(item: Assessment, history = false) {
  const en = currentLanguage() === 'en'
  const {profile, draft, brief} = item.source_versions
  const label = en ? history ? 'profile' : 'Profile' : '个人资料'
  const parts = [label + ' v' + profile]
  if (draft !== null) parts.push((en ? 'draft' : '文稿') + ' v' + draft, (en ? 'prompt' : '写作要求') + ' v' + brief)
  parts.push(assessmentStatus(item.status))
  if (history && item.stale) parts.push(en ? 'stale' : '已过期')
  return parts.join(' · ')
}

export function AssessmentResult({record}: {record: Assessment}) {
  const result = record.result
  if (!result) return null
  const en = currentLanguage() === 'en'
  const display = (value: string) => assessmentText(record.fixture, value)
  const states = {aligned: '符合', needs_review: '待核对', unknown: '未知', supported: '有证据支持', gap: '尚有差距'}
  return <article className={styles.result} aria-label={en ? 'Saved assessment result' : '已保存的评估结果'}>
    <h3>{en ? 'Saved assessment' : '已保存的评估'}</h3>
    <p>{display(result.summary)}</p>
    {result.actions.length > 0 && <>
      <h4>{en ? 'Next actions' : '下一步'}</h4>
      <ol>{result.actions.map((item, i) => <li key={i}>{display(item)}</li>)}</ol>
    </>}
    {result.concerns.length > 0 && <><h4>{en ? 'Concerns' : '疑问'}</h4>
      <ul>{result.concerns.map((item, i) => <li key={i}>{item.text}<small>{item.source_refs.join(' · ')}</small></li>)}</ul></>}
    {result.evidence.length > 0 && <><h4>{en ? 'Evidence' : '证据'}</h4>
      <ul>{result.evidence.map((item, i) => <li key={i}>{item.text}<small>{item.source_refs.join(' · ')}</small></li>)}</ul></>}
    {result.matches.map(item => <section key={item.opportunity_id}>
      <h4>{assessmentTarget(record, item.opportunity_id)} · {en ? item.status.replaceAll('_', ' ') : states[item.status]}</h4>
      <p>{display(item.rationale)}</p>
      <ul>{item.requirements.map((requirement, i) => <li key={i}>
        <b>{en ? requirement.status : states[requirement.status]}</b> · {display(requirement.text)}
        <small>{requirement.source_refs.join(' · ')}</small></li>)}</ul>
    </section>)}
    {result.outline.map((item, i) => <section key={i}><h4>{display(item.heading)}</h4>
      <ul>{item.points.map((point, j) => <li key={j}>{display(point)}</li>)}</ul></section>)}
    {result.rubric.map((item, i) => <section key={i}><h4>{display(item.criterion)}</h4><p>{display(item.assessment)}</p></section>)}
    {result.suggestions.map((item, i) => <section key={i}>
      <h4>{en ? 'Suggested revision' : '修改建议'}</h4>
      <p>{en ? 'Original' : '原文'} · {item.before}</p><p>{en ? 'Suggestion' : '建议'} · {item.after}</p><p>{item.reason}</p>
    </section>)}
    {record.kind.startsWith('writing_') && <p>{en
      ? 'Suggestions do not change your draft. Revise it yourself if you agree.' : '建议不会自动修改文稿。你可以自行决定是否采纳。'}</p>}
  </article>
}

export function AssessmentPanel({kind, draftId, profileVersion, draftVersion, briefVersion, disabled = false, showResult = true, historyFirst = false, onSelected, onReviewHistory, onShowReview, browse}: {
  browse?: ReactNode
  onReviewHistory?: (hasResults: boolean) => void
  kind: AssessmentKind; draftId?: string; profileVersion?: number; draftVersion?: number; briefVersion?: number;
  disabled?: boolean; showResult?: boolean; historyFirst?: boolean; onSelected?: (record: Assessment | null) => void; onShowReview?: () => void
}) {
  const en = currentLanguage() === 'en'
  const flow = useAssessments(kind, draftId)
  const [available, setAvailable] = useState<ReadonlySet<string> | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [consent, setConsent] = useState(false)
  const result = useRef<HTMLDivElement>(null)
  const focusRun = useRef(false)
  const record = flow.selected
  const opportunities = selectedIds.filter(id => available?.has(id))
  const canCompare = kind !== 'matches' || Boolean(available?.size)
  const removed = available ? selectedIds.length - opportunities.length : 0
  const selectionKey = [...opportunities].sort().join(',')
  const previewKey = record?.inputs.opportunities.map(item => item.id).sort().join(',') ?? ''
  const selectionChanged = !draftId && selectionKey !== previewKey
  const changed = Boolean(record && (
    (profileVersion !== undefined && record.source_versions.profile < profileVersion)
    || (draftVersion !== undefined && record.source_versions.draft !== draftVersion)
    || (briefVersion !== undefined && record.source_versions.brief !== briefVersion)))
  const stale = Boolean(record?.stale || changed)
  const pending = flow.uncertain || record?.status === 'running'
  const blocked = disabled || flow.busy || flow.loading || pending
  const canConsent = !blocked && !stale && !selectionChanged

  useEffect(() => {onSelected?.(record)}, [record, onSelected])
  useEffect(() => {
    onReviewHistory?.(flow.listing.entries.some(item => item.status === 'succeeded'))
  }, [flow.listing.entries, onReviewHistory])
  useEffect(() => {setSelectedIds(record?.inputs.opportunities.map(item => item.id) ?? [])}, [record?.assessment_id])
  useEffect(() => {setConsent(false)}, [record, selectionKey, profileVersion, draftVersion, briefVersion, disabled])
  useEffect(() => {
    if (!focusRun.current || flow.busy) return
    focusRun.current = false
    if (record?.status !== 'succeeded' || flow.error) return
    if (onShowReview) onShowReview()
    else {
      result.current?.focus({preventScroll: true})
      result.current?.scrollIntoView({block: 'start'})
    }
  }, [record, flow.busy, flow.error, onShowReview])

  const title = titles[kind][en ? 0 : 1]
  const reload = <button type="button" className="outline-button" disabled={flow.busy || flow.loading}
    onClick={() => void flow.history(0, !record)}>{en ? 'Reload history' : '重新读取历史'}</button>
  const history = <>
    {flow.historyError && <div role="alert">
      <p>{en ? 'Assessment history could not be read.' : '无法读取评估历史。'} {flow.historyError}</p>{reload}
    </div>}
    <details className={styles.history} open={historyFirst || undefined}>
      <summary>{en ? 'Assessment history' : '评估历史'}</summary>
      {flow.loading && <p role="status">{en ? 'Loading assessment history…' : '正在读取评估历史…'}</p>}
      {!flow.historyError && reload}
      {!flow.loading && !flow.historyError && !flow.listing.entries.length && <p>{en ? 'No assessments recorded.' : '暂无评估记录。'}</p>}
      <ul>{flow.listing.entries.map(item => <li key={item.assessment_id}>
        <button type="button" aria-current={record?.assessment_id === item.assessment_id ? 'true' : undefined}
          disabled={flow.busy || pending} onClick={() => {setConsent(false); void flow.refresh(item.assessment_id)}}>
          {assessmentDate(item.created_at)} · {versionLabel(item, true)}
        </button>
      </li>)}</ul>
      {flow.listing.next_offset !== null && <button type="button" className="outline-button" disabled={flow.loading || flow.busy}
        onClick={() => {if (flow.listing.next_offset !== null) void flow.history(flow.listing.next_offset)}}>
        {en ? 'Load older assessments' : '读取更早的评估'}
      </button>}
    </details>
  </>
  return <section className={styles.panel} aria-label={en ? `${kind.replaceAll('_', ' ')} assessment` : title} aria-busy={flow.busy}>
    {historyFirst && history}
    {kind !== 'matches' && <h2>{title}</h2>}
    {(canCompare || record) && <p>{en ? 'Assessments use confirmed saved facts and selected sources. They are opinions and do not predict admission.'
      : '评估基于已确认的资料和所选来源，仅供参考，无法预测录取结果。'}</p>}
    {!draftId && <AssessmentOpportunities matches={kind === 'matches'} value={opportunities} onChange={setSelectedIds} onAvailable={setAvailable} disabled={blocked}/>}
    {removed > 0 && <p role="status">{en
      ? `${removed} previous ${removed === 1 ? 'selection is' : 'selections are'} no longer saved and will be excluded from new previews. The original assessment is still in history.`
      : `之前选择的 ${removed} 个项目已不在收藏中，新预览会排除这些项目。原始评估仍保留在历史记录中。`}</p>}
    {disabled && <p role="status">{en ? 'Save the draft and prompt, then resolve any conflicts before previewing.'
      : '请先保存正文和写作要求，并解决保存冲突后再预览。'}</p>}
    <div className={styles.actions}>
      {canCompare && <button type="button" className="primary-button" disabled={blocked || (kind === 'matches' && !opportunities.length) || (!draftId && !available && Boolean(previewKey))}
        onClick={() => {setConsent(false); void flow.preview(opportunities)}}>
        {en ? (record ? 'Preview new assessment' : 'Preview assessment') : (record ? '预览新评估' : '预览评估')}
      </button>}
      {record && <button type="button" className="outline-button" disabled={flow.busy}
        onClick={() => {setConsent(false); focusRun.current = pending; void flow.refresh()}}>
        {en ? 'Check saved assessment' : '检查已保存的评估'}
      </button>}
      {browse}
    </div>
    {flow.error && <p role="alert">{flow.error}</p>}
    {flow.uncertain && <p role="alert">{en
      ? 'The run outcome is unknown. Check the saved assessment before starting another run. The request was not repeated.'
      : '暂时无法确认结果，请先检查已保存的评估。系统未重复发送请求。'}</p>}
    {record && <>
      <p className={styles.metadata} role="status">{versionLabel(record)} · {assessmentDate(record.created_at)}
        {record.fixture ? (en ? ' · sample' : ' · 演示') : ''}</p>
      {stale && <p role="alert">{en ? 'Saved inputs have changed. This assessment is stale. Inspect a new preview and consent again. Earlier results remain in history.'
        : '已保存的资料有更新。请重新预览并授权，旧结果保留在历史记录中。'}</p>}
      {record.error && <p role="alert">{record.error.message} ({record.error.code})</p>}
      {(flow.running || pending) && <button type="button" className="outline-button" disabled={flow.stopping}
        onClick={() => {focusRun.current = false; setConsent(false); void flow.stop()}}>
        {flow.stopping ? (en ? 'Stopping…' : '正在停止…') : (en ? 'Stop unsent requests' : '停止尚未发出的请求')}
      </button>}
      {record.status === 'cancelled' && <p role="status">{record.dispatch_count===0
        ? (en ? 'Stopped before any provider request was sent.' : '已在向服务商发送任何请求前停止。')
        : (en ? `Stopped unsent requests. ${record.dispatch_count ?? 'Some'} may already have reached the provider and cannot be recalled.`
          : `已停止尚未发出的请求。${record.dispatch_count ?? '部分'} 个请求可能已到达服务商，无法撤回。`)}</p>}
      {record.status === 'running' && <p role="status">{en ? 'The assessment is still running. Check its saved record for the outcome before starting another assessment.'
        : '正在评估，请查看已保存的评估以确认结果，完成前无法再次运行。'}</p>}
      <AssessmentPreview key={record.assessment_id} record={record}/>
      {record.status === 'preview' && !flow.running && <>
        {selectionChanged && <p role="status">{en
          ? 'Your selection has changed. Preview it again before giving consent.' : '所选项目有变动，请重新预览后再授权。'}</p>}
        <label className={styles.consent}>
          <input type="checkbox" checked={consent} disabled={!canConsent} onChange={event => setConsent(event.target.checked)}/>
          {record.review_mode === 'independent_v1' && !record.fixture
            ? en ? `I consent to four independent reviews of this exact preview using ${record.route}.`
              : `我同意使用 ${record.route} 对以上确切预览内容进行四次独立审阅。`
            : en ? `I consent to ${record.fixture ? 'using this exact synthetic preview' : 'sharing this exact preview with ' + record.route} for this assessment.`
            : record.fixture ? '我同意本次演示评估使用以上预览内容。' : `我同意仅为本次评估向 ${record.route} 分享以上预览的确切内容。`}
        </label>
        <button type="button" className="primary-button" disabled={!canConsent || !consent}
          onClick={() => {setConsent(false); focusRun.current = true; void flow.run()}}>{en ? 'Run assessment' : '开始评估'}</button>
      </>}
      {record.status === 'succeeded' && <>
        {showResult && <div tabIndex={-1} ref={result} className={styles.resultTarget}><AssessmentResult record={record}/></div>}
        {onShowReview && <button type="button" className="outline-button" onClick={onShowReview}>{en ? 'Read review results' : '查看审阅结果'}</button>}
      </>}
    </>}
    {!historyFirst && history}
  </section>
}
