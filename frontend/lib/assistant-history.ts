import {t, currentLanguage} from './language.ts'
type HistoryItem = {session_id: string; title: string; created_at?: string; updated_at?: string}

export function assistantHistoryPreview(messages: {role: string; text: string}[]) {
  const text = messages.findLast(item => item.role === 'human')?.text
  if (text && /^confirm preference [a-f0-9]{20}$/.test(text)) return t("确认保存偏好变更")
  return text === 'cancel preference change' ? t("暂不保存偏好变更") : text
}

export function assistantHistoryLabel(chat: HistoryItem, chats: HistoryItem[], preview?: string) {
  const duplicates = chats.filter(item => item.title === chat.title)
    .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '') || a.session_id.localeCompare(b.session_id))
  const number = duplicates.findIndex(item => item.session_id === chat.session_id) + 1
  const suffix = currentLanguage() === 'en' ? ` (${number})` : `（${number}）`
  const title = duplicates.length > 1 && number > 0 ? chat.title + suffix : chat.title
  const timestamp = chat.updated_at || chat.created_at
  const date = timestamp ? new Date(timestamp) : null
  const activity = date && !Number.isNaN(date.getTime())
    ? `${chat.updated_at ? t("最近活动") : t("创建于")} ${new Intl.DateTimeFormat(currentLanguage(), {year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(date)}` : ''
  const excerpt = preview?.replace(/\s+/g, ' ').trim().slice(0, 48)
  return [title, activity, excerpt && excerpt !== chat.title ? excerpt : ''].filter(Boolean).join(' · ')
}

export function chatDate(timestamp?: string) {
  const date = timestamp ? new Date(timestamp) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(currentLanguage(), {month: 'short', day: 'numeric', year: 'numeric'}).format(date)
}

export function messageTime(timestamp?: string) {
  const date = timestamp ? new Date(timestamp) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(currentLanguage(), {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(date)
}
