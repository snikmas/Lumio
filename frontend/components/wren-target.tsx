'use client'

import {useEffect, useRef, useState} from 'react'
import {Check, ChevronDown, GraduationCap, ListChecks, MessageCircle} from 'lucide-react'
import {useApplicationLabel, useWorkflowLabel} from '@/lib/academic-names'
import {selectedAwardName} from '@/lib/application-label'
import {currentLanguage, t} from '@/lib/language'
import type {Workspace} from '@/lib/use-workspace'
import styles from './agent-chat-panel.module.css'

type Props = {
  workspace: Workspace
  label: string
  disabled: boolean
  open: boolean
  dismissHistory: () => void
}

export default function WrenTarget({workspace: w, label, disabled, open, dismissHistory}: Props) {
  const [expanded, setExpanded] = useState(false)
  const anchor = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const workflowLabel = useWorkflowLabel()
  const applicationLabel = useApplicationLabel()
  const workflows = w.chat?.workflows ?? []
  const english = currentLanguage() === 'en'
  const general = english ? 'General chat' : '普通对话'
  const title = label || general
  const action = label ? t("更换") : t("选择工作目标")
  const enabled = Boolean(label || workflows.length || w.applications.length)
  useEffect(() => {setExpanded(false)}, [open, w.chatId, disabled])
  useEffect(() => {
    if (!expanded) return
    function outside(event: Event) {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setExpanded(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [expanded])

  function choose(kind: 'application' | 'workflow' | 'general', id?: string) {
    setExpanded(false)
    trigger.current?.focus()
    if (disabled) return
    if (kind === 'general') {
      if (label) void w.newChat()
    } else if (kind === 'workflow') {
      void w.action('preparation', {preparation_operation: 'activate', arguments: {selector: id}})
    } else if (id && id !== w.chat?.selected_application_id) {
      if (w.chat) void w.action('select', {application_id: id})
      else void w.newChat(id)
    }
  }

  return <aside ref={anchor} className={`assistant-target ${styles.target}`}
    aria-label={english ? 'Current conversation context' : '当前对话上下文'}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !expanded) return
      event.preventDefault()
      setExpanded(false)
      trigger.current?.focus()
    }}>
    <button type="button" ref={trigger} disabled={disabled || !enabled}
      aria-label={enabled ? action : general} aria-describedby="wren-current-target"
      aria-expanded={expanded} aria-controls={expanded ? 'assistant-target-select' : undefined}
      title={title} onClick={() => {dismissHistory(); setExpanded(!expanded)}}>
      <span id="wren-current-target" className={w.chat?.selected_application_id ? 'assistant-selected-application' : undefined}>{title}</span>
      {enabled && <ChevronDown aria-hidden size={13}/>}
    </button>
    {expanded && <div id="assistant-target-select" className={styles.targetChoice} role="group" aria-label={t("选择工作目标")}>
      <div className={styles.historyHeading}>{english ? 'Chat about' : '选择对话主题'}</div>
      <button type="button" disabled={Boolean(label) && !w.canCreateChat} onClick={() => choose('general')}>
        <MessageCircle size={16} aria-hidden/><span>{label ? (english ? 'New general chat' : '新建普通对话') : general}</span>
        {!label && <Check size={15} aria-hidden/>}
      </button>
      {workflows.length > 0 && <div className={styles.historyHeading}>{t("已保留的准备任务")}</div>}
      {workflows.map(task => <button type="button" key={task.workflow_id} onClick={() => choose('workflow', task.workflow_id)}>
        <ListChecks size={16} aria-hidden/><span>{workflowLabel(task.label)}</span>
        {task.workflow_id === w.chat?.workflow_summary?.workflow_id && !w.chat.workflow_selection_required && <Check size={15} aria-hidden/>}
      </button>)}
      {w.applications.length > 0 && <div className={styles.historyHeading}>{t("已保存的申请")}</div>}
      {w.applications.map(({application_id: id, draft}) =>
        <button type="button" key={id} onClick={() => choose('application', id)}
          disabled={!w.chat && !w.canCreateChat} aria-current={id === w.chat?.selected_application_id ? 'true' : undefined}>
          <GraduationCap size={16} aria-hidden/>
          <span>{applicationLabel(draft.target, draft.application_kind, selectedAwardName(draft))}</span>
          {id === w.chat?.selected_application_id && <Check size={15} aria-hidden/>}
        </button>)}
    </div>}
  </aside>
}
