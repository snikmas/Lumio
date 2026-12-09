import {currentLanguage} from './language.ts'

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
