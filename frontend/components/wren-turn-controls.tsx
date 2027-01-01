'use client'

import {useEffect, useId, useRef, useState} from 'react'
import {ChevronDown, Square} from 'lucide-react'
import {currentLanguage, t} from '@/lib/language'
import type {Workspace} from '@/lib/use-workspace'
import styles from './wren-turn-controls.module.css'

type Props = {
  workspace: Workspace
  showStop: boolean
  showCancelWork: boolean
  showRevoke: boolean
  route: string | undefined
}

export default function WrenTurnControls({workspace: w, showStop, showCancelWork, showRevoke, route}: Props) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const actionsId = useId()
  const hasActions = showCancelWork || showRevoke
  useEffect(() => {setExpanded(false)}, [w.chatId, hasActions])

  if (!showStop && !hasActions) return null
  const en = currentLanguage() === 'en'
  const interrupted = !w.busy && (w.chat?.status === 'error' || w.chat?.error_code)

  function closeActions() {
    setExpanded(false)
    trigger.current?.focus()
  }

  return <div className={styles.controls} onKeyDown={event => {
    if (expanded && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeActions()
    }
  }}>
    {showStop && <button type="button" className={`assistant-stop ${styles.stop}`} disabled={w.chatControlBusy}
      onClick={() => void w.stop()}><Square aria-hidden size={14} fill="currentColor"/>{interrupted ? en ? 'End turn' : '结束本轮' : t('停止生成')}</button>}
    {hasActions && <button type="button" className={styles.toggle} ref={trigger}
      aria-expanded={expanded} aria-controls={expanded ? actionsId : undefined} onClick={() => setExpanded(!expanded)}>
      {en ? 'Chat actions' : '对话操作'}<ChevronDown size={15} aria-hidden/>
    </button>}
    {hasActions && expanded && <div className={styles.actions} id={actionsId}>
      {showCancelWork && <button type="button" disabled={w.chatControlBusy} onClick={() => {
        closeActions()
        void w.cancelWork()
      }}>{route === 'fixture' ? t('取消此对话全部工作')
          : en ? 'Cancel all work in this conversation and revoke consent' : '取消此对话全部工作并撤销授权'}</button>}
      {showRevoke && <button type="button" disabled={w.chatControlBusy} onClick={() => {
        closeActions()
        void w.consent(false)
      }}>{t('撤销此对话授权')}</button>}
    </div>}
  </div>
}
