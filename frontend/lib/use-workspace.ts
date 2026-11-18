'use client'

import {useCallback, useEffect, useRef, useState} from 'react'
import {api, ApiError, bootstrap, json, type AISettings, type Application, type Chat, type ChatSummary, type Connection, type Detail, type Document, type Preparation, type ResearchJob, type ResearchJobList, type ResearchRequest} from './workspace-api'

function restoredSelection(key: string) {
  try {
    const id = sessionStorage.getItem(key)
    if (!id || /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) return id
    sessionStorage.removeItem(key)
  } catch { /* Browser storage may be disabled; server records remain available. */ }
  return null
}

export function useWorkspace() {
  const [connection, setConnection] = useState<Connection | null>(null)
  const [aiSettings, setAiSettings] = useState<AISettings | null>(null)
  const [applications, setApplications] = useState<Application[]>([])
  const [documents, setDocuments] = useState<Document[]>([])
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [chatId, setChatId] = useState<string | null>(null)
  const [applicationId, setApplicationId] = useState<string | null>(null)
  const [chat, setChat] = useState<Chat | null>(null)
  const [research, setResearch] = useState<ResearchJobList>({jobs: [], limit: 50, has_more: false})
  const [researchSelection, setResearchSelection] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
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
    const initialChat = restoredSelection('jingdong-chat-id')
    setChatId(initialChat)
    if (initialChat) setResearchSelection(restoredSelection(`lumio-research-job:${initialChat}`))
    setApplicationId(restoredSelection('jingdong-application-id'))
    return () => {mounted.current = false; generation.current++}
  }, [])

  const refresh = useCallback(async () => {
    if (identity.current.chatId !== chatId || identity.current.applicationId !== applicationId) return
    const request = ++generation.current
    try {
      const link = await bootstrap()
      if (mounted.current && request === generation.current) setConnection(link)
      const results = await Promise.allSettled([
        api<Application[]>('/applications'), api<Document[]>('/documents'), api<ChatSummary[]>('/chats'),
        chatId ? api<Chat>(`/chats/${chatId}`) : Promise.resolve(null),
        applicationId ? api<Detail>(`/applications/${applicationId}`) : Promise.resolve(null),
        api<AISettings>('/settings/ai'),
        chatId ? api<ResearchJobList>(`/chats/${chatId}/research-jobs`) : Promise.resolve({jobs: [], limit: 50, has_more: false}),
      ] as const)
      if (!mounted.current || request !== generation.current) return
      const [apps, docs, conversations, currentChat, currentApp, settings, jobs] = results
      if (jobs.status === 'fulfilled') setResearch(jobs.value)
      setConnection(link)
      if (settings.status === 'fulfilled') {
        setAiSettings(settings.value)
        setConnection({...link, route:settings.value.route})
      }
      if (apps.status === 'fulfilled') setApplications(apps.value)
      if (docs.status === 'fulfilled') setDocuments(docs.value)
      if (conversations.status === 'fulfilled') setChats(conversations.value)
      if (currentChat.status === 'fulfilled') setChat(currentChat.value)
      else if (currentChat.reason instanceof ApiError && currentChat.reason.code === 'session_not_found') selectChat(null)
      if (currentApp.status === 'fulfilled') setDetail(currentApp.value)
      else if (currentApp.reason instanceof ApiError && currentApp.reason.code === 'application_not_found') selectApplication(null)
      const failed = results.find(result => result.status === 'rejected' && !(result.reason instanceof ApiError && ['session_not_found', 'application_not_found'].includes(result.reason.code)))
      if (failed?.status === 'rejected') throw failed.reason
      setReadError('')
    } catch (failure) {
      if (mounted.current && request === generation.current) {
        setReadError((failure as Error).message)
      }
    }
  }, [chatId, applicationId])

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
  }, [refresh])

  function selectChat(id: string | null) {
    identity.current = {...identity.current, chatId: id}
    generation.current++; setChat(null); setChatId(id); setResearch({jobs: [], limit: 50, has_more: false})
    setResearchSelection(id ? restoredSelection(`lumio-research-job:${id}`) : null)
    try {
      if (id) sessionStorage.setItem('jingdong-chat-id', id)
      else sessionStorage.removeItem('jingdong-chat-id')
    } catch {}
  }
  function selectApplication(id: string | null) {
    identity.current = {...identity.current, applicationId: id}
    generation.current++; setDetail(null); setApplicationId(id)
    try {
      if (id) sessionStorage.setItem('jingdong-application-id', id)
      else sessionStorage.removeItem('jingdong-application-id')
    } catch {}
  }
  function selectResearchJob(id: string) {
    setResearchSelection(id)
    if (identity.current.chatId) {
      try {sessionStorage.setItem(`lumio-research-job:${identity.current.chatId}`, id)} catch {}
    }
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

  async function saveAiSettings(route:string, expected_version:number) {
    const action_id = crypto.randomUUID()
    return execute(async () => {
      const saved = await api<AISettings>('/settings/ai', json({action_id,route,expected_version}, 'PUT'))
      setAiSettings(saved)
      setConnection(previous=>previous?{...previous,route:saved.route}:previous)
    })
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
  function researchAction(operation: 'enqueue' | 'retry' | 'answer' | 'save', job: ResearchJob | null, fields: object = {}) {
    if (!chat) {setError('请先创建或选择一个对话。'); return Promise.resolve(false)}
    const origin = chat.session_id
    const target = {...identity.current}
    if (job && job.chat_id !== origin) return Promise.resolve(false)
    const path = `/chats/${origin}/research-jobs${job ? `/${job.job_id}/${operation}` : ''}`
    const body = {action_id: crypto.randomUUID(), expected_context: chat.context_revision, ...(job ? {expected_attempt: job.attempts} : {}), ...fields}
    return execute(async () => {
      const result = await api<ResearchJob>(path, json(body))
      if (identity.current.chatId !== origin) return
      selectResearchJob(result.job_id)
      if (result.application_id && target.applicationId === identity.current.applicationId) selectApplication(result.application_id)
    })
  }
  function enqueueResearch(request: ResearchRequest, opportunity_id?: string) {
    return researchAction('enqueue', null, {request, ...(opportunity_id ? {opportunity_id} : {})})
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
  async function upload(file: File, kind: string, onStored?: () => void) {
    const actionId = crypto.randomUUID()
    return execute(async () => {
      await api('/documents', {method:'POST', body:file, headers: {
        'Content-Type':'application/octet-stream', 'X-Document-Name':encodeURIComponent(file.name),
        'X-Document-Kind':kind, 'X-Action-ID':actionId,
      }})
      onStored?.()
    })
  }
  const pendingTurn = !!chat?.pending?.length || !!chat?.actions.some(a => a.state === 'pending')
  return {connection, aiSettings, saveAiSettings, applications, documents, chats, chat, chatId, detail, applicationId, error: error || readError, busy,
    research, researchSelection, selectResearchJob, researchAction, enqueueResearch,
    uncertain, pendingTurn, execute, refresh, selectChat, selectApplication, newChat, action, stop, consent, upload,
    retry: () => pending.current && execute(pending.current),
    acknowledge: () => {if (!running.current) {pending.current = null; setUncertain(false); setError('')}},
    clearError: () => {if (!uncertain) setError(''); setReadError('')}}
}

export type Workspace = ReturnType<typeof useWorkspace>
