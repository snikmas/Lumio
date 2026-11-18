'use client'

import {useEffect, useRef, useState} from 'react'
import {ArrowRight, FileText, Plus, Search, Upload} from 'lucide-react'
import type {Workspace} from '@/lib/use-workspace'
import {ProfileSnapshot} from './profile-workspace'
import {PRODUCT_NAME} from '@/lib/branding'
import type {Draft, Workflow} from '@/lib/workspace-api'
import {api, json} from '@/lib/workspace-api'

export function Heading({title, description, children}: {title: string; description: string; children?: React.ReactNode}) {
  return <div className="page-heading"><div><span className="eyebrow">{PRODUCT_NAME} · 申请工作台</span><h1>{title}</h1><p>{description}</p></div>{children}</div>
}

export function DraftDetails({draft}: {draft: Draft}) {
  return <section><h2 className="section-title">{draft.target.institution} · {draft.target.programme}</h2>
    <p className="section-description">{draft.target.intake || '入学时间待确认'} · {draft.evidence.some(e => e.mode === 'fixture') ? '离线样例来源' : '公开来源研究'} · 要求可能不完整，尚未确认申请资格</p>
    {draft.source_gaps.length > 0 && <div className="connection-notice">{draft.source_gaps.map((gap, i) => <p key={i}>{gap}</p>)}</div>}
    <div className="requirement-list">{draft.requirements.map(item => <div className="requirement-row" key={item.requirement_id}><FileText size={18}/><div><strong>{item.text}</strong><small>{item.evidence_state} · 材料满足情况尚待确认</small>
      {draft.evidence.filter(e => item.evidence_ids.includes(e.evidence_id)).map(e => <details className="source-evidence" key={e.evidence_id}><summary>查看来源与证据</summary><p>{e.excerpt}</p><a href={e.url} target="_blank" rel="noreferrer">官方来源</a><small>核对时间：{e.checked_at} · {e.mode}</small></details>)}</div></div>)}</div>
    {draft.requirements.length === 0 && <p className="empty-state">尚无已保存的要求条目。</p>}
  </section>
}

export function PreparationPanel({workspace: w, openApplication, preset}: {workspace: Workspace; openApplication: () => void; preset?: {source_url: string; intake: string; intake_note?: string | null; opportunity_id?: string}}) {
  const [url, setUrl] = useState('')
  const [intake, setIntake] = useState('')
  const [provisional, setProvisional] = useState(false)
  const [answer, setAnswer] = useState('')
  useEffect(() => {if (preset) {setUrl(preset.source_url); setIntake(preset.intake); setProvisional(false)}}, [preset?.source_url, preset?.intake])
  const current = w.chat?.workflow_summary
  const preview = w.chat?.preparation?.data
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
      {preview?.draft && <DraftDetails draft={preview.draft}/>}
      {preview?.historical_preview && <p className="connection-notice">之前的结果已保留。当前操作未成功，不能将旧结果视为本次研究结果。</p>}
      <div className="action-row">{['save','retry','continue','refresh'].filter(action => current.progress?.allowed_actions.includes(action)).map(action => <button key={action} className={action === 'save' ? 'primary-button' : 'outline-button'} disabled={taskBlocked} onClick={() => void control(action,current)}>{{save:'确认保存申请',retry:'明确重试研究',continue:'继续保留的工作',refresh:'重新核对来源'}[action]}</button>)}
      {current.result_application_id && <button className="outline-button" onClick={() => {w.selectApplication(current.result_application_id); openApplication()}}>查看已保存的申请</button>}</div>
    </div>}
  </section>
}

export function Universities({workspace: w, openApplication}: {workspace: Workspace; openApplication: () => void}) {
  const [query, setQuery] = useState('')
  const shown = w.applications.filter(app => `${app.draft.target.institution} ${app.draft.target.programme} ${app.draft.target.country}`.toLowerCase().includes(query.toLowerCase()))
  return <div className="page-content"><Heading title="大学与项目" description="从官方项目要求开始，建立你的申请名单。"/><PreparationPanel workspace={w} openApplication={openApplication}/>
    <div className="university-tools"><label className="search-box"><Search size={17}/><input aria-label="搜索已保存项目" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索已保存的大学或项目…"/></label><span>已保存 {w.applications.length} 个项目</span></div>
    <div className="university-grid">{shown.map(app => <article className="university-card" key={app.application_id}><div className="university-image" style={{backgroundImage:'url("/campus-banner.png")'}}><span>{app.draft.target.country || '地区待确认'}</span></div><div className="university-info"><small>已保存 · 版本 {app.version}</small><h2>{app.draft.target.institution}</h2><p>{app.draft.target.programme}</p><div className="university-footer"><span>{app.draft.target.intake || '入学时间待确认'}</span><button onClick={() => {w.selectApplication(app.application_id); openApplication()}}>查看申请 <ArrowRight size={13}/></button></div></div></article>)}</div>
    {shown.length === 0 && <div className="empty-state">还没有匹配的已保存项目。研究并确认保存后，项目会出现在这里。</div>}
  </div>
}

export function Applications({workspace: w, openAssistant}: {workspace: Workspace; openAssistant: () => void}) {
  const detail = w.detail
  return <div className="page-content"><Heading title="我的申请" description="这里显示本地已保存的要求、证据和下一步。"/>
    <label className="task-selector">选择申请<select value={w.applicationId || ''} onChange={e => w.selectApplication(e.target.value || null)}><option value="">请选择</option>{w.applications.map(app => <option key={app.application_id} value={app.application_id}>{app.draft.target.institution} · {app.draft.target.programme} · {app.draft.target.intake}</option>)}</select></label>
    {!detail ? <p className="empty-state">{w.applicationId ? '正在读取已保存的申请…' : '请选择已保存的申请，或前往探索页面准备新项目。'}</p> : <><div className="application-stats"><div className="stat"><strong>{detail.application.draft.requirements.length}</strong><span>已收集要求</span></div><div className="stat"><strong>{detail.documents.length}</strong><span>已关联文档</span></div><div className="stat"><strong>{detail.status.blockers.length}</strong><span>待处理事项</span></div></div>
    <div className="application-layout"><DraftDetails draft={detail.application.draft}/><aside className="related-docs"><h2 className="section-title">下一步</h2><p>{detail.status.next_action.description}</p><p className="section-description">{detail.status.progress}</p>
      {detail.status.blockers.map((text,i) => <p className="connection-notice" key={i}>{text}</p>)}{detail.status.unknowns.map((text,i) => <p className="section-description" key={i}>{text}</p>)}
      <h2 className="section-title next-step-title">关联文档</h2>{detail.documents.map(doc => <a className="document-download" key={doc.document_id} href={`/api/documents/${doc.document_id}/download`}><FileText size={16}/>{doc.filename}</a>)}
      <button className="outline-button" disabled={w.busy || w.uncertain || w.pendingTurn || !w.chat} onClick={() => {void w.action('select',{application_id:detail.application.application_id}); openAssistant()}}>用于当前助手对话</button>
      {!w.chat && <button className="outline-button" onClick={openAssistant}>打开助手并创建对话</button>}
      <p className="section-description">浏览申请不会切换助手目标。点击上方按钮后，唯一关联的准备任务会同步切换；无法唯一确定任务时，请在探索页面明确选择。</p>
    </aside></div><ProfileSnapshot workspace={w}/></>}
  </div>
}

export function Documents({workspace: w}: {workspace: Workspace}) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('other')
  const [file, setFile] = useState<File | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  async function upload() {
    if (file) await w.upload(file, kind, () => {
      setFile(null)
      if (fileInput.current) fileInput.current.value = ''
    })
  }
  const documents = w.documents.filter(doc => doc.filename.toLowerCase().includes(query.toLowerCase()))
  const target = w.applications.find(app => app.application_id === w.applicationId)
  function attach(document_id: string, document_version: number) {
    if (!target) return
    const application_id = target.application_id
    const body = {action_id: crypto.randomUUID(), document_id, expected_document_version: document_version, expected_application_version: target.version}
    void w.execute(() => api(`/applications/${application_id}/documents`, json(body)))
  }
  return <div className="page-content"><Heading title="文档库" description="原件保存在本地。上传和关联不会确认材料满足要求，也不会将内容发送给模型。"/>
    <form className="preparation-form" onSubmit={e => {e.preventDefault(); void upload()}}><label>选择文档（PDF / DOCX / JPEG / PNG，最多 20 MiB）<input ref={fileInput} type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" disabled={w.busy || w.uncertain} onChange={e => setFile(e.target.files?.[0] || null)}/></label><label>文档类型<select value={kind} onChange={e => setKind(e.target.value)}>{Object.entries({other:'其他',transcript:'成绩单',language_test:'语言成绩',identity:'身份证明',statement:'个人陈述',cv:'简历'}).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label><button className="primary-button" disabled={!file || w.busy || w.uncertain}><Upload size={16}/>保存本地原件</button></form>
    <div className="document-toolbar"><label className="search-box"><Search size={17}/><input aria-label="搜索文档" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索文档…"/></label><span>{w.documents.length} 份已注册原件</span></div>
    <label className="application-picker">关联目标<select aria-label="文档关联目标" value={w.applicationId || ''} disabled={w.busy || w.uncertain} onChange={e => w.selectApplication(e.target.value || null)}><option value="">选择已保存的申请</option>{w.applications.map(app => <option key={app.application_id} value={app.application_id}>{app.draft.target.institution} · {app.draft.target.programme}</option>)}</select></label>
    <div className="document-list">{documents.map(doc => <div className="document-row" key={doc.document_id}><span className="document-icon"><FileText size={18}/></span><span className="document-title"><strong>{doc.filename}</strong><small>{doc.kind} · {Math.ceil(doc.size/1024)} KB · {(doc.application_ids?.length || 0)} 个关联申请{doc.profile_associated ? ' · 已关联我的资料' : ''}</small></span><a href={`/api/documents/${doc.document_id}/download`}>下载原件</a>
      {target && (doc.application_ids?.includes(target.application_id) ? <span className="status-badge">已关联到所选申请</span> : <button className="outline-button" disabled={w.busy || w.uncertain} onClick={() => attach(doc.document_id, doc.version)}>关联到所选申请</button>)}
    </div>)}</div>{!documents.length && <p className="empty-state">尚无匹配文档。选择文件并保存后，原件会出现在这里。</p>}
    <p className="section-description">选择目标后直接关联，无需创建对话。一个原件可用于多个申请。</p>
  </div>
}

export function Scholarships({workspace: w}: {workspace: Workspace}) {
  const items = w.applications.flatMap(app => app.draft.scholarships.map(s => ({...s, app})))
  return <div className="page-content"><Heading title="奖学金" description="展示已保存项目中收集到的奖学金线索；资格与最新条款仍需核实。"/><div className="scholarship-grid">{items.map(s => <article className="scholarship-card" key={`${s.app.application_id}-${s.scholarship_id}`}><span className="eyebrow">{s.app.draft.target.institution}</span><h2>{s.name}</h2><p>{s.note}</p><p>{s.evidence_state}</p>{s.application_url && <a className="outline-button" href={s.application_url} target="_blank" rel="noreferrer">来源信息 <ArrowRight size={14}/></a>}</article>)}</div>{!items.length && <p className="empty-state">已保存的项目中暂无奖学金线索。独立奖学金搜索尚未接入。</p>}</div>
}

export function Plan({workspace: w, openApplication}: {workspace: Workspace; openApplication: () => void}) {
  type PlanItem = {application_id:string;version:number;target:Draft['target'];deadline:string|null;deadline_needs_review:boolean;deadline_source:string|null;next_action:Draft['next_action'];blocker_count:number}
  const [items,setItems]=useState<PlanItem[]>([])
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const [retry,setRetry]=useState(0)
  const revisions=w.applications.map(app=>`${app.application_id}:${app.version}`).join('|')
  useEffect(()=>{let alive=true;setLoading(true);void api<PlanItem[]>('/plan').then(result=>{if(alive){setItems(result);setError('')}}).catch(error=>{if(alive)setError((error as Error).message)}).finally(()=>{if(alive)setLoading(false)});return()=>{alive=false}},[revisions,retry])
  const ordered=[...items].sort((a,b)=>(a.deadline?Date.parse(a.deadline):Infinity)-(b.deadline?Date.parse(b.deadline):Infinity))
  return <div className="page-content"><Heading title="我的计划" description="按已确认日期查看下一步。未知日期保留为待核对。"/>{error&&<p className="connection-notice" role="alert">{error}<button className="outline-button" onClick={()=>setRetry(value=>value+1)}>重新读取计划</button></p>}{loading&&<p role="status">正在读取计划…</p>}<div className="plan-list">{ordered.map(item=><article className="plan-row" key={item.application_id}><span className="plan-date">{item.deadline?<><strong>{item.deadline.slice(0,10)}</strong><small>{item.deadline.slice(11,16)} UTC{item.deadline.slice(-6)}</small><small>{item.deadline_needs_review?'来源变化，需复核':Date.parse(item.deadline)<Date.now()?'已过记录时间，需复核':'已确认时间'}</small></>:'日期待核对'}</span><span className="plan-marker"><FileText size={14}/></span><div><h2>{item.target.institution}</h2><p>{item.target.programme}</p><p>{item.next_action.description}</p>{item.blocker_count>0&&<small>{item.blocker_count} 项待处理</small>}{item.deadline_source&&<a className="plan-source" href={item.deadline_source} target="_blank" rel="noreferrer">查看日期来源</a>}</div><button className="icon-button" aria-label="查看申请下一步" onClick={()=>{w.selectApplication(item.application_id);openApplication()}}><ArrowRight size={16}/></button></article>)}</div>{!loading&&!error&&!items.length&&<p className="empty-state">保存一个项目后，在这里继续准备。</p>}</div>
}

export function Unavailable({title}: {title: string}) {
  return <div className="page-content"><Heading title={title} description="此部分尚未连接后端服务。"/><div className="interview-card"><FileText size={30}/><h2>这部分功能正在准备</h2><p>你可以继续研究项目、查看已保存申请、管理文档，或与申请助手对话。这里不会显示虚构的个人记录或保存成功提示。</p></div></div>
}
