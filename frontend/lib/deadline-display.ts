import {currentLanguage} from './language'

export const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/

export function reminderTime(value: string, timezone: string) {
  // Calendar-only deadlines belong to the issuing institution's day.
  if (calendarDatePattern.test(value)) return value
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) return null
  const en = currentLanguage() === 'en'
  try {
    const formatted = new Intl.DateTimeFormat(currentLanguage(), {
      timeZone: timezone, dateStyle: 'medium', timeStyle: date.getUTCSeconds() ? 'medium' : 'short', hourCycle: 'h23',
    }).format(date)
    return en ? `${formatted} (${timezone})` : `${formatted}（${timezone}）`
  } catch (failure) {
    if (failure instanceof RangeError) return null
    throw failure
  }
}

export function sourceTime(value: string, sourceTimezone?: string | null) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value)
  if (!match) return null
  const [, date, minutes, seconds, offset] = match
  const zone = sourceTimezone || (offset ? offset === 'Z' ? 'UTC' : `UTC${offset}` : '')
  const time = seconds && seconds !== '00' ? `${minutes}:${seconds}` : minutes
  return {date, time, zone}
}
