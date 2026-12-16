import {ApiError} from './workspace-api'
import {assistantRecoveryMessage} from './assistant-actions'
import type {Chat} from './workspace-api'
import type {AssistantReceiptMarker} from './assistant-actions'
import type {AssistantAttempt} from './workspace-assistant-types'

type State = {
  chat: Chat | null
  chatId: string | null
  request: AssistantAttempt | null
  readback: AssistantReceiptMarker | null
  denied: ReadonlySet<string>
  running: boolean
  chatCreationPending: boolean
  busy: boolean
  creationAllowed: boolean
  creating: boolean
}

export function assistantControlState({chat, chatId, request, readback, denied, running, chatCreationPending, busy, creationAllowed, creating}: State) {
  const pendingTurn = Boolean(chat?.pending.length || chat?.actions.some(action => action.state === 'pending'))
  const canCreateChat = creationAllowed && !busy && !pendingTurn && !readback && !chatCreationPending &&
    (!chatId || chat?.session_id === chatId)
  const canStopAssistant = Boolean(
    (creating && busy) || (request && running && !request.cancelled) ||
    chat?.pending.length || chat?.actions.some(action => action.state === 'pending' &&
      action.operation && ['message', 'continue'].includes(action.operation)) ||
    (readback?.stage === 'dispatch' && readback.chatId === chatId),
  )
  const assistantConsentRecorded = Boolean(chat?.cloud_consent)
  const assistantConsentNeedsReview = Boolean(chat?.cloud_consent && denied.has(chat.session_id))
  const assistantMayHaveConsent = Boolean(assistantConsentRecorded || request?.granting ||
    (readback?.stage === 'approval' && readback.chatId === chatId))
  const visibleChat = chat && assistantConsentNeedsReview ? {...chat, cloud_consent: false} : chat
  return {pendingTurn, canCreateChat, canStopAssistant, assistantConsentRecorded, assistantConsentNeedsReview, assistantMayHaveConsent, visibleChat}
}

export function assistantFailureMessage(failure: unknown) {
  if (failure instanceof ApiError) return assistantRecoveryMessage(failure.code) ?? failure.message
  return "本地连接中断。请检查保留记录，然后重试同一请求。"
}
