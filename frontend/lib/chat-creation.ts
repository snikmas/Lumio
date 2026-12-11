import {saveRecoveryMarker, recoveryStorageMessage} from './recovery-storage'
import * as responses from './response-schemas'
import {api, ApiError} from './workspace-api'
import {assistantMutation} from './assistant-actions'

export type ChatCreation = {
  id: string
  origin: string | null
  applicationId: string | null
  draft: string
  title: string
  selection?: {id: string; context: string}
}
const key = 'lumio-chat-creation'
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export function restoreChatCreation(): ChatCreation | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (value && uuid.test(value.id) && (value.origin === null || uuid.test(value.origin)) &&
        (value.applicationId === null || uuid.test(value.applicationId)) && typeof value.draft === 'string' && typeof value.title === 'string' &&
        (!value.selection || (uuid.test(value.selection.id) && typeof value.selection.context === 'string'))) return value
  } catch { /* Storage may be disabled. */ }
  return null
}

export function rememberChatCreation(value: ChatCreation | null, required = false) {
  if (value) {
    const saved = saveRecoveryMarker(key, value)
    if (!saved && required) throw new ApiError('recovery_storage_unavailable', recoveryStorageMessage)
    return saved
  }
  try { sessionStorage.removeItem(key); return true }
  catch { return false }
}

/** Reconcile each durable receipt before replay; creation never grants model consent. */
export async function reserveChat(creation: ChatCreation, checkCurrent: () => void, previouslyAttempted: boolean) {
  rememberChatCreation(creation, true)
  const reserved = await assistantMutation('/chats', responses.ReservedChatSchema, `/chats/actions/${creation.id}`, creation.id,
    {title: creation.title, ...(creation.applicationId ? {reservation: true} : {})},
    {recoverReservation: true, previouslyAttempted}).perform(checkCurrent)
  checkCurrent()
  if (!creation.applicationId) return api(`/chats/${reserved.session_id}`, responses.ChatSchema)
  const path = `/chats/${reserved.session_id}`
  const selectionAttempted = Boolean(creation.selection)
  if (!creation.selection) {
    const snapshot = await api(path, responses.ChatSchema)
    checkCurrent()
    creation.selection = {id: crypto.randomUUID(), context: snapshot.context_revision}
  }
  rememberChatCreation(creation, true)
  const {id, context} = creation.selection
  await assistantMutation(`${path}/actions`, responses.SessionReceiptSchema, `${path}/actions/${id}`, id,
    {operation: 'select', application_id: creation.applicationId, expected_context: context},
    {previouslyAttempted: selectionAttempted}).perform(checkCurrent)
  checkCurrent()
  const bound = await api(path, responses.ChatSchema)
  checkCurrent()
  return bound
}
