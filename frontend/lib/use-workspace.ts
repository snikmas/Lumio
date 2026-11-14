'use client'

import {useCallback, useEffect, useRef, useState} from 'react'
import {api, ApiError, bootstrap, json, type Application, type Chat, type ChatSummary, type Connection, type Detail, type Document, type Preparation} from './workspace-api'

export function useWorkspace() {
  const [connection, setConnection] = useState<Connection | null>(null)
  const [applications, setApplications] = useState<Application[]>([])
  const [documents, setDocuments] = useState<Document[]>([])
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [chatId, setChatId] = useState<string | null>(null)
  const [applicationId, setApplicationId] = useState<string | null>(null)
  const [chat, setChat] = useState<Chat | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const pending = useRef<(() => Promise<unknown>) | null>(null)
  const running = useRef(false)
  const generation = useRef(0)
  const mounted = useRef(true)
  const identity = useRef({chatId, applicationId})
  identity.current = {chatId, applicationId}

  useEffect(() => {
    mounted.current = true
    setChatId(sessionStorage.getItem('jingdong-chat-id'))
    setApplicationId(sessionStorage.getItem('jingdong-application-id'))
    return () => {mounted.current = false; generation.current++}
  }, [])

  const refresh = useCallback(async () => {
    if (identity.current.chatId !== chatId || identity.current.applicationId !== applicationId) return
    const request = ++generation.current
    try {
      const link = await bootstrap()
      if (mounted.current && request === generation.current) setConnection(link)
      const [apps, docs, conversations, currentChat, currentApp] = await Promise.all([
        api<Application[]>('/applications'), api<Document[]>('/documents'), api<ChatSummary[]>('/chats'),
        chatId ? api<Chat>(`/chats/${chatId}`) : Promise.resolve(null),
        applicationId ? api<Detail>(`/applications/${applicationId}`) : Promise.resolve(null),
      ])
      if (!mounted.current || request !== generation.current) return
      setConnection(link); setApplications(apps); setDocuments(docs); setChats(conversations)
      setChat(currentChat); setDetail(currentApp)
    } catch (failure) {
      if (mounted.current && request === generation.current) setError((failure as Error).message)
    }
  }, [chatId, applicationId])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {if (document.visibilityState === 'visible') void refresh()}, 4000)
    const focused = () => void refresh()
    window.addEventListener('focus', focused)
    return () => {window.clearInterval(timer); window.removeEventListener('focus', focused); generation.current++}
  }, [refresh])

  function selectChat(id: string | null) {
    identity.current = {...identity.current, chatId: id}
    generation.current++; setChat(null); setChatId(id); setError('')
    if (id) sessionStorage.setItem('jingdong-chat-id', id)
    else sessionStorage.removeItem('jingdong-chat-id')
  }
  function selectApplication(id: string | null) {
    identity.current = {...identity.current, applicationId: id}
    generation.current++; setDetail(null); setApplicationId(id)
    if (id) sessionStorage.setItem('jingdong-application-id', id)
    else sessionStorage.removeItem('jingdong-application-id')
  }

  async function execute(run: () => Promise<unknown>) {
    if (running.current || (uncertain && pending.current !== run)) return false
    running.current = true; pending.current = run; setBusy(true); setError('')
    try {
      await run(); pending.current = null; setUncertain(false)
      await refresh(); return true
    } catch (failure) {
      const unknown = !(failure instanceof ApiError) || ['outcome_unknown', 'connection_failed'].includes(failure.code)
      setUncertain(unknown); if (!unknown) pending.current = null
      setError((failure as Error).message); await refresh(); return false
    } finally {running.current = false; setBusy(false)}
  }

  async function newChat() {
    const action_id = crypto.randomUUID()
    return execute(async () => {
      const result = await api<{session_id: string}>('/chats', json({action_id, title: '申请准备'}))
      selectChat(result.session_id)
    })
  }

  function action(operation: string, fields: object = {}) {
    if (!chat) {setError('请先创建或选择一个对话。'); return Promise.resolve(false)}
    const path = `/chats/${chat.session_id}/actions`
    const body = {action_id: crypto.randomUUID(), expected_context: chat.context_revision, operation, ...fields}
    const target = {...identity.current}
    return execute(async () => {
      const result = await api<{result?: Preparation}>(path, json(body))
      if (result.result?.data?.application_id && target.chatId === identity.current.chatId && target.applicationId === identity.current.applicationId) selectApplication(result.result.data.application_id)
      if (result.result && !result.result.ok && result.result.kind !== 'clarification') {
        throw new ApiError(result.result.error?.code || 'operation_failed', result.result.error?.message || '操作未完成。')
      }
    })
  }

  async function stop() {
    if (!chat) return
    try {await api(`/chats/${chat.session_id}/stop`, json({})); await refresh()}
    catch (failure) {setError((failure as Error).message)}
  }
  async function consent(granted: boolean) {
    if (!chat) return
    const target = chat.session_id
    if (granted) {
      await execute(() => api(`/chats/${target}/consent`, json({granted}, 'PUT')))
      return
    }
    // Revocation must remain available while an agent request owns the action gate.
    try {
      await api(`/chats/${target}/consent`, json({granted: false}, 'PUT'))
      if (identity.current.chatId === target) await refresh()
    } catch (failure) {
      if (identity.current.chatId === target) setError((failure as Error).message)
    }
  }
  async function upload(file: File, kind: string) {
    const actionId = crypto.randomUUID()
    return execute(() => api('/documents', {method:'POST', body:file, headers: {
      'Content-Type':'application/octet-stream', 'X-Document-Name':encodeURIComponent(file.name),
      'X-Document-Kind':kind, 'X-Action-ID':actionId,
    }}))
  }
  const pendingTurn = !!chat?.pending?.length || !!chat?.actions.some(a => a.state === 'pending')
  return {connection, applications, documents, chats, chat, chatId, detail, applicationId, error, busy,
    uncertain, pendingTurn, refresh, selectChat, selectApplication, newChat, action, stop, consent, upload,
    retry: () => pending.current && execute(pending.current),
    acknowledge: () => {if (!running.current) {pending.current = null; setUncertain(false); setError('')}},
    clearError: () => setError('')}
}

export type Workspace = ReturnType<typeof useWorkspace>
