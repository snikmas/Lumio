'use client'

import {useState, useSyncExternalStore} from 'react'
import {z} from 'zod/v4'
import {calendarDay} from '@/lib/calendar-day'
import type {SavedComparisonDates} from '@/lib/funding-comparisons'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

const keyFor = (id: string) => 'lumio.batch-check.v1.' + id
const dateSchema = z.iso.date()
const changed = 'lumio-batch-check'

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh)
  window.addEventListener(changed, refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener(changed, refresh)
  }
}

function savedDate(id: string) {
  try {
    const value = localStorage.getItem(keyFor(id))
    return value === null ? '' : dateSchema.safeParse(value).data ?? null
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    return null
  }
}

function reminderLabel(date: string, today: string) {
  const status = date < today ? copy('Overdue', '已逾期') : date === today ? copy('Today', '今天') : copy('Upcoming', '即将到来')
  return [copy('Personal reminder', '个人提醒'), status, date, copy('Verify the admission batch', '核实申请批次')].join(' · ')
}

export function ComparisonReminder({id, when}: {id: string; when: Date}) {
  const saved = useSyncExternalStore(subscribe, () => savedDate(id), () => '')
  const [date, setDate] = useState('')
  const [failed, setFailed] = useState(false)
  const today = calendarDay(when)
  const valid = dateSchema.safeParse(date).success && date >= today
  function change(next: string) {
    if (next && !valid) return
    try {
      if (next) localStorage.setItem(keyFor(id), next)
      else localStorage.removeItem(keyFor(id))
      setDate('')
      setFailed(false)
      window.dispatchEvent(new Event(changed))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setFailed(true)
    }
  }
  return <div>
    {saved === null ? <p role="alert">{copy('Cannot read the personal reminder. Check browser storage.',
      '无法读取个人提醒，请检查浏览器存储设置。')}</p> : saved ?
      <div className={styles.actions}>
        <p role="status">{reminderLabel(saved, today)}</p>
        <button className="outline-button" type="button" onClick={() => change('')}>{copy('Remove reminder', '移除提醒')}</button>
      </div> :
      <details>
        <summary>{copy('Remind me to verify the batch', '提醒我核实申请批次')}</summary>
        <p>{copy('Shown on Home in this browser only. This personal check is separate from official deadlines.',
          '仅在本浏览器的首页显示。个人提醒与官方截止日期分开记录。')}</p>
        <div className={styles.actions}>
          <label>{copy('Personal reminder date', '个人提醒日期')}
            <input type="date" min={today} value={date} onChange={event => setDate(event.target.value)}/>
          </label>
          <button type="button" className="outline-button" disabled={!valid} onClick={() => change(date)}>
            {copy('Set reminder', '设置提醒')}
          </button>
        </div>
        {date && !valid && <p role="alert">{copy('Choose today or a later date.', '请选择今天或之后的日期。')}</p>}
      </details>}
    {failed && <p role="alert">{copy('Could not update the reminder. Check browser storage and try again.',
      '提醒更新失败，请检查浏览器存储设置后重试。')}</p>}
  </div>
}

export function HomeReminders({items, when, className, onReview}: {
  items: SavedComparisonDates[]; when: Date; className: string; onReview: () => void
}) {
  // A per-version key lets two tabs update unrelated reminders independently.
  const dates = useSyncExternalStore(subscribe,
    () => items.map(item => savedDate(item.comparison_id)).join(','), () => '').split(',')
  const reminders = items.flatMap((item, index) => dates[index] ? [{item, date: dates[index]}] : [])
    .sort((a, b) => a.date.localeCompare(b.date))
  if (!reminders.length) return null
  return <section className={className}><div>
    <h2>{copy('Batch checks in this browser', '本浏览器中的批次提醒')}</h2>
    {reminders.map(({item, date}) => <p key={item.comparison_id}>
      <strong>{reminderLabel(date, calendarDay(when))}</strong><br/>
      {[item.university, item.title, item.intake, item.award?.title].filter(Boolean).join(' · ')}
    </p>)}
    <button type="button" className="outline-button" onClick={onReview}>{copy('Review reminders in Saved', '在收藏中查看提醒')}</button>
  </div></section>
}
