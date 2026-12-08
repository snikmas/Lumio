'use client'

import {localizedLabels, t, currentLanguage} from '../lib/language'
import {ChineseText} from '@/lib/chinese-display'
import {catalogueText, intakeLabel} from '../lib/catalogue-display'
import {useApplicationLabel, useWorkflowLabel, AcademicName, OriginalAcademicNames, useAcademicLabel} from '@/lib/academic-names'
import {ManualReviewHistory} from './manual-source-review'
import {GmailApplication} from './gmail-pilot'

import {useCallback, useEffect, useId, useRef, useState} from 'react'
import {ArrowRight, FileText, Plus, Search} from 'lucide-react'
import {applicationKindLabel, selectedAwardName} from '@/lib/application-label'
import {applicationIssues, applicationStatusText, preparationStateText} from '@/lib/application-status-text'
import type {ApplicationFocus} from '@/lib/use-workspace-navigation'
import type {useHomeJourney} from '@/lib/home-journey'
import {PortalPreparationLauncher, PortalPreparationPanel} from './portal-preparation'
import ApplicationJourneyUpdate from './application-journey-update'
import type {Workspace} from '@/lib/use-workspace'
import {SOURCE_STATUS_REFRESH_MS, useCatalogueRead} from '@/lib/use-catalogue'
import {ProfileSnapshot} from './profile-workspace'
import {ApplicationDeadlineForm} from './application-deadline-form'
import {FundingPreparationList} from './funding-preparation-panel'
import {ResearchJobsPanel} from './research-jobs'
import {DocumentDownload} from './document-download'
import type {Draft, Workflow} from '@/lib/workspace-api'
import {api} from '@/lib/workspace-api'
import styles from './application-records.module.css'

export function Heading({title, description, children}: {title: string; description: string; children?: React.ReactNode}) {
  return <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{children}</div>
}

const requirementEvidence: Record<string, string> = localizedLabels({
  supported: '有来源支持',
  uncertain: '证据待核对',
  conflicting: '来源存在冲突',
  unavailable: '来源暂不可用',
})

const costPeriods = localizedLabels({
  academic_year: '每学年', semester: '每学期', subject: '每门课', once: '一次性', programme: '整个课程',
})

const considerationLabels = localizedLabels({
  unassessed: '个人资格尚未评估',
  needs_review: '个人资格待核对',
  not_applicable: '不符合已核对的条件',
  applicable: '初步符合已核对的条件',
})

function useProgrammeTitle() {
  const label = useAcademicLabel()
  return (target: Draft['target']) => [label(target.institution), label(target.programme)].filter(Boolean).join(' · ') || t("项目待确认")
}

function DraftSources({draft, ids}: {draft: Draft; ids: string[]}) {
  const display = useAcademicLabel()
  return draft.evidence.filter(source => ids.includes(source.evidence_id)).map(source => {
    const fixture = source.mode === 'fixture'
    const excerpt = source.excerpt.length > 1200 ? `${source.excerpt.slice(0, 1200)}…` : source.excerpt
    return <details className="source-evidence" key={source.evidence_id}>
      <summary>{fixture ? t("样例来源") : source.mode === 'manual' ? t("操作人手动添加的来源") : t("自动抓取的候选来源")}{source.applicable_scope && ` · ${display(source.applicable_scope)}`}</summary>
      <p>{excerpt}</p>
      <a href={source.url} target="_blank" rel="noreferrer">{fixture ? t("样例来源链接") : t("官方来源")}</a>
      <small>{t("核对时间：")}{source.checked_at}</small>
    </details>
  })
}

function moneyLabel({amount, currency}: Draft['fees'][number]['money']) {
  return amount == null ? t("金额待核实（{0}）", currency) : `${currency} ${amount}`
}

function DraftCostsAndFunding({draft}: {draft: Draft}) {
  const display = useAcademicLabel()
  return <>
    {!!draft.fees?.length && <section className={styles.draftSection} aria-label={t("申请费用")}>
      <h3 className="section-title">{t("申请费用")}</h3>
      {draft.fees.map(fee => <div className="requirement-row" key={fee.fee_id}><div>
        <strong><ChineseText value={fee.description}/> · {moneyLabel(fee.money)} · {costPeriods[fee.period]}</strong>
        <small>{[fee.academic_year, fee.student_category, fee.fee_category, fee.applicable_scope].filter(Boolean).map(display).join(' · ')}</small>
        <p><ChineseText value={fee.note}/></p>
        <small>{requirementEvidence[fee.evidence_state] || fee.evidence_state}</small>
        <DraftSources draft={draft} ids={fee.evidence_ids}/>
      </div></div>)}
    </section>}
    {!!draft.scholarships.length && <section className={styles.draftSection} aria-label={t("候选资助")}>
      <h3 className="section-title">{t("候选资助")}</h3>
      <p className="section-description">{t("个人资助以正式录取或资助通知为准。")}</p>
      {draft.scholarships.map(award => <div className="requirement-row" key={award.scholarship_id}><div>
        <strong><AcademicName value={award.name}/></strong>
        <small>{[considerationLabels[award.consideration_state], requirementEvidence[award.evidence_state], display(award.applicable_scope)].filter(Boolean).join(' · ')}</small>
        {!!award.benefits?.length && <ul>{award.benefits.map((benefit, i) => <li key={i}>
          <ChineseText value={benefit.description}/> · {benefit.money ? moneyLabel(benefit.money)
            : benefit.tuition_percent != null ? t("学费减免 {0}%", benefit.tuition_percent) : t("金额待核实")} · {benefit.period ? costPeriods[benefit.period] : t("期限{0}", t("待核实"))}
        </li>)}</ul>}
        {!!award.conditions?.length && <><p>{t("适用条件")}</p><ul>{award.conditions.map((condition, i) => <li key={i}><ChineseText value={condition}/></li>)}</ul></>}
        {award.application_method && <p>{t("申请方式：")}<ChineseText value={award.application_method}/></p>}
        <p><ChineseText value={award.note}/></p>
        <DraftSources draft={draft} ids={award.evidence_ids ?? []}/>
      </div></div>)}
    </section>}
  </>
}

function DraftRequirementList({draft, needsReview}: {draft: Draft; needsReview: boolean}) {
  const rows = draft.requirements.filter(item => (item.evidence_state !== 'supported') === needsReview)
  if (!rows.length) return null
  return <section className="requirement-list" aria-label={needsReview ? t("适用范围或证据待核对") : t("有来源支持的要求")}>
    <h3 className="section-title">{needsReview ? t("适用范围或证据待核对") : t("有来源支持的要求")}</h3>
    {needsReview && <p className="section-description">{t("先核对适用对象与阶段。入学后的学习、考试或毕业规定可能不适用于当前申请。")}</p>}
    {rows.map(item => <div className="requirement-row" key={item.requirement_id} data-requirement-id={item.requirement_id} tabIndex={-1}><FileText size={18} aria-hidden="true"/>
      <div><strong><ChineseText value={item.text}/></strong>
        <small>{requirementEvidence[item.evidence_state] || item.evidence_state}{needsReview ? '' : t(" · 材料满足情况尚待确认")}</small>
        {item.applicable_scope && <small>{t("适用范围：")}<ChineseText value={item.applicable_scope}/></small>}
        <DraftSources draft={draft} ids={item.evidence_ids}/>
      </div>
    </div>)}
  </section>
}

export function DraftDetails({draft, savedRecord = false}: {draft: Draft; savedRecord?: boolean}) {
  const programmeTitle = useProgrammeTitle()
  const sourceMode = draft.evidence.length === 0 ? t("暂无保留的来源")
    : draft.evidence.some(item => item.mode === 'fixture') ? t("离线样例来源")
      : draft.evidence.every(item => item.mode === 'manual') ? t("操作人手动添加的来源")
        : draft.evidence.some(item => item.mode === 'manual') ? t("自动抓取候选与手动补充来源") : t("自动抓取的候选来源")
  return <section><h2 className="section-title">{savedRecord ? t("申请要求与来源") : programmeTitle(draft.target)}</h2>
    <p className="section-description">{!savedRecord && `${intakeLabel(draft.target.intake)} · `}{sourceMode} {t("· 要求可能不完整，尚未确认申请资格")}</p>
    {draft.source_gaps.length > 0 && <div className="connection-notice">{draft.source_gaps.map((gap, i) => <p key={i}>{applicationStatusText(gap)}</p>)}</div>}
    <DraftRequirementList draft={draft} needsReview={false}/>
    <DraftRequirementList draft={draft} needsReview/>
    {draft.requirements.length === 0 && <p className="empty-state">{t("尚无已保存的要求条目。")}</p>}
    <DraftCostsAndFunding draft={draft}/>
  </section>
}

function preparationDraft(key: string, preset?: {source_url: string; intake: string}) {
  const initial = {key, url: preset?.source_url ?? '', intake: preset?.intake ?? '', provisional: false}
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (saved && typeof saved.url === 'string' && typeof saved.intake === 'string' && typeof saved.provisional === 'boolean') {
      return {...initial, url: preset?.source_url ?? saved.url, intake: saved.intake, provisional: saved.provisional}
    }
  } catch { /* Storage may be disabled; the current form remains usable. */ }
  return initial
}

export function PreparationPanel({workspace: w, openApplication, preset, institutionContext, onOpenAssistant}: {workspace: Workspace; openApplication: (applicationId?: string) => void; preset?: {source_url: string; intake: string; intake_note?: string | null; opportunity_id?: string}; institutionContext?: {id:string;name:string}; onOpenAssistant?:()=>void}) {
  const chinese = useAcademicLabel()
  const en=currentLanguage()==='en'
  const urlInput=useRef<HTMLInputElement>(null)
  useEffect(()=>{if(institutionContext)urlInput.current?.focus()},[institutionContext?.id])
  const draftKey = `lumio-preparation:${preset ? `${preset.opportunity_id ?? ''}:${preset.source_url}` : institutionContext?.id ?? 'manual'}`
  const [draft, setDraft] = useState(() => preparationDraft(draftKey, preset))
  const {url, intake, provisional} = draft
  const setUrl = (url: string) => setDraft(previous => ({...previous, url}))
  const setIntake = (intake: string) => setDraft(previous => ({...previous, intake}))
  const setProvisional = (provisional: boolean) => setDraft(previous => ({...previous, provisional}))
  const workflowLabel = useWorkflowLabel()
  const [answer, setAnswer] = useState('')
  const [chatCreationResult,setChatCreationResult]=useState<'created'|'rejected'|null>(null)
  const [readingChat,setReadingChat]=useState(false)
  const chatRecoveryId=useId()
  useEffect(() => {
    if (draft.key !== draftKey) {setDraft(preparationDraft(draftKey, preset)); return}
    try {sessionStorage.setItem(draftKey, JSON.stringify(draft))} catch {}
  }, [draft, draftKey, preset?.source_url, preset?.intake])
  const current = w.chat?.workflow_summary
  const preview = w.chat?.preparation?.data
  const savedApplicationId = current?.phase === 'completed' ? current.result_application_id : null
  const blocked = w.busy || w.uncertain || w.pendingTurn || w.chatControlBusy || Boolean(w.assistantApproval) || w.assistantReadbackRequired || !w.chat || (w.chat.route !== 'fixture' && !w.chat.cloud_consent)
  const taskBlocked = blocked || w.chat?.workflow_selection_required
  const jobOwnsCurrent = w.research.jobs.some(job => job.workflow_id === current?.workflow_id)
  function control(action: string, task: Workflow, extra: object = {}) {
    return w.action('preparation', {preparation_operation: action, arguments: {workflow_id: task.workflow_id, workflow_revision: task.workflow_revision, ...extra}})
  }
  async function createPreparationChat() {
    setChatCreationResult(null)
    const created=await w.newChat()
    setChatCreationResult(created?'created':'rejected')
  }
  async function readPreparationChat() {
    setReadingChat(true)
    try {await w.checkAssistantRecords()}
    finally {setReadingChat(false)}
  }
  return <section className="preparation-panel">
    <div className="section-toolbar"><div><h2 className="section-title">{t("准备一个项目")}</h2><p className="section-description">{preset ? t("已带入所选项目的官方链接和入学时间，研究后由你确认保存。") : t("输入官方项目链接，研究要求后由你确认保存。")}</p></div>{!w.chat && <button className="outline-button" disabled={!w.canCreateChat} aria-describedby={!w.canCreateChat?chatRecoveryId:undefined} onClick={() => void createPreparationChat()}><Plus size={15}/>{t("创建准备对话")}</button>}</div>
    {institutionContext&&<p className="connection-notice">{en?`Institution navigation context: ${institutionContext.name}. Supply the exact official programme and intake evidence; this institution hint does not verify admission or eligibility.`:`院校浏览上下文：${institutionContext.name}。请提供准确的官方项目与入学时间证据；院校线索不代表已核实招生或资格。`}</p>}
    {w.chat&&<p className="section-description">{en?'Research belongs to conversation: ':'研究将保留在对话：'}{w.chat.title}{en?'. Existing application context is unchanged.': '。不会更改已选择的申请。'}</p>}
    {!w.chat&&!w.canCreateChat&&<div id={chatRecoveryId} className="connection-notice" role="status" aria-label={en?'Preparation conversation recovery':'准备对话恢复'}>
      <p>{w.chatId
        ?en?'A conversation is selected, but its records are not available yet. Re-read them or open Wren to inspect the selected conversation. Your programme link and intake stay in this form.':'已选择对话，但暂时无法读取其记录。请重新读取，或打开助手检查所选对话。项目链接与入学时间会保留在表单中。'
        :en?'Conversation creation is unavailable while the connection, a request or approval needs checking. Check retained records before creating another conversation; do not repeat a request with an unconfirmed outcome. Your programme link and intake stay here.':'连接、请求或授权尚需核对，暂时无法新建对话。请先检查已保留的记录；结果未确认时，不要重复请求。项目链接与入学时间会保留在这里。'}</p>
      <button className="outline-button" disabled={readingChat||w.chatControlBusy} onClick={()=>void readPreparationChat()}>{readingChat?(en?'Reading retained conversation…':'正在读取已保留对话…'):(en?'Check retained conversation':'检查已保留对话')}</button>
      {onOpenAssistant&&<button className="outline-button" onClick={onOpenAssistant}>{en?'Open Wren to inspect this':'打开助手检查此事项'}</button>}
    </div>}
    {chatCreationResult&&(chatCreationResult==='created'||!w.chat)&&<p className="connection-notice" role={chatCreationResult==='created'?'status':'alert'}>{chatCreationResult==='created'
      ?en?'A preparation conversation was opened. Cloud approval stays separate; no research has started.':'已打开准备对话。云端授权仍需单独确认，尚未开始研究。'
      :en?'A preparation conversation was not opened. Your source and intake are still here. Check retained records in Wren before deciding whether to retry the same request.':'未打开准备对话。来源链接与入学时间仍保留在这里。请先在助手中检查已保留的记录，再决定是否重试同一请求。'}</p>}
    <form className="preparation-form" onSubmit={event => {event.preventDefault(); if(!blocked&&url.trim())void w.enqueueResearch({source_url:url.trim(), intake:intake.trim() || null, allow_provisional:provisional}, preset?.opportunity_id)}}>
      <label>{t("官方项目链接")}<input ref={urlInput} type="url" required readOnly={Boolean(preset)} value={url} onChange={event => setUrl(event.target.value)} placeholder="https://…"/></label>
      <label>{t("入学时间")}<input value={intake} onChange={event => setIntake(event.target.value)} maxLength={100} aria-describedby="research-intake-hint" placeholder={t("2027年9月")}/></label>
      <p id="research-intake-hint" className="section-description">{t("填写一个入学时间，例如 2027年9月 或 2027年秋季。其他偏好可写入个人资料。")}</p>
      {preset?.intake_note && <p className="section-description">{t("目录时间范围：")}{preset.intake_note}{t("。请填写你的入学时间；留空会先询问，不会替你选择。")}</p>}
      <label className="inline-label"><input type="checkbox" checked={provisional} onChange={event => setProvisional(event.target.checked)}/>{t("入学时间未定，先做暂定探索")}</label>
      <button className="primary-button" disabled={blocked}>{t("研究项目要求")} <ArrowRight size={15}/></button>
    </form>
    {!w.chat&&w.canCreateChat&&<p className="section-description">{t("先创建或在助手中选择一个对话。")}</p>}
    {w.connection?.mode === 'fixture' && <p className="section-description">{t("离线验收模式使用项目内的四所大学样例，不会访问网络。可试用：https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/")}</p>}
    {w.chat && w.chat.route !== 'fixture' && !w.chat.cloud_consent && <p className="connection-notice">{t("请在助手面板查看模型说明并允许此对话使用云端模型。")}{onOpenAssistant&&<button className="outline-button" disabled={w.busy||w.uncertain||w.pendingTurn||w.chatControlBusy||w.assistantReadbackRequired} onClick={()=>{onOpenAssistant();void w.consent(true)}}>{en?'Open Wren for consent':'打开助手查看授权'}</button>}</p>}
    {w.chat && w.chat.workflows.length > 0 && <label className="task-selector">{t("继续准备的项目")}<select value={w.chat.workflow_selection_required ? '' : current?.workflow_id || ''} disabled={w.busy || w.uncertain || w.pendingTurn} onChange={e => void w.action('preparation', {preparation_operation:'activate', arguments:{selector:e.target.value}})}>{w.chat.workflow_selection_required && <option value="" disabled>{t("请选择要继续准备的项目")}</option>}{w.chat.workflows.map(task => <option key={task.workflow_id} value={task.workflow_id}>{workflowLabel(task.label)} · {preparationStateText(task.phase)}</option>)}</select></label>}
    {w.chat?.workflow_selection_required && <p className="connection-notice" role="status">{t("准备任务尚未确认，任务操作已暂停。已选保存记录仍可查看状态并明确关联文档。请选择已保留的任务，或开始新任务，再继续准备或保存。")}</p>}
    {current && !jobOwnsCurrent && <div className="preparation-result"><p className="section-description">{t("之前的准备进度 ·")} {preparationStateText(current.phase)}{current.progress?.current_stage && ` · ${preparationStateText(current.progress.current_stage)}`}</p>
      {w.chat?.preparation?.error && <p className="connection-notice">{applicationStatusText(w.chat.preparation.error.message)}</p>}
      {current.pending_clarification && <form className="preparation-form" onSubmit={e => {e.preventDefault(); void control('answer', current, {question_revision:current.pending_clarification!.question_revision, answer})}}><label>{chinese(current.pending_clarification.clarification.question)}<input value={answer} onChange={e => setAnswer(e.target.value)} required/></label><button className="primary-button" disabled={taskBlocked}>{t("确认回答")}</button></form>}
      {preview?.draft && <><p className="status-badge">{savedApplicationId ? t("已保存申请") : t("研究预览 · 待确认保存")}</p><DraftDetails draft={preview.draft}/></>}
      {preview?.historical_preview && <p className="connection-notice">{t("之前的结果已保留。当前操作未成功，不能将旧结果视为本次研究结果。")}</p>}
      <div className="action-row">{['save','retry','continue','refresh'].filter(action => current.progress?.allowed_actions.includes(action)).map(action => <button key={action} className={action === 'save' ? 'primary-button' : 'outline-button'} disabled={taskBlocked} onClick={() => void control(action,current)}>{{save:t("确认保存申请"),retry:t("重新研究"),continue:t("继续准备"),refresh:t("重新核对来源")}[action]}</button>)}
      {savedApplicationId && <button className="outline-button" onClick={() => openApplication(savedApplicationId)}>{t("查看已保存的申请")}</button>}</div>
    </div>}
  </section>
}

export function Universities({workspace: w, openApplication}: {workspace: Workspace; openApplication: (applicationId?: string) => void}) {
  const [query, setQuery] = useState('')
  const label = useAcademicLabel()
  const shown = w.applications.filter(({draft: {target}}) =>
    [target.institution, target.programme, label(target.institution), label(target.programme), target.country].join(' ').toLowerCase().includes(query.toLowerCase()))
  return <div className="page-content"><Heading title={t("大学与项目")} description={t("从官方项目要求开始，建立你的申请名单。")}/><PreparationPanel workspace={w} openApplication={openApplication}/>
    <div className="university-tools"><label className="search-box"><Search size={17}/><input aria-label={t("搜索已保存项目")} value={query} onChange={e => setQuery(e.target.value)} placeholder={t("搜索已保存的大学或项目…")}/></label><span>{t("已保存")} {w.applications.length} {t("个项目")}</span></div>
    <div className="university-grid">{shown.map(app => <article className="university-card" key={app.application_id}><div className="university-image" style={{backgroundImage:'url("/campus-banner.png")'}}><span>{app.draft.target.country || t("地区待确认")}</span></div><div className="university-info"><small>{t("已保存 · 版本")} {app.version}</small><h2>{label(app.draft.target.institution) || t("院校待确认")}</h2><p><AcademicName value={app.draft.target.programme}/></p><div className="university-footer"><span>{intakeLabel(app.draft.target.intake)}</span><button onClick={() => openApplication(app.application_id)}>{t("查看申请")} <ArrowRight size={13}/></button></div></div></article>)}</div>
    {shown.length === 0 && <div className="empty-state">{t("还没有匹配的已保存项目。研究并确认保存后，项目会出现在这里。")}</div>}
  </div>
}

export function Applications({workspace: w, openAssistant, openPlan, openDocuments, onExplore, onSelectApplication, journey, focus}: {
  workspace: Workspace
  openAssistant: () => void
  openPlan: (applicationId: string) => void
  openDocuments: (applicationId: string, action: 'associate' | 'upload') => void
  onExplore: () => void
  onSelectApplication?: (applicationId: string | null) => void
  journey: ReturnType<typeof useHomeJourney>
  focus?: ApplicationFocus
}) {
  const programmeTitle = useProgrammeTitle()
  const applicationLabel = useApplicationLabel()
  const detail = w.detail?.application.application_id === w.applicationId ? w.detail : null
  const application = detail?.application
  const target = application?.draft.target
  const label = useAcademicLabel()
  const issues = detail ? applicationIssues(detail.status) : []
  const requirements = useRef<HTMLDivElement>(null)
  const deadlineButton = useRef<HTMLButtonElement>(null)
  const [preparing, setPreparing] = useState(false)
  const [startedPreparation, setStartedPreparation] = useState(false)
  const [deadlineApplicationId, setDeadlineApplicationId] = useState<string | null>(null)
  useEffect(() => {setDeadlineApplicationId(null)}, [w.applicationId])
  const destination = useRef<HTMLElement>(null)
  const receipt = journey.applications.find(app => app.application_id === w.applicationId)?.submission
  const acknowledgement = receipt?.state === 'institution_acknowledged' ? receipt : null
  const requirementAvailable = focus?.kind === 'requirement' && application?.draft.requirements.some(item => item.requirement_id === focus.id)
  useEffect(() => {
    if (!focus) return
    const target = focus.kind === 'requirement' && requirementAvailable
      ? Array.from(requirements.current?.querySelectorAll<HTMLElement>('[data-requirement-id]') ?? [])
        .find(row => row.dataset.requirementId === focus.id)
      : destination.current
    if (target) {
      target.scrollIntoView({block: 'nearest'})
      target.focus({preventScroll: true})
    }
  }, [focus, requirementAvailable, Boolean(acknowledgement)])
  function closeDeadline() {
    setDeadlineApplicationId(null)
    deadlineButton.current?.focus()
  }
  function openPreparedApplication(id?: string) {
    if (id) (onSelectApplication ?? w.selectApplication)(id)
    setPreparing(false)
  }
  if (focus?.kind === 'ongoing') return <section className="page-content" ref={destination} tabIndex={-1}>
    <div className="page-heading"><h1>{t("进行中的申请")}</h1></div>
    {journey.status === 'loading' ? <p role="status">{t("正在读取已保存的申请…")}</p>
      : journey.status === 'error' ? <div role="alert"><p>{t("目前无法查看此事项。")}</p><button type="button" className="outline-button" onClick={journey.refresh}>{t("重新读取记录")}</button></div>
        : journey.ongoing.length ? <ul>{journey.ongoing.map(app => <li key={app.application_id}>
          <button type="button" className="outline-button" onClick={() => (onSelectApplication ?? w.selectApplication)(app.application_id)}>{applicationLabel(app.target,app.application_kind,app.scholarship_name)}</button>
        </li>)}</ul> : <p>{t("没有进行中的申请。")}</p>}
  </section>
  return <div className="page-content">
    <Heading title={t("我的申请")} description={t("查看已保存的项目、官方要求和下一步。")} />
    <PortalPreparationLauncher onCreated={id => {void w.refresh(); openPreparedApplication(id)}} />
    <details className="manual-research" open={preparing} onToggle={event => {
      setPreparing(event.currentTarget.open)
      if (event.currentTarget.open) setStartedPreparation(true)
    }}>
      <summary>{t("已有官方项目链接？手动准备")}</summary>
      {startedPreparation && <PreparationPanel workspace={w} openApplication={openPreparedApplication} onOpenAssistant={openAssistant}/>}
      {preparing && <ResearchJobsPanel workspace={w} openApplication={openPreparedApplication}/>}
    </details>
    {w.applications.length > 0 && <label className="task-selector">{t("选择申请")}
      <select value={w.applicationId || ''} onChange={event => (onSelectApplication ?? w.selectApplication)(event.target.value || null)}>
        <option value="">{t("请选择")}</option>
        {w.applications.map(app => <option key={app.application_id} value={app.application_id}>
          {applicationLabel(app.draft.target, app.draft.application_kind, selectedAwardName(app.draft))}
        </option>)}
      </select>
    </label>}
    {!detail && (
      w.applicationId ? <p className="empty-state" role="status">{w.error ? t("暂时无法读取所选申请。请重新读取记录。") : t("正在读取已保存的申请…")}</p>
        : w.applications.length ? <p className="empty-state">{t("选择一份申请，查看它的要求与下一步。")}</p>
          : <div className="empty-state">
            <p>{t("成功研究项目后，确认保存便会在这里看到申请。")}</p>
            <button type="button" className="outline-button" onClick={onExplore}>{t("去探索大学")} <ArrowRight size={16} aria-hidden="true" /></button>
          </div>
    )}
    {focus?.kind === 'requirement' && application && !requirementAvailable && <p ref={node => {destination.current = node}} tabIndex={-1}>{t("目前无法查看此事项。")}</p>}
    {focus?.kind === 'acknowledgement' && <section ref={destination} tabIndex={-1} aria-label={t("机构确认收件")}>
      <h2 className="section-title">{t("机构确认收件")}</h2>
      {journey.status === 'loading' ? <p role="status">{t("正在读取已保存的申请…")}</p>
        : acknowledgement ? <><p>{acknowledgement.receipt}</p>{acknowledgement.recorded_at && <time dateTime={acknowledgement.recorded_at}>{new Date(acknowledgement.recorded_at).toLocaleString()}</time>}</>
          : <p>{t("目前无法查看此事项。")}</p>}
    </section>}
    {application && target && detail && <>
      <section className={styles.recordOverview} aria-label={t("已保存申请")}>
        <div>
          <p className="status-badge">{applicationKindLabel(application.draft.application_kind, label(selectedAwardName(application.draft)))}</p>
          <h2>{programmeTitle(target)}</h2><OriginalAcademicNames values={[target.institution, target.programme]}/>
          <p className="section-description">{intakeLabel(target.intake)}</p>
        </div>
        <div className={styles.nextAction}>
          <h2 className="section-title">{t("下一步")}</h2>
          <p>{label(applicationStatusText(detail.status.next_action.description))}</p>
          {detail.status.next_action.blocker && <p className="section-description">{label(applicationStatusText(detail.status.next_action.blocker))}</p>}
          <div className="action-row">
            <button type="button" className="primary-button" onClick={() => {requirements.current?.scrollIntoView({block: 'start'}); requirements.current?.focus({preventScroll: true})}}>{t("核对要求与来源")} <ArrowRight size={16} aria-hidden="true" /></button>
            <button ref={deadlineButton} type="button" className="outline-button" aria-expanded={deadlineApplicationId === application.application_id} onClick={() => deadlineApplicationId === application.application_id ? closeDeadline() : setDeadlineApplicationId(application.application_id)}>{t("核对截止时间")}</button>
            <button type="button" className="outline-button" onClick={() => openPlan(application.application_id)}>{t("查看全部申请计划")}</button>
          </div>
          {deadlineApplicationId === application.application_id && <ApplicationDeadlineForm key={application.application_id} applicationId={application.application_id} close={closeDeadline} confirmed={() => {closeDeadline(); void w.refresh()}}/>}
        </div>
      </section>
      <div className="application-stats">
        <div className="stat"><strong>{application.draft.requirements.length}</strong><span>{t("已收集要求")}</span></div>
        <div className="stat"><strong>{detail.documents.length}</strong><span>{t("已关联文档")}</span></div>
        <div className="stat"><strong>{issues.length}</strong><span>{t("待处理事项")}</span></div>
      </div>
      <div className="application-layout">
        <div ref={requirements} tabIndex={-1} className={styles.requirements} aria-label={t("申请要求与来源")}>
          <a className="outline-button" href={target.candidate_url} target="_blank" rel="noreferrer">{t("核对官方项目页面")}</a>
          <ManualReviewHistory reviews={detail.manual_reviews || []}/>
          <GmailApplication key={application.application_id} detail={detail}/>
          <DraftDetails draft={application.draft} savedRecord />
          <details className={styles.reviews}>
            <summary>{t("人工核对与待处理事项")}</summary>
            <p>{label(applicationStatusText(detail.status.progress))}</p>
            {issues.length > 0 ? <ul>{issues.map(message => <li key={message}>{label(message)}</li>)}</ul> : <p>{t("当前记录没有列出待处理事项，仍需你核对官网要求和申请材料。")}</p>}
          </details>
        </div>
        <aside className="related-docs">
          <h2 className="section-title">{t("关联文档")}</h2>
          {detail.documents.length === 0 && <p className="section-description">{t("尚未关联文档。")}</p>}
          <div className={`action-row ${styles.documentActions}`}>
            <button type="button" className="outline-button" onClick={() => openDocuments(application.application_id, 'associate')}>{t("关联已有文档")}</button>
            <button type="button" className="outline-button" onClick={() => openDocuments(application.application_id, 'upload')}>{t("上传文档并关联")}</button>
          </div>
          {detail.documents.map(doc => <DocumentDownload className={`document-download ${styles.documentLink}`} key={doc.document_id}
            documentId={doc.document_id} filename={doc.filename}>
            <FileText size={16} aria-hidden="true" />
            <span>{doc.display_name || doc.filename}<small>
              {doc.display_name && doc.display_name !== doc.filename && t("原文件：{0} · ", doc.filename)}
              {t("版本")} {doc.version}
            </small></span>
          </DocumentDownload>)}
          <p className="section-description">{t("关联文档后，仍需核对它是否满足项目要求。")}</p>
          {w.chat
            ? <button type="button" className="outline-button" disabled={w.busy || w.uncertain || w.pendingTurn || Boolean(w.assistantApproval) || w.chatControlBusy || w.assistantReadbackRequired} onClick={() => {void w.action('select', {application_id: application.application_id}); openAssistant()}}>{t("用于当前助手对话")}</button>
            : <button type="button" className="outline-button" onClick={openAssistant}>{currentLanguage()==='en'?'Open Wren to choose a new conversation context':'打开助手，选择新对话的上下文'}</button>}
          <p className="section-description">{t("需要帮助时，可让助手使用这份申请。")}</p>
        </aside>
      </div>
      <ProfileSnapshot workspace={w} />
      <PortalPreparationPanel key={application.application_id} application={application} documents={detail.documents} onUpdated={() => void w.refresh()} reviewReference={focus?.kind==='portal_review'?focus.reference:undefined} />
    </>}
  </div>
}

export function Scholarships({workspace: w}: {workspace: Workspace}) {
  const items = w.applications.flatMap(app => app.draft.scholarships.map(s => ({...s, app})))
  return <div className="page-content"><Heading title={t("奖学金")} description={t("展示已保存项目中收集到的奖学金线索；资格与最新条款仍需核实。")}/><div className="scholarship-grid">{items.map(s => <article className="scholarship-card" key={`${s.app.application_id}-${s.scholarship_id}`}><span className="eyebrow"><AcademicName value={s.app.draft.target.institution}/></span><h2><AcademicName value={s.name}/></h2><p>{catalogueText(s.note)}</p><p>{requirementEvidence[s.evidence_state] || s.evidence_state}</p>{s.application_url && <a className="outline-button" href={s.application_url} target="_blank" rel="noreferrer">{t("来源信息")} <ArrowRight size={14}/></a>}</article>)}</div>{!items.length && <p className="empty-state">{t("已保存的项目中暂无奖学金线索。独立奖学金搜索尚未接入。")}</p>}</div>
}

export function Plan({workspace: w, openApplication, onExplore, onDeadlineConfirmed, onJourneySaved, scholarships=false, emptyContent}: {
  scholarships?:boolean
  emptyContent?:React.ReactNode
  workspace: Workspace
  openApplication: (applicationId: string) => void
  onExplore: () => void
  onDeadlineConfirmed?: () => void
  onJourneySaved: () => void
}) {
  const applicationLabel = useApplicationLabel()
  type PlanItem = {
    application_id: string
    version: number
    target: Draft['target']
    application_kind?: Draft['application_kind']
    scholarship_name?: string | null
    deadline: string | null
    deadline_needs_review: boolean
    deadline_source_needs_review: boolean
    deadline_source: string | null
    deadline_timezone?: string | null
    deadline_passed?: boolean
    next_action: Draft['next_action']
    blocker_count: number
  }
  const label = useAcademicLabel()
  const revisions = w.applications.map(app => `${app.application_id}:${app.version}`).join('|')
  const read = useCallback(() => api<PlanItem[]>('/plan'), [])
  const {data, error, loading, load} = useCatalogueRead(read, {
    refreshInterval: SOURCE_STATUS_REFRESH_MS, revisionKey: revisions,
  })
  const items = (data ?? []).filter(item=>!scholarships||item.application_kind==='scholarship')
  const [editing, setEditing] = useState<string | null>(null)
  const opener = useRef<{applicationId: string; button: HTMLButtonElement} | null>(null)

  function closeEditor(applicationId: string) {
    if (opener.current?.applicationId !== applicationId) return
    opener.current.button.focus()
    opener.current = null
    setEditing(null)
  }

  const selectedItem = items.find(item => item.application_id === w.applicationId)
  const ordered = items
    .filter(item => item !== selectedItem)
    .sort((a, b) => (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity))
  if (selectedItem) ordered.unshift(selectedItem)
  return <div className="page-content">
    <Heading title={scholarships?(currentLanguage()==='en'?'Scholarship applications':'奖学金申请'):(currentLanguage()==='en'?'Application plan':'申请计划')} description={t("当前申请置顶，其余按截止时间排序。待确认日期排在最后。")} />
    {error && <div className="connection-notice" role="alert">
      <p>{t("暂时无法读取最新计划。")}{items.length > 0 && t(" 下方仍显示上次读取的计划。")}</p>
      <button type="button" className="outline-button" onClick={() => void load()}>{t("重新读取计划")}</button>
    </div>}
    {loading && data === null && <p role="status">{t("正在读取计划…")}</p>}
    <div className="plan-list">{ordered.map(item => {
      const selected = item.application_id === w.applicationId
      return <article className={`plan-row ${styles.planRow}`} key={item.application_id} data-selected={selected}
        aria-label={applicationLabel(item.target, item.application_kind, item.scholarship_name)}>
        <span className="plan-date">
          {item.deadline ? <Deadline value={item.deadline} sourceChanged={item.deadline_needs_review}
            needsReview={item.deadline_source_needs_review} sourceTimezone={item.deadline_timezone}
            passed={item.deadline_passed}/> : t("日期待核对")}
        </span>
        <span className="plan-marker" aria-hidden="true"><FileText size={14} /></span>
        <div className={styles.planTarget}>
          {selected && <span className="status-badge">{t("当前申请")}</span>}
          <h2><AcademicName value={item.target.institution || t("院校待确认")}/></h2>
          <p><AcademicName value={item.target.programme || t("项目待确认")}/> · {intakeLabel(item.target.intake)} · {applicationKindLabel(item.application_kind, label(item.scholarship_name))}</p>
          <p className={styles.planAction}>{label(applicationStatusText(item.next_action.description))}</p>
          {item.blocker_count > 0 && <small>{item.blocker_count} {t("项阻碍继续准备")}</small>}
          {item.deadline_source
            ? <a className="plan-source" href={item.deadline_source} target="_blank" rel="noreferrer">{t("查看日期来源")}</a>
            : <a className="plan-source" href={item.target.candidate_url} target="_blank" rel="noreferrer">{t("核对官方项目页面")}</a>}
          <div><button type="button" className="outline-button" aria-expanded={editing === item.application_id}
            onClick={event => {
              if (editing === item.application_id) closeEditor(item.application_id)
              else {
                opener.current = {applicationId: item.application_id, button: event.currentTarget}
                setEditing(item.application_id)
              }
            }}>{item.deadline ? t("重新核对截止时间") : t("确认截止时间")}</button></div>
          {selected && <ApplicationJourneyUpdate key={item.application_id} applicationId={item.application_id} onSaved={onJourneySaved}/>}
          {editing === item.application_id && <ApplicationDeadlineForm applicationId={item.application_id} close={() => closeEditor(item.application_id)}
            confirmed={() => {
              closeEditor(item.application_id)
              void load()
              void w.refresh()
              onDeadlineConfirmed?.()
            }}/>}
        </div>
        <button type="button" className="icon-button" aria-label={t("查看申请要求与材料：{0}", applicationLabel(item.target, item.application_kind, item.scholarship_name))} title={t("查看申请要求与材料")} onClick={() => openApplication(item.application_id)}><ArrowRight size={16} aria-hidden="true" /></button>
      </article>
    })}</div>
    {!loading && !error && !items.length && <div className="empty-state">
      {emptyContent??<><p>{t("保存一个项目后，在这里继续准备。")}</p>
      <button type="button" className="outline-button" onClick={onExplore}>{t("去探索大学")} <ArrowRight size={16} aria-hidden="true" /></button></>}
    </div>}
    <FundingPreparationList workspace={w}/>
  </div>
}

function Deadline({value, sourceChanged, needsReview, sourceTimezone, passed}: {
  value: string; sourceChanged: boolean; needsReview: boolean; sourceTimezone?: string | null; passed?: boolean
}) {
  const zone = value.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0]
  const timeZone = sourceTimezone ?? (zone ? zone === 'Z' ? 'UTC' : `UTC${zone}` : t("时区待核对"))
  const seconds = value.match(/T\d{2}:\d{2}:(\d{2})/)?.[1]
  const localTime = value.slice(11, seconds && seconds !== '00' ? 19 : 16)
  let status = t("已确认时间")
  if (sourceChanged) status = t("来源变化，需复核")
  else if (needsReview) status = t("记录时间，来源需核对")
  else if (passed ?? Date.parse(value) <= Date.now()) status = t("已过记录时间，需复核")
  return <>
    <time dateTime={value}><strong>{value.slice(0, 10)}</strong><small>{localTime} {timeZone}</small></time>
    <small>{status}</small>
  </>
}

export function Unavailable({title}: {title: string}) {
  return <div className="page-content"><Heading title={title} description={t("此部分尚未连接后端服务。")}/><div className="interview-card"><FileText size={30}/><h2>{t("这部分功能正在准备")}</h2><p>{t("你可以继续研究项目、查看已保存申请、管理文档，或与申请助手对话。这里不会显示虚构的个人记录或保存成功提示。")}</p></div></div>
}
