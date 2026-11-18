'use client'

import {useEffect, useRef, useState} from 'react'
import type {Workspace} from '@/lib/use-workspace'
import {api, json, type ResearchJob} from '@/lib/workspace-api'
import {DraftDetails} from './connected-workspace'

const states: Record<ResearchJob['state'], string> = {
  queued: '已排队', running: '正在研究', completed: '研究结果已保留', awaiting_clarification: '需要补充信息',
  failed: '研究受阻', interrupted: '研究已中断', cancelled: '已取消',
}
const stages: Record<string, string> = {
  resolve_target: '确认项目', gather_sources: '收集官方来源', extract_requirements: '整理要求',
  validate_evidence: '核对证据', present_preview: '保留研究结果', prepare_programme: '准备研究',
}
function label(job: ResearchJob) {
  if (job.preview?.draft) return [job.preview.draft.target.institution, job.preview.draft.target.programme].filter(Boolean).join(' · ')
  try {return new URL(job.request.source_url || '').hostname}
  catch {return '项目研究'}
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

function jobStatus(job: ResearchJob) {
  if (job.state !== 'completed') return states[job.state]
  if (savedApplicationForJob(job)) return '已保存申请'
  if (job.current_workflow_revision !== job.workflow_revision) return '历史研究预览'
  if (job.workflow_phase === 'preview_ready') return '研究预览 · 待确认保存'
  return states.completed
}

export function ResearchJobsPanel({workspace: w, openApplication}: {workspace: Workspace; openApplication: (applicationId?: string) => void}) {
  const [detail, setDetail] = useState<ResearchJob | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const jobs = w.research.jobs
  const selected = jobs.find(job => job.job_id === w.researchSelection) || jobs[0]
  const chatId = w.chatId

  useEffect(() => {
    let disposed = false
    if (!chatId || !selected) {setDetail(null); setError(''); return}
    const jobId = selected.job_id
    void api<ResearchJob>(`/chats/${chatId}/research-jobs/${jobId}`).then(result => {
      if (!disposed) {setDetail(result); setError('')}
    }).catch(failure => {if (!disposed) setError((failure as Error).message)})
    return () => {disposed = true}
  }, [chatId, selected?.job_id, w.research, reload])

  const shown = detail?.chat_id === chatId && detail.job_id === selected?.job_id ? detail : null
  if (!chatId || !jobs.length) return null
  return <section className="research-jobs" aria-label="保留的项目研究">
    <div className="section-toolbar"><div><h2 className="section-title">项目研究</h2><p className="section-description">离开页面后仍会保留进度。研究完成后，由你确认保存申请。</p></div><span className="status-badge">{jobs.filter(job => ['queued', 'running'].includes(job.state)).length} 项进行中</span></div>
    <label className="task-selector">当前对话的研究<select aria-label="当前对话的研究" value={selected?.job_id || ''} onChange={event => {setDetail(null); setError(''); w.selectResearchJob(event.target.value)}}>{jobs.map(job => <option key={job.job_id} value={job.job_id}>{label(job)} · {job.request.intake || '入学时间待确认'} · {jobStatus(job)} · {job.job_id.slice(0, 8)}</option>)}</select></label>
    {w.research.has_more && <p className="section-description">显示最近 {w.research.limit} 项研究。</p>}
    {error && <div className="connection-notice" role="alert">{error}<button className="outline-button" onClick={() => setReload(value => value + 1)}>重新读取研究</button></div>}
    {shown ? <ResearchDetail key={`${shown.chat_id}:${shown.job_id}:${shown.attempts}:${shown.clarification?.question_revision || 0}`} job={shown} workspace={w} readFailed={Boolean(error)} reload={() => setReload(value => value + 1)} openApplication={openApplication}/> : !error && <p role="status">正在读取保留的研究…</p>}
  </section>
}

function ResearchDetail({job, workspace: w, readFailed, reload, openApplication}: {job: ResearchJob; workspace: Workspace; readFailed: boolean; reload: () => void; openApplication: (applicationId?: string) => void}) {
  const [answer, setAnswer] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState('')
  const cancelAction = useRef<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {mounted.current = true; return () => {mounted.current = false}}, [])
  const blocked = readFailed || w.busy || w.uncertain || w.pendingTurn || !w.chat || w.chat.session_id !== job.chat_id || (w.connection?.mode === 'live' && !w.chat.cloud_consent)
  const answerInactive = w.chat?.workflow_selection_required || w.chat?.workflow_summary?.workflow_id !== job.workflow_id
  async function cancel() {
    if (cancelling) return
    // Cancellation has its own gate: a foreground assistant request must not block it.
    cancelAction.current ||= crypto.randomUUID()
    const body = {action_id: cancelAction.current, expected_attempt: job.attempts}
    setCancelling(true); setCancelError('')
    try {
      await api(`/chats/${job.chat_id}/research-jobs/${job.job_id}/cancel`, json(body))
      if (mounted.current) {reload(); await w.refresh()}
    } catch (failure) {if (mounted.current) setCancelError((failure as Error).message)}
    finally {if (mounted.current) setCancelling(false)}
  }
  const applicationId = savedApplicationForJob(job)
  return <div className="preparation-result research-result" data-job-id={job.job_id} data-job-state={job.state}>
    <div className="research-status"><strong role="status">{jobStatus(job)}</strong><span>{job.current_stage ? stages[job.current_stage] || job.current_stage : ''}</span></div>
    <p className="section-description">{job.request.intake || '入学时间待确认'} · {job.session_route || '离线样例'} · 第 {job.attempts} 次尝试</p>
    {job.request.source_url && <a className="research-source" href={job.request.source_url} target="_blank" rel="noreferrer">研究的官方项目链接</a>}
    {job.state === 'queued' && <p className="section-description">等待本地研究服务处理。请保持启动程序运行。</p>}
    {job.state === 'interrupted' && <p className="connection-notice">已完成的阶段仍保留。确认重试后才会继续，不会自动重新发送请求。</p>}
    {job.state === 'cancelled' && <p className="section-description">后续研究已停止。已经发送的请求可能仍在结束，结果不会自动保存为申请。</p>}
    {(job.failure || job.error_code) && <p className="connection-notice">{job.failure?.message || job.error_code}</p>}
    {job.state === 'failed' && <p className="section-description">
      {job.request.source_url ? '先核对上方的官方项目链接。' : '先从大学的官方目录核对该项目。'}
      {job.allowed_actions.includes('retry') ? '确认来源可用后，可明确重试研究。' : '如果找到可用的官方链接，可手动开始准备。'}
    </p>}
    {cancelError && <p className="connection-notice" role="alert">{cancelError}</p>}
    {job.clarification && job.allowed_actions.includes('answer') && answerInactive && <div className="connection-notice"><p>回答前，请将这项研究选为当前准备任务。</p><button className="outline-button" disabled={blocked} onClick={() => void w.action('preparation', {preparation_operation: 'activate', arguments: {selector: job.workflow_id}})}>用于当前准备任务</button></div>}
    {job.clarification && job.allowed_actions.includes('answer') && <form className="preparation-form" onSubmit={event => {
      event.preventDefault()
      void w.researchAction('answer', job, {workflow_revision: job.workflow_revision, question_revision: job.clarification!.question_revision, answer})
    }}><label>{job.clarification.clarification.question}<input value={answer} maxLength={2000} onChange={event => setAnswer(event.target.value)} required/></label><button className="primary-button" disabled={blocked || answerInactive}>确认回答</button></form>}
    {job.preview?.draft && <DraftDetails draft={job.preview.draft}/>}
    <div className="action-row">
      {job.allowed_actions.includes('cancel') && <button className="outline-button" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? '正在取消…' : '取消这次研究'}</button>}
      {job.allowed_actions.includes('retry') && <button className="outline-button" disabled={blocked} onClick={() => void w.researchAction('retry', job)}>明确重试研究</button>}
      {job.allowed_actions.includes('save') && <button className="primary-button" disabled={blocked || !job.result_ref} onClick={() => void w.researchAction('save', job, {workflow_revision: job.workflow_revision, result_ref: job.result_ref})}>确认保存申请</button>}
      {applicationId && <button className="outline-button" onClick={() => openApplication(applicationId)}>查看已保存的申请</button>}
    </div>
  </div>
}
