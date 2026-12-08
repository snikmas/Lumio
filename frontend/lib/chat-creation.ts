import {api, type Chat, type ReservedChat} from './workspace-api'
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

export function rememberChatCreation(value: ChatCreation | null) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else sessionStorage.removeItem(key)
  } catch { /* Server receipts still permit recovery within this page. */ }
}

/** Reconcile each durable receipt before replay; creation never grants model consent. */
export async function reserveChat(creation: ChatCreation, checkCurrent: () => void, previouslyAttempted: boolean) {
  const reserved = await assistantMutation<ReservedChat>('/chats', `/chats/actions/${creation.id}`, creation.id,
    {title: creation.title, ...(creation.applicationId ? {reservation: true} : {})},
    {recoverReservation: true, previouslyAttempted}).perform(checkCurrent)
  checkCurrent()
  if (!creation.applicationId) return api<Chat>(`/chats/${reserved.session_id}`)
  const path = `/chats/${reserved.session_id}`
  const selectionAttempted = Boolean(creation.selection)
  if (!creation.selection) {
    const snapshot = await api<Chat>(path)
    checkCurrent()
    creation.selection = {id: crypto.randomUUID(), context: snapshot.context_revision}
    rememberChatCreation(creation)
  }
  const {id, context} = creation.selection
  await assistantMutation(`${path}/actions`, `${path}/actions/${id}`, id,
    {operation: 'select', application_id: creation.applicationId, expected_context: context},
    {previouslyAttempted: selectionAttempted}).perform(checkCurrent)
  checkCurrent()
  const bound = await api<Chat>(path)
  checkCurrent()
  return bound
}
