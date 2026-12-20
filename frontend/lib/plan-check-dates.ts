'use client'

import {useState, useSyncExternalStore} from 'react'
import {z} from 'zod/v4'
import {calendarDay} from './calendar-day'
import {copy} from './preparation-labels'

const dateSchema = z.iso.date()
const changed = 'lumio-personal-check-date'

// The local workspace has one applicant. Only look up UUIDs in their current
// records, and keep demo dates separate from local applications.
export function planCheckKey(mode: string, applicationId: string) {
  return 'lumio.plan-check.v1.' + JSON.stringify([mode, applicationId])
}

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh)
  window.addEventListener(changed, refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener(changed, refresh)
  }
}

function savedDate(key: string) {
  try {
    const value = localStorage.getItem(key)
    return value === null ? '' : dateSchema.safeParse(value).data ?? null
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    return null
  }
}

export function useCheckDate(key: string, today: string) {
  const saved = useSyncExternalStore(subscribe, () => savedDate(key), () => '')
  const [date, setDate] = useState('')
  const [failed, setFailed] = useState(false)
  const valid = dateSchema.safeParse(date).success && date >= today

  function change(next: string) {
    if (next && (!valid || next !== date || next < calendarDay(new Date()))) return false
    try {
      if (next) localStorage.setItem(key, next)
      else localStorage.removeItem(key)
      setDate('')
      setFailed(false)
      window.dispatchEvent(new Event(changed))
      return true
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setFailed(true)
      return false
    }
  }
  return {saved, date, setDate, valid, failed, change}
}

export function useCheckDates<T>(items: T[], keyFor: (item: T) => string) {
  // A string snapshot stays stable across renders. Only ISO dates can reach it.
  const dates = useSyncExternalStore(subscribe,
    () => items.map(item => savedDate(keyFor(item))).join(','), () => '').split(',')
  return items.flatMap((item, index) => dates[index] ? [{item, date: dates[index]}] : [])
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function checkDateStatus(date: string, today: string) {
  return date < today ? copy('Overdue', '已逾期') : date === today ? copy('Today', '今天') : copy('Upcoming', '即将到来')
}
