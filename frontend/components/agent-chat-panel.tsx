'use client'

import {localizedLabels, t, currentLanguage} from '../lib/language'
import {useApplicationLabel, useWorkflowLabel, AcademicName} from '@/lib/academic-names'
import {useEffect, useRef, useState, type KeyboardEvent, type MouseEvent} from 'react'
import {ArrowUp, ChevronDown, CircleHelp, Plus, Square} from 'lucide-react'
import CompanionArt from '@/components/companion-art'
import AnswerCitations from './answer-citations'
import AssistantReply from './assistant-reply'
import PreferenceReceipt, {preferenceProposal, preferenceToolDetails} from './preference-receipt'
import {ASSISTANT_NAME} from '@/lib/branding'
import {assistantRecoveryMessage} from '@/lib/assistant-actions'
import {assistantHistoryLabel, assistantHistoryPreview} from '@/lib/assistant-history'
import {selectedAwardName} from '@/lib/application-label'
import {modelChoice, reasoningLabel} from '@/lib/workspace-api'
import type {AssistantAvatar} from '@/lib/assistant-avatars'
import type {HomeJourneyApplication, HomeJourneyStage} from '@/lib/home-journey'
import type {Workspace} from '@/lib/use-workspace'
import type {useWorkspaceLayout} from './workspace-layout'
import styles from './agent-chat-panel.module.css'

type Props = {
  avatar: AssistantAvatar
  workspace: Workspace
  homeApplication?: HomeJourneyApplication
  open: boolean
  onOpenChange: (open: boolean) => void
  layout: ReturnType<typeof useWorkspaceLayout>['assistant']
  onOpenApplication: (applicationId: string) => void
  onOpenResearch: (jobId: string) => boolean
  onOpenSettings?: () => boolean
}

const journeyStages: Record<HomeJourneyStage, string> = localizedLabels({
  choose: '选择', prepare: '准备', submit: '提交', waiting: '等待', result: '结果',
})

const preferenceReplies = localizedLabels({cancelled: '已取消偏好变更。', forgotten: '已忘记选中的偏好。', saved: '偏好已保存。'})

export default function AgentChatPanel({avatar, workspace: w, homeApplication, open, onOpenChange, layout, onOpenApplication, onOpenResearch, onOpenSettings}: Props) {
  const applicationLabel = useApplicationLabel()
  const workflowLabel = useWorkflowLabel()
  const {width, compact, maxWidth, setWidth} = layout
  const [resizing, setResizing] = useState(false)
  const [changingTarget, setChangingTarget] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const declineButton = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const modelMenu = useRef<HTMLDetailsElement>(null)
  const followMessages = useRef(true)
  const selected = w.applications.find(app => app.application_id === w.chat?.selected_application_id)
  const selectedLabel = selected && applicationLabel(selected.draft.target, selected.draft.application_kind, selectedAwardName(selected.draft))
  const homeLabel = homeApplication && applicationLabel(homeApplication.target, homeApplication.application_kind, homeApplication.scholarship_name)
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
  const toolMessages = w.chat?.messages.filter(item => item.role === 'tool') ?? []
  const blocked = !w.connection || Boolean(w.chatId && !w.chat) || w.busy || w.uncertain || w.pendingTurn ||
    w.chatControlBusy || Boolean(w.assistantApproval) || w.assistantReadbackRequired
  const showStop = w.canStopAssistant
  const showCancelWork = Boolean(w.chatId && (showStop || w.research.jobs.some(job =>
    job.chat_id === w.chatId && job.allowed_actions.includes('cancel')
  )))
  const showRevoke = (showCancelWork || w.uncertain) && w.assistantMayHaveConsent && route !== 'fixture'
  const targetLabel = w.chat?.workflow_selection_required
    ? t("请明确选择准备任务")
    : workflowLabel(task?.label) || selectedLabel || t("通用咨询")
  const savedId = task?.result_application_id || w.chat?.preparation?.data?.application_id
  const chatFailure = w.chat?.error_code
  const error = w.assistantError || w.error || t(assistantRecoveryMessage(chatFailure) || '')
  const approvalOpen = Boolean(w.assistantApproval)
  const lastHuman = w.chat?.messages.findLastIndex(item => item.role === 'human') ?? -1
  const activeProposal = w.chat?.messages.findLastIndex((item, i) => i > lastHuman && Boolean(preferenceProposal(item))) ?? -1

  function conversationLabel(chat: Workspace['chats'][number]) {
    const preview = chat.session_id === w.chat?.session_id
      ? assistantHistoryPreview(w.chat.messages) : undefined
    return assistantHistoryLabel(chat, w.chats, preview)
  }

  useEffect(() => {
    setChangingTarget(false)
    followMessages.current = true
  }, [w.chatId])
  useEffect(() => {
    const frame = open ? requestAnimationFrame(() => panel.current?.focus()) : null
    if (!open) setResizing(false)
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
      transcript.current.scrollTop = transcript.current.scrollHeight
    }
  }, [open, w.chat?.messages.length, w.busy, w.assistantStatus, error])
  useEffect(() => {
    if (open && approvalOpen && !w.busy) declineButton.current?.focus()
  }, [open, approvalOpen, w.busy])
  useEffect(() => {
    if (!open && approvalOpen) w.declineAssistant()
  }, [open, approvalOpen])

  function closePanel() {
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
    setWidth(event.key === 'Home' ? 320 : event.key === 'End' ? maxWidth : width + (event.key === 'ArrowLeft' ? 24 : -24))
  }

  function panelKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (approvalOpen) decline()
      else closePanel()
    }
    if (!compact || event.key !== 'Tab') return
    const items = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,a[href]') || [])]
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
    followMessages.current = true
    w.sendAssistantMessage(text, fromDraft)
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
      {open && !compact && <div className="assistant-resize-handle" role="separator"
        aria-label={t("调整 {0} 对话宽度；方向键调整，Home 最窄，End 最宽", t(ASSISTANT_NAME))}
        aria-orientation="vertical" aria-controls="agent-chat-panel" aria-valuemin={320} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0}
        onDoubleClick={() => setWidth(380)} onKeyDown={resizeFromKeyboard} onPointerDown={event => {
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
        <div className="assistant-identity"><CompanionArt avatar={avatar} className="assistant-avatar"/><strong>{t(ASSISTANT_NAME)}</strong></div>
        <div className="assistant-actions">
          <button className="assistant-icon-button" disabled={w.busy || w.uncertain || w.chatControlBusy || w.assistantReadbackRequired}
            onClick={() => void w.newChat()} aria-label={t("开始新对话")} title={t("新对话")}><Plus size={20}/></button>
          <button className="assistant-icon-button" onClick={closePanel} aria-label={t("收起 {0} 助手", t(ASSISTANT_NAME))}><ChevronDown size={21}/></button>
        </div>
      </header>

      <div className={`assistant-session ${styles.session}`}>
        <div className={`assistant-target ${styles.target}`}>
          <span><small>{task ? t("准备任务") : selected ? t("当前申请") : t("对话范围")}</small>
            <strong className={selected && !task ? 'assistant-selected-application' : undefined} title={targetLabel}>{targetLabel}</strong>
          </span>
          {w.chat && <button disabled={w.busy || w.uncertain || w.pendingTurn || w.chatControlBusy || w.assistantReadbackRequired}
            onClick={() => setChangingTarget(!changingTarget)} aria-expanded={changingTarget} aria-controls="assistant-target-choice">{t("更换")}</button>}
        </div>
        <div className={styles.scopeNote}>
          <p>{task || selected ? t("浏览其他学校不会切换已选任务或申请。") : t("可以聊选校与申请规划。要处理具体申请，请先明确选择目标。")}</p>
          {(task || w.chat?.workflow_selection_required) && selectedLabel && <p>{t("已选申请 ·")} {selectedLabel}</p>}
          {homeApplication && homeLabel && <div className={`assistant-read-scope ${styles.homeContext}`} aria-label={t("首页所选申请")}>
            <span><small>{t("首页所选申请")}</small><strong>{homeLabel}</strong><small>{t("当前阶段：{0}", journeyStages[homeApplication.stage])}</small></span>
            {(w.chat?.selected_application_id !== homeApplication.application_id || task) &&
              <button type="button" disabled={w.busy || w.uncertain || w.pendingTurn || w.chatControlBusy || w.assistantReadbackRequired || approvalOpen}
                onClick={() => void w.startApplicationChat(homeApplication.application_id, homeLabel)}>{t("为此申请开始新对话")}</button>}
          </div>}
          {w.assistantReference && <div className="assistant-read-scope" aria-label={t("本次提问的目录参考")}>
            <span><small>{t("本次提问的目录参考 · 只读")}</small><strong><AcademicName value={w.assistantReference.label}/></strong></span>
            <button type="button" disabled={approvalOpen || w.busy || w.uncertain} onClick={() => w.setAssistantReference(null)}>{t("移除参考")}</button>
          </div>}
        </div>
        <details className={styles.history}>
          <summary>{t("对话历史")}</summary>
          <label className="sr-only" htmlFor="assistant-chat">{t("选择对话")}</label>
          <select id="assistant-chat" value={w.chatId ?? ''} disabled={w.busy || w.uncertain || w.chatControlBusy || w.assistantReadbackRequired}
            onChange={event => w.selectChat(event.target.value || null)}>
            <option value="">{t("新对话")}</option>
            {w.chatId && !w.chats.some(item => item.session_id === w.chatId) &&
              <option value={w.chatId} hidden>{w.chat?.reservation ? t("当前草稿") : w.chat?.title || t("当前对话")}</option>}
            {w.chats.map(chat => <option key={chat.session_id} value={chat.session_id}>{conversationLabel(chat)}</option>)}
          </select>
          {w.assistantUnlistedDraftId && <button className={`outline-button ${styles.returnToDraft}`}
            disabled={w.busy || w.uncertain || w.chatControlBusy || w.assistantReadbackRequired}
            onClick={() => w.selectChat(w.assistantUnlistedDraftId ?? null)}>{t("返回未发送草稿")}</button>}
        </details>
        {changingTarget && <div className={`assistant-target-choice ${styles.targetChoice}`} id="assistant-target-choice">
          <label htmlFor="assistant-target-select">{t("选择工作目标")}</label>
          <select id="assistant-target-select" value="" onChange={event => void changeTarget(event.target.value)} disabled={w.busy || w.uncertain || w.pendingTurn || w.chatControlBusy || w.assistantReadbackRequired}>
            <option value="">{t("请选择项目或准备任务")}</option>
            {w.chat?.workflows.length ? <optgroup label={t("已保留的准备任务")}>{w.chat.workflows.map(item => <option key={item.workflow_id} value={`workflow:${item.workflow_id}`}>{workflowLabel(item.label)}</option>)}</optgroup> : null}
            {w.applications.length ? <optgroup label={t("已保存的申请")}>{w.applications.map(app => <option key={app.application_id} value={`application:${app.application_id}`}>
              {applicationLabel(app.draft.target, app.draft.application_kind, selectedAwardName(app.draft))}
            </option>)}</optgroup> : null}
          </select>
          <p>{!w.chat?.workflows.length && !w.applications.length ? t("还没有可选任务。请先到探索页面选择项目并开始准备。") : t("请选择要继续的任务或申请。浏览页面不会改变此目标；通用咨询可开始新对话。")}</p>
        </div>}
      </div>

      <section className="assistant-messages" ref={transcript} aria-live="polite" aria-label={t("聊天记录")} onScroll={event => {
        const el = event.currentTarget
        followMessages.current = !w.chat?.messages.length || el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}>
        {w.chat?.workflow_selection_required && <p className="connection-notice" role="status">{t("请用上方「更换」明确选择准备任务，再继续准备或保存。已选申请的记录仍可查看。")}</p>}
        {offline && <p className={styles.offlineNotice}>{t("离线体验 · 使用示例与本机记录，不调用云端模型或查询最新招生信息。")}</p>}
        {!w.chat?.messages.length && <div className={styles.welcome}>
          <h2>{selected || task ? t("一起继续准备申请") : t("你好，我是小渡")}</h2>
          <p>{offline ? t("先试着查看已保存的申请，或了解如何从选项目开始。") : selected || task ? t("可以检查准备进度、梳理材料，或讨论下一步。") : t("告诉我你的学习背景和留学想法，我们从选校、项目要求或申请规划开始。")}</p>
          <div className={styles.starters} aria-label={t("开始对话")}>
            {(offline ? [
              {label: selected ? t("查看当前申请进度") : t("查看已保存的申请"), text: selected ? t("查看当前申请进度") : t("查看已保存的申请")},
              {label: t("如何开始准备申请？"), text: t("如何开始准备申请？")},
            ] : [
              {label: selected || task ? t("梳理申请下一步") : t("帮我规划选校"), text: selected || task ? t("请根据当前已选任务或申请，帮我梳理下一步和仍需确认的信息。") : t("我想规划留学申请，请先问我需要了解哪些背景信息。")},
              {label: t("我需要准备哪些材料？"), text: selected || task ? t("请根据当前已选任务或申请，列出材料要求、已有材料和仍需核实的部分。") : t("我还没有选定项目，想先了解申请材料通常有哪些，以及哪些要求必须按项目核实。")},
            ]).map(item => <button key={item.label} type="button" disabled={blocked}
              onClick={() => void submitMessage(item.text)}>{item.label}</button>)}
          </div>
        </div>}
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
          const answerJobId = item.role === 'ai' ? item.research_job_id : undefined
          return <article className={`assistant-message ${item.role === 'human' ? 'assistant-message-user' : 'assistant-message-agent'}`} key={item.id || i}>
            {item.role !== 'human' && <><CompanionArt avatar={avatar} className="assistant-message-avatar"/><span className="sr-only">{t(ASSISTANT_NAME)}：</span></>}
            <div className="assistant-message-body">{item.role === 'ai'
              ? <AssistantReply text={display} original={currentLanguage() !== 'en' && item.display_text ? item.text : undefined} citations={item.citations}/>
              : <p>{display}</p>}
              {item.role === 'ai' && <>
                <AnswerCitations citations={item.citations}/>
                {answerJobId && <button type="button" className="outline-button" onClick={() => onOpenResearch(answerJobId)}>{t("打开此回复中的研究")}</button>}
              </>}
            </div>
          </article>
        })}
        {task?.phase === 'preview_ready' && <p className="assistant-preview-status" role="status">{t("预览尚未保存。")}{matchingJob ? t("请检查要求，再确认保存申请。") : t("请在探索页面检查要求后，确认保存申请。")}</p>}
        {matchingJob && <div className="assistant-outcome"><button className="outline-button" onClick={() => onOpenResearch(matchingJob.job_id)}>{matchingJob.state === 'completed' ? t("查看这项研究预览") : t("查看这项研究")}</button></div>}
        {savedId && <div className="assistant-outcome"><strong>{t("已保存申请")}</strong><button className="outline-button" onClick={() => onOpenApplication(savedId)}>{t("查看已保存的申请")}</button></div>}
        {w.busy && <div className="assistant-typing" role="status"><span className="loading-dot"/><span>{t("正在处理请求…")}</span></div>}
        {w.assistantStatus && <p className="connection-notice" role="status">{w.assistantStatus}</p>}
        {error && <div className="assistant-error" role="alert"><CircleHelp size={18}/><span>{error}</span></div>}
        {w.uncertain && w.assistantDraft && <p className="section-description">{t("草稿保留在当前页面。刷新后需重新输入。")}</p>}
        {chatFailure && !error && <p className="connection-notice">{t("未完成的工作已保留。请检查对话记录。")}</p>}
        {(w.uncertain || w.pendingTurn || chatFailure || error || w.assistantReadbackRequired) && <div className="action-row assistant-recovery">
          <button className="outline-button" onClick={() => void w.checkAssistantRecords()}>{t("检查保留记录")}</button>
          {!!w.chat?.pending.length && <button className="outline-button" disabled={w.busy || w.uncertain || w.chatControlBusy || approvalOpen || w.assistantReadbackRequired} onClick={w.continueAssistant}>{t("明确继续")}</button>}
          {w.uncertain && <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={() => void w.retry()}>{t("重试同一请求")}</button>}
          {(w.uncertain || w.assistantReadbackRequired) && <button className="outline-button" disabled={w.busy || w.chatControlBusy} onClick={w.acknowledge}>{t("已检查记录，结束重试")}</button>}
          {error && onOpenSettings && <button className="outline-button" onClick={openSettings}>{t("打开模型设置")}</button>}
        </div>}
        {w.chatId && <details className={`assistant-details ${styles.details}`}>
          <summary>{t("对话详情")}</summary>
          <div>
            <dl className={styles.summary}>
              <dt>{t("当前状态")}</dt><dd>{w.busy ? t("正在处理请求") : w.pendingTurn ? t("有未完成的工作，等待明确继续") : w.chat?.status === 'stopped' ? t("工作已停止，记录已保留") : error ? t("需要检查连接或保留记录") : t("可以继续对话")}</dd>
              <dt>{t("使用模型")}</dt><dd>{offline ? t("离线体验") : (model && t(model.model_label)) || t("模型信息暂不可用")}</dd>
              {!offline && <><dt>{t("云端授权")}</dt><dd>{w.assistantConsentRecorded ? t("已允许此对话使用云端模型") : w.assistantMayHaveConsent ? t("正在核实授权状态") : t("此对话尚未授权")}</dd></>}
              {task && <><dt>{t("准备任务")}</dt><dd>{workflowLabel(task.label)}</dd></>}
              {selected && <><dt>{t("已选申请")}</dt><dd>{selectedLabel}</dd></>}
            </dl>
            <details className={styles.diagnostics}>
              <summary>{t("技术诊断（原始记录）")}</summary>
              <p>{t("用于排查问题，包含内部标识和操作记录。")}</p>
              <dl>
                <dt>{t("模型路线")}</dt><dd>{route || t("尚未读取")}</dd>
                <dt>{t("对话标识")}</dt><dd>{w.chatId}</dd>
                {task && <><dt>{t("准备任务标识与阶段")}</dt><dd>{task.workflow_id} · {task.phase}</dd></>}
                {selected && <><dt>{t("申请标识")}</dt><dd>{selected.application_id}</dd></>}
              </dl>
              {w.chat?.actions.length ? <details><summary>{t("原始操作回执")}</summary><pre>{JSON.stringify(w.chat.actions, null, 2)}</pre></details> : null}
              {toolMessages.map((item, i) => <details className="tool-receipt" key={item.id || i}><summary>{t("工具结果 ·")} {item.name}</summary><pre>{preferenceToolDetails(item)}</pre></details>)}
            </details>
            {offline && <details><summary>{t("离线命令参考")}</summary><p>{t("也可输入：list（列出申请）、status（查看进度）、preview（查看准备预览）、save（明确保存预览）。已有英文命令仍可使用。")}</p></details>}
          </div>
        </details>}
      </section>

      {approvalOpen && <section className={`consent-notice ${styles.consent}`} aria-labelledby="assistant-consent-title">
        <strong id="assistant-consent-title">{t("允许本次对话使用云端模型？")}</strong>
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
        <textarea id="assistant-input" ref={composer} value={w.assistantDraft} onChange={event => w.setAssistantDraft(event.target.value)}
          readOnly={approvalOpen || w.busy || w.uncertain} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              form.current?.requestSubmit()
            }
          }} placeholder={offline ? t("查看已保存的申请，或问如何开始…") : selected || task ? t("询问当前申请的要求或下一步…") : t("聊聊你的留学想法…")} rows={2} maxLength={20000}/>
        <div className={`assistant-composer-bottom ${styles.composerBottom}`}>
          <details className={styles.models} ref={modelMenu}>
            <summary title={w.chatId ? t("查看此对话的模型与授权") : t("查看新对话的默认模型")}>{offline ? t("离线体验") : t("模型与授权")}<ChevronDown size={14}/></summary>
            <div className={styles.modelPopover}>
              <strong>{offline ? t("当前为离线体验") : w.chatId ? t("当前对话模型") : t("新对话默认模型")}</strong>
              {!offline && <p>{(model && t(model.model_label)) ?? route ?? t("模型连接中")}</p>}
              <p>{t("提供方：")}{(model && t(model.provider_label)) ?? route ?? t("尚未读取模型")}{model?.reasoning === 'high' && t(" · 推理强度高")}</p>
              {model && !model.selectable && <p>{t(model.reason)}</p>}
              {w.chat && route !== 'fixture' && <p>{w.assistantConsentRecorded
                ? t("已允许此对话使用云端模型")
                : w.assistantMayHaveConsent ? t("正在核实授权状态") : t("此对话尚未授权")}</p>}
              {w.assistantConsentNeedsReview && <p>{t("继续发送前需再次确认授权。")}</p>}
              {w.chat && route !== 'fixture' && w.assistantMayHaveConsent && !showRevoke &&
                <button type="button" className="outline-button" disabled={w.chatControlBusy} onClick={() => void w.consent(false)}>{t("撤销此对话授权")}</button>}
              {w.chat && route !== 'fixture' && !w.chat.cloud_consent &&
                <button type="button" className="outline-button" disabled={w.busy || w.uncertain || w.chatControlBusy || approvalOpen || w.assistantReadbackRequired}
                  onClick={() => {if (modelMenu.current) modelMenu.current.open = false; void w.consent(true)}}>{t("允许此对话使用云端模型")}</button>}
              {onOpenSettings && <button type="button" className="outline-button" onClick={openSettings}>{t("模型设置")}</button>}
            </div>
          </details>
          <button type="submit" className="assistant-send" disabled={blocked || !w.assistantDraft.trim()} aria-label={t("发送消息")}><ArrowUp size={20}/></button>
        </div>
      </form>
    </aside>
  </>
}
