import {currentLanguage, t} from './language.ts'
import type {ChatSummary} from './workspace-api'
import type {AssistantFile} from './assistant-files'

export type DraftChat = Pick<ChatSummary, 'session_id' | 'title' | 'selected_application_id'>

export function conversationHistory(
  recent: ChatSummary[], scoped: Record<string, ChatSummary[]>, drafts: Record<string, string>,
  files: Record<string, readonly AssistantFile[]>, details: Record<string, DraftChat>,
) {
  const recentIds = new Set(recent.map(item => item.session_id))
  const older = new Map(Object.values(scoped).flat().map(item => [item.session_id, item]))
  const chats = [...recent, ...[...older.values()].filter(item => !recentIds.has(item.session_id))]
  const listed = new Set(chats.map(item => item.session_id))
  const draftIds = new Set([...Object.keys(drafts), ...Object.keys(files)])
  const hasDraft = (id: string) => Boolean(drafts[id]?.trim() || files[id]?.length)
  const assistantUnlistedDraftChats = [...draftIds].flatMap(id => {
    if (!id || !hasDraft(id) || listed.has(id)) return []
    return [details[id] ?? {session_id: id, title: t("新对话"), selected_application_id: null}]
  })
  return {chats, assistantUnlistedDraftChats, hasDraft}
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>()
const timeFormatters = new Map<string, Intl.DateTimeFormat>()
function formatter(cache: Map<string, Intl.DateTimeFormat>, options: Intl.DateTimeFormatOptions) {
  const language = currentLanguage()
  let value = cache.get(language)
  if (!value) {value = new Intl.DateTimeFormat(language, options); cache.set(language, value)}
  return value
}

export function chatDate(timestamp?: string) {
  const date = timestamp ? new Date(timestamp) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return formatter(dateFormatters, {month: 'short', day: 'numeric', year: 'numeric'}).format(date)
}

export function messageTime(timestamp?: string) {
  const date = timestamp ? new Date(timestamp) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return formatter(timeFormatters, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(date)
}
