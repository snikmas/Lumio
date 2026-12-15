'use client'

import {localizedLabels, t, currentLanguage} from '../lib/language'
import {useApplicationLabel, useWorkflowLabel, AcademicName} from '@/lib/academic-names'
import {useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent} from 'react'
import {ArrowRight, Check, ChevronDown, ChevronsRight, CircleHelp, Copy, Paperclip, Plus, Square} from 'lucide-react'
import CompanionArt from '@/components/companion-art'
import AnswerCitations from './answer-citations'
import AssistantReply from './assistant-reply'
import PreferenceReceipt, {preferenceProposal} from './preference-receipt'
import {ASSISTANT_NAME} from '@/lib/branding'
import {assistantRecoveryMessage} from '@/lib/assistant-actions'
import {chatDate, messageTime} from '@/lib/assistant-history'
import AssistantTurnProgress from './assistant-turn-progress'
import {selectedAwardName} from '@/lib/application-label'
import {modelChoice, reasoningLabel, type ChatSummary, type PortalReviewReference} from '@/lib/workspace-api'
import type {WorkspacePage} from '@/lib/use-workspace-navigation'
import {DEFAULT_AVATAR, type AssistantAvatar} from '@/lib/assistant-avatars'
import type {HomeJourneyApplication} from '@/lib/home-journey'
import type {Workspace} from '@/lib/use-workspace'
import {ASSISTANT_DEFAULT_WIDTH, ASSISTANT_MIN_WIDTH, type AssistantLayout} from './workspace-layout'
import styles from './agent-chat-panel.module.css'
import presentation from './pen-workspace.module.css'

type Props = {
  page?: WorkspacePage
  funding?: boolean
  avatar: AssistantAvatar
  workspace: Workspace
  journeyApplications: readonly HomeJourneyApplication[]
  open: boolean
  viewedApplicationId?: string | null
  viewedApplicationKey?: string
  onOpenChange: (open: boolean) => void
  layout: AssistantLayout
  onOpenApplication: (applicationId: string, portalReview?:PortalReviewReference) => void
  onOpenResearch: (jobId: string) => boolean
  onOpenSettings?: () => boolean
  onOpenCatalogue?: () => boolean
  onAttach?: () => void
}

const suggestions:Partial<Record<WorkspacePage, [string,string][]>>={
  '写作': [
    ['How can I structure a personal statement?', '如何组织个人陈述？'],
    ['Help me turn an experience into a specific example', '帮我把一段经历写成具体的例子'],
    ['What should I check before sharing a draft?', '分享草稿前需要核对什么？'],
  ],
  '我的资料': [
    ['Which profile facts matter for matching?', '哪些个人资料对项目匹配很重要？'],
    ['How should I explain my grading scale?', '如何说明我的评分制度？'],
    ['Which experiences should I include?', '我应该填写哪些经历？'],
  ],
  '文档': [
    ['How can I organise evidence for several applications?', '怎样为多份申请整理证明材料？'],
    ['What should I check on my transcript?', '需要核对成绩单的哪些内容？'],
  ],
  '审阅': [
    ['How should I prioritise feedback?', '如何确定修改意见的优先级？'],
    ['How can I check whether a claim needs evidence?', '怎么判断哪些内容需要证明材料？'],
  ],
}
function starterQuestions(page?:WorkspacePage,funding?:boolean){
  const choices=funding?[
    ['What can a scholarship leave uncovered?', '奖学金可能不包含哪些费用？'],
    ['How do I check funding eligibility?', '怎么核实奖学金申请资格？'],
    ['Help me compare two awards', '帮我比较两个奖学金项目'],
  ]:(page&&suggestions[page])??[
    ['What should I do next?', '我下一步该做什么？'],
    ['Compare the courses I saved', '对比我收藏的项目'],
    ['Which deadline is closest?', '最近的截止日期是哪个？'],
  ]
  return choices.map(pair=>pair[currentLanguage()==='en'?0:1])
}

const preferenceReplies = localizedLabels({cancelled: '已取消偏好变更。', forgotten: '已忘记选中的偏好。', saved: '偏好已保存。'})

export default function AgentChatPanel({page,funding,avatar, workspace: w, open, onOpenChange, layout, viewedApplicationId, viewedApplicationKey, onOpenApplication, onOpenResearch, onOpenSettings, onOpenCatalogue, onAttach}: Props) {
  const applicationLabel = useApplicationLabel()
  const workflowLabel = useWorkflowLabel()
  const {width, compact, resizable, maxWidth, setWidth} = layout
  const [resizing, setResizing] = useState(false)
  const [changingTarget, setChangingTarget] = useState(false)
  const historyMenu = useRef<HTMLDetailsElement>(null)
  const [savingRoute, setSavingRoute] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<{id: string; ok: boolean} | null>(null)
  const panel = useRef<HTMLElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const declineButton = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const modelMenu = useRef<HTMLDetailsElement>(null)
  const followMessages = useRef(true)
  const selectedId = w.chat?.selected_application_id
  const selected = w.applications.find(app => app.application_id === selectedId)
  const labelFor = (application: Workspace['applications'][number]) =>
    applicationLabel(application.draft.target, application.draft.application_kind, selectedAwardName(application.draft))
  const selectedLabel = selected && labelFor(selected)
  const viewed=w.applications.find(app=>app.application_id===viewedApplicationId)
  const viewedLabel=viewed&&labelFor(viewed)
  const viewKey=`${viewedApplicationKey??viewedApplicationId}:${open}`
  const viewGeneration=useRef(0)
  useLayoutEffect(()=>{
    viewGeneration.current++
    return()=>{viewGeneration.current++}
  },[viewKey])
  const historyRows = ([...w.chats, ...w.assistantUnlistedDraftChats] as Pick<ChatSummary, 'session_id' | 'title' | 'selected_application_id' | 'updated_at' | 'created_at'>[])
    .filter((chat, i, rows) => rows.findIndex(item => item.session_id === chat.session_id) === i)
    .sort((a, b) => (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || ''))
  const task = w.chat?.workflow_summary
  const matchingJob = task && !w.chat?.workflow_selection_required ? w.research.jobs.find(job =>
    job.chat_id === w.chat?.session_id && job.workflow_id === task.workflow_id &&
    job.workflow_revision === job.current_workflow_revision && job.workflow_revision === task.workflow_revision &&
    (task.phase !== 'preview_ready' || job.state === 'completed')
  ) : undefined
  const recordedRoute = w.chat?.route ?? w.chats.find(chat => chat.session_id === w.chatId)?.route
  const route = w.chatId ? recordedRoute : w.aiSettings?.route ?? w.connection?.route
  const model = modelChoice(w.aiSettings, route)
  const offline = route === 'fixture'
  const choices = w.aiSettings?.choices ?? []
  const chatSwitchBlocked = w.busy || w.uncertain || w.chatControlBusy || w.assistantReadbackRequired || Boolean(w.assistantApproval)
  const targetBlocked = chatSwitchBlocked || w.pendingTurn
  const blocked = !w.connection || Boolean(w.chatId && !w.chat) || w.busy || w.uncertain || w.pendingTurn ||
    w.chatControlBusy || Boolean(w.assistantApproval) || w.assistantReadbackRequired
  const showStop = w.canStopAssistant
  const showCancelWork = Boolean(w.chatId && (showStop || w.research.jobs.some(job =>
    job.chat_id === w.chatId && job.allowed_actions.includes('cancel')
  )))
  const showRevoke = (showCancelWork || w.uncertain) && w.assistantMayHaveConsent && route !== 'fixture'
  const needsWorkflowChoice = Boolean(w.chat?.workflow_selection_required && w.chat.workflows.length)
  const workflowTarget = needsWorkflowChoice
    ? t("请明确选择准备任务")
    : workflowLabel(task?.label)
  const targetLabel = selectedLabel || workflowTarget
  const savedId = task?.result_application_id || w.chat?.preparation?.data?.application_id
  const chatFailure = w.chat?.error_code
  const error = w.assistantError || ((!w.uncertain || w.assistantUncertain) && !w.backgroundReadFailed && w.error) || t(assistantRecoveryMessage(chatFailure) || '')
  const approvalOpen = Boolean(w.assistantApproval)
  const lastHuman = w.chat?.messages.findLastIndex(item => item.role === 'human') ?? -1
  const activeProposal = w.chat?.messages.findLastIndex((item, i) => i > lastHuman && Boolean(preferenceProposal(item))) ?? -1

  async function copyMessage(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus({id, ok: true})
    } catch {
      setCopyStatus({id, ok: false})
    }
  }

  useEffect(() => {
    if (!copyStatus) return
    const timer = setTimeout(() => setCopyStatus(null), 2500)
    return () => clearTimeout(timer)
  }, [copyStatus])

  useEffect(() => {
    if (!open) return
    function dismissMenus(event: PointerEvent) {
      for (const menu of [historyMenu.current, modelMenu.current]) {
        if (menu?.open && !menu.contains(event.target as Node)) menu.open = false
      }
    }
    document.addEventListener('pointerdown', dismissMenus)
    return () => document.removeEventListener('pointerdown', dismissMenus)
  }, [open])

  useEffect(() => {
    setChangingTarget(false)
    followMessages.current = true
  }, [w.chatId])
  useEffect(() => {
    const frame = open ? requestAnimationFrame(() => panel.current?.focus()) : null
    if (!open) {
      setResizing(false)
      if (modelMenu.current) modelMenu.current.open = false
      if (historyMenu.current) historyMenu.current.open = false
      setChangingTarget(false)
    }
    return () => {if (frame !== null) cancelAnimationFrame(frame)}
  }, [open])
  useEffect(() => {
    if (!open || !compact) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus()
    return () => {document.body.style.overflow = previousOverflow}
  }, [open, compact])
  useEffect(() => {
    if (open && followMessages.current && transcript.current) {
      transcript.current.scrollTop = w.chat?.messages.length || error || w.assistantStatus || w.assistantUncertain ? transcript.current.scrollHeight : 0
    }
  }, [open, viewKey, w.chat?.messages.length, w.busy, w.assistantStatus, w.assistantUncertain, error])
  useEffect(() => {
    if (open && approvalOpen && !w.busy) {
      if (modelMenu.current) modelMenu.current.open = false
      if (historyMenu.current) historyMenu.current.open = false
      declineButton.current?.focus()
    }
  }, [open, approvalOpen, w.busy])
  useEffect(() => {
    if (!open && approvalOpen) w.declineAssistant()
  }, [open, approvalOpen])
  function closePanel() {
    viewGeneration.current++
    w.declineAssistant()
    onOpenChange(false)
  }

  function decline() {
    w.declineAssistant()
    composer.current?.focus()
  }

  function resizeFromKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    setWidth(event.key === 'Home' ? ASSISTANT_MIN_WIDTH : event.key === 'End' ? maxWidth : width + (event.key === 'ArrowLeft' ? 24 : -24))
  }

  function panelKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      const menu = [modelMenu.current, historyMenu.current].find(item => item?.open)
      if (approvalOpen) decline()
      else if (menu) {
        menu.open = false
        menu.querySelector('summary')?.focus()
      } else closePanel()
    }
    if (!compact || event.key !== 'Tab') return
    const items = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,a[href],[role=separator]') || [])]
      .filter(item => item.getClientRects().length > 0)
    if (!items.length) return
    const first = items[0], last = items[items.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  async function submitMessage(text: string, fromDraft = false) {
    if (blocked || !text.trim()) return
    if (modelMenu.current) modelMenu.current.open = false
    if (historyMenu.current) historyMenu.current.open = false
    followMessages.current = true
    w.sendAssistantMessage(text, fromDraft)
  }

  async function saveDefaultModel(nextRoute: string) {
    const settings = w.aiSettings
    if (!settings || savingRoute || chatSwitchBlocked || approvalOpen || nextRoute === settings.route ||
      !choices.some(choice => choice.route === nextRoute && choice.selectable)) return
    setSavingRoute(nextRoute)
    try {
      await w.saveAiSettings(nextRoute, settings.version)
    } finally {
      setSavingRoute(null)
    }
  }

  function modelMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    if (!items.length) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next].focus()
  }

  async function changeTarget(value: string) {
    const [kind, ...identifier] = value.split(':')
    const id = identifier.join(':')
    if (!id) return
    w.declineAssistant()
    const success = kind === 'workflow'
      ? await w.action('preparation', {preparation_operation: 'activate', arguments: {selector: id}})
      : await w.action('select', {application_id: id})
    if (success) setChangingTarget(false)
  }

  function openSettings(event: MouseEvent<HTMLButtonElement>) {
    if (!onOpenSettings?.()) {
      event.currentTarget.focus({preventScroll: true})
      return
    }
    w.declineAssistant()
    if (modelMenu.current) modelMenu.current.open = false
  }

  return <>
    {open && compact && <button className="assistant-backdrop" onClick={closePanel} aria-label={t("关闭 {0} 助手", t(ASSISTANT_NAME))} tabIndex={-1}/>}
    <aside id="agent-chat-panel" className={`assistant-panel ${open ? 'assistant-panel-open' : ''} ${resizing ? 'assistant-panel-resizing' : ''}`}
      ref={panel} tabIndex={-1} role={compact ? 'dialog' : 'complementary'} aria-modal={open && compact ? true : undefined}
      aria-label={t(ASSISTANT_NAME)} aria-hidden={!open} inert={!open} onKeyDown={panelKeyDown}
      onTransitionEnd={event => {
        if (open && compact && event.target === event.currentTarget && event.propertyName === 'transform' && !event.currentTarget.contains(document.activeElement)) event.currentTarget.focus()
      }}>
      {open && resizable && <div className="assistant-resize-handle" role="separator"
        aria-label={t("调整 {0} 对话宽度；方向键调整，Home 最窄，End 最宽", t(ASSISTANT_NAME))}
        aria-orientation="vertical" aria-controls="agent-chat-panel" aria-valuemin={ASSISTANT_MIN_WIDTH} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0}
        onDoubleClick={() => setWidth(ASSISTANT_DEFAULT_WIDTH)} onKeyDown={resizeFromKeyboard} onPointerDown={event => {
          if (event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          event.preventDefault()
          setResizing(true)
        }} onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(window.innerWidth - event.clientX)
        }} onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          setResizing(false)
        }} onPointerCancel={() => setResizing(false)} onLostPointerCapture={() => setResizing(false)}/>}

      <header className={`assistant-header ${styles.header}`}>
        <div className={`assistant-identity ${styles.identity}`}>
          <CompanionArt avatar={avatar} className="assistant-avatar"/>
          <div className={styles.identityCopy}>
            <strong>{t(ASSISTANT_NAME)}</strong>
            <small>{currentLanguage()==='en'?'Application assistant':'申请助手'}</small>
          </div>
        </div>
        <button className={`assistant-icon-button ${styles.collapse}`} onClick={closePanel}
          aria-label={t("收起 {0} 助手", t(ASSISTANT_NAME))}><ChevronsRight aria-hidden size={18}/></button>
      </header>

      <div className={`assistant-session ${styles.session}`}>
        <div className={styles.toolbar}>
          <button type="button" className={styles.newChat} disabled={targetBlocked||!w.canCreateChat}
            onClick={() => {
              if (historyMenu.current) historyMenu.current.open = false
              if (modelMenu.current) modelMenu.current.open = false
                      void w.newChat()
            }} aria-label={t("开始新对话")}><Plus aria-hidden size={16}/>{t("新对话")}</button>
          <details ref={historyMenu} onToggle={event => {
            if (event.currentTarget.open && modelMenu.current) modelMenu.current.open = false
          }}>
            <summary>{t("历史")}<ChevronDown aria-hidden size={14}/></summary>
            <div className={styles.historyPopover} aria-label={t("对话历史")}>
              <div className={styles.historyHeading}>{t("最近对话")}</div>
              {historyRows.length === 0 && <p className={styles.historyEmpty}>{t("你的对话将显示在这里。")}</p>}
              <div className={styles.historyList}>
                {historyRows.map(chat => <button type="button" key={chat.session_id}
                  data-chat-id={chat.session_id} className={styles.historyRow} aria-current={chat.session_id === w.chatId ? 'true' : undefined}
                  disabled={chatSwitchBlocked} onClick={() => {
                    w.selectChat(chat.session_id)
                    if (historyMenu.current) historyMenu.current.open = false
                    composer.current?.focus()
                  }}>
                  <span className={styles.historyTitle}>{chat.title || t("新对话")}</span>
                  <span className={styles.historyMeta}>
                    <span>{chatDate(chat.updated_at || chat.created_at)}</span>
                    <span>{messageTime(chat.updated_at || chat.created_at)}</span>
                    {w.assistantDrafts[chat.session_id]?.trim() && <span className={styles.draftBadge}>{t("草稿")}</span>}
                  </span>
                </button>)}
              </div>
              {w.chatId && w.assistantDrafts['']?.trim() && <button type="button" className={styles.historyRow}
                disabled={chatSwitchBlocked} onClick={() => {
                  w.selectChat(null)
                  if (historyMenu.current) historyMenu.current.open = false
                  composer.current?.focus()
                }}>{t("未发送的草稿")}</button>}
            </div>
          </details>
          <details className={styles.models} ref={modelMenu} onToggle={event => {
            if (event.currentTarget.open && historyMenu.current) historyMenu.current.open = false
          }}>
            <summary title={t("选择新对话的模型")} aria-label={offline?t("连接模型"):undefined}>
              <span className={`${styles.modelDot} ${!offline && model ? styles.modelConnected : ''}`} aria-hidden/><span>{!offline && model ? t(model.model_label) : t("模型")}</span><ChevronDown aria-hidden size={14}/>
            </summary>
            <div className={styles.modelPopover} onKeyDown={modelMenuKeyDown} aria-busy={Boolean(savingRoute)}>
              <div className={styles.modelHeading}>{t("新建对话")}</div>
              <div className={styles.modelChoices} role="group" aria-label={t("新对话默认模型")}>
                {choices.filter(choice => choice.selectable || choice.route === route || choice.route === w.aiSettings?.route).map(choice =>
                  <button type="button" key={choice.route} className={styles.modelRow} data-model-route={choice.route}
                    aria-pressed={choice.route === w.aiSettings?.route}
                    disabled={!choice.selectable || chatSwitchBlocked || approvalOpen || Boolean(savingRoute)}
                    title={!choice.selectable ? t(choice.reason) : undefined}
                    onClick={() => void saveDefaultModel(choice.route)}>
                    <span className={styles.modelCopy}>
                      <span className={styles.modelProvider}>{t(choice.provider_label)}</span>
                      <span className={styles.modelName}>{t(choice.model_label)}</span>
                    </span>
                    <span className={styles.modelIndicators}>
                      {savingRoute === choice.route ? <span role="status">{t("保存中…")}</span> : <>
                        {choice.route === w.aiSettings?.route && <span className={styles.modelBadge}>{t("默认")}</span>}
                        {choice.route === route && <Check size={14} aria-label={t("当前")}/>}
                      </>}
                    </span>
                  </button>)}
              </div>
              {onOpenSettings && <button type="button" className={styles.modelSettings} onClick={openSettings}>{t("模型设置")}</button>}
            </div>
          </details>
        </div>
        {(targetLabel || w.chat) && <div className={`assistant-target ${styles.target}`}>
          {targetLabel && <span><strong className={selected ? 'assistant-selected-application' : undefined} title={targetLabel}>
            {targetLabel}
          </strong></span>}
          {w.chat && <button disabled={targetBlocked} onClick={() => setChangingTarget(!changingTarget)}
            aria-expanded={changingTarget} aria-controls="assistant-target-choice">{targetLabel ? t("更换") : t("选择工作目标")}</button>}
        </div>}
        {w.assistantReference && <div className="assistant-read-scope" aria-label={t("本次提问的目录参考")}>
          <span><small>{t("本次提问的目录参考 · 只读")}</small><strong><AcademicName value={w.assistantReference.label}/></strong></span>
          <button type="button" disabled={approvalOpen || w.busy || w.uncertain} onClick={() => w.setAssistantReference(null)}>{t("移除参考")}</button>
        </div>}
        {changingTarget && <div className={`assistant-target-choice ${styles.targetChoice}`} id="assistant-target-choice">
          <label htmlFor="assistant-target-select">{t("选择工作目标")}</label>
          <select id="assistant-target-select" value="" onChange={event => void changeTarget(event.target.value)} disabled={targetBlocked}>
            <option value="">{t("请选择项目或准备任务")}</option>
            {w.chat?.workflows.length ? <optgroup label={t("已保留的准备任务")}>{w.chat.workflows.map(item => <option key={item.workflow_id} value={`workflow:${item.workflow_id}`}>{workflowLabel(item.label)}</option>)}</optgroup> : null}
            {w.applications.length ? <optgroup label={t("已保存的申请")}>{w.applications.map(app => <option key={app.application_id} value={`application:${app.application_id}`}>
              {applicationLabel(app.draft.target, app.draft.application_kind, selectedAwardName(app.draft))}
            </option>)}</optgroup> : null}
          </select>
          {!w.chat?.workflows.length && !w.applications.length && <p>{t("还没有可选任务。请先到探索页面选择项目并开始准备。")}</p>}
        </div>}
      </div>
      {targetLabel&&<aside className={presentation.wrenPin} aria-label={currentLanguage()==='en'?'Current conversation context':'当前对话上下文'}>
        <b>{currentLanguage()==='en'?'on this conversation’s desk':'当前对话中的工作'}</b><p>{targetLabel}</p>
        <small>{currentLanguage()==='en'?'Browsing another page does not change this chat’s selected application.':'浏览其他页面不会改变此对话选择的申请。'}</small>
      </aside>}

      <section className={`assistant-messages ${styles.messages}`} ref={transcript} aria-live="polite" aria-label={t("聊天记录")} onScroll={event => {
        const el = event.currentTarget
        followMessages.current = !w.chat?.messages.length || el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}>
        {!w.chat?.messages.length&&!w.busy&&<div className={presentation.wrenWelcome}>
          <img className={styles.deskArt} src="/ember/wren.svg" alt="" width="260" height="154"/>
          <div className={styles.greeting}>
            {avatar!==DEFAULT_AVATAR&&<CompanionArt avatar={avatar} className="assistant-welcome-avatar"/>}
            <h2>{currentLanguage()==='en'?'A little room to think.':'留一点思考的空间。'}</h2>
          </div>
          <p>{currentLanguage()==='en'?'Ask about a programme, a requirement or your next step. Choose the application in this chat before using its records.':'你可以问项目、要求或下一步。在对话中选择申请后，再使用其记录。'}</p>
          <p>{offline?(currentLanguage()==='en'?'Offline sample workspace. Replies are not live advice.':'当前为离线样例，回复不是实时建议。'):(currentLanguage()==='en'?'Cloud messages need your approval. Original documents stay on this device.':'云端消息需要你的授权，文档原件保留在本机。')}</p>
          <div className="assistant-suggestions" role="group" aria-label={currentLanguage()==='en'?'Starter questions':'可以这样开始'}>
            {starterQuestions(page,funding).map(prompt =>
              <button type="button" key={prompt} disabled={blocked || w.busy} onClick={() => void submitMessage(prompt)}>
                <span>{prompt}</span><ArrowRight size={13} aria-hidden/>
              </button>)}
          </div>
        </div>}
        {needsWorkflowChoice && <p className="connection-notice" role="status">{t("请用上方「更换」明确选择准备任务，再继续准备或保存。已选申请的记录仍可查看。")}</p>}
        {w.chat?.messages.map((item, i, messages) => {
          const proposal = item.role === 'tool' ? preferenceProposal(item) : null
          if (proposal) {
            const args = {token: proposal.token, proposal_message_id: item.id}
            return <PreferenceReceipt key={item.id || i} proposal={proposal}
              active={i === activeProposal && (!item.preference_review_status || item.preference_review_status === 'pending')}
              status={item.preference_review_status}
              blocked={blocked || !item.id}
              onConfirm={() => w.action('confirm_preference', {arguments: args})}
              onDismiss={() => w.action('dismiss_preference', {arguments: args})}/>
          }
          if (item.role === 'tool') return null
          if (item.preference_reply === 'proposal' && i > 0 && preferenceProposal(messages[i - 1])) return null
          const localizedReply = item.preference_reply && item.preference_reply !== 'proposal' && preferenceReplies[item.preference_reply]
          const display = localizedReply || (currentLanguage() !== 'en' && item.display_text) || (item.role === 'human' && /^confirm preference [a-f0-9]{20}$/.test(item.text)
            ? t("确认保存偏好变更") : item.role === 'human' && item.text === 'cancel preference change' ? t("暂不保存偏好变更") : item.text
          )
          const messageKey = `${w.chatId}:${item.id || i}`
          const sentTime = messageTime(item.created_at)
          const answerJobId = item.role === 'ai' ? item.research_job_id : undefined
          return <article className={`assistant-message ${item.role === 'human' ? 'assistant-message-user' : 'assistant-message-agent'}`} key={item.id || i}>
            {item.role !== 'human' && <><CompanionArt avatar={avatar} className="assistant-message-avatar"/><span className="sr-only">{t(ASSISTANT_NAME)}：</span></>}
            <div className="assistant-message-body">
              {item.role === 'ai' && <div className={styles.messageLabel}>{t(ASSISTANT_NAME)}</div>}
              {item.role === 'ai'
                ? <AssistantReply text={display} original={currentLanguage() !== 'en' && item.display_text ? item.text : undefined} citations={item.citations}/>
                : <p>{display}</p>}
              {item.role === 'ai' && <>
                <AnswerCitations citations={item.citations}/>
                {answerJobId && <button type="button" className="outline-button" onClick={() => onOpenResearch(answerJobId)}>{t("打开此回复中的研究")}</button>}
                {item.portal_review && <button type="button" className="outline-button"
                  disabled={targetBlocked || selectedId!==item.portal_review.application_id}
                  onClick={()=>onOpenApplication(item.portal_review!.application_id,item.portal_review)}>
                  {currentLanguage()==='en'?'Open saved portal review':'打开已保存的门户准备审阅'}
                </button>}
              </>}
              <div className={styles.messageMeta}>
                {sentTime && <time dateTime={item.created_at} title={chatDate(item.created_at)}>{sentTime}</time>}
                <button type="button" className={styles.copyButton} aria-label={copyStatus?.id === messageKey && copyStatus.ok ? t("已复制") : t("复制消息")}
                  title={t("复制消息")} onClick={() => void copyMessage(messageKey, display)}>
                  {copyStatus?.id === messageKey && copyStatus.ok ? <Check aria-hidden size={14}/> : <Copy aria-hidden size={14}/>}
                </button>
                {copyStatus?.id === messageKey && <span role="status">{copyStatus.ok ? t("已复制") : t("无法复制，请选中文字后复制。")}</span>}
              </div>
            </div>
          </article>
        })}
        {task?.phase === 'preview_ready' && <p className="assistant-preview-status" role="status">{t("预览尚未保存。")}{matchingJob ? t("请检查要求，再确认保存申请。") : t("请在探索页面检查要求后，确认保存申请。")}</p>}
        {matchingJob && <div className="assistant-outcome"><button className="outline-button" onClick={() => onOpenResearch(matchingJob.job_id)}>{matchingJob.state === 'completed' ? t("查看这项研究预览") : t("查看这项研究")}</button></div>}
        {savedId && <div className="assistant-outcome"><strong>{t("已保存申请")}</strong><button className="outline-button" onClick={() => onOpenApplication(savedId)}>{t("查看已保存的申请")}</button></div>}
        {viewed&&viewedLabel&&<section className="connection-notice" aria-label={currentLanguage()==='en'?'Viewed application — new conversation choice':'正在查看的申请 — 新对话选择'}>
          <p>{currentLanguage()==='en'?'Starting a new conversation leaves the current chat, its draft and approval unchanged.':'新建对话不会更改当前对话、草稿或授权。'}</p>
          <button type="button" className="outline-button" disabled={targetBlocked||!w.canCreateChat} onClick={()=>{
            const id=viewed.application_id
            const generation=viewGeneration.current
            void w.newChat(id,()=>viewGeneration.current===generation)
          }}>{currentLanguage()==='en'?`New chat about ${viewedLabel}`:`新建关于${viewedLabel}的对话`}</button>
        </section>}
        {w.busy && <div className="assistant-typing" role="status"><span className="loading-dot"/><span>{t("正在处理请求…")}</span></div>}
        {w.assistantStatus && <p className="connection-notice" role="status">{w.assistantStatus}</p>}
        {error && <div className="assistant-error" role="alert"><CircleHelp size={18}/><span>{error}</span></div>}
        {w.assistantUncertain && w.assistantDraft && <p className="section-description">{t("草稿保留在当前页面。刷新后需重新输入。")}</p>}
        {chatFailure && !error && <p className="connection-notice">{t("未完成的工作已保留。请检查对话记录。")}</p>}
        {w.chat?.turn_progress&&(w.pendingTurn||chatFailure||error||w.assistantUncertain)&&<AssistantTurnProgress progress={w.chat.turn_progress} english={currentLanguage()==='en'} running={w.chat.status==='running'}/>}
        {w.chatCreationPending&&<div className="connection-notice"><p>{currentLanguage()==='en'?'A conversation was being opened. Recover that same conversation before starting another. Its application and draft are retained; model consent is separate.':'上次打开对话尚未完成。请恢复同一对话；申请与草稿已保留，模型授权仍需单独确认。'}</p><button className="outline-button" disabled={w.busy||w.chatControlBusy} onClick={()=>void w.recoverChatCreation()}>{currentLanguage()==='en'?'Recover conversation':'恢复对话'}</button><button className="outline-button" disabled={w.busy||w.chatControlBusy} onClick={w.acknowledge}>{currentLanguage()==='en'?'Leave this recovery':'结束此次恢复'}</button></div>}
        {(w.assistantUncertain||w.assistantReadbackRequired||w.chat?.actions.some(action=>action.state==='pending'))&&<p className="connection-notice">{currentLanguage()==='en'?'Your request is being checked. Read the retained results before repeating an action.':'正在核对请求。请先查看保留结果，再决定是否重复操作。'}</p>}
        {(w.assistantUncertain || w.pendingTurn || chatFailure || error || w.assistantReadbackRequired) && <div className="action-row assistant-recovery">
          <button className="outline-button" onClick={() => void w.checkAssistantRecords()}>{t("检查保留记录")}</button>
          {!!w.chat?.pending.length && <button className="outline-button" disabled={w.busy || w.uncertain || w.chatControlBusy || approvalOpen || w.assistantReadbackRequired} onClick={w.continueAssistant}>{t("明确继续")}</button>}
          {w.assistantUncertain && <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={() => void w.retry()}>{t("重试同一请求")}</button>}
          {(w.assistantUncertain || w.assistantReadbackRequired) && <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={w.acknowledge}>{t("已检查记录，结束重试")}</button>}
          {error && onOpenSettings && <button className="outline-button" onClick={openSettings}>{t("打开模型设置")}</button>}
          {onOpenCatalogue&&<button type="button" className="outline-button" onClick={()=>onOpenCatalogue()}>{currentLanguage()==='en'?'Browse catalogue directly':'直接浏览目录'}</button>}
        </div>}
      </section>

      {approvalOpen && <section className={`consent-notice ${styles.consent}`} aria-labelledby="assistant-consent-title">
        <strong id="assistant-consent-title">{t("允许本次对话使用云端模型？")}</strong>
        {targetLabel&&<p>{currentLanguage()==='en'?'Selected task for this approval: ':'本次授权的已选任务：'}{targetLabel}</p>}
        <p>{t("本对话的消息、工具结果、已保存的申请偏好及已选择的申请任务信息将发送给")} {(model && t(model.provider_label)) ?? route}{t("。文档原件保留在本机。")}</p>
        {w.assistantApprovalReference && <p>{t("本次还将发送项目「")}<AcademicName value={w.assistantApprovalReference.label}/>{t("」的目录参考与所选筛选条件。")}</p>}
        <p className={styles.consentRoute}>{(model && t(model.model_label)) ?? route}{model?.reasoning && t(" · 推理强度{0}", reasoningLabel(model.reasoning))}</p>
        <div className={styles.consentActions}>
          <button className="outline-button" ref={declineButton} onClick={decline}>{t("暂不发送")}</button>
          <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={w.approveAssistant}>
            {w.assistantApproval === 'consent' ? t("允许云端处理") : w.assistantApproval === 'continue' ? t("允许并继续") : t("允许并发送")}
          </button>
        </div>
      </section>}

      {(showStop || showCancelWork || showRevoke) && <div className={styles.turnControls}>
        {showStop && <button type="button" className="assistant-stop" disabled={w.chatControlBusy} onClick={() => void w.stop()}><Square aria-hidden size={16}/>{t("停止生成")}</button>}
        {showCancelWork && <button type="button" className={styles.revoke} disabled={w.chatControlBusy} onClick={() => void w.cancelWork()}>{t("取消此对话全部工作")}{route !== 'fixture' && t("并撤销授权")}</button>}
        {showRevoke && <button type="button" className={styles.revoke} disabled={w.chatControlBusy} onClick={() => void w.consent(false)}>{t("撤销此对话授权")}</button>}
      </div>}
      <form className={`assistant-composer ${styles.composer}`} ref={form} onSubmit={event => {
        event.preventDefault()
        void submitMessage(w.assistantDraft, true)
      }}>
        <label className="sr-only" htmlFor="assistant-input">{t("给{0}发送消息", t(ASSISTANT_NAME))}</label>
        <textarea data-paper-field id="assistant-input" ref={composer} value={w.assistantDraft} onChange={event => w.setAssistantDraft(event.target.value)}
          readOnly={approvalOpen || w.busy || w.uncertain} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              form.current?.requestSubmit()
            }
          }} placeholder={currentLanguage()==='en'?'Ask about this page':'询问这个页面'} rows={2} maxLength={20000}/>
        <div className={styles.composerActions}>
          <button type="button" className={styles.attach} disabled={!onAttach}
            title={currentLanguage()==='en'?'Add a document in Documents':'在文档页添加材料'}
            onClick={()=>onAttach?.()}><Paperclip aria-hidden size={15}/><span>{currentLanguage()==='en'?'Attach':'添加材料'}</span></button>
          <button type="submit" className={`assistant-send ${styles.send}`} disabled={blocked || !w.assistantDraft.trim()} aria-label={t("发送消息")}>{currentLanguage()==='en'?'Send':'发送'}</button>
        </div>
      </form>
    </aside>
  </>
}
