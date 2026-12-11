'use client'

import * as responses from './response-schemas'
import {useNotice} from "./use-notice"
import {useCallback, useEffect, useRef, useState} from 'react'
import {api, ApiError, json} from './workspace-api'

export type DeadlineSettings = responses.ResponseOf<typeof responses.DeadlineSettingsSchema>



export type DeadlineNotification = responses.ResponseOf<typeof responses.DeadlineNotificationSchema>

type Inbox = responses.ResponseOf<typeof responses.DeadlineInboxSchema>

const path = '/deadline-notifications'

export function useDeadlineNotifications() {
  const [inbox, setInbox] = useState<Inbox | null>(null)
  const [readError, setReadError] = useState(false)
  const [pending, setPending] = useState(false)
  const [writeError, setWriteError] = useNotice()
  const reader = useRef<{controller: AbortController; done: Promise<void>} | null>(null)
  const writing = useRef(false)

  const refresh = useCallback(() => {
    if (writing.current) return Promise.resolve()
    if (reader.current) return reader.current.done
    const controller = new AbortController()
    const {signal} = controller
    const done = api(path, responses.DeadlineInboxSchema, {signal}).then(latest => {
      if (signal.aborted) return
      setInbox(latest)
      setReadError(false)
    }).catch(() => {
      if (!signal.aborted) setReadError(true)
    }).finally(() => {
      if (reader.current?.controller === controller) reader.current = null
    })
    reader.current = {controller, done}
    return done
  }, [])

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    refreshVisible()
    const timer = window.setInterval(refreshVisible, 30_000)
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      reader.current?.controller.abort()
      reader.current = null
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [refresh])

  async function update(suffix: string, body: object, failureMessage: string) {
    if (writing.current) return false
    writing.current = true
    reader.current?.controller.abort()
    reader.current = null
    setPending(true)
    setWriteError('')
    try {
      setInbox(await api(`${path}/${suffix}`, responses.DeadlineInboxSchema, json(body, 'PATCH')))
      setReadError(false)
      return true
    } catch (failure) {
      setWriteError(failure instanceof ApiError && failure.code === 'outcome_unknown'
        ? "连接曾中断，请核对当前保存状态。"
        : failureMessage)
    } finally {
      writing.current = false
      setPending(false)
    }
    // Even a rejected write may refer to an event superseded in another tab.
    await refresh()
    return false
  }

  return {
    inbox, readError, pending, writeError,
    refresh,
    clearWriteError: () => setWriteError(''),
    mark: (id: string, action: 'read' | 'dismiss') =>
      update(encodeURIComponent(id), {action}, "提醒可能已更新。请查看最新提醒后重试。"),
    saveSettings: (settings: Partial<DeadlineSettings>) =>
      update('settings', settings, "无法保存提醒设置，请检查输入后重试。"),
    watch: (id: string, watch: boolean) =>
      update(`watch/${encodeURIComponent(id)}`, {watch}, "无法更新收藏提醒，请重新读取后重试。"),
  }
}

export type DeadlineNotifications = ReturnType<typeof useDeadlineNotifications>
