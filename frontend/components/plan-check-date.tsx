'use client'

import {useRef, useState} from 'react'
import {planCheckKey, useCheckDate, checkDateStatus} from '@/lib/plan-check-dates'
import {copy} from '@/lib/preparation-labels'
import styles from './deadline-notifications.module.css'

export function PlanCheckDate({mode, applicationId, today, preparing}: {
  mode: string
  applicationId: string
  today: string
  preparing: boolean
}) {
  return <PersonalCheckDate storageKey={planCheckKey(mode, applicationId)} today={today}
    editable={preparing} hint={copy('Choose a day to review your documents or contact a supervisor before submitting. This date appears on Home in this browser only. It sends no alerts and leaves the official deadline unchanged.',
        '提交前，可以选一天检查材料或联系导师。日期仅在本浏览器的首页显示，不会发送通知，也不会更改官方截止时间。')}/>
}

export function PersonalCheckDate({storageKey, today, editable, hint}: {
  storageKey: string; today: string; editable: boolean; hint: string
}) {
  const {saved, date, setDate, valid, failed, change} = useCheckDate(storageKey, today)
  const [editing, setEditing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (!editable && !saved) return null

  function close() {
    setEditing(false)
    trigger.current?.focus()
  }

  return <>
    {saved && <p role="status">{copy('Personal check', '个人核对')} · {checkDateStatus(saved, today)} · <time dateTime={saved}>{saved}</time></p>}
    {saved === null && <p role="alert">{copy('Could not read your check date. Check browser storage.', '无法读取个人核对日期，请检查浏览器存储设置。')}</p>}
    {editable && <button ref={trigger} type="button" className="outline-button" aria-expanded={editing}
      onClick={() => {
        setDate(saved ?? '')
        setEditing(!editing)
      }}>
      {saved ? copy('Change check date', '更改核对日期') : copy('Set a personal check date', '设置个人核对日期')}
    </button>}
    {editing && editable && <form className={styles.deadlineForm}
      onSubmit={event => {
        event.preventDefault()
        if (valid && change(date)) close()
      }}>
      <p>{hint}</p>
      <label>{copy('Personal check date', '个人核对日期')}
        <input type="date" required min={today} value={date} onChange={event => setDate(event.target.value)}/>
      </label>
      {date && !valid && <p role="alert">{copy('Choose today or a later date.', '请选择今天或之后的日期。')}</p>}
      <div className={styles.actions}>
        <button type="submit" className="primary-button" disabled={!valid || date === saved}>{copy('Save check date', '保存核对日期')}</button>
        <button type="button" className="outline-button" onClick={close}>{copy('Cancel', '取消')}</button>
      </div>
    </form>}
    {saved && !editing && <button type="button" className="outline-button" onClick={() => {
      if (change('')) close()
    }}>{copy('Remove check date', '移除核对日期')}</button>}
    {failed && <p role="alert">{copy('Could not update the check date. Check browser storage and try again.',
      '核对日期更新失败，请检查浏览器存储设置后重试。')}</p>}
  </>
}
