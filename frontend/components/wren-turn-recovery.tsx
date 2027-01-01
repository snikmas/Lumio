'use client'

import {useState, type MouseEventHandler} from 'react'
import {assistantRecoveryMessage} from '@/lib/assistant-actions'
import {currentLanguage, t} from '@/lib/language'
import type {Workspace} from '@/lib/use-workspace'
import AssistantTurnProgress from './assistant-turn-progress'
import styles from './wren-turn-recovery.module.css'

type Props = {
  workspace: Workspace
  error: string
  onOpenSettings?: MouseEventHandler<HTMLButtonElement>
  onOpenCatalogue?: () => boolean
  onOpenRecovery?: () => boolean
}

export default function WrenTurnRecovery({workspace: w, error, onOpenSettings, onOpenCatalogue, onOpenRecovery}: Props) {
  const [checking, setChecking] = useState(false)
  const en = currentLanguage() === 'en'
  const chat = w.chat
  const unresolved = w.assistantUncertain || w.assistantReadbackRequired
  const failed = chat?.status === 'error' || Boolean(chat?.error_code)
  // A live graph also reads back as pending. A checkpoint alone after reload does not imply a live request.
  const working = (w.busy && (w.canStopAssistant || w.assistantUncertain || w.pendingTurn)) ||
    (chat?.status === 'running' && !unresolved && !failed)
  if (working) {
    if (error) return <div className="assistant-error" role="alert"><span>{error}</span></div>
    if (chat?.turn_progress && !chat.turn_progress.final_answer_retained && (chat.pending.length || chat.status === 'running')) {
      return <div role="status"><AssistantTurnProgress progress={chat.turn_progress} english={en} running/></div>
    }
    return <div className="assistant-typing" role="status"><span className="loading-dot"/>{t('正在处理请求…')}</div>
  }

  const locked = w.busy || w.chatControlBusy
  if (w.chatCreationPending) {
    const blocked = w.chatCreationBlocked
    const operation = w.recoveryOperation?.label ?? (en ? 'workspace change' : '工作区变更')
    return <div className={styles.notice}>
      {error && <p role="alert"><span>{error}</span></p>}
      <p role="status">{blocked
        ? en ? `Recover this operation in Documents first: ${operation}.` : `请先在文档页恢复此操作：${operation}。`
        : en ? 'Recover the same conversation and draft. Model consent is separate.' : '恢复原对话和草稿。模型授权仍需单独确认。'}</p>
      {blocked && onOpenRecovery && <button type="button" className="primary-button" onClick={() => onOpenRecovery()}>
        {en ? 'Open workspace recovery' : '打开工作区恢复选项'}</button>}
      <button type="button" className="primary-button" disabled={locked || blocked} onClick={() => void w.recoverChatCreation()}>
        {en ? 'Recover conversation' : '恢复对话'}</button>
      <button type="button" className={styles.secondary} disabled={locked || blocked} onClick={w.acknowledgeChatCreation}>
        {en ? 'Leave this recovery' : '结束此次恢复'}</button>
    </div>
  }

  if (!failed && !unresolved && !w.pendingTurn && !error) return <div role="status">{w.assistantStatus}</div>

  const pendingAction = chat?.actions.some(action => action.state === 'pending')
  const turnLimit = chat?.error_code === 'turn_limit'
  const failure = error || t(assistantRecoveryMessage(chat?.error_code) || '') || (failed && (turnLimit
    ? en ? 'This reply reached its limit. Stop it before sending another message.' : '本轮回复已达上限。请先停止本轮，再发送新消息。'
    : en ? 'Wren could not finish the request. Check the conversation before trying again.' : '小渡未能完成请求。请先核对对话，再决定是否重试。'))
  const progress = (failed || w.pendingTurn || unresolved) && chat?.turn_progress
  const timedOut = chat?.error_code === 'provider_timeout' &&
    (!error || error === t(assistantRecoveryMessage('provider_timeout') || ''))
  const canResume = Boolean(chat?.pending.length && w.connection && !locked && !w.uncertain && !w.assistantApproval &&
    !w.assistantReadbackRequired && !pendingAction && chat.status !== 'running' && !turnLimit)
  const retry = w.recoveryOperation?.owner === 'assistant' ? w.recoveryOperation : null
  const canFinish = unresolved && (!w.recoveryOperation || retry)
  const showSettings = failure && onOpenSettings

  async function checkRecords() {
    setChecking(true)
    try {await w.checkAssistantRecords()}
    finally {setChecking(false)}
  }

  const check = <button type="button" className={canResume ? styles.secondary : 'primary-button'}
    disabled={checking || w.chatControlBusy} onClick={() => void checkRecords()}>
    {checking ? (en ? 'Checking records…' : '正在核对记录…') : t('检查保留记录')}
  </button>

  return <div className={styles.notice} role="group" aria-label={en ? 'Reply recovery' : '回复恢复'}>
    {failure && <p role="alert"><span>{timedOut
      ? en ? 'Wren timed out.' : '小渡回复超时。'
      : failure}</span></p>}
    {progress && <AssistantTurnProgress progress={progress} english={en} showState={!failure}/>}
    {!failure && !progress && <p role="status">{w.assistantStatus || (unresolved || pendingAction
      ? en ? 'The request is unconfirmed. Check before repeating it.' : '请求结果尚未确认。请先核对记录，避免重复操作。'
      : t('有未完成的工作，等待明确继续'))}</p>}
    {w.assistantUncertain && w.assistantDraft && <small>{t('草稿保留在当前页面。刷新后需重新输入。')}</small>}
    {canResume ? <button type="button" className="primary-button" onClick={w.continueAssistant}>
      {chat?.error_code === 'context_limit' ? t('不读取过大结果并继续') : t('明确继续')}
    </button> : check}
    {retry && <button type="button" className={styles.secondary} disabled={locked || checking}
      onClick={() => void w.retryOperation(retry.id, 'assistant')}>{t('重试同一请求')}</button>}
    {(canResume || canFinish || showSettings || onOpenCatalogue) && <details onToggle={event => {
      if (event.currentTarget.open) event.currentTarget.scrollIntoView({block: 'nearest'})
    }}>
      <summary>{en ? 'More options' : '更多选项'}</summary>
      {canResume && check}
      {canFinish && <button type="button" className={styles.secondary} disabled={locked || checking} onClick={() => {
        if (retry) w.acknowledgeOperation(retry.id, 'assistant')
        else w.acknowledge()
      }}>{t('已检查记录，结束重试')}</button>}
      {showSettings && <button type="button" className={styles.secondary} onClick={onOpenSettings}>{t('打开模型设置')}</button>}
      {onOpenCatalogue && <button type="button" className={styles.secondary} onClick={() => onOpenCatalogue()}>
        {en ? 'Browse catalogue directly' : '直接浏览目录'}</button>}
    </details>}
  </div>
}
