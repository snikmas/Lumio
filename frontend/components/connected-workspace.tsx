'use client'

import {duplicateFileName, fileDetails} from '@/lib/file-reference'

import {copy} from '../lib/preparation-labels'
import {reminderTime, sourceTime} from '../lib/deadline-display'
import {useReminderTimezone} from './preparation-provider'
import {FundingRulesPanel} from './funding-rules-panel'

import * as responses from '@/lib/response-schemas'
import { AcademicName,OriginalAcademicNames,useApplicationLabel,useWorkflowLabel,useAcademicLabel } from '@/lib/academic-names'
import { intakeLabel } from '../lib/catalogue-display'
import { degreeLabels } from '@/lib/catalogue'
import { currentLanguage,t } from '../lib/language'
import { GmailApplication } from './gmail-pilot'
import { ManualReviewHistory } from './manual-source-review'
import { applicationKindLabel,selectedAwardName } from '@/lib/application-label'
import { applicationIssues,applicationStatusText,preparationStateText } from '@/lib/application-status-text'
import type { HomeJourney, useHomeJourney } from '@/lib/home-journey'
import {localDay} from '@/lib/calendar-day'
import {useCatalogueDay} from '@/lib/use-catalogue-day'
import {homeDates} from '@/lib/home-progress'
import { SOURCE_STATUS_REFRESH_MS,useCatalogueRead } from '@/lib/use-catalogue'
import type { Workspace } from '@/lib/use-workspace'
import type { ApplicationFocus } from '@/lib/use-workspace-navigation'
import type {Workflow} from '@/lib/workspace-api'
import { api } from '@/lib/workspace-api'
import { ArrowRight,ExternalLink,FileText,Plus } from 'lucide-react'
import { useCallback,useEffect,useId,useRef,useState,type FormEvent } from 'react'
import { ApplicationDeadlineForm } from './application-deadline-form'
import ApplicationJourneyUpdate from './application-journey-update'
import {PlanCheckDate} from './plan-check-date'
import styles from './application-records.module.css'
import { DocumentDownload } from './document-download'
import { DraftDetails,useProgrammeTitle } from './draft-details'
import {InspectionSummary} from './inspection-summary'
import { FundingPreparationList } from './funding-preparation-panel'
import { LinkedScholarshipStart,PortalPreparationLauncher,PortalPreparationPanel } from './portal-preparation'
import { ProfileSnapshot } from './profile-workspace'
import { ResearchJobsPanel } from './research-jobs'

export function Heading({title, description, children}: {title: string; description?: string; children?: React.ReactNode}) {
  return <div className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children}</div>
}

export type DirectoryPreparationSource = {
  title: string
  levels: string[]
  campus?: string | null
  unit?: string | null
  languages?: string[]
  url: string
  intake?: string
  source_key: string | null
  opportunity_id?: string | null
  listing_url: string | null
  source_scope?: string | null
  checked_on?: string | null
  applicant_scope?: string | null
  admissions_note?: string | null
}

export function directoryDraftKey(institutionId: string, source: DirectoryPreparationSource) {
  const route = [
    institutionId, source.source_key, source.listing_url, source.opportunity_id,
    source.title, source.url, source.levels, source.campus, source.unit, source.languages ?? [],
  ]
  return `lumio-preparation:directory:${JSON.stringify(route)}`
}

export function directoryDegree(levels: string[]) {
  if (!levels.length) return t('学位待核实')
  return levels.map(level => level === 'other' ? t('其他学位或方向') : degreeLabels[level] ?? level).join(' / ')
}

type PreparationPreset = {
  source_url: string
  intake: string
  intake_note?: string | null
  opportunity_id?: string
}

function preparationDraft(key: string, preset?: Pick<PreparationPreset, 'source_url' | 'intake'>, editableSource = false) {
  const initial = {key, url: preset?.source_url ?? '', intake: preset?.intake ?? '', provisional: false}
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (saved && typeof saved.url === 'string' && typeof saved.intake === 'string' && typeof saved.provisional === 'boolean') {
      return {...initial, url: editableSource ? saved.url : preset?.source_url ?? saved.url,
        intake: saved.intake, provisional: saved.provisional}
    }
  } catch { /* Storage may be disabled; the current form remains usable. */ }
  return initial
}

export function PreparationPanel({workspace: w, openApplication, preset, directorySource, institutionContext, onOpenAssistant}: {
  workspace: Workspace
  openApplication: (applicationId?: string) => void
  preset?: PreparationPreset
  directorySource?: DirectoryPreparationSource
  institutionContext?: {id: string; name: string}
  onOpenAssistant?: () => void
}) {
  const chinese = useAcademicLabel()
  const en=currentLanguage()==='en'
  const urlInput=useRef<HTMLInputElement>(null)
  const intakeInput=useRef<HTMLInputElement>(null)
  const intakeHint=useId()
  const headingId=useId()
  const institutionId = institutionContext?.id ?? 'manual'
  const sourceDraftKey = directorySource
    ? directoryDraftKey(institutionId, directorySource)
    : `lumio-preparation:${preset ? `${preset.opportunity_id ?? ''}:${preset.source_url}` : institutionId}`
  useEffect(()=>{
    if(directorySource) intakeInput.current?.focus()
    else if(institutionContext) urlInput.current?.focus()
  },[sourceDraftKey])
  const initialSource = directorySource ? {source_url: directorySource.url, intake: directorySource.intake ?? ''} : preset
  const [draft, setDraft] = useState(() => preparationDraft(sourceDraftKey, initialSource, Boolean(directorySource)))
  const [sourceConfirmed, setSourceConfirmed] = useState(false)
  const {url, intake, provisional} = draft
  const setUrl = (url: string) => {setSourceConfirmed(false); setDraft(previous => ({...previous, url}))}
  const setIntake = (intake: string) => {setSourceConfirmed(false); setDraft(previous => ({...previous, intake}))}
  const setProvisional = (provisional: boolean) => setDraft(previous => ({...previous, provisional}))
  const workflowLabel = useWorkflowLabel()
  const [answer, setAnswer] = useState('')
  const [chatCreationResult,setChatCreationResult]=useState<'created'|'rejected'|null>(null)
  const [readingChat,setReadingChat]=useState(false)
  const chatRecoveryId=useId()
  useEffect(() => {
    if (draft.key !== sourceDraftKey) {
      setDraft(preparationDraft(sourceDraftKey, initialSource, Boolean(directorySource)))
      setSourceConfirmed(false)
      return
    }
    try {sessionStorage.setItem(sourceDraftKey, JSON.stringify(draft))} catch {}
  }, [draft, sourceDraftKey, initialSource?.source_url, initialSource?.intake, Boolean(directorySource)])
  const current = w.chat?.workflow_summary
  const preview = w.chat?.preparation?.data
  const savedApplicationId = current?.phase === 'completed' ? current.result_application_id : null
  const blocked = w.busy || w.uncertain || w.pendingTurn || w.chatControlBusy || Boolean(w.assistantApproval) || w.assistantReadbackRequired || !w.chat || (w.chat.route !== 'fixture' && !w.chat.cloud_consent)
  const activeResearch = w.research.jobs.find(job =>
    job.chat_id === w.chat?.session_id && (job.state === 'queued' || job.state === 'running')
    && job.request.source_url === url.trim() && (job.request.intake ?? '') === intake.trim()
    && Boolean(job.request.allow_provisional) === (directorySource ? false : provisional))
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
  function startResearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (blocked || activeResearch || !url.trim() || (directorySource && (!intake.trim() || !sourceConfirmed)) || !event.currentTarget.reportValidity()) return
    setChatCreationResult(null)
    void w.enqueueResearch({source_url: url.trim(), intake: intake.trim() || null,
      allow_provisional: directorySource ? false : provisional}, preset?.opportunity_id)
  }
  return <section className="preparation-panel" aria-labelledby={headingId}>
    <div className="section-toolbar"><div><h2 id={headingId} className="section-title">{t("准备一个项目")}</h2><p className="section-description">{directorySource ? (en?'Review the listed programme and official source, then enter your requested intake before starting research.':'核对目录项目与官方来源，并填写你希望申请的入学时间，再开始研究。') : preset ? t("已带入所选项目的官方链接和入学时间，研究后由你确认保存。") : t("输入官方项目链接，研究要求后由你确认保存。")}</p></div>{!w.chat && <button className="outline-button" disabled={!w.canCreateChat} aria-describedby={!w.canCreateChat?chatRecoveryId:undefined} onClick={() => void createPreparationChat()}><Plus size={15}/>{t("创建准备对话")}</button>}</div>
    {institutionContext&&<p className="connection-notice">{en?`Institution navigation context: ${institutionContext.name}. Supply the exact official programme and intake evidence; this institution hint does not verify admission or eligibility.`:`院校浏览上下文：${institutionContext.name}。请提供准确的官方项目与入学时间证据；院校线索不代表已核实招生或资格。`}</p>}
    {directorySource && <div className="connection-notice">
      <p><strong>{en?'Listed programme (local context): ':'目录项目（仅供本地核对）：'}</strong>
        {[directorySource.title, directoryDegree(directorySource.levels), directorySource.campus,
          directorySource.unit, directorySource.languages?.join(' / ')].filter(Boolean).join(' · ')}</p>
      <p>{en?'This directory listing does not verify the exact programme page, current intake or international eligibility. The source may cover several programmes. If this is a shared directory, replace it with the exact official programme page before confirming below.':'目录条目并不代表已核实准确的项目页面、当前入学批次或国际生资格。该来源可能包含多个项目。若该链接为共用目录，请先替换为准确的官方项目页面，再完成下方确认。'}</p>
      <p>{en?'Only the source URL, intake and provisional setting are sent for research. This title stays here as local context; check that the research result names this programme before saving.':'研究请求仅包含来源网址、入学时间和暂定探索设置。项目名称仅保留在这里供你核对；保存前请确认研究结果对应此项目。'}</p>
      {directorySource.listing_url && <p><a href={directorySource.listing_url} target="_blank" rel="noreferrer">{en?'Original directory source':'原始目录来源'}</a>{directorySource.checked_on && ` · ${en?'Checked':'核对日期'} ${directorySource.checked_on}`}</p>}
      {directorySource.source_scope && <p>{directorySource.source_scope}</p>}
      {directorySource.applicant_scope && <p><strong>{directorySource.applicant_scope === 'domestic_only'
        ? (en?'Listed for domestic applicants only':'仅列为本地申请者项目')
        : (en?'Not listed for international admission':'未列为国际生可申请项目')}</strong></p>}
      {directorySource.admissions_note && <p>{directorySource.admissions_note}</p>}
    </div>}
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
    <form className="preparation-form" onSubmit={startResearch}>
      <label>{t("官方项目链接")}<input ref={urlInput} type="url" required pattern="[Hh][Tt][Tt][Pp][Ss]?://.+" readOnly={Boolean(preset) && !directorySource} value={url} onChange={event => setUrl(event.target.value)} placeholder="https://…"/></label>
      <label>{t("入学时间")}<input ref={intakeInput} required={Boolean(directorySource)} pattern={directorySource ? '.*\\S.*' : undefined} value={intake} onChange={event => setIntake(event.target.value)} maxLength={100} aria-describedby={intakeHint} placeholder={t("2027年9月")}/></label>
      <p id={intakeHint} className="section-description">{t("填写一个入学时间，例如 2027年9月 或 2027年秋季。其他偏好可写入个人资料。")}</p>
      {preset?.intake_note && <p className="section-description">{t("目录时间范围：")}{preset.intake_note}{t("。请填写你的入学时间；留空会先询问，不会替你选择。")}</p>}
      {!directorySource && <label className="inline-label"><input type="checkbox" checked={provisional} onChange={event => setProvisional(event.target.checked)}/>{t("入学时间未定，先做暂定探索")}</label>}
      {directorySource && <label className="inline-label"><input type="checkbox" required checked={sourceConfirmed}
        onChange={event => setSourceConfirmed(event.target.checked)}/>{en
          ? 'I checked that this link is the exact official programme page and that it matches my requested intake.'
          : '我已核对该链接为准确的官方项目页面，且对应我希望申请的入学时间。'}</label>}
      {activeResearch ? <p role="status">
        {activeResearch.state === 'queued' ? (en?'Research queued.':'研究已排队。') : (en?'Research in progress.':'正在研究。')}{' '}
        <button type="button" className="outline-button" onClick={()=>w.focusResearchJob(activeResearch.job_id)}>
          {en?'View research':'查看研究任务'}
        </button>
      </p> : <button className="primary-button" disabled={blocked || Boolean(directorySource && !sourceConfirmed)}>{t("研究项目要求")} <ArrowRight size={15}/></button>}
    </form>
    {!w.chat&&w.canCreateChat&&<p className="section-description">{t("先创建或在助手中选择一个对话。")}</p>}
    {w.connection?.mode === 'fixture' && (directorySource || preset) && <p className="section-description">{en?'Offline samples only. No websites will be visited.':'仅使用离线样例，不会访问网站。'}</p>}
    {w.connection?.mode === 'fixture' && !directorySource && !preset && <p className="section-description">{t("离线验收模式使用项目内的四所大学样例，不会访问网络。可试用：https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/")}</p>}
    {w.chat && w.chat.route !== 'fixture' && !w.chat.cloud_consent && <p className="connection-notice">{t("请在助手面板查看模型说明并允许此对话使用云端模型。")}{onOpenAssistant&&<button className="outline-button" disabled={w.busy||w.uncertain||w.pendingTurn||w.chatControlBusy||w.assistantReadbackRequired} onClick={()=>{onOpenAssistant();void w.consent(true)}}>{en?'Open Wren for consent':'打开助手查看授权'}</button>}</p>}
    {w.chat && w.chat.workflows.length > 0 && <label className="task-selector">{t("继续准备的项目")}<select value={w.chat.workflow_selection_required ? '' : current?.workflow_id || ''} disabled={w.busy || w.uncertain || w.pendingTurn} onChange={e => void w.action('preparation', {preparation_operation:'activate', arguments:{selector:e.target.value}})}>{w.chat.workflow_selection_required && <option value="" disabled>{t("请选择要继续准备的项目")}</option>}{w.chat.workflows.map(task => <option key={task.workflow_id} value={task.workflow_id}>{workflowLabel(task.label)} · {preparationStateText(task.phase)}</option>)}</select></label>}
    {w.chat?.workflow_selection_required && <p className="connection-notice" role="status">{t("准备任务尚未确认，任务操作已暂停。已选保存记录仍可查看状态并明确关联文档。请选择已保留的任务，或开始新任务，再继续准备或保存。")}</p>}
    {current && !jobOwnsCurrent && <div className="preparation-result"><p className="section-description">{t("之前的准备进度 ·")} {preparationStateText(current.phase)}{current.progress?.current_stage && ` · ${preparationStateText(current.progress.current_stage)}`}</p>
      {w.chat?.preparation?.error && <p className="connection-notice">{applicationStatusText(w.chat.preparation.error.message)}</p>}
      {current.pending_clarification && <form className="preparation-form" onSubmit={e => {e.preventDefault(); void control('answer', current, {question_revision:current.pending_clarification!.question_revision, answer})}}><label>{chinese(current.pending_clarification.clarification.question)}<input value={answer} onChange={e => setAnswer(e.target.value)} required/></label><button className="primary-button" disabled={taskBlocked}>{t("确认回答")}</button></form>}
      {preview?.draft && <><p className="status-badge">{savedApplicationId ? t("已保存申请") : t("研究预览 · 待确认保存")}</p><DraftDetails draft={preview.draft}/><InspectionSummary provenance={preview.provenance} openAssistant={onOpenAssistant}/></>}
      {preview?.historical_preview && <p className="connection-notice">{t("之前的结果已保留。当前操作未成功，不能将旧结果视为本次研究结果。")}</p>}
      <div className="action-row">{['save','retry','continue','refresh'].filter(action => current.progress?.allowed_actions.includes(action)).map(action => <button key={action} className={action === 'save' ? 'primary-button' : 'outline-button'} disabled={taskBlocked} onClick={() => void control(action,current)}>{{save:t("确认保存申请"),retry:t("重新研究"),continue:t("继续准备"),refresh:t("重新核对来源")}[action]}</button>)}
      {savedApplicationId && <button className="outline-button" onClick={() => openApplication(savedApplicationId)}>{t("查看已保存的申请")}</button>}</div>
    </div>}
  </section>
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
  const singleSelection = application && w.applications.length === 1 &&
    w.applications[0].application_id === application.application_id
  const selectApplication = onSelectApplication ?? w.selectApplication
  const target = application?.draft.target
  const label = useAcademicLabel()
  const issues = detail ? applicationIssues(detail.status) : []
  const blockers = new Set(detail?.status.blockers.map(applicationStatusText))
  const requirements = useRef<HTMLDivElement>(null)
  const documentsPanel = useRef<HTMLElement>(null)
  const deadlineButton = useRef<HTMLButtonElement>(null)
  const inquiryQuestion = useRef<HTMLTextAreaElement>(null)
  const [preparing, setPreparing] = useState(false)
  const [startedPreparation, setStartedPreparation] = useState(false)
  const [creationOpen, setCreationOpen] = useState(!w.applicationId)
  useEffect(() => {setCreationOpen(!w.applicationId)}, [w.applicationId])
  const [deadlineApplicationId, setDeadlineApplicationId] = useState<string | null>(null)
  useEffect(() => {setDeadlineApplicationId(null)}, [w.applicationId])
  const destination = useRef<HTMLElement>(null)
  const progress = journey.applications.find(app => app.application_id === w.applicationId)
  const receipt = progress?.submission
  const acknowledgement = receipt?.state === 'institution_acknowledged' ? receipt : null
  const emptyLibrary = w.recordsLoaded && !w.recordsReadError && !w.documents.length
  const requirementAvailable = focus?.kind === 'requirement' && application?.draft.requirements.some(item => item.requirement_id === focus.id)
  useEffect(() => {
    if (!focus) return
    if (focus.kind === 'requirements') {
      requirements.current?.scrollIntoView({block: 'start'})
      requirements.current?.focus({preventScroll: true})
      return
    }
    if (focus.kind === 'deadline' || focus.kind === 'inquiry') {
      if (!application) return
      if (focus.kind === 'deadline') {
        setDeadlineApplicationId(application.application_id)
        deadlineButton.current?.focus()
      } else {
        inquiryQuestion.current?.scrollIntoView({block: 'center'})
        inquiryQuestion.current?.focus({preventScroll: true})
      }
      return
    }
    const target = focus.kind === 'requirement' && requirementAvailable
      ? Array.from(requirements.current?.querySelectorAll<HTMLElement>('[data-requirement-id]') ?? [])
        .find(row => row.dataset.requirementId === focus.id)
      : destination.current
    if (target) {
      target.scrollIntoView({block: 'nearest'})
      target.focus({preventScroll: true})
    }
  }, [focus, application?.application_id, requirementAvailable, Boolean(acknowledgement)])
  function closeDeadline() {
    setDeadlineApplicationId(null)
    deadlineButton.current?.focus()
  }
  function openPreparedApplication(id?: string) {
    if (id) selectApplication(id)
    setPreparing(false)
  }
  if (focus?.kind === 'ongoing') return <section className="page-content" ref={destination} tabIndex={-1}>
    <div className="page-heading"><h1>{t("进行中的申请")}</h1></div>
    {journey.status === 'loading' ? <p role="status">{t("正在读取已保存的申请…")}</p>
      : journey.status === 'error' ? <div role="alert"><p>{t("目前无法查看此事项。")}</p><button type="button" className="outline-button" onClick={journey.refresh}>{t("重新读取记录")}</button></div>
        : journey.ongoing.length ? <ul>{journey.ongoing.map(app => <li key={app.application_id}>
          <button type="button" className="outline-button" onClick={() => selectApplication(app.application_id)}>{applicationLabel(app.target,app.application_kind,app.scholarship_name)}</button>
        </li>)}</ul> : <p>{t("没有进行中的申请。")}</p>}
  </section>
  return <div className={`page-content ${styles.page}`}>
    <Heading title={t("我的申请")}>
      {singleSelection && <button type="button" className={styles.clearSelection}
        onClick={() => selectApplication(null)}>{t("取消选择")}</button>}
    </Heading>
    {!singleSelection && <div className={styles.entrySelection}>
      {w.applications.length > 0 && <label className="task-selector">{t("选择申请")}
        <select value={w.applicationId || ''} onChange={event => selectApplication(event.target.value || null)}>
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
              <h2>{currentLanguage()==='en'?'No applications yet':'还没有申请'}</h2>
              <p>{t("成功研究项目后，确认保存便会在这里看到申请。")}</p>
              <button type="button" className="outline-button" onClick={onExplore}>{t("去探索大学")} <ArrowRight size={16} aria-hidden="true" /></button>
            </div>
      )}
    </div>}
    {application && target && detail && <section className={styles.recordOverview} aria-label={t("已保存申请")}>
        <div>
          <p className="status-badge">{applicationKindLabel(application.draft.application_kind, label(selectedAwardName(application.draft)))}</p>
          <h2>{programmeTitle(target)}</h2><OriginalAcademicNames values={[target.institution, target.programme]}/>
          <p className="section-description">{intakeLabel(target.intake)}</p>
          {detail.hit_admission_language && <p>{label('HIT International Students Scholarship')}</p>}
          {detail.linked_application_id
            ? <button type="button" className="outline-button" onClick={() => selectApplication(detail.linked_application_id ?? null)}>
              {application.draft.application_kind === 'scholarship'
                ? copy('Open linked admission', '查看关联的入学申请')
                : copy('Open linked scholarship', '查看关联的奖学金申请')}
            </button>
            : detail.hit_admission_language && <LinkedScholarshipStart key={application.application_id}
              admissionId={application.application_id} language={detail.hit_admission_language}
              onCreated={id => {void w.refresh(); openPreparedApplication(id)}}/>}
        </div>
        <div className={styles.nextAction}>
          <h2 className="section-title">{t("下一步")}</h2>
          <p>{label(applicationStatusText(detail.status.next_action.description))}</p>
          {progress && !progress.closed && progress.version === application.version && progress.follow_up_at &&
            <p>{copy('Next follow-up', '下次跟进')} · <time dateTime={progress.follow_up_at}>{progress.follow_up_at}</time></p>}
          {detail.status.next_action.blocker && <p className="section-description">{label(applicationStatusText(detail.status.next_action.blocker))}</p>}
          <div className="action-row">
            <button type="button" className="primary-button" onClick={() => {requirements.current?.scrollIntoView({block: 'start'}); requirements.current?.focus({preventScroll: true})}}>{t("核对要求与来源")} <ArrowRight size={16} aria-hidden="true" /></button>
            <button ref={deadlineButton} type="button" className="outline-button" aria-expanded={deadlineApplicationId === application.application_id} onClick={() => deadlineApplicationId === application.application_id ? closeDeadline() : setDeadlineApplicationId(application.application_id)}>{t("核对截止时间")}</button>
            <button type="button" className="outline-button" onClick={() => openPlan(application.application_id)}>{t("查看全部申请计划")}</button>
          </div>
          {deadlineApplicationId === application.application_id && <ApplicationDeadlineForm key={application.application_id} applicationId={application.application_id} close={closeDeadline} confirmed={() => {closeDeadline(); void w.refresh()}}/>}
        </div>
      </section>}
    <details className={styles.entryStarts} open={creationOpen} onToggle={event => setCreationOpen(event.currentTarget.open)} aria-label={currentLanguage()==='en'?'Start an application':'开始申请'}>
      <summary><h2>{currentLanguage()==='en'?'Start an application':'开始申请'}</h2></summary>
      <PortalPreparationLauncher onCreated={id => {void w.refresh(); openPreparedApplication(id)}} />
      <details className="manual-research" open={preparing} onToggle={event => {
        setPreparing(event.currentTarget.open)
        if (event.currentTarget.open) setStartedPreparation(true)
      }}>
        <summary>{t("已有官方项目链接？手动准备")}</summary>
        {startedPreparation && <PreparationPanel workspace={w} openApplication={openPreparedApplication} onOpenAssistant={openAssistant}/>}
        {preparing && <ResearchJobsPanel workspace={w} openApplication={openPreparedApplication}/>}
      </details>
    </details>
    {focus?.kind === 'requirement' && application && !requirementAvailable && <p ref={node => {destination.current = node}} tabIndex={-1}>{t("目前无法查看此事项。")}</p>}
    {focus?.kind === 'acknowledgement' && <section ref={destination} tabIndex={-1} aria-label={t("机构确认收件")}>
      <h2 className="section-title">{t("机构确认收件")}</h2>
      {journey.status === 'loading' ? <p role="status">{t("正在读取已保存的申请…")}</p>
        : acknowledgement ? <><p>{acknowledgement.receipt}</p>{acknowledgement.recorded_at && <time dateTime={acknowledgement.recorded_at}>{new Date(acknowledgement.recorded_at).toLocaleString()}</time>}</>
          : <p>{t("目前无法查看此事项。")}</p>}
    </section>}
    {application && target && detail && <>
      <div className="application-stats">
        <div className="stat"><strong>{application.draft.requirements.length}</strong><span>{t("已收集要求")}</span></div>
        <div className="stat"><strong>{detail.documents.length}</strong><span>{t("已关联文档")}</span></div>
        <div className="stat"><strong>{issues.length}</strong><span>{t("待处理事项")}</span>
          {blockers.size > 0 && <small>{copy(`Including ${blockers.size} ${blockers.size === 1 ? 'blocker' : 'blockers'}`, `其中 ${blockers.size} 项待解决`)}</small>}</div>
      </div>
      <div className="application-layout">
        <div ref={requirements} tabIndex={-1} className={styles.requirements} aria-label={t("申请要求与来源")}>
          <div className={styles.requirementActions}>
            <button type="button" className="outline-button" onClick={() => {
              documentsPanel.current?.scrollIntoView({block: 'start'})
              documentsPanel.current?.focus({preventScroll: true})
            }}>{copy('Go to documents', '跳到关联文档')}</button>
            <a className="outline-button" href={target.candidate_url} target="_blank" rel="noreferrer">{t("核对官方项目页面")} <ExternalLink size={15} aria-hidden="true" /></a>
          </div>
          <DraftDetails draft={application.draft} savedRecord />
          <ManualReviewHistory reviews={detail.manual_reviews || []}/>
          <details className={styles.reviews}>
            <summary>{t("人工核对与待处理事项")}</summary>
            <p>{label(applicationStatusText(detail.status.progress))}</p>
            {issues.length > 0 ? <ul>{issues.map(message => <li key={message}>
              {blockers.has(message) && <strong>{copy('Blocker', '待解决')} · </strong>}
              {label(message)}
            </li>)}</ul> : <p>{t("当前记录没有列出待处理事项，仍需你核对官网要求和申请材料。")}</p>}
          </details>
        </div>
        <aside ref={documentsPanel} tabIndex={-1} className="related-docs">
          <h2 className="section-title">{t("关联文档")}</h2>
          {detail.documents.length === 0 && <p className="section-description">{emptyLibrary
            ? copy('Upload a file, then confirm the link.', '上传文件后，再确认关联。') : t("尚未关联文档。")}</p>}
          <div className={`action-row ${styles.documentActions}`}>
            {!emptyLibrary && <button type="button" className="outline-button" onClick={() => openDocuments(application.application_id, 'associate')}>{t("关联已有文档")}</button>}
            <button type="button" className="outline-button" onClick={() => openDocuments(application.application_id, 'upload')}>{t("上传文档并关联")}</button>
          </div>
          {detail.documents.map(doc => <DocumentDownload className={`document-download ${styles.documentLink}`} key={doc.document_id}
            documentId={doc.document_id} filename={doc.filename}>
            <FileText size={16} aria-hidden="true" />
            <span>{doc.display_name || doc.filename}<small>
              {doc.display_name && doc.display_name !== doc.filename && t("原文件：{0} · ", doc.filename)}
              {t("版本")} {doc.version}
              {duplicateFileName(doc, detail.documents) && ' · ' + fileDetails(doc)}
            </small></span>
          </DocumentDownload>)}
          <p className="section-description">{t("关联文档后，仍需核对它是否满足项目要求。")}</p>
          {w.chat
            ? <button type="button" className="outline-button" disabled={w.busy || w.uncertain || w.pendingTurn || Boolean(w.assistantApproval) || w.chatControlBusy || w.assistantReadbackRequired} onClick={() => {void w.action('select', {application_id: application.application_id}); openAssistant()}}>{t("在小渡当前对话中使用此申请")}</button>
            : <button type="button" className="outline-button" onClick={openAssistant}>{t("打开小渡选择申请")}</button>}
        </aside>
      </div>
      <GmailApplication key={application.application_id} detail={detail} questionRef={inquiryQuestion}/>
      <ProfileSnapshot workspace={w} />
      {application.draft.application_kind === 'scholarship' && <FundingRulesPanel key={application.application_id} applicationId={application.application_id} revision={application.version}/>}
      {(detail.show_hit_portal !== false || focus?.kind === 'portal_review') &&
        <PortalPreparationPanel key={application.application_id} application={application} documents={detail.documents}
          onUpdated={() => void w.refresh()} reviewReference={focus?.kind==='portal_review'?focus.reference:undefined}/>}
    </>}
  </div>
}

export function Plan({workspace: w, journey, openApplication, onExplore, onDeadlineConfirmed, onJourneySaved, scholarships=false, emptyContent}: {
  journey?: HomeJourney
  scholarships?:boolean
  emptyContent?:React.ReactNode
  workspace: Workspace
  openApplication: (applicationId: string) => void
  onExplore: () => void
  onDeadlineConfirmed?: () => void
  onJourneySaved: () => void
}) {
  const applicationLabel = useApplicationLabel()
  const label = useAcademicLabel()
  const revisions = w.applications.map(app => `${app.application_id}:${app.version}`).join('|')
  const read = useCallback(() => api('/plan', responses.PlanItemListSchema), [])
  const {data, error, loading, load} = useCatalogueRead(read, {
    refreshInterval: SOURCE_STATUS_REFRESH_MS, revisionKey: revisions,
  })
  const items = (data ?? []).filter(item=>!scholarships||item.application_kind==='scholarship')
  const now = useCatalogueDay()
  const today = localDay(now)
  const followUps = homeDates(journey?.ongoing ?? [], [], now)
  const [editing, setEditing] = useState<string | null>(null)
  const opener = useRef<{applicationId: string; button: HTMLButtonElement} | null>(null)

  function closeEditor(applicationId: string) {
    if (opener.current?.applicationId !== applicationId) return
    opener.current.button.focus()
    opener.current = null
    setEditing(null)
  }

  const hasChecks = items.some(item => item.provisional_date)
  const selectedItem = hasChecks ? undefined : items.find(item => item.application_id === w.applicationId)
  const ordered = items
    .filter(item => item !== selectedItem)
    .sort((a, b) => {
      if (a.deadline && b.deadline) return Date.parse(a.deadline) - Date.parse(b.deadline)
      const left = a.provisional_date || a.deadline?.slice(0, 10)
      const right = b.provisional_date || b.deadline?.slice(0, 10)
      return left && right ? left.localeCompare(right) : left ? -1 : right ? 1 : 0
    })
  if (selectedItem) ordered.unshift(selectedItem)
  const sortDescription = items.length > 1
    ? hasChecks ? copy('Sorted by date, including dates to verify.', '按日期排序，包含待核实的日期。')
      : selectedItem ? t('当前申请置顶，其余按截止日期排序。') : t('按截止日期排序。')
    : undefined
  return <div className="page-content">
    {scholarships ? <Heading title={copy('Scholarship applications','奖学金申请')} description={sortDescription} /> : <>
      <h1 className="sr-only">{copy('Application plan','申请计划')}</h1>
      {sortDescription && <p className="section-description">{sortDescription}</p>}
    </>}
    {error && <div className="connection-notice" role="alert">
      <p>{t("暂时无法读取最新计划。")}{items.length > 0 && t(" 下方仍显示上次读取的计划。")}</p>
      <button type="button" className="outline-button" onClick={() => void load()}>{t("重新读取计划")}</button>
    </div>}
    {loading && data === null && <p role="status">{t("正在读取计划…")}</p>}
    {journey?.status === 'error' && <p role="alert">
      {copy('Could not load follow-ups.', '无法读取跟进日期。')}{' '}
      <button type="button" className="outline-button" onClick={journey.refresh}>{copy('Try again', '重试')}</button>
    </p>}
    <div className="plan-list">{ordered.map(item => {
      const selected = item.application_id === w.applicationId
      const progress = journey?.ongoing.find(app => app.application_id === item.application_id)
      const followUp = followUps.find(date => date.applicationId === item.application_id)
      const preparing = !journey || Boolean(progress && progress.version === item.version &&
        !progress.applicant_reported && progress.submission?.state !== 'outcome_unknown' &&
        (progress.stage === 'choose' || progress.stage === 'prepare'))
      return <article className={`plan-row ${styles.planRow}`} key={item.application_id} data-selected={selected}
        aria-label={applicationLabel(item.target, item.application_kind, item.scholarship_name)}>
        <span className="plan-date">
          {item.deadline ? <Deadline value={item.deadline} sourceChanged={item.deadline_needs_review}
            needsReview={item.deadline_source_needs_review} sourceTimezone={item.deadline_timezone}
            passed={item.deadline_passed}/> : item.provisional_date ? <>
              <time dateTime={item.provisional_date}><strong>{item.provisional_date}</strong></time>
              <small>{item.application_kind === 'scholarship'
                ? copy('Provisional funding date', '奖学金申请日期待核实')
                : copy('Provisional self-funded admission date', '自费入学申请日期待核实')}</small>
              <small>{copy('Verify the time and time zone with HIT.', '请向哈工大核实具体时间和时区。')}</small>
            </> : t("日期待核对")}
        </span>
        <span className="plan-marker" aria-hidden="true"><FileText size={14} /></span>
        <div className={styles.planTarget}>
          <h2><AcademicName value={item.target.institution || t("院校待确认")}/></h2>
          {selected && <span className="status-badge">{t("当前申请")}</span>}
          <p><AcademicName value={item.target.programme || t("项目待确认")}/> · {intakeLabel(item.target.intake)} · {applicationKindLabel(item.application_kind, label(item.scholarship_name))}</p>
          <p className={styles.planAction}>{label(applicationStatusText(item.next_action.description))}</p>
          {followUp && <p>{copy('Next follow-up', '下次跟进')} · <time dateTime={followUp.date}>{followUp.date}</time>
            {followUp.overdue && copy(' · Overdue', ' · 已逾期')}</p>}
          {item.blocker_count > 0 && <small className={styles.blockers}>{copy(item.blocker_count === 1 ? '1 blocker' : `${item.blocker_count} blockers`, `${item.blocker_count} 项待解决`)}</small>}
          <div className={styles.planActions}>
          <button type="button" className={`${preparing ? 'primary-button' : 'outline-button'} ${styles.openPlanRecord}`}
            aria-label={t("查看申请要求与材料：{0}", applicationLabel(item.target, item.application_kind, item.scholarship_name))}
            onClick={() => openApplication(item.application_id)}>
            {t("查看申请要求与材料")} <ArrowRight size={16} aria-hidden="true"/>
          </button>
          <ApplicationJourneyUpdate key={item.application_id} applicationId={item.application_id} onSaved={onJourneySaved}/>
          </div>
          <div className={styles.planDateActions}>
          {item.deadline_source
            ? <a className="plan-source" href={item.deadline_source} target="_blank" rel="noreferrer">{t("查看日期来源")}</a>
            : <a className="plan-source" href={item.target.candidate_url} target="_blank" rel="noreferrer">{t("核对官方项目页面")}</a>}
          <button type="button" className="outline-button" aria-expanded={editing === item.application_id}
            onClick={event => {
              if (editing === item.application_id) closeEditor(item.application_id)
              else {
                opener.current = {applicationId: item.application_id, button: event.currentTarget}
                setEditing(item.application_id)
              }
            }}>{item.provisional_date ? copy('Check this date', '核对日期') : item.deadline ? t("重新核对截止时间") : t("确认截止时间")}</button>
          {w.connection && <PlanCheckDate key={w.connection.mode} mode={w.connection.mode} applicationId={item.application_id}
            today={today} preparing={!journey || Boolean(progress && progress.stage !== 'waiting' && !progress.applicant_reported)}/>}
          </div>
          {editing === item.application_id && <ApplicationDeadlineForm applicationId={item.application_id} close={() => closeEditor(item.application_id)}
            confirmed={() => {
              closeEditor(item.application_id)
              void load()
              void w.refresh()
              onDeadlineConfirmed?.()
            }}/>}
        </div>
      </article>
    })}</div>
    {!loading && !error && !items.length && <div className="empty-state">
      {emptyContent??<><p>{t("还没有申请。")}</p>
      <button type="button" className="outline-button" onClick={onExplore}>{t("去探索大学")} <ArrowRight size={16} aria-hidden="true" /></button></>}
    </div>}
    <FundingPreparationList workspace={w}/>
  </div>
}

function Deadline({value, sourceChanged, needsReview, sourceTimezone, passed}: {
  value: string; sourceChanged: boolean; needsReview: boolean; sourceTimezone?: string | null; passed?: boolean
}) {
  const reminderZone = useReminderTimezone()
  const source = sourceTime(value, sourceTimezone)
  const local = source && reminderZone && reminderZone !== source.zone ? reminderTime(value, reminderZone) : null
  let status = t("已确认时间")
  if (sourceChanged) status = t("来源变化，需复核")
  else if (needsReview) status = t("记录时间，来源需核对")
  else if (passed ?? Date.parse(value) <= Date.now()) status = t("已过记录时间，需复核")
  return <>
    <time dateTime={value}><strong>{source?.date ?? value}</strong>
      {source && <small>{source.time} {source.zone || t("时区待核对")}</small>}
    </time>
    {local && <small>{currentLanguage() === 'en' ? 'Reminder time' : '提醒时间'} · {local}</small>}
    <small>{status}</small>
  </>
}
