'use client'

import { useEffect,type RefObject } from 'react'

export function useWorkspacePolling(refresh: () => Promise<void>, chatId: string | null, applicationId: string | null, generation: RefObject<number>) {
  useEffect(() => {
    let disposed = false
    let timer: number
    const poll = async () => {
      if (document.visibilityState === 'visible') await refresh()
      if (!disposed) timer = window.setTimeout(poll, 4000)
    }
    void poll()
    const focused = () => void refresh()
    window.addEventListener('focus', focused)
    return () => {disposed = true; window.clearTimeout(timer); window.removeEventListener('focus', focused); generation.current++}
  }, [refresh, chatId, applicationId, generation])

}
