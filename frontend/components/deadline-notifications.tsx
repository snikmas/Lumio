'use client'

import {useNotice} from "../lib/use-notice"
import {localizedLabels, t, currentLanguage} from '../lib/language'
import {useAcademicLabel} from '@/lib/academic-names'
import {useRef, useState} from 'react'
import {Bell, X} from 'lucide-react'
import type {
  DeadlineNotification, DeadlineNotifications, DeadlineSettings,
} from '@/lib/use-deadline-notifications'
import styles from './deadline-notifications.module.css'

const kindCopy = localizedLabels({
  deadline_due: '截止提醒',
  deadline_overdue: '已过记录的截止',
  opportunity_opened: '已到记录的开放',
  opportunity_closed: '已过本轮截止',
})

const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/

function notificationDate(value: string, timezone: string) {
  // A source calendar date has no time or offset to convert.
  if (calendarDatePattern.test(value)) return value
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) return null
  return new Intl.DateTimeFormat(currentLanguage(), {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
  }).format(date) + `（${timezone}）`
}

function sourceLink(value: string) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

export function DeadlineNotificationsButton({notifications: n, onOpenRecord, onOpenSaved, onOpenPlan}: {
  notifications: DeadlineNotifications
  onOpenRecord: (notice: DeadlineNotification) => boolean
  onOpenSaved?: () => boolean
  onOpenPlan?: () => boolean
}) {
  const chinese = useAcademicLabel()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const navigating = useRef(false)
  const {inbox} = n
  const count = !inbox || n.readError ? 0 : inbox.quiet_now
    ? inbox.items.filter(item => !item.read && item.presentation_allowed).length : inbox.unread_count
  const label = count ? t("截止提醒，{0} 条未读", count) : t("截止提醒")

  async function readInbox() {
    setChecking(true)
    await n.refresh()
    setChecking(false)
  }

  function openInbox() {
    n.clearWriteError()
    setOpen(true)
    dialog.current?.showModal()
    title.current?.focus()
    void readInbox()
  }

  function closeAfterNavigation(notice: DeadlineNotification) {
    if (n.pending || !onOpenRecord(notice)) return
    navigating.current = true
    dialog.current?.close()
  }

  function openDestination(navigate?: () => boolean) {
    if (n.pending || !navigate || !navigate()) return
    navigating.current = true
    dialog.current?.close()
  }

  async function changeItem(notice: DeadlineNotification, action: 'read' | 'dismiss', target: HTMLElement | null) {
    if (n.pending) return
    if (await n.mark(notice.id, action) && dialog.current?.open) {
      if (action === 'read' && target?.isConnected) target.focus({preventScroll: true})
      else title.current?.focus({preventScroll: true})
    }
  }

  return <>
    <button ref={trigger} type="button" className={styles.trigger} aria-label={label} title={label}
      aria-haspopup="dialog" aria-controls="deadline-notifications" onClick={openInbox}>
      <Bell size={20} aria-hidden="true"/>
      {count > 0 && <span className={styles.count} aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </button>
    <dialog ref={dialog} id="deadline-notifications" aria-labelledby="deadline-notifications-title"
      className={styles.dialog} onClose={() => {
        setOpen(false)
        if (!navigating.current) trigger.current?.focus()
        navigating.current = false
      }}>
      <header className={styles.header}>
        <h2 ref={title} tabIndex={-1} id="deadline-notifications-title">{t("截止提醒")}</h2>
        <button type="button" className="icon-button" aria-label={t("关闭截止提醒")} onClick={() => dialog.current?.close()}>
          <X size={20} aria-hidden="true"/>
        </button>
      </header>
      {open && <div className={styles.content}>
        {n.writeError && <p role="alert" className="connection-notice">{n.writeError}</p>}
        {checking ? <p role="status">{t("正在读取截止提醒…")}</p>
          : n.readError ? <div className="connection-notice">
            <p role="alert">{t("暂时无法读取截止提醒。")}</p>
            <button type="button" className="outline-button" onClick={() => void readInbox()}>{t("重新读取提醒")}</button>
          </div>
          : inbox && <>
            <p className={styles.meta} role="status">
              {inbox.unread_count ? t("{0} 条未读", inbox.unread_count) : t("没有未读提醒")}
              {inbox.quiet_now && t(" · 当前为免打扰时段")}
            </p>
            {inbox.items.length === 0 ? <div className={styles.empty}>
              <p>{t("目前没有截止提醒。你可以在收藏中开启日期提醒，或在申请计划中核对截止日期。")}</p>
              <div className={styles.actions}>
                {onOpenSaved && <button type="button" className="outline-button" onClick={() => openDestination(onOpenSaved)}>{t("去收藏开启提醒")}</button>}
                {onOpenPlan && <button type="button" className="outline-button" onClick={() => openDestination(onOpenPlan)}>{t("去申请计划核对日期")}</button>}
              </div>
            </div>
              : <ul className={styles.list} aria-label={t("提醒列表")}>
                {inbox.items.map(notice => {
                  const noticeTitle = notice.title.split(' · ').map(chinese).join(' · ')
                  const dateOnly = calendarDatePattern.test(notice.due_at)
                  const date = notificationDate(notice.due_at, inbox.settings.timezone)
                  const source = sourceLink(notice.source_url)
                  const needsReview = notice.kind === 'source_review'
                  const status = needsReview ? t("上次记录的日期，来源需核对") : notice.kind === 'deadline_due'
                    ? kindCopy.deadline_due : kindCopy[notice.kind] + (dateOnly ? t("日期") : t("时间"))
                  const funding = notice.event === 'funding_application'
                  const calendarNote = dateOnly && (notice.source_calendar_timezone
                    ? t("具体时间未确认 · 来源时区 {0}", notice.source_calendar_timezone) : t("具体时间和时区未确认"))
                  let remaining: string | null = null
                  if (notice.kind === 'deadline_due') {
                    if (!dateOnly) remaining = notice.days_remaining === 0 ? t("今天截止") : t("还有 {0} 天", notice.days_remaining)
                    else if (notice.days_remaining > 0) remaining = notice.source_calendar_timezone
                      ? t("距记录的截止日期还有 {0} 天", notice.days_remaining)
                      : t("距记录的截止日期约 {0} 天", notice.days_remaining)
                    else if (notice.source_calendar_timezone) remaining = t("已到记录的截止日期")
                  }
                  const openLabel = notice.application_id ? t("查看计划")
                    : notice.funding_opportunity_id ? t("查看资助准备") : t("查看收藏")
                  return <li key={notice.id} className={styles.notice}>
                    <p className={styles.meta}>{funding && t("资助申请 · ")}{status} · {notice.read ? t("已读") : t("未读")}</p>
                    <h3 tabIndex={-1}>{noticeTitle}</h3>
                    {date && <p><time dateTime={notice.due_at}>{date}</time>{remaining && ` · ${remaining}`}{calendarNote && ` · ${calendarNote}`}</p>}
                    <div className={styles.actions}>
                      <button type="button" className="primary-button" aria-disabled={n.pending}
                        aria-label={`${openLabel}：${noticeTitle}`} onClick={() => closeAfterNavigation(notice)}>{openLabel}</button>
                      {source && <a className={styles.textAction} href={source} target="_blank" rel="noreferrer">
                        {needsReview ? t("核对日期来源") : t("日期来源")}</a>}
                      {!notice.read && <button type="button" className={styles.textAction} aria-disabled={n.pending}
                        onClick={event => void changeItem(notice, 'read', event.currentTarget.closest('li')?.querySelector('h3') ?? null)}>{t("标为已读")}</button>}
                      <button type="button" className={styles.textAction} aria-disabled={n.pending}
                        onClick={() => void changeItem(notice, 'dismiss', null)}>{t("移除此提醒")}</button>
                    </div>
                  </li>
                })}
              </ul>}
          </>}
      </div>}
      {open && inbox && <details className={styles.settings}>
          <summary>{t("提醒设置")}</summary>
          <DeadlinePreferences settings={inbox.settings} pending={n.pending || n.readError || checking}
            save={n.saveSettings} clearError={n.clearWriteError}/>
        </details>}
    </dialog>
  </>
}

function DeadlinePreferences({settings, pending, save, clearError}: {
  settings: DeadlineSettings
  pending: boolean
  save: (settings: Partial<DeadlineSettings>) => Promise<boolean>
  clearError: () => void
}) {
  const [draft, setDraft] = useState<Partial<Pick<DeadlineSettings, 'timezone' | 'urgent_override'>>>({})
  const [quiet, setQuiet] = useState<{enabled: boolean; start: string; end: string} | null>(null)
  const [feedback, setFeedback] = useNotice()
  const [invalidZone, setInvalidZone] = useState(false)
  const [invalidHours, setInvalidHours] = useState(false)
  const zone = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLInputElement>(null)
  const [zones] = useState(() => Intl.supportedValuesOf('timeZone'))
  const value = {...settings, ...draft}
  const quietValue = quiet ?? {
    enabled: settings.quiet_hours_start !== null,
    start: settings.quiet_hours_start ?? '22:00',
    end: settings.quiet_hours_end ?? '07:00',
  }

  const changed = value.timezone.trim() !== settings.timezone
    || value.urgent_override !== settings.urgent_override
    || (quietValue.enabled ? quietValue.start : null) !== settings.quiet_hours_start
    || (quietValue.enabled ? quietValue.end : null) !== settings.quiet_hours_end

  function clearFeedback() {
    setFeedback('')
    setInvalidHours(false)
    clearError()
  }

  function edit(patch: typeof draft) {
    setDraft(current => ({...current, ...patch}))
    clearFeedback()
  }

  function editQuiet(patch: Partial<typeof quietValue>) {
    setQuiet({...quietValue, ...patch})
    clearFeedback()
  }

  return <form className={styles.form} aria-label={t("提醒设置")} onSubmit={async event => {
    event.preventDefault()
    if (pending || !changed) return
    setFeedback('')
    const next: Partial<DeadlineSettings> = {...draft}
    if (draft.timezone !== undefined) {
      const timezone = draft.timezone.trim()
      try {
        // A fixed offset is not an IANA time zone.
        if (/^[+-]/.test(timezone)) throw new RangeError()
        new Intl.DateTimeFormat(currentLanguage(), {timeZone: timezone})
      } catch {
        setInvalidZone(true)
        zone.current?.focus()
        return
      }
      next.timezone = timezone
    }
    if (quiet) {
      if (quiet.enabled && quiet.start === quiet.end) {
        setInvalidHours(true)
        end.current?.focus()
        return
      }
      next.quiet_hours_start = quiet.enabled ? quiet.start : null
      next.quiet_hours_end = quiet.enabled ? quiet.end : null
    }
    if (Object.keys(next).length === 0) return
    if (await save(next)) {
      setDraft({})
      setQuiet(null)
      setFeedback("提醒设置已保存。")
    }
  }}>
    <div className={styles.zone}>
      <label>{t("提醒时区")}
        <input ref={zone} required list="deadline-timezones" value={value.timezone}
          disabled={pending}
          aria-invalid={invalidZone || undefined} aria-describedby={invalidZone ? 'deadline-timezone-error' : undefined}
          onChange={event => {setInvalidZone(false); edit({timezone: event.target.value})}}/>
      </label>
      <datalist id="deadline-timezones">{['UTC', ...zones].map(id => <option key={id} value={id}/>)}</datalist>
      <button type="button" className="outline-button" disabled={pending} onClick={() => {
        setInvalidZone(false)
        edit({timezone: Intl.DateTimeFormat().resolvedOptions().timeZone})
      }}>{t("使用设备时区")}</button>
    </div>
    {invalidZone && <p id="deadline-timezone-error" role="alert">{t("请选择有效的时区，例如 Asia/Shanghai。")}</p>}
    <label className={styles.check}><input type="checkbox" checked={quietValue.enabled} disabled={pending}
      onChange={event => editQuiet({enabled: event.target.checked})}/>{t("启用免打扰时段")}</label>
    {quietValue.enabled && <div className={styles.times}>
      <label>{t("开始时间")}<input type="time" required value={quietValue.start} disabled={pending}
        onChange={event => editQuiet({start: event.target.value})}/></label>
      <label>{t("结束时间")}<input ref={end} type="time" required value={quietValue.end} disabled={pending}
        aria-invalid={invalidHours || undefined} aria-describedby={invalidHours ? 'deadline-quiet-error' : undefined}
        onChange={event => editQuiet({end: event.target.value})}/></label>
    </div>}
    {invalidHours && <p id="deadline-quiet-error" role="alert">{t("开始时间和结束时间必须不同。")}</p>}
    <label className={styles.check}><input type="checkbox" checked={value.urgent_override} disabled={pending}
      aria-describedby="deadline-urgent-note" onChange={event => edit({urgent_override: event.target.checked})}/>
      {t("在免打扰时段显示紧急提醒")}</label>
    <p className={styles.meta} id="deadline-urgent-note">{t("包括已过记录截止日期和一天内截止的提醒。所有提醒均可在此查看。")}</p>
    <div className={styles.actions}>
      <button type="submit" className="primary-button" disabled={pending || !changed}>{t("保存提醒设置")}</button>
      <span role="status">{feedback || (!changed ? t("当前设置已保存，修改后可保存。") : t("有未保存的设置修改。"))}</span>
    </div>
  </form>
}

export function SavedDeadlineWatch({id, notifications: n}: {id: string; notifications: DeadlineNotifications}) {
  const [failed, setFailed] = useState(false)
  const available = n.inbox !== null && !n.readError
  const watching = n.inbox?.watched_saved_ids.includes(id) ?? false
  const tracked = n.inbox?.items.find(notice => notice.saved_id === id)
  const trackedDate = tracked && n.inbox ? notificationDate(tracked.due_at, n.inbox.settings.timezone) : null
  const trackedSource = tracked ? sourceLink(tracked.source_url) : null
  return <div className={styles.watch}>
    {available ? <button type="button" className="outline-button" aria-label={t("日期提醒")} aria-pressed={watching}
      aria-disabled={n.pending} onClick={async () => {
        if (n.pending) return
        setFailed(false)
        setFailed(!await n.watch(id, !watching))
      }}><Bell size={16} aria-hidden="true"/>{t("日期提醒：")}{watching ? t("已开启") : t("已关闭")}</button>
      : n.readError ? <button type="button" className="outline-button" onClick={() => void n.refresh()}>{t("重新读取日期提醒")}</button>
      : <p className={styles.meta} role="status">{t("正在读取日期提醒…")}</p>}
    {available && <p className={styles.meta} role="status">{n.pending ? t("正在更新日期提醒…")
      : watching ? t("已开启。仅提醒有来源的开放和截止日期。") : t("日期提醒已关闭。")}</p>}
    {available && watching && trackedDate && <p className={styles.meta}>{tracked?.kind === 'source_review' ? t("上次记录日期，需复核") : t("当前提醒日期")} · {trackedDate}{trackedSource && <> · <a href={trackedSource} target="_blank" rel="noreferrer">{t("日期来源")}</a></>}</p>}
    {failed && <p role="alert">{t("无法确认提醒设置，请查看当前状态后重试。")}</p>}
  </div>
}
