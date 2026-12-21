'use client'

import {localizedLabels, t, currentLanguage} from '../lib/language'
import {useApplicationLabel, useWorkflowLabel, AcademicName} from '@/lib/academic-names'
import {useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent} from 'react'
import {ArrowRight, Check, ChevronsRight, CircleHelp, Copy, History, Settings2, Square, SquarePen} from 'lucide-react'
import CompanionArt from '@/components/companion-art'
import AnswerCitations from './answer-citations'
import ReviewHistory from './review-history'
import AssistantReply from './assistant-reply'
import LocalChangeReview from './local-change-review'
import PreferenceReceipt, {preferenceProposal} from './preference-receipt'
import {ASSISTANT_NAME} from '@/lib/branding'
import {assistantRecoveryMessage} from '@/lib/assistant-actions'
import {chatDate, messageTime} from '@/lib/assistant-history'
import AssistantTurnProgress from './assistant-turn-progress'
import {selectedAwardName} from '@/lib/application-label'
import {modelChoice, reasoningLabel, type ChatSummary, type ExploreFilters, type PortalReviewReference} from '@/lib/workspace-api'
import type {ApplicationForm, WorkspacePage} from '@/lib/use-workspace-navigation'
import type {AssistantAvatar} from '@/lib/assistant-avatars'
import type {HomeJourneyApplication} from '@/lib/home-journey'
import type {Workspace} from '@/lib/use-workspace'
import {ASSISTANT_DEFAULT_WIDTH, ASSISTANT_MIN_WIDTH, type AssistantLayout} from './workspace-layout'
import styles from './agent-chat-panel.module.css'
import WrenTarget from './wren-target'
import WrenComposer from './wren-composer'

type Props = {
  page?: WorkspacePage
  stepTopic?: string
  onDismissTopic?: () => void
  funding?: boolean
  avatar: AssistantAvatar
  workspace: Workspace
  journeyApplications: readonly HomeJourneyApplication[]
  open: boolean
  focusRequest?: {target: 'panel' | 'composer'}
  viewedApplicationId?: string | null
  viewedApplicationKey?: string
  onOpenChange: (open: boolean) => void
  layout: AssistantLayout
  onOpenForm: (applicationId: string, kind: ApplicationForm) => void
  onOpenApplication: (applicationId: string, portalReview?:PortalReviewReference) => void
  onOpenResearch: (jobId: string) => boolean
  onOpenSettings?: () => boolean
  onOpenCatalogue?: (filters?: ExploreFilters) => boolean
  onOpenRecovery?: () => boolean
}

const suggestions: Partial<Record<WorkspacePage, [string, string]>> = {
  '写作': ['How can I structure a personal statement?', '如何组织个人陈述？'],
  '我的资料': ['Which profile facts matter for matching?', '哪些个人资料对项目匹配很重要？'],
  '文档': ['What should I check on my transcript?', '需要核对成绩单的哪些内容？'],
  '审阅': ['How should I prioritise feedback?', '如何确定修改意见的优先级？'],
  '探索': ['How do I compare two programmes?', '怎么对比两个项目？'],
  '收藏': ['Compare the courses I saved', '对比我收藏的项目'],
  '申请': ['Which deadline is closest?', '最近的截止日期是哪个？'],
}

function starterQuestion(page?: WorkspacePage, funding?: boolean) {
  const pair = funding ? ['How do I check funding eligibility?', '怎么核实奖学金申请资格？']
    : (page && suggestions[page]) ?? ['What should I do next?', '我下一步该做什么？']
  return pair[currentLanguage() === 'en' ? 0 : 1]
}

const preferenceReplies = localizedLabels({cancelled: '已取消偏好变更。', forgotten: '已忘记选中的偏好。', saved: '偏好已保存。'})

export default function AgentChatPanel({page,stepTopic,onDismissTopic,funding,avatar, workspace: w, open, focusRequest, onOpenChange, layout, viewedApplicationId, viewedApplicationKey, onOpenForm, onOpenApplication, onOpenResearch, onOpenSettings, onOpenCatalogue, onOpenRecovery}: Props) {
  const applicationLabel = useApplicationLabel()
  const workflowLabel = useWorkflowLabel()
  const {width, compact, resizable, maxWidth, setWidth} = layout
  const [resizing, setResizing] = useState(false)
  const historyMenu = useRef<HTMLDetailsElement>(null)
  const [copyStatus, setCopyStatus] = useState<{id: string; ok: boolean} | null>(null)
  const panel = useRef<HTMLElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const declineButton = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const latestResults = useRef<HTMLElement>(null)
  const automaticPosition = useRef<number | null>(null)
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
  const task = w.chat?.workflow_selection_required ? null : w.chat?.workflow_summary
  const matchingJob = task ? w.research.jobs.find(job =>
    job.chat_id === w.chat?.session_id && job.workflow_id === task.workflow_id &&
    job.workflow_revision === job.current_workflow_revision && job.workflow_revision === task.workflow_revision &&
    (task.phase !== 'preview_ready' || job.state === 'completed')
  ) : undefined
  const recordedRoute = w.chat?.route ?? w.chats.find(chat => chat.session_id === w.chatId)?.route
  const route = w.chatId ? recordedRoute : w.aiSettings?.route ?? w.connection?.route
  const model = modelChoice(w.aiSettings, route)
  const offline = route === 'fixture'
  const prompt = starterQuestion(page, funding)
  const chatSwitchBlocked = w.busy || w.uncertain || w.chatControlBusy || w.assistantReadbackRequired || Boolean(w.assistantApproval)
  const targetBlocked = chatSwitchBlocked || w.pendingTurn
  const blocked = !w.connection || Boolean(w.chatId && !w.chat) || w.busy || w.uncertain || w.pendingTurn ||
    w.chatControlBusy || Boolean(w.assistantApproval) || w.assistantReadbackRequired
  const showStop = w.canStopAssistant
  const showCancelWork = Boolean(w.chatId && (showStop || w.research.jobs.some(job =>
    job.chat_id === w.chatId && job.allowed_actions.includes('cancel')
  )))
  const showRevoke = (showCancelWork || w.uncertain) && w.assistantMayHaveConsent && route !== 'fixture'
  const targetLabel = selectedLabel || workflowLabel(task?.label)
  const savedId = !w.chat?.workflow_selection_required && (task?.result_application_id || w.chat?.preparation?.data?.application_id)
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
    function dismissMenus(event: Event) {
      const menu = historyMenu.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false
    }
    document.addEventListener('pointerdown', dismissMenus)
    document.addEventListener('focusin', dismissMenus)
    return () => {
      document.removeEventListener('pointerdown', dismissMenus)
      document.removeEventListener('focusin', dismissMenus)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open || (!focusRequest && !compact)) return
    const target = focusRequest?.target === 'composer' ? composer.current : panel.current
    target?.focus({preventScroll: true})
  }, [open, compact, focusRequest])

  useLayoutEffect(() => {
    followMessages.current = true
  }, [w.chatId])
  useEffect(() => {
    if (!open) {
      setResizing(false)
      if (historyMenu.current) historyMenu.current.open = false
    }
  }, [open])
  useEffect(() => {
    if (!open || !compact) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {document.body.style.overflow = previousOverflow}
  }, [open, compact])
  useLayoutEffect(() => {
    const list = transcript.current
    if (!open || !followMessages.current || !list) return
    const results = latestResults.current
    if (results && results === list.lastElementChild) {
      // Start at the question or decision. Any later status or recovery controls take priority.
      list.scrollTop += results.getBoundingClientRect().top - list.getBoundingClientRect().top - 8
    } else {
      list.scrollTop = w.chat?.messages.length || error || w.assistantStatus || w.assistantUncertain ? list.scrollHeight : 0
    }
    automaticPosition.current = list.scrollTop
  }, [open, viewKey, w.chatId, w.chat?.messages.length, w.busy, w.assistantStatus, w.assistantUncertain, error])
  useEffect(() => {
    if (open && approvalOpen && !w.busy) {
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
      const menu = historyMenu.current
      if (approvalOpen) decline()
      else if (menu?.open) {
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
    if (historyMenu.current) historyMenu.current.open = false
    followMessages.current = true
    w.sendAssistantMessage(text, fromDraft)
  }

  function openSettings(event: MouseEvent<HTMLButtonElement>) {
    if (!onOpenSettings?.()) {
      event.currentTarget.focus({preventScroll: true})
      return
    }
    w.declineAssistant()
  }

  const language = currentLanguage()
  const messageHandlers = useRef({action: w.action, onOpenResearch, onOpenApplication, onOpenForm, onOpenCatalogue, copyMessage})
  messageHandlers.current = {action: w.action, onOpenResearch, onOpenApplication, onOpenForm, onOpenCatalogue, copyMessage}
  const messageList = useMemo(() => (
    w.chat?.messages.map((item, i, messages) => {
          if (item.role === 'ai' && item.local_change && item.local_change.proposal_message_id === item.id && i === messages.length - 1) {
            const change = item.local_change.change
            const document = 'document' in change ? change.document : null
            const file = document && w.documents.find(doc => doc.document_id === document.document_id
              && doc.version === document.document_version && 'metadata_version' in change && doc.metadata_version === change.metadata_version)
            return <LocalChangeReview key={item.local_change.token} card={item.local_change}
              blocked={blocked || Boolean(document && selectedId !== document.application_id)}
              documentName={file?.display_name || file?.filename}
              review={(operation, args) => messageHandlers.current.action(operation, args)}/>
          }
          const proposal = item.role === 'tool' ? preferenceProposal(item) : null
          if (proposal) {
            const args = {token: proposal.token, proposal_message_id: item.id}
            return <PreferenceReceipt key={item.id || i} proposal={proposal}
              active={i === activeProposal && (!item.preference_review_status || item.preference_review_status === 'pending')}
              status={item.preference_review_status}
              blocked={blocked || !item.id}
              onConfirm={() => messageHandlers.current.action('confirm_preference', {arguments: args})}
              onDismiss={() => messageHandlers.current.action('dismiss_preference', {arguments: args})}/>
          }
          if (item.role === 'tool') return null
          if (item.preference_reply === 'proposal' && i > 0 && preferenceProposal(messages[i - 1])) return null
          const localizedReply = item.preference_reply && item.preference_reply !== 'proposal' && preferenceReplies[item.preference_reply]
          const display = item.review_history === 'receipt'
            ? (language === 'en' ? 'Review content removed · Receipt kept' : '已移除审阅内容，保留授权回执')
            : localizedReply || (currentLanguage() !== 'en' && item.display_text) || (item.role === 'human' && /^confirm preference [a-f0-9]{20}$/.test(item.text)
            ? t("确认保存偏好变更") : item.role === 'human' && item.text === 'cancel preference change' ? t("暂不保存偏好变更") : item.text
          )
          const messageKey = `${w.chatId}:${item.id || i}`
          const sentTime = messageTime(item.created_at)
          const form = item.role === 'ai' && offline && selected && item.application_form?.application_id === selectedId
            ? item.application_form : undefined
          const filters = item.role === 'ai' && !item.review_history ? item.explore_filters : undefined
          const answerJobId = item.role === 'ai' ? item.research_job_id : undefined
          return <article ref={filters && i === messages.length - 1 ? latestResults : undefined}
            className={`assistant-message ${item.role === 'human' ? 'assistant-message-user' : 'assistant-message-agent'}`} key={item.id || i}>
            <div className="assistant-message-body">
              {item.role === 'ai' && <div className={styles.messageLabel}><CompanionArt avatar={avatar} className="assistant-message-avatar"/>{t(ASSISTANT_NAME)}</div>}
              {filters && onOpenCatalogue && <button type="button" className={`outline-button ${styles.viewMatches}`}
                onClick={() => messageHandlers.current.onOpenCatalogue?.(filters)}>
                {filters.tab === 'scholarships'
                  ? (language === 'en' ? 'View matching scholarships' : '查看匹配的奖学金')
                  : (language === 'en' ? 'View matching programmes' : '查看匹配的项目')}
              </button>}
              {item.role === 'human' && item.file_review && <div className={styles.fileReceipt}>
                {item.file_review.documents.map(({document_id, version, use_once}, index) => {
                  if (use_once) return <span key={document_id}>{currentLanguage() === 'en' ? `File ${index + 1} · Used once` : `文件 ${index + 1} · 仅使用一次`}</span>
                  const file = w.documents.find(doc => doc.document_id === document_id && doc.version === version)
                  const label = file?.display_name || file?.filename || (currentLanguage() === 'en' ? `Document ${index + 1}` : `文档 ${index + 1}`)
                  return <span key={document_id}>{label} · v{version}</span>
                })}
                <small>{item.file_review.route === 'fixture'
                  ? (currentLanguage() === 'en' ? 'Local text extraction test only. No file text went to a provider.' : '仅在本机测试文字提取，未向服务商发送文件文字。')
                  : item.file_review_reply_retained ? (currentLanguage() === 'en' ? 'Review reply retained in this chat.' : '审阅回复已保存在本对话中。')
                  : (currentLanguage() === 'en' ? 'Review delivery is unconfirmed. Text may have reached the provider; stopping cannot recall it.' : '审阅发送结果尚未确认。文字可能已到达服务商，停止无法收回。')}</small>
              </div>}
              {item.role === 'ai'
                ? <AssistantReply text={display} original={currentLanguage() !== 'en' && item.display_text ? item.text : undefined} citations={item.citations}/>
                : <p>{display}</p>}
              {item.role === 'ai' && <>
                <AnswerCitations citations={item.citations}/>
                {answerJobId && <button type="button" className="outline-button" onClick={() => messageHandlers.current.onOpenResearch(answerJobId)}>{t("打开此回复中的研究")}</button>}
                {form && <button type="button" className="outline-button" disabled={targetBlocked}
                  onClick={() => messageHandlers.current.onOpenForm(form.application_id, form.kind)}>
                  {form.kind === 'deadline' ? t("核对申请截止时间") : language === 'en' ? 'Open inquiry form' : '打开咨询邮件表单'}
                </button>}
                {item.portal_review && <button type="button" className="outline-button"
                  disabled={targetBlocked || selectedId!==item.portal_review.application_id}
                  onClick={()=>messageHandlers.current.onOpenApplication(item.portal_review!.application_id,item.portal_review)}>
                  {currentLanguage()==='en'?'Open saved portal review':'打开已保存的门户准备审阅'}
                </button>}
              </>}
              {item.role === 'human' && (item.file_review || item.review_history) && w.chatId && item.id &&
                <ReviewHistory key={messageKey} chatId={w.chatId} questionId={item.id} refresh={w.refresh} busy={blocked}/>}
              <div className={styles.messageMeta}>
                {sentTime && <time dateTime={item.created_at} title={chatDate(item.created_at)}>{sentTime}</time>}
                <button type="button" className={styles.copyButton} aria-label={copyStatus?.id === messageKey && copyStatus.ok ? t("已复制") : t("复制消息")}
                  title={t("复制消息")} onClick={() => void messageHandlers.current.copyMessage(messageKey, display)}>
                  {copyStatus?.id === messageKey && copyStatus.ok ? <Check aria-hidden size={14}/> : <Copy aria-hidden size={14}/>}
                </button>
                {copyStatus?.id === messageKey && <span role="status">{copyStatus.ok ? t("已复制") : t("无法复制，请选中文字后复制。")}</span>}
              </div>
            </div>
          </article>
        })
  ), [w.chat?.messages, w.chatId, w.documents, w.refresh, avatar, activeProposal, blocked, targetBlocked, selectedId, Boolean(selected), offline, copyStatus, language, Boolean(onOpenCatalogue)])

  return <>
    {open && compact && <button className="assistant-backdrop" onClick={closePanel} aria-label={t("关闭 {0} 助手", t(ASSISTANT_NAME))} tabIndex={-1}/>}
    <aside id="agent-chat-panel" className={`assistant-panel ${open ? 'assistant-panel-open' : ''} ${resizing ? 'assistant-panel-resizing' : ''}`}
      ref={panel} tabIndex={-1} role={compact ? 'dialog' : 'complementary'} aria-modal={open && compact ? true : undefined}
      aria-label={t(ASSISTANT_NAME)} aria-hidden={!open} inert={!open} onKeyDown={panelKeyDown}>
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
            <WrenTarget workspace={w} label={targetLabel} disabled={targetBlocked || Boolean(w.chatId && !w.chat) || w.chatCreationPending}
              open={open} dismissHistory={() => {if (historyMenu.current) historyMenu.current.open = false}}/>
          </div>
        </div>
        <div className={styles.toolbar}>
          <button type="button" className={styles.newChat} title={t("开始新对话")} disabled={targetBlocked||!w.canCreateChat}
            onClick={() => {
              if (historyMenu.current) historyMenu.current.open = false
              void w.newChat()
            }} aria-label={t("开始新对话")}><SquarePen aria-hidden size={16}/><span>{t("新对话")}</span></button>
          <details ref={historyMenu}>
            <summary title={t("历史")} aria-label={t("历史")}><History aria-hidden size={17}/></summary>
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
                    {w.hasDraft(chat.session_id) && <span className={styles.draftBadge}>{t("草稿")}</span>}
                  </span>
                </button>)}
              </div>
              {w.chatId && w.hasDraft('') && <button type="button" className={styles.historyRow}
                disabled={chatSwitchBlocked} onClick={() => {
                  w.selectChat(null)
                  if (historyMenu.current) historyMenu.current.open = false
                  composer.current?.focus()
                }}>{t("未发送的草稿")}</button>}
            </div>
          </details>
          {onOpenSettings && <button type="button" className={styles.modelSettings} onClick={openSettings}
            title={model ? t(model.model_label) : t("模型设置")} aria-label={t("模型设置")}><Settings2 size={17} aria-hidden/></button>}
          <button type="button" className={`assistant-icon-button ${styles.collapse}`} onClick={closePanel}
            aria-label={t("收起 {0} 助手", t(ASSISTANT_NAME))}><ChevronsRight aria-hidden size={18}/></button>
        </div>
      </header>

      {w.assistantReference && <div className="assistant-read-scope" aria-label={t("本次提问的目录参考")}>
          <span><small>{t("本次提问的目录参考 · 只读")}</small><strong><AcademicName value={w.assistantReference.label}/></strong></span>
          <button type="button" disabled={approvalOpen || w.busy || w.uncertain} onClick={() => w.setAssistantReference(null)}>{t("移除参考")}</button>
        </div>}

      <section className={`assistant-messages ${styles.messages}`} ref={transcript} tabIndex={0} aria-live="polite" aria-label={t("聊天记录")} onScroll={event => {
        const el = event.currentTarget
        if (el.scrollTop === automaticPosition.current) return
        automaticPosition.current = null
        followMessages.current = !w.chat?.messages.length || el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}>
        {!w.chat?.messages.length&&!w.busy&&<div className={page && page !== '首页' ? styles.contextWelcome : styles.welcome}>
          {(!page || page === '首页') && <><div className={styles.welcomeArt} aria-hidden="true">
            <CompanionArt avatar={avatar} className={styles.portrait}/>
            <svg viewBox="0 0 200 120" fill="currentColor">
              <path d="M23 32q1 9 8 10-7 1-8 10-1-9-8-10 7-1 8-10M167 14q1 12 10 13-9 1-10 13-1-12-10-13 9-1 10-13M175 80q1 7 6 8-5 1-6 8-1-7-6-8 5-1 6-8"/>
              <circle cx="33" cy="79" r="2.5"/><circle cx="184" cy="50" r="2"/><circle cx="40" cy="18" r="1.6"/>
            </svg>
          </div>
          <h2>{currentLanguage()==='en'?'How can I help?':'有什么可以帮你？'}</h2></>}
          <div className={`assistant-suggestions ${styles.starters}`} role="group" aria-label={currentLanguage()==='en'?'Starter questions':'可以这样开始'}>
            {w.assistantFiles.length > 0 && <button type="button" disabled={blocked || Boolean(w.assistantDraft.trim())}
              onClick={() => {
                w.setAssistantDraft(currentLanguage()==='en'?'Please review the attached documents.':'请帮我审阅附上的文档。')
                composer.current?.focus()
              }}>{currentLanguage()==='en'?(w.assistantFiles.length === 1?'Review this file':'Review these files'):'审阅文档'}</button>}
            {page === '申请' && !selectedId ? <p>{w.applications.length
              ? (language === 'en' ? 'Choose an application under Wren’s name to check its deadline.' : '在小渡名称下方选择一份申请，即可核对截止时间。')
              : (language === 'en' ? 'Save an application to check its deadline here.' : '保存申请后，即可在这里核对截止时间。')}</p>
              : <button type="button" disabled={blocked || Boolean(w.assistantDraft.trim())} onClick={() => {
              w.setAssistantDraft(prompt)
              composer.current?.focus()
            }}>{prompt}</button>}
            {page === '写作' && (selectedId
              ? <button type="button" disabled={targetBlocked} onClick={()=>onOpenForm(selectedId, 'inquiry')}>
                {language === 'en' ? 'Draft an inquiry' : '起草咨询邮件'}</button>
              : <button type="button" disabled={blocked || Boolean(w.assistantDraft.trim())} onClick={()=>{
                w.setAssistantDraft(language === 'en'
                  ? 'How can I ask a potential supervisor about places and funding? Draft only.'
                  : '如何向意向导师询问招生名额和经费？仅需草稿。')
                composer.current?.focus()
              }}>{language === 'en' ? 'Ask about a supervisor inquiry' : '询问如何联系导师'}</button>)}
          </div>
          <p>{offline?(currentLanguage()==='en'?'Offline sample workspace. Replies are not live advice.':'当前为离线样例，回复不是实时建议。'):(currentLanguage()==='en'?'Cloud messages need your approval. Original documents stay on this device.':'云端消息需要你的授权，文档原件保留在本机。')}</p>
        </div>}
        {messageList}
        {task?.phase === 'preview_ready' && <p className="assistant-preview-status" role="status">{t("预览尚未保存。")}{matchingJob ? t("请检查要求，再确认保存申请。") : t("请在探索页面检查要求后，确认保存申请。")}</p>}
        {matchingJob && <div className="assistant-outcome"><button className="outline-button" onClick={() => onOpenResearch(matchingJob.job_id)}>{matchingJob.state === 'completed' ? t("查看这项研究预览") : t("查看这项研究")}</button></div>}
        {savedId && <div className="assistant-outcome"><strong>{t("已保存申请")}</strong><button className="outline-button" onClick={() => onOpenApplication(savedId)}>{t("查看已保存的申请")}</button></div>}
        {viewed&&viewedLabel&&viewed.application_id!==selectedId&&<section className={styles.contextChat} aria-label={currentLanguage()==='en'?'Viewed application — new conversation choice':'正在查看的申请 — 新对话选择'}>
          <button type="button"
            disabled={targetBlocked||!w.canCreateChat} onClick={()=>{
            const id=viewed.application_id
            const generation=viewGeneration.current
            void w.newChat(id,()=>viewGeneration.current===generation)
          }}>
            <strong>{currentLanguage()==='en'?'New application chat':'新建申请对话'} <ArrowRight size={13} aria-hidden/></strong>
            <span>{viewedLabel}</span>
          </button>
        </section>}
        {w.busy && <div className="assistant-typing" role="status"><span className="loading-dot"/><span>{t("正在处理请求…")}</span></div>}
        {w.assistantStatus && <p className="connection-notice" role="status">{w.assistantStatus}</p>}
        {error && <div className="assistant-error" role="alert"><CircleHelp size={18}/><span>{error}</span></div>}
        {w.assistantUncertain && w.assistantDraft && <p className="section-description">{t("草稿保留在当前页面。刷新后需重新输入。")}</p>}
        {chatFailure && !error && <p className="connection-notice">{t("未完成的工作已保留。请检查对话记录。")}</p>}
        {w.chat?.turn_progress&&(w.pendingTurn||chatFailure||error||w.assistantUncertain)&&<AssistantTurnProgress progress={w.chat.turn_progress} english={currentLanguage()==='en'} running={w.chat.status==='running'}/>}
        {w.chatCreationPending&&<div className="connection-notice">{w.chatCreationBlocked&&onOpenRecovery&&<button type="button" className="outline-button" onClick={()=>onOpenRecovery()}>{currentLanguage()==='en'?'Open workspace recovery':'打开工作区恢复选项'}</button>}{w.chatCreationBlocked&&<p role="status">{currentLanguage()==='en'?`Another operation needs recovery first: ${w.recoveryOperation?.label ?? 'workspace change'}. Use its recovery controls in Documents. These conversation buttons cannot retry or dismiss it.`:`请先恢复另一项操作：${w.recoveryOperation?.label ?? '工作区变更'}。请使用文档页中对应的恢复按钮；此处的对话按钮不能重试或结束该操作。`}</p>}<p>{currentLanguage()==='en'?'A conversation was being opened. Recover that same conversation before starting another. Its application and draft are retained; model consent is separate.':'上次打开对话尚未完成。请恢复同一对话；申请与草稿已保留，模型授权仍需单独确认。'}</p><button className="outline-button" disabled={w.busy||w.chatControlBusy||w.chatCreationBlocked} onClick={()=>void w.recoverChatCreation()}>{currentLanguage()==='en'?'Recover conversation':'恢复对话'}</button><button className="outline-button" disabled={w.busy||w.chatControlBusy||w.chatCreationBlocked} onClick={w.acknowledgeChatCreation}>{currentLanguage()==='en'?'Leave this recovery':'结束此次恢复'}</button></div>}
        {(w.assistantUncertain||w.assistantReadbackRequired||w.chat?.actions.some(action=>action.state==='pending'))&&<p className="connection-notice">{currentLanguage()==='en'?'Your request is being checked. Read the retained results before repeating an action.':'正在核对请求。请先查看保留结果，再决定是否重复操作。'}</p>}
        {(w.assistantUncertain || w.pendingTurn || chatFailure || error || w.assistantReadbackRequired) && <div className="action-row assistant-recovery">
          <button className="outline-button" onClick={() => void w.checkAssistantRecords()}>{t("检查保留记录")}</button>
          {!!w.chat?.pending.length && <button className="outline-button" disabled={w.busy || w.uncertain || w.chatControlBusy || approvalOpen || w.assistantReadbackRequired} onClick={w.continueAssistant}>{w.chat.error_code === 'context_limit' ? t("不读取过大结果并继续") : t("明确继续")}</button>}
          {w.assistantUncertain && <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={() => {if(w.recoveryOperation?.owner === 'assistant')void w.retryOperation(w.recoveryOperation.id, 'assistant')}}>{t("重试同一请求")}</button>}
          {(w.assistantUncertain || w.assistantReadbackRequired) && <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={() => {if(w.recoveryOperation?.owner === 'assistant')w.acknowledgeOperation(w.recoveryOperation.id, 'assistant'); else if(!w.recoveryOperation)w.acknowledge()}}>{t("已检查记录，结束重试")}</button>}
          {error && onOpenSettings && <button className="outline-button" onClick={openSettings}>{t("打开模型设置")}</button>}
          {onOpenCatalogue&&<button type="button" className="outline-button" onClick={()=>onOpenCatalogue()}>{currentLanguage()==='en'?'Browse catalogue directly':'直接浏览目录'}</button>}
        </div>}
      </section>

      {approvalOpen && <section className={`consent-notice ${styles.consent}`} aria-labelledby="assistant-consent-title">
        <strong id="assistant-consent-title">{t("允许本次对话使用云端模型？")}</strong>
        {w.approvingFileReview ? <>
          <p>{currentLanguage() === 'en'
            ? 'For this review, the provider receives only your question and the selected file text.'
            : '本次审阅仅会将你的问题和所选文件的文字发送给服务商。'}</p>
          <p>{currentLanguage() === 'en'
            ? 'This also allows later messages in this chat to share chat history, tool results, saved preferences and selected task details. File review content stays separate.'
            : '授权后，本对话后续的普通消息也可发送对话历史、工具结果、已保存的偏好和所选任务信息。文件审阅内容不会随之发送。'}</p>
        </> : <>
        {targetLabel&&<p>{currentLanguage()==='en'?'Selected task for this approval: ':'本次授权的已选任务：'}{targetLabel}</p>}
        <p>{t("本对话的消息、工具结果、已保存的申请偏好及已选择的申请任务信息将发送给")} {(model && t(model.provider_label)) ?? route}{t("。文档原件保留在本机。")}</p>
        </>}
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
      {stepTopic && <div className={styles.starters}>
        <button type="button" disabled={blocked || w.chatCreationPending || w.reviewOnly || w.assistantFiles.length > 0 ||
          Boolean(w.assistantReference) || w.assistantDraft.length + stepTopic.length + 2 > 20000}
          onClick={() => {
            w.setAssistantDraft(w.assistantDraft ? `${w.assistantDraft}\n\n${stepTopic}` : stepTopic)
            onDismissTopic?.()
            composer.current?.focus()
          }}>{currentLanguage()==='en' ? 'Add to draft' : '添加到草稿'} · {stepTopic}</button>
        <button type="button" onClick={onDismissTopic}>{currentLanguage()==='en' ? 'Dismiss' : '关闭'}</button>
      </div>}
      <WrenComposer workspace={w} open={open} blocked={blocked || w.chatCreationPending} approvalOpen={approvalOpen}
        composer={composer} form={form} onSubmit={submitMessage}/>
    </aside>
  </>
}
