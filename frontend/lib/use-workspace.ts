'use client'

import {assistantControlState, assistantFailureMessage} from './assistant-control-state'
import { useWorkspacePolling } from './use-workspace-polling'
import {reviewFields, useAssistantFiles} from './assistant-files'
import {conversationHistory, type DraftChat} from './assistant-history'
import {restoredSelection} from './workspace-selection'

import { useCallback,useEffect,useRef,useState } from 'react'
import { assistantMutation,assistantReceiptPath,assistantRecoveryMessage,receiptResult,rememberAssistantReceipt,restoreAssistantReceipt,type AssistantReceiptMarker } from './assistant-actions'
import { rememberChatCreation,reserveChat,restoreChatCreation,type ChatCreation } from './chat-creation'
import { currentLanguage,t } from './language'
import * as responses from './response-schemas'
import { useNotice } from "./use-notice"
import { api,ApiError,bootstrap,json,type AISettings,type Application,type Chat,type ChatSummary,type Connection,type Detail,type Document,type ResearchJob,type ResearchJobList,type ResearchRequest } from './workspace-api'

import type { AssistantAttempt,AssistantIntent,CatalogueReference } from './workspace-assistant-types'
export { researchJobMatchesChat } from './research-chat-context'
export type { CatalogueReference } from './workspace-assistant-types'

import { researchJobMatchesChat } from './research-chat-context'

export function useWorkspace() {
  const [connection, setConnection] = useState<Connection | null>(null)
  const [aiSettings, setAiSettings] = useState<AISettings | null>(null)
  const [applications, setApplications] = useState<Application[]>([])
  const [recordsLoaded, setRecordsLoaded] = useState(false)
  const [recordsReadError, setRecordsReadError] = useState(false)
  const [documents, setDocuments] = useState<Document[]>([])
  const [recentChats, setChats] = useState<ChatSummary[]>([])
  const [scopedChats, setScopedChats] = useState<Record<string, ChatSummary[]>>({})
  const [chatId, setChatId] = useState<string | null>(null)
  const [applicationId, setApplicationId] = useState<string | null>(null)
  const [chat, setChat] = useState<Chat | null>(null)
  const [research, setResearch] = useState<ResearchJobList>({jobs: [], limit: 50, has_more: false})
  const [researchSelection, setResearchSelection] = useState<string | null>(null)
  const [researchFocus, setResearchFocus] = useState<{chatId: string; jobId: string} | null>(null)
  const [researchSaveReceipts, setResearchSaveReceipts] = useState<Record<string, {chatId: string; applicationId: string; refreshRequired: boolean}>>({})
  const [researchChatCurrent, setResearchChatCurrent] = useState(false)
  const [researchConflict, setResearchConflict] = useState<{chatId: string; jobId: string} | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useNotice()
  const [assistantError, setAssistantError] = useNotice()
  const [readError, setReadError] = useNotice()
  const [busy, setBusy] = useState(false)
  const [recoveryOwner, setRecoveryOwner] = useState<'assistant'|'workspace'|'assistant-upload'|null>(null)
  const uncertain = recoveryOwner !== null
  const [assistantDrafts, setAssistantDrafts] = useState<Record<string, string>>({})
  const [draftChatDetails, setDraftChatDetails] = useState<Record<string, DraftChat>>({})
  const assistantDraft = assistantDrafts[chatId ?? ''] ?? ''
  const files = useAssistantFiles(chatId)
  const hasAssistantDraft = Boolean(assistantDraft.trim() || files.current.length)
  const [assistantReferences, setAssistantReferences] = useState<Record<string, CatalogueReference | null>>({})
  const [assistantApproval, setAssistantApproval] = useState<AssistantAttempt | null>(null)
  const [assistantReadback, setAssistantReadback] = useState<AssistantReceiptMarker | null>(null)
  const [assistantStatus, setAssistantStatus] = useNotice()
  const [chatControlCount, setChatControlCount] = useState(0)
  const chatControls = useRef(0)
  const approval = useRef<AssistantAttempt | null>(null)
  const assistantRequest = useRef<AssistantAttempt | null>(null)
  const restoredReceipt = useRef<AssistantReceiptMarker | null>(null)
  const readingReceipt = useRef(false)
  const temporarilyDenied = useRef(new Set<string>())
  const pending = useRef<(() => Promise<unknown>) | null>(null)
  const pendingOperation = useRef<{id: string; owner: 'assistant'|'workspace'|'assistant-upload'; label: string} | null>(null)
  const creationRun = useRef<(() => Promise<unknown>) | null>(null)
  const running = useRef(false)
  const generation = useRef(0)
  const mounted = useRef(true)
  const identity = useRef({chatId, applicationId})
  const chatNavigation = useRef(0)
  const applicationNavigation = useRef(0)
  const creation = useRef<ChatCreation | null>(null)
  const [chatCreationPending, setChatCreationPending] = useState(false)

  useEffect(() => {
    mounted.current = true
    const initialChat = restoredSelection('jingdong-chat-id')
    const initialApplication = restoredSelection('jingdong-application-id')
    identity.current = {chatId: initialChat, applicationId: initialApplication}
    setChatId(initialChat)
    if (initialChat) setResearchSelection(restoredSelection(`lumio-research-job:${initialChat}`))
    setApplicationId(initialApplication)
    const retainedCreation = restoreChatCreation()
    if (retainedCreation) {
      creation.current = retainedCreation
      setChatCreationPending(true)
      setAssistantDrafts(previous => ({...previous, [retainedCreation.origin ?? '']: retainedCreation.draft}))
    }
    const marker = restoredReceipt.current ?? restoreAssistantReceipt()
    if (marker) {
      restoredReceipt.current = marker
      setAssistantReadback(marker)
      if (marker.stage === 'approval') temporarilyDenied.current.add(marker.chatId)
      void inspectRestoredAssistantReceipt()
    }
    return () => {mounted.current = false; generation.current++}
  }, [])

  const refresh = useCallback(async () => {
    const {chatId, applicationId} = identity.current
    const request = ++generation.current
    let recordsSettled = false
    try {
      const link = await bootstrap()
      if (mounted.current && request === generation.current) setConnection(link)
      const results = await Promise.allSettled([
        api('/applications', responses.ApplicationListSchema), api('/documents', responses.DocumentListSchema), api('/chats', responses.ChatSummaryListSchema),
        chatId ? api(`/chats/${chatId}`, responses.ChatSchema) : Promise.resolve(null),
        applicationId ? api(`/applications/${applicationId}`, responses.DetailSchema) : Promise.resolve(null),
        api('/settings/ai', responses.AISettingsSchema),
        chatId ? api(`/chats/${chatId}/research-jobs`, responses.ResearchJobListSchema) : Promise.resolve({jobs: [], limit: 50, has_more: false}),
      ] as const)
      if (!mounted.current || request !== generation.current) return
      const [apps, docs, conversations, currentChat, currentApp, settings, jobs] = results
      recordsSettled = true
      setRecordsReadError(apps.status === 'rejected' || docs.status === 'rejected')
      if (jobs.status === 'fulfilled') setResearch(jobs.value)
      setConnection(link)
      if (settings.status === 'fulfilled') {
        setAiSettings(settings.value)
        setConnection({...link, route:settings.value.route})
      }
      if (apps.status === 'fulfilled') {
        setApplications(apps.value)
      }
      if (docs.status === 'fulfilled') setDocuments(docs.value)
      if (apps.status === 'fulfilled' && docs.status === 'fulfilled') setRecordsLoaded(true)
      if (conversations.status === 'fulfilled') setChats(conversations.value)
      setResearchChatCurrent(currentChat.status === 'fulfilled' && currentChat.value?.session_id === chatId)
      if (currentChat.status === 'fulfilled') {
        setChat(currentChat.value)
        const offered = approval.current?.snapshot
        if (offered && (offered.session_id !== currentChat.value?.session_id ||
            offered.route !== currentChat.value.route || offered.context_revision !== currentChat.value.context_revision ||
            offered.consent_revision !== currentChat.value.consent_revision)) {
          dismissAssistantApproval()
          setAssistantError(assistantRecoveryMessage('context_conflict')!)
        }
        const attempt = assistantRequest.current
        // A retained receipt can settle a lost response without another write.
        if (attempt?.dispatch && !running.current && pending.current === attempt.run && attempt.chatId === chatId) {
          const receipt = currentChat.value?.actions.find(item => item.id === attempt.dispatch?.id)
          if (receipt && receipt.state !== 'pending') {
            pending.current = null
            assistantRequest.current = null
            rememberAssistantReceipt(null)
            setRecoveryOwner(null)
            try {
              receiptResult(receipt)
              finishAssistantDraft(attempt)
              setAssistantError('')
            } catch (failure) {
              clearAssistantReference(attempt)
              setAssistantError(assistantFailureMessage(failure))
            }
          }
        }
      }
      else if (currentChat.reason instanceof ApiError && currentChat.reason.code === 'session_not_found') selectChat(null)
      if (currentApp.status === 'fulfilled') setDetail(currentApp.value)
      else if (currentApp.reason instanceof ApiError && currentApp.reason.code === 'application_not_found') selectApplication(null)
      const failed = results.find(result => result.status === 'rejected' && !(result.reason instanceof ApiError && ['session_not_found', 'application_not_found'].includes(result.reason.code)))
      if (failed?.status === 'rejected') throw failed.reason
      setReadError('')
    } catch (failure) {
      if (mounted.current && request === generation.current) {
        if (!recordsSettled) setRecordsReadError(true)
        setReadError((failure as Error).message)
      }
    }
  }, [])

  useWorkspacePolling(refresh, chatId, applicationId, generation)

  function selectChat(id: string | null, reserving = false) {
    if (identity.current.chatId === id) return
    chatNavigation.current++
    if (!reserving) {
      cancelAssistantRequest()
      setAssistantError('')
      setAssistantStatus('')
    }
    identity.current = {...identity.current, chatId: id}
    generation.current++; setChat(null); setChatId(id); setResearch({jobs: [], limit: 50, has_more: false})
    setResearchChatCurrent(false)
    setResearchConflict(null)
    setResearchSelection(id ? restoredSelection(`lumio-research-job:${id}`) : null)
    try {
      if (id) sessionStorage.setItem('jingdong-chat-id', id)
      else sessionStorage.removeItem('jingdong-chat-id')
    } catch {}
  }
  function selectApplication(id: string | null) {
    if (identity.current.applicationId === id) return
    applicationNavigation.current++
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

  function focusResearchJob(jobId: string) {
    const chatId = identity.current.chatId
    if (!chatId) return
    selectResearchJob(jobId)
    setResearchFocus({chatId, jobId})
  }

  const clearResearchFocus = useCallback((request: NonNullable<typeof researchFocus>) => {
    setResearchFocus(current => current === request ? null : current)
  }, [])

  async function execute(run: () => Promise<unknown>, owner: 'assistant'|'workspace'|'assistant-upload' = 'workspace', operationId?: string, label = 'Workspace operation') {
    if (running.current || (pending.current && pending.current !== run)) return false
    const attempt = assistantRequest.current?.run === run ? assistantRequest.current : null
    const recovering = pending.current === run
    if (!recovering) pendingOperation.current = {id: operationId ?? crypto.randomUUID(), owner: attempt ? 'assistant' : owner, label}
    running.current = true; pending.current = run; setBusy(true); setError('')
    if (attempt) setAssistantError('')
    try {
      await run(); pending.current = null; setRecoveryOwner(null)
      await refresh(); return true
    } catch (failure) {
      const unknown = !attempt?.cancelled && (!(failure instanceof ApiError) || ['outcome_unknown', 'connection_failed', 'malformed_response'].includes(failure.code) || (recovering && failure.code === 'recovery_storage_unavailable'))
      setRecoveryOwner(unknown ? (attempt ? 'assistant' : owner) : null)
      if (!unknown) pending.current = null
      if (attempt?.dispatch && !unknown) clearAssistantReference(attempt)
      if (attempt && !attempt.cancelled) setAssistantError(assistantFailureMessage(failure))
      if (!attempt) setError((failure as Error).message)
      await refresh()
      return false
    } finally {
      running.current = false; setBusy(false)
      if (attempt && pending.current !== run && !attempt.cancelled) rememberAssistantReceipt(null)
      if (attempt && pending.current !== run && assistantRequest.current === attempt && approval.current !== attempt) {
        assistantRequest.current = null
      }
      if (attempt && pending.current === run && attempt.dispatch) void refresh()
    }
  }

  async function saveAiSettings(route:string, expected_version:number) {
    const action_id = crypto.randomUUID()
    return execute(async () => {
      const saved = await api('/settings/ai', responses.AISettingsSchema, json({action_id,route,expected_version}, 'PUT'))
      setAiSettings(saved)
      setConnection(previous=>previous?{...previous,route:saved.route}:previous)
    }, 'workspace', action_id, currentLanguage() === 'en' ? 'Default model change' : '更改默认模型')
  }

  async function openCreatedChat(target: string | undefined, checkCurrent: () => void, origin: string | null) {
    const retained = creation.current
    if (retained && (retained.applicationId !== (target ?? null) || retained.origin !== origin)) {
      throw new ApiError('context_conflict', t("对话、工作目标或授权已变化。请核对当前对话后重新发送。"))
    }
    const request = retained ?? {id: crypto.randomUUID(), origin, applicationId: target ?? null, draft: assistantDrafts[origin ?? ''] ?? '', title: t("新对话")}
    creationRun.current = pending.current
    creation.current = request
    setChatCreationPending(true)
    rememberChatCreation(request)
    const bound = await reserveChat(request, checkCurrent, Boolean(retained))
    checkCurrent()
    if (target && (bound.selected_application_id !== target || bound.cloud_consent)) {
      throw new ApiError('context_conflict', t("对话、工作目标或授权已变化。请核对当前对话后重新发送。"))
    }
    if (!origin) moveAssistantDraft(null, bound.session_id)
    selectChat(bound.session_id)
    setChat(bound)
    creation.current = null
    setChatCreationPending(false)
    rememberChatCreation(null)
  }

  async function newChat(targetApplicationId?: string, isStillViewing = () => true) {
    if ((!canCreateChat && !creation.current) || !connection || running.current || pending.current || approval.current || chatControls.current ||
        (targetApplicationId && !applications.some(app => app.application_id === targetApplicationId))) return false
    const origin = chatNavigation.current
    const viewed = applicationNavigation.current
    const originChat = identity.current.chatId
    const current = () => mounted.current && chatNavigation.current === origin &&
      applicationNavigation.current === viewed && isStillViewing()
    const checkCurrent = () => {
      if (!current()) throw new ApiError('context_conflict', t("对话、工作目标或授权已变化。请核对当前对话后重新发送。"))
    }
    let adopted=false
    const ok=await execute(async () => {
      if (!current()) return
      try {
        await openCreatedChat(targetApplicationId, checkCurrent, originChat)
        adopted=true
      } catch (failure) {
        if (current()) throw failure
      }
    }, 'assistant')
    return ok&&adopted
  }

  async function recoverChatCreation() {
    const retained = creation.current
    if (!retained) return false
    if (pending.current) return pending.current === creationRun.current && await execute(pending.current, 'assistant') && creation.current === null
    return newChat(retained.applicationId ?? undefined)
  }

  async function continueWithApplication(
    applicationId: string, isStillViewing = () => true,
  ): Promise<'history' | 'selected' | 'unavailable'> {
    if (!connection || !applications.some(item => item.application_id === applicationId)) return 'unavailable'
    if (creation.current) return await newChat(applicationId, isStillViewing) ? 'selected' : 'unavailable'
    const origin = chatNavigation.current
    const viewed = applicationNavigation.current
    const current = () => mounted.current && chatNavigation.current === origin
      && applicationNavigation.current === viewed && isStillViewing()
    const checkCurrent = () => {
      if (!current()) throw new Error('Chat or application selection changed')
    }
    let candidates: ChatSummary[] | undefined
    let chooseFromHistory = false
    let selected = false
    const ok = await execute(async () => {
      if (!current()) return
      try {
        if (!candidates) {
          const rows = await api(`/chats?application_id=${encodeURIComponent(applicationId)}`, responses.ChatSummaryListSchema)
          if (!current()) return
          if (rows.some(row => row.selected_application_id !== applicationId)) {
            throw new ApiError('context_conflict', t("对话、工作目标或授权已变化。请核对当前对话后重新发送。"))
          }
          candidates = rows
          const fresh = new Map(rows.map(row => [row.session_id, row]))
          setChats(previous => previous.map(row => fresh.get(row.session_id) ?? row))
          setScopedChats(previous => ({...previous, [applicationId]: rows}))
        }
        if (candidates.length > 1) {
          chooseFromHistory = true
          return
        }
        async function openBoundChat(sessionId: string) {
          const latest = await api(`/chats/${sessionId}`, responses.ChatSchema)
          if (!current()) return
          if (latest.selected_application_id !== applicationId) {
            throw new ApiError('context_conflict', t("对话、工作目标或授权已变化。请核对当前对话后重新发送。"))
          }
          selectChat(sessionId)
          selected = true
        }
        if (candidates.length === 1) {
          await openBoundChat(candidates[0].session_id)
          return
        }
        await openCreatedChat(applicationId, checkCurrent, identity.current.chatId)
        selected = true
      } catch (failure) {
        if (current()) throw failure
      }
    }, 'assistant')
    if (ok && chooseFromHistory && current()) return 'history'
    if (ok && selected) return 'selected'
    return 'unavailable'
  }

  function action(operation: string, fields: object = {}) {
    if (!chat) {setError("请先创建或选择一个对话。"); return Promise.resolve(false)}
    if (identity.current.chatId !== chat.session_id) return Promise.resolve(false)
    const path = `/chats/${chat.session_id}/actions`
    const body = {action_id: crypto.randomUUID(), expected_context: chat.context_revision, operation, ...fields}
    const target = {...identity.current}
    return execute(async () => {
      const result = await api(path, responses.ChatMutationSchema, json(body)).catch(failure => {
        if (operation === 'confirm_preference' && failure instanceof ApiError && failure.code === 'profile_conflict') {
          throw new ApiError(failure.code, "资料已在别处更新。请检查最新资料后，重新提出要保存的偏好。")
        }
        throw failure
      })
      if ('result' in result && result.result?.data?.application_id && target.chatId === identity.current.chatId && target.applicationId === identity.current.applicationId) selectApplication(result.result.data.application_id)
      if ('result' in result && result.result && !result.result.ok && result.result.kind !== 'clarification') {
        throw new ApiError(result.result.error?.code || 'operation_failed', result.result.error?.message || "操作未完成。")
      }
    }, 'assistant')
  }

  async function stop() {
    const target = identity.current.chatId
    cancelAssistantRequest(true)
    if (creation.current) {chatNavigation.current++; return}
    if (target) await controlChat(target, 'stop')
  }

  async function cancelWork() {
    const target = identity.current.chatId
    if (!target) return
    temporarilyDenied.current.add(target)
    cancelAssistantRequest()
    await controlChat(target, 'cancel-work')
  }
  function researchAction(operation: 'enqueue' | 'retry' | 'answer' | 'save', job: ResearchJob | null, fields: object = {}) {
    if (!chat) {setError("请先创建或选择一个对话。"); return Promise.resolve(false)}
    const origin = chat.session_id
    const target = {...identity.current}
    if (origin !== target.chatId) return Promise.resolve(false)
    if (job && (!researchChatCurrent || !researchJobMatchesChat(chat, job) || !job.allowed_actions.includes(operation)
        || (operation === 'answer' && (chat.workflow_selection_required || chat.workflow_summary?.workflow_id !== job.workflow_id)))) {
      return Promise.resolve(false)
    }
    const path = `/chats/${origin}/research-jobs${job ? `/${job.job_id}/${operation}` : ''}`
    const body = {action_id: crypto.randomUUID(), expected_context: chat.context_revision, ...(job ? {expected_attempt: job.attempts} : {}), ...fields}
    return execute(async () => {
      if (job) setResearchConflict(current => current?.chatId === origin && current.jobId === job.job_id ? null : current)
      const result = await api(path, responses.ResearchSaveSchema, json(body)).catch(failure => {
        if (job && identity.current.chatId === origin && failure instanceof ApiError
            && ['context_conflict', 'active_workflow_conflict', 'workflow_conflict', 'question_conflict', 'job_attempt_conflict'].includes(failure.code)) {
          setResearchChatCurrent(false)
          setResearchConflict({chatId: origin, jobId: job.job_id})
        }
        throw failure
      })
      if (operation === 'save' && result.application_id) {
        const applicationId = result.application_id
        setResearchSaveReceipts(previous => ({
          ...previous,
          [result.job_id]: {chatId: origin, applicationId, refreshRequired: 'job_details_refresh_required' in result},
        }))
      }
      if (identity.current.chatId !== origin) return
      if ('state' in result) {
        setResearch(previous => {
          const existing = previous.jobs.some(item => item.job_id === result.job_id)
          const jobs = existing
            ? previous.jobs.map(item => item.job_id === result.job_id ? result : item)
            : [result, ...previous.jobs]
          return {...previous, jobs: jobs.slice(0, previous.limit), has_more: previous.has_more || jobs.length > previous.limit}
        })
      }
      if (operation === 'enqueue') focusResearchJob(result.job_id)
      else selectResearchJob(result.job_id)
      if (result.application_id && target.applicationId === identity.current.applicationId) selectApplication(result.application_id)
    })
  }
  function enqueueResearch(request: ResearchRequest, opportunity_id?: string) {
    return researchAction('enqueue', null, {request, ...(opportunity_id ? {opportunity_id} : {})})
  }
  useEffect(() => {
    if (!chat || chat.session_id !== chatId || !hasAssistantDraft) return
    const {session_id, title, selected_application_id} = chat
    setDraftChatDetails(previous => {
      const retained = previous[session_id]
      return retained?.title === title && retained.selected_application_id === selected_application_id
        ? previous : {...previous, [session_id]: {session_id, title, selected_application_id}}
    })
  }, [chat, chatId, hasAssistantDraft])

  function setAssistantDraft(value: string) {
    if (identity.current.chatId !== chatId) return
    const key = chatId ?? ''
    setAssistantDrafts(previous => ({...previous, [key]: value}))
    const retained = creation.current
    if (retained && retained.origin === chatId) {
      retained.draft = value
      rememberChatCreation(retained)
    }
  }

  function setAssistantReference(reference: CatalogueReference | null) {
    if (identity.current.chatId !== chatId) return
    setAssistantReferences(previous => ({...previous, [chatId ?? '']: reference}))
  }

  function moveAssistantDraft(from: string | null, to: string) {
    const key = from ?? ''
    files.move(key, to)
    setAssistantReferences(previous => previous[key]
      ? {...previous, [to]: previous[key], [key]: null}
      : previous)

    setAssistantDrafts(previous => previous[key] ? {...previous, [to]: previous[key], [key]: ''} : previous)
  }

  function clearRestoredAssistantReceipt() {
    restoredReceipt.current = null
    setAssistantReadback(null)
    rememberAssistantReceipt(null)
  }

  async function inspectRestoredAssistantReceipt() {
    const marker = restoredReceipt.current
    if (!marker || readingReceipt.current) return
    readingReceipt.current = true
    try {
      const receipt = await api(assistantReceiptPath(marker), responses.actionReceiptSchema(marker.stage === 'reservation' ? responses.ReservedChatSchema : marker.stage === 'approval' ? responses.ConsentGrantSchema : responses.SessionReceiptSchema))
      if (restoredReceipt.current !== marker) return
      if (receipt.state === 'pending') {
        setAssistantStatus(marker.stage === 'reservation'
          ? "上次创建对话的结果尚待确认。重新输入问题并发送可检查同一次请求。"
          : "上次请求仍在执行或已中断。请检查保留记录，必要时停止该请求。")
        return
      }
      clearRestoredAssistantReceipt()
      const result = receiptResult(receipt)
      if (marker.stage === 'reservation' && 'session_id' in result && !identity.current.chatId) {
        selectChat(result.session_id, true)
        setAssistantStatus("已找回本地对话。重新输入问题即可继续。")
      } else if (marker.stage === 'approval') {
        setAssistantStatus("已检查上次授权记录。重新输入问题后，将再次核对授权。")
      } else {
        setAssistantStatus("已检查上次请求的回执。可在对话中查看保留的消息。")
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'action_not_found') {
        setAssistantStatus(marker.stage === 'reservation'
          ? "尚无创建对话的回执。重新输入问题后可重试同一次请求。"
          : "尚未找到上次请求的回执。请检查对话后再决定是否发送。")
      } else {
        setAssistantError(assistantFailureMessage(failure))
      }
    } finally {
      readingReceipt.current = false
    }
  }

  async function checkAssistantRecords() {
    await inspectRestoredAssistantReceipt()
    await refresh()
  }

  function clearAssistantReference(attempt: AssistantAttempt) {
    if (attempt.intent.operation === 'message' && attempt.intent.reference) {
      const {reference} = attempt.intent
      const key = attempt.chatId ?? ''
      setAssistantReferences(previous => previous[key] === reference ? {...previous, [key]: null} : previous)
    }
  }

  function finishAssistantDraft(attempt: AssistantAttempt) {
    if (attempt.cancelled || attempt.intent.operation === 'consent') return
    if (attempt.intent.operation === 'message' && attempt.intent.review && attempt.chatId) {
      files.finish(attempt.chatId, attempt.intent.review.files)
    }
    clearAssistantReference(attempt)
    if (attempt.intent.draft === undefined) return
    const {draft} = attempt.intent
    const key = attempt.chatId ?? ''
    setAssistantDrafts(previous => previous[key] === draft ? {...previous, [key]: ''} : previous)
  }

  function dismissAssistantApproval() {
    approval.current = null
    setAssistantApproval(null)
  }

  function cancelAssistantRequest(preserveConsent = false) {
    dismissAssistantApproval()
    const attempt = assistantRequest.current
    if (!attempt) return
    attempt.cancelled = true
    if (attempt.dispatch) clearAssistantReference(attempt)
    if (!preserveConsent && attempt.granting && attempt.chatId) temporarilyDenied.current.add(attempt.chatId)
    if (!running.current) {
      if (pending.current === attempt.run) {
        pending.current = null
        setRecoveryOwner(null)
      }
      assistantRequest.current = null
    }
  }

  function assertCurrent(attempt: AssistantAttempt) {
    if (!mounted.current) attempt.cancelled = true
    if (attempt.cancelled || identity.current.chatId !== attempt.chatId || chatControls.current) {
      throw new ApiError('stopped', "发送已取消，草稿已保留。")
    }
  }

  async function dispatchAssistant(attempt: AssistantAttempt, context?: string) {
    assertCurrent(attempt)
    if (attempt.intent.operation === 'consent') return
    if (!attempt.dispatch) {
      const target = attempt.chatId
      if (!target || !context) throw new ApiError('context_conflict', '')
      const path = `/chats/${target}/actions`
      const id = crypto.randomUUID()
      const reference = attempt.intent.operation === 'message' ? attempt.intent.reference : null
      const review = reviewFields(attempt.intent, attempt.snapshot?.route)
      attempt.dispatch = assistantMutation(path, responses.SessionReceiptSchema, `${path}/${id}`, id, {
        ...review,
        operation: attempt.intent.operation,
        expected_context: context,
        ...(attempt.intent.operation === 'message' ? {message: attempt.intent.message, ...(attempt.intent.language === 'en' ? {reply_language: 'en'} : {})} : {}),
        ...(reference ? {catalogue_reference: {opportunity_id: reference.opportunity_id, filters: reference.filters}} : {}),
      }, {receiptOnlyOnRetry: Boolean(review.file_review)})
    }
    if (!attempt.chatId) throw new ApiError('context_conflict', '')
    rememberAssistantReceipt({stage: 'dispatch', id: attempt.dispatch.id, chatId: attempt.chatId})
    await attempt.dispatch.perform(() => assertCurrent(attempt))
    finishAssistantDraft(attempt)
  }

  function presentAssistantApproval(attempt: AssistantAttempt) {
    approval.current = attempt
    setAssistantApproval(attempt)
  }

  function startAssistant(intent: AssistantIntent) {
    if (running.current || pending.current || approval.current || chatControls.current || creation.current || !connection) return
    const selected = identity.current.chatId
    if (selected !== chatId || (selected !== null && chat?.session_id !== selected)) return
    if (intent.operation !== 'message' && !chat) return
    if (intent.operation === 'message' && pendingTurn) return
    const restored = restoredReceipt.current
    if (restored && (restored.stage !== 'reservation' || chat)) return

    const attempt: AssistantAttempt = {intent, chatId: selected, snapshot: chat, cancelled: false}
    assistantRequest.current = attempt
    setAssistantError('')
    setAssistantStatus('')
    if (chat && chat.route !== 'fixture' && (!chat.cloud_consent || temporarilyDenied.current.has(chat.session_id))) {
      presentAssistantApproval(attempt)
      return
    }

    const id = restored?.id ?? crypto.randomUUID()
    const reserve = chat ? null : assistantMutation('/chats', responses.ReservedChatSchema, `/chats/actions/${id}`, id, {
      title: t("新对话"), reservation: true,
    }, {recoverReservation: true, previouslyAttempted: Boolean(restored)})
    if (reserve) {
      if (restored) clearRestoredAssistantReceipt()
    }
    attempt.run = async () => {
      if (attempt.dispatch) return dispatchAssistant(attempt)
      if (reserve && !attempt.snapshot) {
        rememberAssistantReceipt({stage: 'reservation', id})
        const reserved = await reserve.perform(() => assertCurrent(attempt))
        assertCurrent(attempt)
        if (!attempt.chatId) {
          moveAssistantDraft(null, reserved.session_id)
          attempt.chatId = reserved.session_id
          selectChat(reserved.session_id, true)
        }
        const snapshot = await api(`/chats/${reserved.session_id}`, responses.ChatSchema)
        assertCurrent(attempt)
        if (snapshot.route !== reserved.route || (intent.operation === 'message' && intent.review && intent.review.route !== snapshot.route)) throw new ApiError('context_conflict', '')
        attempt.snapshot = snapshot
        setChat(snapshot)
        if (snapshot.route !== 'fixture') {
          presentAssistantApproval(attempt)
          return
        }
      }
      if (attempt.snapshot && intent.operation !== 'consent') {
        await dispatchAssistant(attempt, attempt.snapshot.context_revision)
      }
    }
    void execute(attempt.run)
  }

  function approveAssistant() {
    const attempt = approval.current
    const snapshot = attempt?.snapshot
    if (!attempt || !snapshot || running.current || pending.current || chatControls.current) return
    if (identity.current.chatId !== snapshot.session_id || chat?.route !== snapshot.route ||
        chat.context_revision !== snapshot.context_revision || chat.consent_revision !== snapshot.consent_revision) {
      cancelAssistantRequest()
      setAssistantError(assistantRecoveryMessage('context_conflict')!)
      return
    }
    dismissAssistantApproval()
    const id = crypto.randomUUID()
    const path = `/chats/${snapshot.session_id}`
    const grant = assistantMutation(`${path}/consent`, responses.ConsentGrantSchema, `${path}/actions/${id}`, id, {
      granted: true,
      expected_route: snapshot.route,
      expected_consent_revision: snapshot.consent_revision,
      expected_context: snapshot.context_revision,
    }, {method: 'PUT'})
    attempt.granting = true
    attempt.run = async () => {
      if (attempt.dispatch) return dispatchAssistant(attempt)
      rememberAssistantReceipt({stage: 'approval', id, chatId: snapshot.session_id})
      const receipt = await grant.perform(() => assertCurrent(attempt))
      assertCurrent(attempt)
      const current = await api(path, responses.ChatSchema)
      assertCurrent(attempt)
      if (!receipt.granted || receipt.route !== snapshot.route || current.route !== receipt.route ||
          !current.cloud_consent || current.consent_revision !== receipt.consent_revision ||
          current.context_revision !== receipt.context_revision) {
        throw new ApiError('context_conflict', '')
      }
      temporarilyDenied.current.delete(snapshot.session_id)
      setChat(current)
      await dispatchAssistant(attempt, receipt.context_revision)
    }
    void execute(attempt.run)
  }

  async function controlChat(target: string, operation: 'stop' | 'revoke' | 'cancel-work') {
    chatControls.current++
    setChatControlCount(chatControls.current)
    if (identity.current.chatId === target) setAssistantError('')
    try {
      if (operation === 'revoke') await api(`/chats/${target}/consent`, responses.ConsentRevokedSchema, json({granted: false}, 'PUT'))
      else await api(`/chats/${target}/${operation}`, responses.SessionReceiptSchema, json({}))
      if (identity.current.chatId === target) await refresh()
      return true
    } catch (failure) {
      if (identity.current.chatId === target) setAssistantError(assistantFailureMessage(failure))
      return false
    } finally {
      chatControls.current--
      setChatControlCount(chatControls.current)
    }
  }

  async function consent(granted: boolean) {
    if (granted) {
      // Reviewing consent must never approve or dispatch an earlier message intent.
      if (approval.current) cancelAssistantRequest()
      startAssistant({operation: 'consent'})
      return
    }
    const target = identity.current.chatId
    if (!target) return
    temporarilyDenied.current.add(target)
    cancelAssistantRequest()
    // Revocation must remain available while a turn owns the action gate.
    return controlChat(target, 'revoke')
  }
  function acknowledge() {
    if (running.current) return
    if (!pending.current || recoveryOwner === 'assistant') {
      cancelAssistantRequest()
      clearRestoredAssistantReceipt()
    }
    if (!pending.current || pending.current === creationRun.current) {
      creation.current = null
      setChatCreationPending(false)
      rememberChatCreation(null)
    }
    pending.current = null
    setRecoveryOwner(null)
    setError('')
    setAssistantError('')
    setAssistantStatus('')
  }
  const {pendingTurn, canCreateChat, canStopAssistant, assistantConsentRecorded, assistantConsentNeedsReview, assistantMayHaveConsent, visibleChat} = assistantControlState({
    chat, chatId, request: assistantRequest.current, readback: assistantReadback, denied: temporarilyDenied.current,
    running: running.current, chatCreationPending, busy, creating: !!pending.current && pending.current === creationRun.current,
    creationAllowed: Boolean(connection && !uncertain && !assistantApproval && !chatControlCount),
  })
  const {chats, assistantUnlistedDraftChats, hasDraft} = conversationHistory(
    recentChats, scopedChats, assistantDrafts, files.drafts, draftChatDetails)
  const assistantReference = assistantReferences[chatId ?? ''] ?? null
  return {connection, aiSettings, saveAiSettings, applications, documents, recordsLoaded, recordsReadError, chats, chat: visibleChat, chatId, detail, applicationId, error: error || readError, backgroundReadFailed: Boolean(readError && !error && !uncertain), busy,
    research, researchSelection, selectResearchJob, focusResearchJob, clearResearchFocus, researchFocus, researchSaveReceipts, researchChatCurrent, researchConflict, researchAction, enqueueResearch,
    uncertain, assistantUncertain: recoveryOwner === 'assistant', pendingTurn, execute, refresh, selectChat, selectApplication, newChat, canCreateChat, continueWithApplication, action, stop, cancelWork, canStopAssistant, consent,
    assistantFiles: files.current, setAssistantFiles: files.set, hasDraft,
    sendFileReview: (message: string, route: string) => {
      if (!message.trim() || !files.current.length || assistantReference) return
      startAssistant({operation: 'message', language: currentLanguage(), message: message.trim(), draft: assistantDraft,
        reference: null, review: {files: files.current, route}})
    },
    assistantDraft, assistantDrafts, assistantUnlistedDraftChats, setAssistantDraft, assistantReference, setAssistantReference,
    assistantApprovalReference: assistantApproval?.intent.operation === 'message' ? assistantApproval.intent.reference : null,
    sendAssistantMessage: (message: string, fromDraft = false) => {
      if (message.trim()) startAssistant({operation: 'message', language: currentLanguage(), message: message.trim(), draft: fromDraft ? message : undefined, reference: assistantReference})
    },
    continueAssistant: () => {
      const draft = assistantDrafts[chatId ?? '']
      const lastQuestion = chat?.messages.findLast(item => item.role === 'human')?.text
      startAssistant({operation: 'continue', draft: draft?.trim() === lastQuestion ? draft : undefined})
    },
    assistantApproval: assistantApproval?.intent.operation ?? null,
    chatCreationPending,
    recoverChatCreation,
    assistantError, assistantStatus, checkAssistantRecords,
    assistantReadbackRequired: Boolean(assistantReadback && assistantReadback.stage !== 'reservation'),
    approveAssistant,
    declineAssistant: () => {if (approval.current) cancelAssistantRequest()},
    assistantConsentRecorded, assistantConsentNeedsReview, assistantMayHaveConsent,
    chatControlBusy: chatControlCount > 0,
    retry: () => pending.current && execute(pending.current, recoveryOwner ?? 'workspace'),
    acknowledge,
    acknowledgeOperation: (id: string, owner: 'assistant'|'workspace'|'assistant-upload') => {if (pendingOperation.current?.id === id && pendingOperation.current.owner === owner) acknowledge()},
    recoveryOperation: uncertain ? pendingOperation.current : null,
    retryOperation: (id: string, owner: 'assistant'|'workspace'|'assistant-upload') =>
      pendingOperation.current?.id === id && pendingOperation.current.owner === owner && pending.current ? execute(pending.current, owner, id) : Promise.resolve(false),
    chatCreationBlocked: Boolean(pending.current && pending.current !== creationRun.current),
    acknowledgeChatCreation: () => {if (!pending.current || pending.current === creationRun.current) acknowledge()},
    clearError: () => {if (!uncertain) setError(''); setReadError('')}}
}

export type Workspace = ReturnType<typeof useWorkspace>
