'use client'

import {useWorkspaceOperation, type OperationOwner} from './workspace-operation'
import {useAssistantSend} from './use-assistant-send'
import { useWorkspacePolling } from './use-workspace-polling'
import {useAssistantFiles} from './assistant-files'
import {conversationHistory, type DraftChat} from './assistant-history'
import {restoredSelection} from './workspace-selection'

import { useCallback,useEffect,useRef,useState } from 'react'
import { rememberChatCreation,reserveChat,restoreChatCreation,type ChatCreation } from './chat-creation'
import { currentLanguage,t } from './language'
import * as responses from './response-schemas'
import { useNotice } from "./use-notice"
import { api,ApiError,bootstrap,json,type AISettings,type Application,type Chat,type ChatSummary,type Connection,type Detail,type Document,type ResearchJob,type ResearchJobList,type ResearchRequest } from './workspace-api'

import type { CatalogueReference } from './workspace-assistant-types'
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
  const [readError, setReadError] = useNotice()
  const operation = useWorkspaceOperation()
  const busy = operation.running
  const recoveryOwner = operation.recovery?.owner ?? null
  const uncertain = recoveryOwner !== null
  const [assistantDrafts, setAssistantDrafts] = useState<Record<string, string>>({})
  const [draftChatDetails, setDraftChatDetails] = useState<Record<string, DraftChat>>({})
  const assistantDraft = assistantDrafts[chatId ?? ''] ?? ''
  const files = useAssistantFiles(chatId)
  const hasAssistantDraft = Boolean(assistantDraft.trim() || files.current.length)
  const [assistantReferences, setAssistantReferences] = useState<Record<string, CatalogueReference | null>>({})
  const creationRun = useRef<(() => Promise<unknown>) | null>(null)
  const generation = useRef(0)
  const mounted = useRef(true)
  const identity = useRef({chatId, applicationId})
  const chatNavigation = useRef(0)
  const applicationNavigation = useRef(0)
  const creation = useRef<ChatCreation | null>(null)
  const [chatCreationPending, setChatCreationPending] = useState(false)

  const assistant = useAssistantSend({
    chat, chatId, connection, files, mounted, identity, operation, creation, chatCreationPending,
    creating: !!operation.pending && operation.pending === creationRun.current,
    execute, refresh: () => refresh(), selectChat, setChat, moveAssistantDraft, setAssistantDrafts, setAssistantReferences,
  })
  const {pendingTurn, canCreateChat, visibleChat, cancelAssistantRequest, startAssistant} = assistant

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
      if (retainedCreation.reviewOnly) files.retainReview(retainedCreation.origin)
      setAssistantDrafts(previous => ({...previous, [retainedCreation.origin ?? '']: retainedCreation.draft}))
    }
    assistant.restoreReceipt()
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
        assistant.reconcileChat(chatId, currentChat.value)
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
      assistant.resetNotices()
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

  async function execute(run: () => Promise<unknown>, owner: OperationOwner = 'workspace', operationId?: string, label = 'Workspace operation') {
    const attempt = assistant.attemptFor(run)
    const recovering = operation.pending === run
    if (!operation.begin(run, attempt ? 'assistant' : owner, label, operationId)) return false
    setError('')
    if (attempt) assistant.clearFailure()
    let unknown = false
    try {
      await run()
      await refresh()
      return true
    } catch (failure) {
      unknown = !attempt?.cancelled && (!(failure instanceof ApiError) || ['outcome_unknown', 'connection_failed', 'malformed_response'].includes(failure.code) || (recovering && failure.code === 'recovery_storage_unavailable'))
      if (attempt) assistant.failAttempt(attempt, failure, unknown)
      if (!attempt) setError((failure as Error).message)
      await refresh()
      return false
    } finally {
      operation.settle(run, unknown && !attempt?.cancelled)
      if (attempt) assistant.settleAttempt(attempt, run)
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
    const request = retained ?? {
      id: crypto.randomUUID(), origin, applicationId: target ?? null, title: t("新对话"),
      draft: assistantDrafts[origin ?? ''] ?? '', reviewOnly: Object.hasOwn(files.drafts, origin ?? ''),
    }
    creationRun.current = operation.pending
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
    if ((!canCreateChat && !creation.current) || !connection || operation.running || operation.pending || assistant.approvalOrControlPending() ||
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
    if (operation.pending) return operation.pending === creationRun.current && await execute(operation.pending, 'assistant') && creation.current === null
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
    if (target) await assistant.controlChat(target, 'stop')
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

  function acknowledge() {
    if (operation.running) return
    if (!operation.pending || recoveryOwner === 'assistant') {
      cancelAssistantRequest()
      assistant.clearRestoredAssistantReceipt()
    }
    if (!operation.pending || operation.pending === creationRun.current) {
      creation.current = null
      setChatCreationPending(false)
      rememberChatCreation(null)
    }
    operation.acknowledge()
    setError('')
    assistant.resetNotices()
  }
  const {chats, assistantUnlistedDraftChats, hasDraft} = conversationHistory(
    recentChats, scopedChats, assistantDrafts, files.drafts, draftChatDetails)
  const assistantReference = assistantReferences[chatId ?? ''] ?? null
  return {connection, aiSettings, saveAiSettings, applications, documents, recordsLoaded, recordsReadError, chats, chat: visibleChat, chatId, detail, applicationId, error: error || readError, backgroundReadFailed: Boolean(readError && !error && !uncertain), busy,
    research, researchSelection, selectResearchJob, focusResearchJob, clearResearchFocus, researchFocus, researchSaveReceipts, researchChatCurrent, researchConflict, researchAction, enqueueResearch,
    ...assistant.actions,
    uncertain, assistantUncertain: recoveryOwner === 'assistant', pendingTurn, execute, refresh, selectChat, selectApplication, newChat, canCreateChat, continueWithApplication, action, stop,
    reviewOnly: files.reviewOnly, switchToChat: files.switchToChat,
    assistantFiles: files.current, setAssistantFiles: files.set, hasDraft,
    sendFileReview: (message: string, route: string) => {
      if (!message.trim() || !files.current.length || assistantReference) return
      startAssistant({operation: 'message', language: currentLanguage(), message: message.trim(), draft: assistantDraft,
        reference: null, review: {files: files.current, route}})
    },
    assistantDraft, assistantDrafts, assistantUnlistedDraftChats, setAssistantDraft, assistantReference, setAssistantReference,
    sendAssistantMessage: (message: string, fromDraft = false) => {
      if (message.trim()) startAssistant({operation: 'message', language: currentLanguage(), message: message.trim(), draft: fromDraft ? message : undefined, reference: assistantReference})
    },
    continueAssistant: () => {
      const draft = assistantDrafts[chatId ?? '']
      const lastQuestion = chat?.messages.findLast(item => item.role === 'human')?.text
      startAssistant({operation: 'continue', draft: draft?.trim() === lastQuestion ? draft : undefined})
    },
    chatCreationPending,
    recoverChatCreation,
    retry: () => operation.pending && execute(operation.pending, recoveryOwner ?? 'workspace'),
    acknowledge,
    acknowledgeOperation: (id: string, owner: OperationOwner) => {if (operation.matches(id, owner)) acknowledge()},
    recoveryOperation: operation.recovery,
    retryOperation: (id: string, owner: OperationOwner) =>
      operation.matches(id, owner) && operation.pending ? execute(operation.pending, owner, id) : Promise.resolve(false),
    chatCreationBlocked: Boolean(operation.pending && operation.pending !== creationRun.current),
    acknowledgeChatCreation: () => {if (!operation.pending || operation.pending === creationRun.current) acknowledge()},
    clearError: () => {if (!uncertain) setError(''); setReadError('')}}
}

export type Workspace = ReturnType<typeof useWorkspace>
