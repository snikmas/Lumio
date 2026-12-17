'use client'

import {useEffect, useState} from 'react'
import {calendarDay} from './calendar-day'

export function useCatalogueDay() {
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    function checkDate() {
      const now = new Date()
      setToday(previous => calendarDay(previous) === calendarDay(now)
        && calendarDay(previous, 'Asia/Shanghai') === calendarDay(now, 'Asia/Shanghai')
        ? previous : now)
    }
    const timer = window.setInterval(checkDate, 60_000)
    window.addEventListener('focus', checkDate)
    document.addEventListener('visibilitychange', checkDate)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', checkDate)
      document.removeEventListener('visibilitychange', checkDate)
    }
  }, [])
  return today
}
