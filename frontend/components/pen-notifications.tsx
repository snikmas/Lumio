'use client'

import {ArrowRight, Bell} from 'lucide-react'
import {useAcademicLabel} from '@/lib/academic-names'
import {currentLanguage, t} from '@/lib/language'
import type {DeadlineNotification, DeadlineNotifications} from '@/lib/use-deadline-notifications'
import {GmailNotifications} from './gmail-pilot'
import {NotificationTime} from './notification-time'
import styles from './pen-workspace.module.css'

export default function PenNotifications({notifications: n, onOpen}: {
  notifications: DeadlineNotifications
  onOpen: (item: DeadlineNotification) => boolean
}) {
  const {inbox} = n
  const en = currentLanguage() === 'en'
  const label = useAcademicLabel()
  return <>
    <section className={styles.review}>
      <header>
        <h1>{en ? 'Notifications' : '通知'}</h1>
      </header>
      {n.readError && <div role="alert" className="connection-notice">
        {en ? 'Could not load notifications.' : '无法读取通知。'}
        <button type="button" onClick={() => void n.refresh()}>{en ? 'Try again' : '重试'}</button>
      </div>}
      {n.writeError && <p role="alert">{n.writeError}</p>}
      {!inbox && !n.readError && <p role="status">{en ? 'Loading notifications…' : '正在读取通知…'}</p>}
      {inbox && !n.readError && inbox.items.length === 0 && <div className={styles.empty}>
        <Bell size={32} aria-hidden="true"/>
        <h2>{en ? 'No deadline reminders' : '没有截止提醒'}</h2>
        <p>{en ? 'Watch a saved course or confirm a deadline in Plan.' : '关注已收藏的课程，或在申请计划中确认截止日期。'}</p>
      </div>}
      {inbox && !n.readError && inbox.items.map(item => {
        const title = item.title.split(' · ').map(label).join(' · ')
        const open = en ? 'Open' : '查看'
        const mark = en ? 'Mark read' : '标为已读'
        return <article className={styles.notification} key={item.id}>
          <Bell size={20} aria-hidden="true"/>
          <div>
            <h2>{title}</h2>
            <p>{item.kind === 'source_review' && <>{item.provisional
              ? en ? 'Provisional date · Verify the time and time zone with HIT' : '日期待核实 · 请向哈工大确认具体时间和时区'
              : t("上次记录的日期，来源需核对")} · </>}{item.read ? t("已读") : t("未读")}</p>
            <NotificationTime notice={item} timezone={inbox.settings.timezone}/>
            {item.kind === 'source_review' && item.provisional && item.source_url.startsWith('https://') &&
              <a className="outline-button" href={item.source_url} target="_blank" rel="noreferrer">{t("核对日期来源")}</a>}
          </div>
          <button type="button" className="outline-button" aria-label={`${open} · ${title}`} onClick={() => onOpen(item)}>
            {open} <ArrowRight size={14} aria-hidden="true"/>
          </button>
          <button type="button" className="outline-button" aria-label={`${mark} · ${title}`}
            disabled={n.pending || item.read} onClick={() => void n.mark(item.id, 'read')}>{mark}</button>
        </article>
      })}
    </section>
    <GmailNotifications/>
  </>
}
