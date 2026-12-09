'use client'

import {useNotice} from "../lib/use-notice"
import {t, localizedLabels} from '../lib/language'
import {intakeLabel} from '../lib/catalogue-display'
import {ChineseText} from '@/lib/chinese-display'
import {AcademicName} from '@/lib/academic-names'
import {useEffect, useRef, useState} from 'react'
import {api, ApiError, json, type Draft, type ResearchJob, type Target} from '@/lib/workspace-api'
import type {Workspace} from '@/lib/use-workspace'
import styles from './manual-source-review.module.css'

export type ManualFinding = {
  kind: 'requirement' | 'information' | 'intake'; text: string; url: string; excerpt: string
  applicability: 'exact_programme_intake' | 'general_background' | 'uncertain' | 'conflicting'
  applicable_scope: string; observed_intake?: string
}
type ReviewedIntake = {intake: string; applicability: string; applicable_scope: string; evidence_id: string; applicant_intended_intake: string | null; matches_applicant_intention: boolean}
export type ManualReviewReceipt = {
  review_id: string; job_id: string; application_id: string; application_version: number
  operator_kind: 'human' | 'ai_assisted_operator'; checked_on: string; saved_at: string
  findings: ManualFinding[]; unknowns: string[]; reviewed_intakes?: ReviewedIntake[]
  operator_target?: ReviewTarget; filled_identity_fields?: string[]
}
type ReviewTarget = {institution: string; programme: string; qualification: 'bachelor' | 'master' | 'phd'; intake: string | null}
type ReviewContext = {
  job_id: string; expected_attempt: number; job_state: string; error_code: string | null
  target_application_id: string | null; target_application_version: number | null
  target_identity_source?: 'saved_application' | 'catalogue_selection' | 'retained_research_preview' | 'operator_entered_unverified'
  target?: (Partial<ReviewTarget> & Partial<Target>) | null; allowed_source_hosts: string[]
  manual_reviews: ManualReviewReceipt[]; warnings: string[]
}
type TargetFields = Omit<ReviewTarget, 'qualification'> & {qualification: ReviewTarget['qualification'] | ''}
type ReviewInput = {
  expected_attempt: number; target_application_id: string | null; expected_application_version: number | null
  target: ReviewTarget; operator_kind: ManualReviewReceipt['operator_kind']; checked_on: string
  findings: ManualFinding[]; unknowns: string[]
}
type Preview = ReviewContext & {preview_token: string; draft: Draft; findings: ManualFinding[]; unknowns: string[]; reviewed_intakes?: ReviewedIntake[]}
const methodLabels = localizedLabels({human: '本人已查阅官方原文', ai_assisted_operator: 'AI 辅助录入，未作人工核验声明'})
const scopeLabels = localizedLabels({exact_programme_intake: '仅适用明确的项目与入学批次', general_background: '一般背景信息', uncertain: '适用范围未确认', conflicting: '来源有冲突'})
const manualErrors: Record<string, string> = {
  manual_review_unavailable: '这项研究目前不能使用补充来源核对。原研究结果仍保留。',
  scope_conflict: '这项研究与保存目标的范围不一致。请重新读取目标，保留原项目和意向批次。',
  job_conflict: '研究尝试已更新或仍在进行。请稍后重新读取目标。',
  application_conflict: '原申请已更新或有待处理操作。请重新读取目标并预览。',
  source_url_blocked: '请使用本次研究允许的大学官方 HTTPS 来源。',
  source_intake_mismatch: '批次记录与声明的适用范围不一致，请核对官方原文。',
  duplicate_application: '已有同项目的申请；这次研究未关联它，不能自动覆盖或重复创建。',
  preview_conflict: '来源核对预览已变化，请重新读取目标并预览。',
  action_conflict: '此回执已用于另一项操作。请重新预览。',
}
function manualError(failure: unknown) {
  return failure instanceof ApiError ? manualErrors[failure.code] || failure.message : "暂时无法读取或保存，请重新读取目标。"
}
const blankFinding = (): ManualFinding => ({kind: 'information', text: '', url: '', excerpt: '', applicability: 'uncertain', applicable_scope: ''})
function IntakeRelations({items}: {items?: ReviewedIntake[]}) {
  if (!items?.length) return null
  return <div aria-label={t("官方批次与原意向的关系")}>{items.map((item, i) => <p key={i}>{t("官方记录批次：")}{item.intake} {t("· 原意向：")}{item.applicant_intended_intake || t("未定")} · {item.matches_applicant_intention ? t("与原意向一致；适用范围仍以上述证据为限") : t("未确认与原意向匹配；保留原意向不变")}</p>)}</div>
}
function sourceHref(url: string) {
  try {return ['https:', 'http:'].includes(new URL(url).protocol) ? url : undefined} catch {return undefined}
}

export function ManualReviewHistory({reviews, openApplication}: {reviews: ManualReviewReceipt[]; openApplication?: (id?: string) => void}) {
  if (!reviews.length) return null
  return <section className={styles.history} aria-label={t("手动补充的来源记录")}><h3 className="section-title">{t("手动补充的来源记录")}</h3>
    <p className="section-description">{t("以下为操作人录入的有限核对记录，与自动抓取候选资料分别保留。保存不代表资格、完整性或提交审核已通过。")}</p>
    {reviews.map(review => <article key={review.review_id} className={styles.entry}>
      <strong>{methodLabels[review.operator_kind]}</strong>
      {openApplication && <button type="button" className="outline-button" onClick={() => openApplication(review.application_id)}>{t("打开这份已保存申请")}</button>}
      <p>{t("核对日期")} {review.checked_on} {t("· 保存版本")} {review.application_version} {t("· 原研究")} {review.job_id}</p>
      {review.findings.map((finding, i) => <div key={i} className={styles.finding}>
        <p><strong><ChineseText value={finding.text}/></strong></p><p>{scopeLabels[finding.applicability]} · <ChineseText value={finding.applicable_scope}/></p>
        {finding.observed_intake && <p>{t("来源明确记载的批次：")}{intakeLabel(finding.observed_intake)}</p>}
        <blockquote>{finding.excerpt}</blockquote>
        {sourceHref(finding.url) && <a href={sourceHref(finding.url)} target="_blank" rel="noreferrer">{t("查看该条官方来源")}</a>}
      </div>)}
      {!!review.filled_identity_fields?.length && <p>{t("操作人补充的项目身份（未独立核验）：")}{review.filled_identity_fields.map(field => ({institution: t("大学名称"), programme: t("项目名称"), qualification: t("学位层次")}[field] || field)).join('、')}</p>}
      <IntakeRelations items={review.reviewed_intakes}/>
      {!!review.unknowns.length && <><h4>{t("仍未确认")}</h4><ul>{review.unknowns.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
    </article>)}
  </section>
}

export function ManualSourceReview({job, workspace: w, openApplication}: {job: ResearchJob; workspace: Workspace; openApplication: (id?: string) => void}) {
  const path = `/chats/${job.chat_id}/research-jobs/${job.job_id}/manual-review`
  const [opened, setOpened] = useState(false)
  const [context, setContext] = useState<ReviewContext | null>(null)
  const [reload, setReload] = useState(0)
  const [error, setError] = useNotice()
  const [busy, setBusy] = useState(false)
  const [method, setMethod] = useState<'' | ReviewInput['operator_kind']>('')
  const [checkedOn, setCheckedOn] = useState('')
  const [target, setTarget] = useState<TargetFields>({institution: '', programme: '', qualification: '', intake: job.request.intake || null})
  const [findings, setFindings] = useState<ManualFinding[]>([blankFinding()])
  const [unknowns, setUnknowns] = useState('')
  const [preview, setPreview] = useState<{view: Preview; input: ReviewInput; actionId: string} | null>(null)
  const [receipt, setReceipt] = useState<ManualReviewReceipt | null>(null)
  const savePending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {mounted.current = true; return () => {mounted.current = false}}, [])
  useEffect(() => {
    if (!opened) return
    let disposed = false
    setError('')
    void api<ReviewContext>(path).then(result => {
      if (disposed) return
      setContext(result)
      if (result.target) {
        const selected = result.target
        setTarget(value => ({institution: selected.institution || value.institution, programme: selected.programme || value.programme, qualification: selected.qualification || value.qualification, intake: selected.intake === undefined ? value.intake : selected.intake}))
      }
    }).catch(failure => {if (!disposed) setError(manualError(failure))})
    return () => {disposed = true}
  }, [opened, path, reload])
  function updateFinding(index: number, patch: Partial<ManualFinding>) {
    setFindings(rows => rows.map((row, i) => i === index ? {...row, ...patch} : row))
  }
  async function makePreview() {
    if (!context || !method || !target.qualification || busy) return
    const remaining = unknowns.split('\n').map(line => line.trim()).filter(Boolean)
    if (remaining.length > 30 || remaining.some(line => line.length > 1000)) {
      setError("待确认内容最多 30 项，每项最多 1000 字。请缩短后再预览。"); return
    }
    const input: ReviewInput = {expected_attempt: context.expected_attempt, target_application_id: context.target_application_id,
      expected_application_version: context.target_application_version, target: {...target, qualification: target.qualification}, operator_kind: method, checked_on: checkedOn,
      findings: findings.map(finding => ({...finding, ...(finding.kind === 'intake' ? {} : {observed_intake: undefined})})),
      unknowns: remaining}
    setBusy(true); setError('')
    try {
      const view = await api<Preview>(`${path}/preview`, json(input))
      if (mounted.current) setPreview({view, input, actionId: crypto.randomUUID()})
    } catch (failure) {if (mounted.current) setError(manualError(failure))}
    finally {if (mounted.current) setBusy(false)}
  }
  async function save() {
    if (!preview || savePending.current) return
    savePending.current = true; setBusy(true); setError('')
    try {
      const result = await api<ManualReviewReceipt>(`${path}/save`, json({...preview.input, preview_token: preview.view.preview_token, action_id: preview.actionId}))
      if (mounted.current) {setReceipt(result); setPreview(null); setReload(value => value + 1)}
      // The receipt remains usable even when the optional workspace refresh fails.
      await w.refresh()
    } catch (failure) {if (mounted.current) setError(manualError(failure))}
    finally {savePending.current = false; if (mounted.current) setBusy(false)}
  }
  const lockedTarget = Boolean(context?.target_application_id || context?.target_identity_source === 'catalogue_selection')
  return <details className={styles.review} onToggle={event => setOpened(event.currentTarget.open)}>
    <summary>{t("自动研究受阻或范围不全？补充官方来源核对")}</summary>
    <p>{t("此表单在本地保存，无需调用模型。原研究结果和失败记录会保留。只记录官方页面明确支持的有限事实；未确认内容请写入下方。")}</p>
    <p>{t("原研究：")}{job.job_id} {t("· 第")} {job.attempts} {t("次尝试 ·")} {job.error_code || job.state}</p>
    {job.request.source_url && <a href={job.request.source_url} target="_blank" rel="noreferrer">{t("打开本次研究的官方页面")}</a>}
    {error && <div role="alert" className="connection-notice"><p>{error}</p><button type="button" className="outline-button" disabled={busy} onClick={() => {setContext(null); setPreview(null); setReload(value => value + 1)}}>{t("重新读取保存目标")}</button></div>}
    {opened && !context && !error && <p role="status">{t("正在读取这项研究的来源与保存目标…")}</p>}
    {receipt && <div role="status" className="connection-notice"><strong>{t("来源核对记录已保存")}</strong><p>{t("申请")} {receipt.application_id} {t("· 版本")} {receipt.application_version} {t("· 回执")} {receipt.review_id}</p><button type="button" className="outline-button" onClick={() => openApplication(receipt.application_id)}>{t("打开这份已保存申请")}</button></div>}
    {context && <>
      <div className={styles.destination}><strong>{t("本次保存目标")}</strong><p>{context.target_application_id ? t("追加到原申请 {0} · 当前版本 {1}", context.target_application_id, context.target_application_version) : t("创建新申请；不会覆盖其他已保存记录")}</p>
        {context.target_identity_source === 'catalogue_selection' && <p>{t("项目身份来自原目录选择，已锁定；不能在这里改成另一项目。")}</p>}
        {context.target_application_id && <p>{t("原申请已有名称与层次保持不变；缺失字段可由操作人补充，仍需核验。")}</p>}
        {context.target_identity_source === 'operator_entered_unverified' && <p>{t("项目名称由操作人填写，尚未独立验证。")}</p>}<p>{t("允许的官方域名：")}{context.allowed_source_hosts.join('、')}</p></div>
      {context.warnings?.map((warning, i) => <p className="connection-notice" key={i}>{t(warning)}</p>)}
      {preview ? <section className={styles.preview} aria-label={t("来源核对保存预览")}>
        <h3>{t("保存前核对")}</h3><p><AcademicName value={preview.input.target.institution}/> · <AcademicName value={preview.input.target.programme}/> {t("· 研究意向：")}{intakeLabel(job.request.intake, t("未定"))}</p>
        <p>{methodLabels[preview.input.operator_kind]} {t("· 核对日期")} {preview.input.checked_on}</p>
        <p>{preview.input.target_application_id ? t("将追加到申请 {0}，要求版本 {1}", preview.input.target_application_id, preview.input.expected_application_version) : t("将创建新申请")}</p>
        {preview.view.findings.map((finding, i) => <div key={i} className={styles.finding}><strong><ChineseText value={finding.text}/></strong><p>{scopeLabels[finding.applicability]} · <ChineseText value={finding.applicable_scope}/></p><blockquote>{finding.excerpt}</blockquote>{finding.observed_intake && <p>{t("来源明确记载的批次：")}{intakeLabel(finding.observed_intake)}</p>}<a href={sourceHref(finding.url)} target="_blank" rel="noreferrer">{finding.url}</a></div>)}
        <IntakeRelations items={preview.view.reviewed_intakes}/><h4>{t("仍未确认")}</h4><ul>{preview.view.unknowns.map((text, i) => <li key={i}>{text}</li>)}</ul>
        {preview.view.warnings?.map((warning, i) => <p className="connection-notice" key={i}>{t(warning)}</p>)}
        <p>{t("只保存以上核对内容。自动研究受阻的状态不变，资格与完整性仍待确认。")}</p>
        <div className="action-row"><button type="button" className="primary-button" disabled={busy} onClick={() => void save()}>{busy ? t("正在保存…") : preview.input.target_application_id ? t("确认追加到这份申请") : t("确认保存为新申请")}</button><button type="button" className="outline-button" disabled={busy} onClick={() => setPreview(null)}>{t("返回修改")}</button></div>
        {error && <button type="button" className="outline-button" disabled={busy} onClick={() => void save()}>{t("使用同一回执重试保存")}</button>}
      </section> : <form onSubmit={event => {event.preventDefault(); void makePreview()}} className={styles.form}>
        <fieldset disabled={busy}><legend>{t("项目范围")}</legend><div className={styles.grid}>
          <label>{t("大学名称")}<input required maxLength={200} value={target.institution} readOnly={lockedTarget && Boolean(context.target?.institution)} onChange={event => setTarget({...target, institution: event.target.value})}/></label>
          <label>{t("项目名称")}<input required maxLength={200} value={target.programme} readOnly={lockedTarget && Boolean(context.target?.programme)} onChange={event => setTarget({...target, programme: event.target.value})}/></label>
          <label>{t("学位层次")}<select required aria-label={t("学位层次")} disabled={lockedTarget && Boolean(context.target?.qualification)} value={target.qualification} onChange={event => setTarget({...target, qualification: event.target.value as TargetFields['qualification']})}><option value="" disabled>{t("请选择层次")}</option><option value="bachelor">{t("本科")}</option><option value="master">{t("硕士")}</option><option value="phd">{t("博士")}</option></select></label>
          <label>{t("原研究的意向入学批次（可留空）")}<input maxLength={100} value={job.request.intake || ''} readOnly/></label>
        </div><p>{t("此处保留原研究的意向批次，不会改写原申请。意向批次不代表来源已确认。请将官方记载的批次单独录入发现条目。")}</p></fieldset>
        <fieldset disabled={busy}><legend>{t("核对方式")}</legend>
          <label>{t("请选择实际核对方式")}<select required value={method} onChange={event => setMethod(event.target.value as typeof method)}><option value="" disabled>{t("尚未选择，不默认人工签核")}</option><option value="human">{methodLabels.human}</option><option value="ai_assisted_operator">{methodLabels.ai_assisted_operator}</option></select></label>
          <label>{t("查阅官方页面的日期")}<input required type="date" max={new Date().toISOString().slice(0, 10)} value={checkedOn} onChange={event => setCheckedOn(event.target.value)}/></label>
        </fieldset>
        {findings.map((finding, index) => <fieldset key={index} disabled={busy}><legend>{t("有限发现")} {index + 1}</legend>
          <label>{t("发现类型")}<select value={finding.kind} onChange={event => updateFinding(index, {kind: event.target.value as ManualFinding['kind']})}><option value="information">{t("官方信息")}</option><option value="requirement">{t("申请要求候选")}</option><option value="intake">{t("来源明确记载的入学批次")}</option></select></label>
          <label>{t("该条事实或要求")}<textarea required maxLength={1000} value={finding.text} onChange={event => updateFinding(index, {text: event.target.value})}/></label>
          <label>{t("该条官方来源网址")}<input required type="url" maxLength={1000} value={finding.url} onChange={event => updateFinding(index, {url: event.target.value})}/></label>
          <label>{t("支持该条的官方原文摘录")}<textarea required maxLength={1200} value={finding.excerpt} onChange={event => updateFinding(index, {excerpt: event.target.value})}/></label>
          <label>{t("证据适用程度")}<select value={finding.applicability} onChange={event => updateFinding(index, {applicability: event.target.value as ManualFinding['applicability']})}>{Object.entries(scopeLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label>
          <label>{t("适用范围（项目、层次、批次及限制）")}<textarea required maxLength={1000} value={finding.applicable_scope} onChange={event => updateFinding(index, {applicable_scope: event.target.value})}/></label>
          {finding.kind === 'intake' && <label>{t("原文明确记载的批次")}<input required maxLength={100} value={finding.observed_intake || ''} onChange={event => updateFinding(index, {observed_intake: event.target.value})}/></label>}
          {findings.length > 1 && <button type="button" className="outline-button" onClick={() => setFindings(rows => rows.filter((_, i) => i !== index))}>{t("移除该条")}</button>}
        </fieldset>)}
        <button type="button" className="outline-button" disabled={busy || findings.length >= 10} onClick={() => setFindings(rows => [...rows, blankFinding()])}>{t("再添加一条发现")}</button>
        <label>{t("仍未确认的内容（每行一项）")}<textarea required maxLength={12000} value={unknowns} onChange={event => setUnknowns(event.target.value)} placeholder={t("例如：该批次是否开放、个人资格及奖学金尚未确认")}/></label>
        <button className="primary-button" disabled={busy}>{busy ? t("正在核对预览…") : t("预览这次来源核对")}</button>
      </form>}
      <ManualReviewHistory reviews={context.manual_reviews} openApplication={openApplication}/>
    </>}
  </details>
}
