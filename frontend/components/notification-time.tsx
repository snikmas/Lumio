import {currentLanguage, t} from '../lib/language'
import {calendarDatePattern, reminderTime, sourceTime} from '../lib/deadline-display'
import type {DeadlineNotification} from '@/lib/use-deadline-notifications'

export function NotificationTime({notice, timezone, remaining, className}: {
  notice: DeadlineNotification
  timezone: string
  remaining?: string | null
  className?: string
}) {
  const date = reminderTime(notice.due_at, timezone)
  const original = sourceTime(notice.due_at, notice.source_calendar_timezone)
  const calendarNote = calendarDatePattern.test(notice.due_at) && (notice.source_calendar_timezone
    ? t("具体时间未确认 · 来源时区 {0}", notice.source_calendar_timezone) : t("具体时间和时区未确认"))
  return <>
    {date && <p><time dateTime={notice.due_at}>{date}</time>{remaining && ` · ${remaining}`}{calendarNote && ` · ${calendarNote}`}</p>}
    {original && (!date || original.zone !== timezone) && <p className={className}>
      {currentLanguage() === 'en' ? 'Source time' : '来源时间'} · {original.date} {original.time} {original.zone || t("时区待核对")}
    </p>}
  </>
}
