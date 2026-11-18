'use client'

import {useEffect, useState} from 'react'
import {ArrowRight, FileText, Plus, Search} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import {ProfileSnapshot} from './profile-workspace'
import type {Draft, Workflow} from '@/lib/workspace-api'
import {api} from '@/lib/workspace-api'
import styles from './application-records.module.css'

export function Heading({title, description, children}: {title: string; description: string; children?: React.ReactNode}) {
  return <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{children}</div>
}

const requirementEvidence: Record<string, string> = {
  supported: '有来源支持',
  uncertain: '证据待核对',
  conflicting: '来源存在冲突',
  unavailable: '来源暂不可用',
}

function programmeTitle(target: Draft['target']) {
  return [target.institution, target.programme].filter(Boolean).join(' · ') || '项目待确认'
}

export function DraftDetails({draft, savedRecord = false}: {draft: Draft; savedRecord?: boolean}) {
  const sourceMode = draft.evidence.length === 0 ? '暂无保留的来源'
    : draft.evidence.some(item => item.mode === 'fixture') ? '离线样例来源' : '公开来源研究'
  return <section><h2 className="section-title">{savedRecord ? '申请要求与来源' : programmeTitle(draft.target)}</h2>
    <p className="section-description">{!savedRecord && `${draft.target.intake || '入学时间待确认'} · `}{sourceMode} · 要求可能不完整，尚未确认申请资格</p>
    {draft.source_gaps.length > 0 && <div className="connection-notice">{draft.source_gaps.map((gap, i) => <p key={i}>{gap}</p>)}</div>}
    <div className="requirement-list">{draft.requirements.map(item => <div className="requirement-row" key={item.requirement_id}><FileText size={18} aria-hidden="true"/><div><strong>{item.text}</strong><small>{requirementEvidence[item.evidence_state] || item.evidence_state} · 材料满足情况尚待确认</small>
      {draft.evidence.filter(e => item.evidence_ids.includes(e.evidence_id)).map(e => <details className="source-evidence" key={e.evidence_id}><summary>查看来源与证据</summary><p>{e.excerpt}</p><a href={e.url} target="_blank" rel="noreferrer">官方来源</a><small>核对时间：{e.checked_at} · {e.mode}</small></details>)}</div></div>)}</div>
    {draft.requirements.length === 0 && <p className="empty-state">尚无已保存的要求条目。</p>}
  </section>
}

export function PreparationPanel({workspace: w, openApplication, preset}: {workspace: Workspace; openApplication: (applicationId?: string) => void; preset?: {source_url: string; intake: string; intake_note?: string | null; opportunity_id?: string}}) {
  const [url, setUrl] = useState('')
  const [intake, setIntake] = useState('')
  const [provisional, setProvisional] = useState(false)
  const [answer, setAnswer] = useState('')
  useEffect(() => {if (preset) {setUrl(preset.source_url); setIntake(preset.intake); setProvisional(false)}}, [preset?.source_url, preset?.intake])
  const current = w.chat?.workflow_summary
  const preview = w.chat?.preparation?.data
  const savedApplicationId = current?.phase === 'completed' ? current.result_application_id : null
  const blocked = w.busy || w.uncertain || w.pendingTurn || !w.chat || (w.connection?.mode === 'live' && !w.chat.cloud_consent)
  const taskBlocked = blocked || w.chat?.workflow_selection_required
  const jobOwnsCurrent = w.research.jobs.some(job => job.workflow_id === current?.workflow_id)
  function control(action: string, task: Workflow, extra: object = {}) {
    return w.action('preparation', {preparation_operation: action, arguments: {workflow_id: task.workflow_id, workflow_revision: task.workflow_revision, ...extra}})
  }
  return <section className="preparation-panel">
    <div className="section-toolbar"><div><h2 className="section-title">准备一个项目</h2><p className="section-description">{preset ? '已带入所选项目的官方链接和入学时间，研究后由你确认保存。' : '输入官方项目链接，研究要求后由你确认保存。'}</p></div>{!w.chat && <button className="outline-button" disabled={w.busy || w.uncertain} onClick={() => void w.newChat()}><Plus size={15}/>创建准备对话</button>}</div>
    <form className="preparation-form" onSubmit={event => {event.preventDefault(); void w.enqueueResearch({source_url:url, intake:intake || null, allow_provisional:provisional}, preset?.opportunity_id)}}>
      <label>官方项目链接<input type="url" required readOnly={Boolean(preset)} value={url} onChange={event => setUrl(event.target.value)} placeholder="https://…"/></label>
      <label>入学时间<input value={intake} onChange={event => setIntake(event.target.value)} placeholder="September 2027"/></label>
      {preset?.intake_note && <p className="section-description">目录时间范围：{preset.intake_note}。请填写你的入学时间；留空会先询问，不会替你选择。</p>}
      <label className="inline-label"><input type="checkbox" checked={provisional} onChange={event => setProvisional(event.target.checked)}/>入学时间未定，先做暂定探索</label>
      <button className="primary-button" disabled={blocked}>研究项目要求 <ArrowRight size={15}/></button>
    </form>
    {!w.chat && <p className="section-description">先创建或在助手中选择一个对话。</p>}
    {w.connection?.mode === 'fixture' && <p className="section-description">离线验收模式使用项目内的四所大学样例，不会访问网络。可试用：https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/</p>}
    {w.chat && w.connection?.mode === 'live' && !w.chat.cloud_consent && <p className="connection-notice">请在助手面板查看模型说明并允许此对话使用云端模型。</p>}
    {w.chat && w.chat.workflows.length > 0 && <label className="task-selector">已保留的准备任务<select value={w.chat.workflow_selection_required ? '' : current?.workflow_id || ''} disabled={w.busy || w.uncertain || w.pendingTurn} onChange={e => void w.action('preparation', {preparation_operation:'activate', arguments:{selector:e.target.value}})}>{w.chat.workflow_selection_required && <option value="" disabled>请明确选择准备任务</option>}{w.chat.workflows.map(task => <option key={task.workflow_id} value={task.workflow_id}>{task.label} · {task.phase}</option>)}</select></label>}
    {w.chat?.workflow_selection_required && <p className="connection-notice" role="status">准备任务尚未确认，任务操作已暂停。已选保存记录仍可查看状态并明确关联文档。请选择已保留的任务，或开始新任务，再继续准备或保存。</p>}
    {current && !jobOwnsCurrent && <div className="preparation-result"><p className="section-description">之前保留的准备任务 · {current.phase} · {current.progress?.current_stage || '准备任务'} · {current.workflow_id.slice(0,8)}</p>
      {w.chat?.preparation?.error && <p className="connection-notice">{w.chat.preparation.error.message}</p>}
      {current.pending_clarification && <form className="preparation-form" onSubmit={e => {e.preventDefault(); void control('answer', current, {question_revision:current.pending_clarification!.question_revision, answer})}}><label>{current.pending_clarification.clarification.question}<input value={answer} onChange={e => setAnswer(e.target.value)} required/></label><button className="primary-button" disabled={taskBlocked}>确认回答</button></form>}
      {preview?.draft && <><p className="status-badge">{savedApplicationId ? '已保存申请' : '研究预览 · 待确认保存'}</p><DraftDetails draft={preview.draft}/></>}
      {preview?.historical_preview && <p className="connection-notice">之前的结果已保留。当前操作未成功，不能将旧结果视为本次研究结果。</p>}
      <div className="action-row">{['save','retry','continue','refresh'].filter(action => current.progress?.allowed_actions.includes(action)).map(action => <button key={action} className={action === 'save' ? 'primary-button' : 'outline-button'} disabled={taskBlocked} onClick={() => void control(action,current)}>{{save:'确认保存申请',retry:'明确重试研究',continue:'继续保留的工作',refresh:'重新核对来源'}[action]}</button>)}
      {savedApplicationId && <button className="outline-button" onClick={() => openApplication(savedApplicationId)}>查看已保存的申请</button>}</div>
    </div>}
  </section>
}

export function Universities({workspace: w, openApplication}: {workspace: Workspace; openApplication: (applicationId?: string) => void}) {
  const [query, setQuery] = useState('')
  const shown = w.applications.filter(app => `${app.draft.target.institution} ${app.draft.target.programme} ${app.draft.target.country}`.toLowerCase().includes(query.toLowerCase()))
  return <div className="page-content"><Heading title="大学与项目" description="从官方项目要求开始，建立你的申请名单。"/><PreparationPanel workspace={w} openApplication={openApplication}/>
    <div className="university-tools"><label className="search-box"><Search size={17}/><input aria-label="搜索已保存项目" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索已保存的大学或项目…"/></label><span>已保存 {w.applications.length} 个项目</span></div>
    <div className="university-grid">{shown.map(app => <article className="university-card" key={app.application_id}><div className="university-image" style={{backgroundImage:'url("/campus-banner.png")'}}><span>{app.draft.target.country || '地区待确认'}</span></div><div className="university-info"><small>已保存 · 版本 {app.version}</small><h2>{app.draft.target.institution}</h2><p>{app.draft.target.programme}</p><div className="university-footer"><span>{app.draft.target.intake || '入学时间待确认'}</span><button onClick={() => openApplication(app.application_id)}>查看申请 <ArrowRight size={13}/></button></div></div></article>)}</div>
    {shown.length === 0 && <div className="empty-state">还没有匹配的已保存项目。研究并确认保存后，项目会出现在这里。</div>}
  </div>
}

export function Applications({workspace: w, openAssistant, openPlan, onExplore}: {
  workspace: Workspace
  openAssistant: () => void
  openPlan: (applicationId: string) => void
  onExplore: () => void
}) {
  const detail = w.detail?.application.application_id === w.applicationId ? w.detail : null
  const application = detail?.application
  const target = application?.draft.target
  return <div className="page-content">
    <Heading title="我的申请" description="查看已保存的项目、官方要求和下一步。" />
    {w.applications.length > 0 && <label className="task-selector">选择申请
      <select value={w.applicationId || ''} onChange={event => w.selectApplication(event.target.value || null)}>
        <option value="">请选择</option>
        {w.applications.map(app => <option key={app.application_id} value={app.application_id}>
          {programmeTitle(app.draft.target)} · {app.draft.target.intake || '入学时间待确认'}
        </option>)}
      </select>
    </label>}
    {!detail && (
      w.applicationId ? <p className="empty-state" role="status">{w.error ? '暂时无法读取所选申请。请重新读取记录。' : '正在读取已保存的申请…'}</p>
        : w.applications.length ? <p className="empty-state">选择一份申请，查看它的要求与下一步。</p>
          : <div className="empty-state">
            <p>成功研究项目后，确认保存便会在这里看到申请。</p>
            <button type="button" className="outline-button" onClick={onExplore}>去探索大学 <ArrowRight size={16} aria-hidden="true" /></button>
          </div>
    )}
    {application && target && detail && <>
      <section className={styles.recordOverview} aria-label="已保存申请">
        <div>
          <p className="status-badge">已保存申请</p>
          <h2>{programmeTitle(target)}</h2>
          <p className="section-description">{target.intake || '入学时间待确认'}</p>
        </div>
        <div className={styles.nextAction}>
          <h2 className="section-title">下一步</h2>
          <p>{detail.status.next_action.description}</p>
          {detail.status.next_action.blocker && <p className="section-description">{detail.status.next_action.blocker}</p>}
          <div className="action-row">
            <a className="outline-button" href={target.candidate_url} target="_blank" rel="noreferrer">核对官方项目页面</a>
            <button type="button" className="outline-button" onClick={() => openPlan(application.application_id)}>查看下一步 <ArrowRight size={16} aria-hidden="true" /></button>
          </div>
        </div>
      </section>
      <div className="application-stats">
        <div className="stat"><strong>{application.draft.requirements.length}</strong><span>已收集要求</span></div>
        <div className="stat"><strong>{detail.documents.length}</strong><span>已关联文档</span></div>
        <div className="stat"><strong>{detail.status.blockers.length}</strong><span>待处理事项</span></div>
      </div>
      <div className="application-layout">
        <div>
          <DraftDetails draft={application.draft} savedRecord />
          <details className={styles.reviews}>
            <summary>人工核对与待处理事项</summary>
            <p>{detail.status.progress}</p>
            <ul>{[...detail.status.blockers, ...detail.status.unknowns].map((message, index) => <li key={index}>{message}</li>)}</ul>
          </details>
        </div>
        <aside className="related-docs">
          <h2 className="section-title">关联文档</h2>
          {detail.documents.length === 0 && <p className="section-description">尚未关联文档。</p>}
          {detail.documents.map(doc => <a className="document-download" key={doc.document_id} href={`/api/documents/${doc.document_id}/download`}><FileText size={16} aria-hidden="true" />{doc.filename}</a>)}
          <p className="section-description">关联文档后，仍需核对它是否满足项目要求。</p>
          {w.chat
            ? <button type="button" className="outline-button" disabled={w.busy || w.uncertain || w.pendingTurn} onClick={() => {void w.action('select', {application_id: application.application_id}); openAssistant()}}>用于当前助手对话</button>
            : <button type="button" className="outline-button" onClick={openAssistant}>打开助手并创建对话</button>}
          <p className="section-description">使用该申请后，助手会切换到唯一关联的准备任务。有多项准备任务时，请在探索页面选择。</p>
        </aside>
      </div>
      <ProfileSnapshot workspace={w} />
    </>}
  </div>
}

export function Scholarships({workspace: w}: {workspace: Workspace}) {
  const items = w.applications.flatMap(app => app.draft.scholarships.map(s => ({...s, app})))
  return <div className="page-content"><Heading title="奖学金" description="展示已保存项目中收集到的奖学金线索；资格与最新条款仍需核实。"/><div className="scholarship-grid">{items.map(s => <article className="scholarship-card" key={`${s.app.application_id}-${s.scholarship_id}`}><span className="eyebrow">{s.app.draft.target.institution}</span><h2>{s.name}</h2><p>{s.note}</p><p>{s.evidence_state}</p>{s.application_url && <a className="outline-button" href={s.application_url} target="_blank" rel="noreferrer">来源信息 <ArrowRight size={14}/></a>}</article>)}</div>{!items.length && <p className="empty-state">已保存的项目中暂无奖学金线索。独立奖学金搜索尚未接入。</p>}</div>
}

export function Plan({workspace: w, openApplication, onExplore}: {
  workspace: Workspace
  openApplication: (applicationId: string) => void
  onExplore: () => void
}) {
  type PlanItem = {
    application_id: string
    version: number
    target: Draft['target']
    deadline: string | null
    deadline_needs_review: boolean
    deadline_source_needs_review: boolean
    deadline_source: string | null
    next_action: Draft['next_action']
    blocker_count: number
  }
  const [items,setItems]=useState<PlanItem[]>([])
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const [retry,setRetry]=useState(0)
  const revisions=w.applications.map(app=>`${app.application_id}:${app.version}`).join('|')
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void api<PlanItem[]>('/plan').then(result => {
      if (active) setItems(result)
    }).catch(failure => {
      if (active) setError((failure as Error).message)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => {active = false}
  }, [revisions, retry])

  const selectedItem = items.find(item => item.application_id === w.applicationId)
  const ordered = items
    .filter(item => item !== selectedItem)
    .sort((a, b) => (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity))
  if (selectedItem) ordered.unshift(selectedItem)
  return <div className="page-content">
    <Heading title="我的计划" description="当前申请置顶，其余按截止时间排序。待确认日期排在最后。" />
    {error && <div className="connection-notice" role="alert">
      <p>{error}{items.length > 0 && ' 下方仍显示上次读取的计划。'}</p>
      <button type="button" className="outline-button" onClick={() => setRetry(value => value + 1)}>重新读取计划</button>
    </div>}
    {loading && <p role="status">正在读取计划…</p>}
    <div className="plan-list">{ordered.map(item => {
      const selected = item.application_id === w.applicationId
      return <article className={`plan-row ${styles.planRow}`} key={item.application_id} data-selected={selected}>
        <span className="plan-date">
          {item.deadline ? <Deadline value={item.deadline} sourceChanged={item.deadline_needs_review}
            needsReview={item.deadline_source_needs_review} /> : '日期待核对'}
        </span>
        <span className="plan-marker" aria-hidden="true"><FileText size={14} /></span>
        <div className={styles.planTarget}>
          {selected && <span className="status-badge">当前申请</span>}
          <h2>{item.target.institution || '院校待确认'}</h2>
          <p>{item.target.programme || '项目待确认'} · {item.target.intake || '入学时间待确认'}</p>
          <p className={styles.planAction}>{item.next_action.description}</p>
          {item.blocker_count > 0 && <small>{item.blocker_count} 项待处理</small>}
          {item.deadline_source
            ? <a className="plan-source" href={item.deadline_source} target="_blank" rel="noreferrer">查看日期来源</a>
            : <a className="plan-source" href={item.target.candidate_url} target="_blank" rel="noreferrer">核对官方项目页面</a>}
        </div>
        <button type="button" className="icon-button" aria-label="查看申请下一步" onClick={() => openApplication(item.application_id)}><ArrowRight size={16} aria-hidden="true" /></button>
      </article>
    })}</div>
    {!loading && !error && !items.length && <div className="empty-state">
      <p>保存一个项目后，在这里继续准备。</p>
      <button type="button" className="outline-button" onClick={onExplore}>去探索大学 <ArrowRight size={16} aria-hidden="true" /></button>
    </div>}
  </div>
}

function Deadline({value, sourceChanged, needsReview}: {value: string; sourceChanged: boolean; needsReview: boolean}) {
  const zone = value.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0]
  const timeZone = zone ? zone === 'Z' ? 'UTC' : `UTC${zone}` : '时区待核对'
  let status = '已确认时间'
  if (sourceChanged) status = '来源变化，需复核'
  else if (needsReview) status = '记录时间，来源需核对'
  else if (Date.parse(value) < Date.now()) status = '已过记录时间，需复核'
  return <>
    <time dateTime={value}><strong>{value.slice(0, 10)}</strong><small>{value.slice(11, 16)} {timeZone}</small></time>
    <small>{status}</small>
  </>
}

export function Unavailable({title}: {title: string}) {
  return <div className="page-content"><Heading title={title} description="此部分尚未连接后端服务。"/><div className="interview-card"><FileText size={30}/><h2>这部分功能正在准备</h2><p>你可以继续研究项目、查看已保存申请、管理文档，或与申请助手对话。这里不会显示虚构的个人记录或保存成功提示。</p></div></div>
}
