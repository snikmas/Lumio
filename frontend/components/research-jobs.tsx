'use client'

import * as responses from '@/lib/response-schemas'
import {useNotice} from "../lib/use-notice"
import {localizedLabels, t} from '../lib/language'
import {intakeLabel} from '../lib/catalogue-display'
import {useAcademicLabel} from '@/lib/academic-names'
import {useEffect, useRef, useState} from 'react'
import {researchJobMatchesChat, type Workspace} from '@/lib/use-workspace'
import {api, json, modelChoice, type ResearchJob} from '@/lib/workspace-api'
import {DraftDetails} from './draft-details'
import {InspectionSummary} from './inspection-summary'
import {ManualSourceReview} from './manual-source-review'

const states: Record<ResearchJob['state'], string> = localizedLabels({
  queued: '已排队', running: '正在研究', completed: '研究结果已保留', awaiting_clarification: '需要补充信息',
  failed: '研究受阻', interrupted: '研究已中断', cancelled: '已取消',
})
const stages: Record<string, string> = localizedLabels({
  resolve_target: '确认项目', gather_sources: '收集官方来源', extract_requirements: '整理要求',
  validate_evidence: '核对证据', present_preview: '保留研究结果', prepare_programme: '准备研究',
})
function jobLabel(job: ResearchJob, label: (name: string | null) => string) {
  if (job.preview?.draft) return [label(job.preview.draft.target.institution), label(job.preview.draft.target.programme)].filter(Boolean).join(' · ')
  try {return new URL(job.request.source_url || '').hostname}
  catch {return t("项目研究")}
}

function savedApplicationForJob(job: ResearchJob) {
  // The workflow's saved ID can appear on historical jobs. Only the completed
  // preview immediately preceding the completed workflow was confirmed.
  if (
    job.state === 'completed'
    && job.workflow_phase === 'completed'
    && job.current_workflow_revision === job.workflow_revision + 1
  ) {
    return job.result_application_id
  }
  return null
}

function jobStatus(job: ResearchJob, applicationId = savedApplicationForJob(job)) {
  if (applicationId) return t("已保存申请")
  if (job.state !== 'completed') return states[job.state]
  if (job.current_workflow_revision !== job.workflow_revision) return t("历史研究预览")
  if (job.workflow_phase === 'preview_ready') return t("研究预览 · 待确认保存")
  return states.completed
}

type SaveReceipt = Workspace['researchSaveReceipts'][string]
type JobRead = {
  chatId: string
  jobId: string
  listing: Workspace['research']
  receipt?: SaveReceipt
  result: {job: ResearchJob} | {error: string}
}

export function ResearchJobsPanel({workspace: w, openApplication}: {workspace: Workspace; openApplication: (applicationId?: string) => void}) {
  const label = useAcademicLabel()
  const [read, setRead] = useState<JobRead | null>(null)
  const [reload, setReload] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const chatId = w.chatId
  const jobs = w.research.jobs.filter(job => job.chat_id === chatId)
  const jobId = w.researchSelection || jobs[0]?.job_id
  const summary = jobs.find(job => job.job_id === jobId)
  const storedReceipt = jobId ? w.researchSaveReceipts[jobId] : undefined
  const receipt = storedReceipt?.chatId === chatId ? storedReceipt : undefined

  useEffect(() => {
    if (!chatId || !jobId) return
    let disposed = false
    const scope = {chatId, jobId, listing: w.research, receipt}
    void api(`/chats/${chatId}/research-jobs/${jobId}`, responses.ResearchJobSchema).then(result => {
      if (result.chat_id !== chatId || result.job_id !== jobId) throw new Error(t("无法确认研究记录的身份。"))
      if (!disposed) setRead({...scope, result: {job: result}})
    }).catch(failure => {
      if (!disposed) setRead({...scope, result: {error: (failure as Error).message}})
    })
    return () => {disposed = true}
  }, [chatId, jobId, w.research, receipt, reload])

  const focus = w.researchFocus
  const clearFocus = w.clearResearchFocus
  useEffect(() => {
    if (!focus || focus.chatId !== chatId || focus.jobId !== jobId) return
    const frame = requestAnimationFrame(() => {
      const target = heading.current
      target?.focus()
      if (document.activeElement === target) clearFocus(focus)
    })
    return () => cancelAnimationFrame(frame)
  }, [focus, clearFocus, chatId, jobId])

  const current = read?.chatId === chatId && read.jobId === jobId ? read : null
  const detail = current && 'job' in current.result ? current.result.job : null
  const error = current && 'error' in current.result ? current.result.error : ''
  // The list can advance while a detail read is in flight. Use its immediate
  // status, but require matching details before exposing mutation controls.
  const matchesSummary = summary && detail && summary.state === detail.state
    && summary.attempts === detail.attempts && summary.result_ref === detail.result_ref
    && summary.workflow_id === detail.workflow_id && summary.workflow_revision === detail.workflow_revision
    && summary.current_workflow_revision === detail.current_workflow_revision
    && summary.workflow_phase === detail.workflow_phase
    && summary.clarification?.question_revision === detail.clarification?.question_revision
    && summary.allowed_actions.join() === detail.allowed_actions.join()
  const freshDetail = detail && (current?.listing === w.research || !summary || matchesSummary) ? detail : null
  const shown = freshDetail ?? summary
  const applicationId = receipt?.applicationId ?? (shown && savedApplicationForJob(shown)) ?? null
  const refreshedAfterSave = receipt && current?.receipt === receipt && freshDetail
    && (freshDetail.result_application_id === applicationId || freshDetail.current_workflow_revision > freshDetail.workflow_revision)
  const refreshRequired = applicationId && (error || (receipt?.refreshRequired && !refreshedAfterSave))
  const refreshDetails = () => setReload(value => value + 1)
  if (!chatId || !jobId) return null
  return <section className="research-jobs" aria-label={t("保留的项目研究")}>
    <div className="section-toolbar"><div><h2 ref={heading} tabIndex={-1} className="section-title">{t("项目研究")}</h2><p className="section-description">{t("离开页面后仍会保留进度。研究完成后，由你确认保存申请。")}</p></div><span className="status-badge">{jobs.filter(job => ['queued', 'running'].includes(job.state)).length} {t("项进行中")}</span></div>
    <label className="task-selector">{t("当前对话的研究")}<select aria-label={t("当前对话的研究")} value={jobId} onChange={event => w.selectResearchJob(event.target.value)}>
      {!summary && <option value={jobId}>{detail ? jobLabel(detail, label) : t("正在读取所选研究…")}</option>}
      {jobs.map((job, index) => <option key={job.job_id} value={job.job_id}>{jobLabel(job, label)} · {intakeLabel(job.request.intake)} · {jobStatus(job, w.researchSaveReceipts[job.job_id]?.applicationId)} {t("· 研究")} {jobs.length - index}</option>)}
    </select></label>
    {w.research.has_more && <p className="section-description">{t("显示最近")} {w.research.limit} {t("项研究。")}</p>}
    {refreshRequired && <div className="connection-notice"><span role="status">{t("申请已保存，研究详情需要刷新。")}</span><button className="outline-button" onClick={refreshDetails}>{t("重新读取研究")}</button></div>}
    {error && !refreshRequired && <div className="connection-notice" role="alert">{error}<button className="outline-button" onClick={refreshDetails}>{t("重新读取研究")}</button></div>}
    {shown ? <ResearchDetail key={`${shown.chat_id}:${shown.job_id}:${shown.attempts}`} job={shown} workspace={w} detailCurrent={Boolean(freshDetail) && !error} applicationId={applicationId} reload={refreshDetails} openApplication={openApplication}/>
      : applicationId ? <button className="outline-button" onClick={() => openApplication(applicationId)}>{t("查看已保存的申请")}</button>
      : !error && <p role="status">{t("正在读取保留的研究…")}</p>}
  </section>
}

function ResearchDetail({job, workspace: w, detailCurrent, applicationId, reload, openApplication}: {job: ResearchJob; workspace: Workspace; detailCurrent: boolean; applicationId: string | null; reload: () => void; openApplication: (applicationId?: string) => void}) {
  const [answer, setAnswer] = useState<{questionRevision: number; text: string} | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const chinese = useAcademicLabel()
  const [cancelError, setCancelError] = useNotice()
  const cancelAction = useRef<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {mounted.current = true; return () => {mounted.current = false}}, [])
  const blocked = w.busy || w.uncertain || w.pendingTurn || !w.chat || w.chat.session_id !== job.chat_id || (w.connection?.mode === 'live' && !w.chat.cloud_consent)
  const canReview = detailCurrent && !applicationId
  const clarification = job.allowed_actions.includes('answer') ? job.clarification : null
  const questionRevision = clarification?.question_revision
  const answerText = answer && answer.questionRevision === questionRevision ? answer.text : ''
  const syncing = !w.researchChatCurrent || !researchJobMatchesChat(w.chat, job)
  const answerInactive = w.chat?.workflow_selection_required || w.chat?.workflow_summary?.workflow_id !== job.workflow_id
  const answerBlocked = blocked || syncing || answerInactive
  const canRetry = job.allowed_actions.includes('retry')
  const canRevalidateIntake = canRetry && job.error_code === 'source_intake_mismatch'
  const canSave = job.allowed_actions.includes('save')
  // An exact retained job may outlive the bounded workflow list. Selecting
  // it explicitly makes its summary available as the active workflow.
  const workflowOmitted = syncing && w.chat && w.chat.workflows.length === 50
    && w.chat.workflow_summary?.workflow_id !== job.workflow_id
    && !w.chat.workflows.some(workflow => workflow.workflow_id === job.workflow_id)
  const selectWorkflow = w.researchChatCurrent && ((clarification && !syncing && answerInactive)
    || (workflowOmitted && (clarification || canSave || canRetry)))
  const conflict = w.researchConflict?.chatId === job.chat_id && w.researchConflict.jobId === job.job_id
  async function cancel() {
    if (cancelling) return
    // Cancellation has its own gate: a foreground assistant request must not block it.
    cancelAction.current ||= crypto.randomUUID()
    const body = {action_id: cancelAction.current, expected_attempt: job.attempts}
    setCancelling(true); setCancelError('')
    try {
      await api(`/chats/${job.chat_id}/research-jobs/${job.job_id}/cancel`, responses.ResearchJobSchema, json(body))
      if (mounted.current) {reload(); await w.refresh()}
    } catch (failure) {if (mounted.current) setCancelError((failure as Error).message)}
    finally {if (mounted.current) setCancelling(false)}
  }
  return <div className="preparation-result research-result" data-job-id={job.job_id} data-job-state={job.state}>
    <div className="research-status"><strong role="status">{jobStatus(job, applicationId)}</strong><span>{job.current_stage ? stages[job.current_stage] || t("正在处理") : ''}</span></div>
    <p className="section-description">{intakeLabel(job.request.intake)} · {modelChoice(w.aiSettings, job.session_route)?.model_label ?? (job.session_route === 'fixture' ? t("离线样例") : t("当前对话模型"))} {t("· 第")} {job.attempts} {t("次尝试")}</p>
    {job.request.source_url && <a className="research-source" href={job.request.source_url} target="_blank" rel="noreferrer">{t("研究的官方项目链接")}</a>}
    {job.state === 'queued' && <p className="section-description">{t("等待本地研究服务处理。请保持启动程序运行。")}</p>}
    {job.state === 'interrupted' && <p className="connection-notice">{t("已完成的阶段仍保留。确认重试后才会继续，不会自动重新发送请求。")}</p>}
    {job.state === 'cancelled' && <p className="section-description">{t("后续研究已停止。已经发送的请求可能仍在结束，结果不会自动保存为申请。")}</p>}
    {(job.failure || job.error_code) && <p className="connection-notice">{chinese(job.failure?.message || job.error_code)}</p>}
    {job.state === 'failed' && (canRevalidateIntake ? <p className="section-description">{t("可以用这次已保留的官方来源重新核对入学年份。")}</p> : <p className="section-description">
      {job.request.source_url ? t("先核对上方的官方项目链接。") : t("先从大学的官方目录核对该项目。")}
      {job.allowed_actions.includes('retry') ? t("确认来源可用后，可以重新研究。") : t("如果找到可用的官方链接，可手动开始准备。")}
    </p>)}
    {cancelError && <p className="connection-notice" role="alert">{cancelError}</p>}
    {conflict && <div className="connection-notice" role="alert"><p>{t("对话或研究已更新。请核对最新内容，再确认一次。")}</p><button className="outline-button" disabled={w.busy} onClick={() => {reload(); void w.refresh()}}>{t("重新读取对话和研究")}</button></div>}
    {canReview && syncing && (clarification || canSave || canRetry) && !selectWorkflow && <p className="section-description" role="status">{t("正在同步对话和研究进度…")}</p>}
    {canReview && selectWorkflow && <div className="connection-notice"><p>{t("继续之前，请将这项研究选为当前准备任务。")}</p><button className="outline-button" disabled={blocked} onClick={() => void w.action('preparation', {preparation_operation: 'activate', arguments: {selector: job.workflow_id}})}>{t("用于当前准备任务")}</button></div>}
    {canReview && clarification && <form className="preparation-form" onSubmit={event => {
      event.preventDefault()
      if (answerBlocked) return
      void w.researchAction('answer', job, {workflow_revision: job.workflow_revision, question_revision: clarification.question_revision, answer: answerText})
    }}><label>{chinese(clarification.clarification.question)}<input value={answerText} maxLength={2000} onChange={event => setAnswer({questionRevision: clarification.question_revision, text: event.target.value})} required/></label><button className="primary-button" disabled={answerBlocked}>{t("确认回答")}</button></form>}
    {job.preview?.draft && <><DraftDetails draft={job.preview.draft}/><InspectionSummary provenance={job.preview.provenance}/></>}
    {detailCurrent && job.manual_review_available && <ManualSourceReview job={job} workspace={w} openApplication={openApplication}/>}
    <div className="action-row">
      {!applicationId && job.allowed_actions.includes('cancel') && <button className="outline-button" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? t("正在取消…") : t("取消这次研究")}</button>}
      {canReview && canRetry && <button className="outline-button" disabled={blocked || syncing} onClick={() => void w.researchAction('retry', job)}>{canRevalidateIntake ? t("用已保留的证据重新核对") : t("重新研究")}</button>}
      {canReview && canSave && <button className="primary-button" disabled={blocked || syncing || !job.result_ref} onClick={() => void w.researchAction('save', job, {workflow_revision: job.workflow_revision, result_ref: job.result_ref})}>{t("确认保存申请")}</button>}
      {applicationId && <button className="outline-button" onClick={() => openApplication(applicationId)}>{t("查看已保存的申请")}</button>}
    </div>
  </div>
}
