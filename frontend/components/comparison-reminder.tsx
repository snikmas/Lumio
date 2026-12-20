'use client'

import {comparisonDateLabel} from '@/lib/funding-comparisons'

import {checkDateStatus, useCheckDate, useCheckDates} from '@/lib/plan-check-dates'
import {calendarDay} from '@/lib/calendar-day'
import type {SavedComparisonDates} from '@/lib/funding-comparisons'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

const keyFor = (id: string) => 'lumio.batch-check.v1.' + id

function reminderLabel(date: string, today: string) {
  const status = checkDateStatus(date, today)
  return [copy('Personal reminder', '个人提醒'), status, date, copy('Verify the admission batch', '核实申请批次')].join(' · ')
}

export function ComparisonReminder({id, when}: {id: string; when: Date}) {
  const today = calendarDay(when)
  const {saved, date, setDate, failed, valid, change} = useCheckDate(keyFor(id), today)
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
  const reminders = useCheckDates(items, item => keyFor(item.comparison_id))
  if (!reminders.length) return null
  return <section className={className}><div>
    <h2>{copy('Batch checks in this browser', '本浏览器中的批次提醒')}</h2>
    {reminders.map(({item, date}) => <p key={item.comparison_id}>
      <strong>{reminderLabel(date, calendarDay(when))}</strong><br/>
      {comparisonDateLabel(item)}
    </p>)}
    <button type="button" className="outline-button" onClick={onReview}>{copy('Review reminders in Saved', '在收藏中查看提醒')}</button>
  </div></section>
}
