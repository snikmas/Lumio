'use client'

import {useEffect, useState} from 'react'

export function useCatalogueDay() {
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    function checkDate() {
      setToday(new Date())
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
