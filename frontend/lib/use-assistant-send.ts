'use client'

import {useRef, useState, type Dispatch, type RefObject, type SetStateAction} from 'react'
import {
  assistantMutation, assistantReceiptPath, assistantRecoveryMessage, receiptResult,
  rememberAssistantReceipt, restoreAssistantReceipt, type AssistantReceiptMarker,
} from './assistant-actions'
import {assistantControlState, assistantFailureMessage} from './assistant-control-state'
import {assistantDispatch, type useAssistantFiles} from './assistant-files'
import type {ChatCreation} from './chat-creation'
import {t} from './language'
import * as responses from './response-schemas'
import {useNotice} from './use-notice'
import {api, ApiError, json, type Chat, type Connection} from './workspace-api'
import type {AssistantAttempt, AssistantIntent, CatalogueReference} from './workspace-assistant-types'
import {sameApprovalScope, type WorkspaceOperation} from './workspace-operation'

type SendContext = {
  chat: Chat | null
  chatId: string | null
  connection: Connection | null
  files: ReturnType<typeof useAssistantFiles>
  mounted: RefObject<boolean>
  identity: RefObject<{chatId: string | null}>
  operation: WorkspaceOperation
  creation: RefObject<ChatCreation | null>
  chatCreationPending: boolean
  creating: boolean
  execute: (run: () => Promise<unknown>) => Promise<boolean>
  refresh: () => Promise<void>
  selectChat: (id: string | null, reserving?: boolean) => void
  setChat: (chat: Chat) => void
  moveAssistantDraft: (from: string | null, to: string) => void
  setAssistantDrafts: Dispatch<SetStateAction<Record<string, string>>>
  setAssistantReferences: Dispatch<SetStateAction<Record<string, CatalogueReference | null>>>
}

export function useAssistantSend({
  chat, chatId, connection, files, mounted, identity, operation, creation, chatCreationPending, creating,
  execute, refresh, selectChat, setChat, moveAssistantDraft, setAssistantDrafts, setAssistantReferences,
}: SendContext) {
  const [assistantError, setAssistantError] = useNotice()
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

  const controls = assistantControlState({
    chat, chatId, request: assistantRequest.current, readback: assistantReadback, denied: temporarilyDenied.current,
    running: operation.running, chatCreationPending, busy: operation.running, creating,
    creationAllowed: Boolean(connection && !operation.recovery && !assistantApproval && !chatControlCount),
  })

  function restoreReceipt() {
    const marker = restoredReceipt.current ?? restoreAssistantReceipt()
    if (marker) {
      restoredReceipt.current = marker
      setAssistantReadback(marker)
      if (marker.stage === 'approval') temporarilyDenied.current.add(marker.chatId)
      void inspectRestoredAssistantReceipt()
    }
  }

  function reconcileChat(chatId: string | null, current: Chat | null) {
    const offered = approval.current?.snapshot
    if (offered && !sameApprovalScope(offered, current)) {
      cancelAssistantRequest()
      setAssistantError(assistantRecoveryMessage('context_conflict')!)
    }
    const attempt = assistantRequest.current
    // A retained receipt can settle a lost response without another write.
    if (attempt?.dispatch && !operation.running && operation.pending === attempt.run && attempt.chatId === chatId) {
      const receipt = current?.actions.find(item => item.id === attempt.dispatch?.id)
      if (receipt && receipt.state !== 'pending') {
        operation.acknowledge()
        assistantRequest.current = null
        rememberAssistantReceipt(null)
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

  function failAttempt(attempt: AssistantAttempt, failure: unknown, uncertain: boolean) {
    files.releaseTemporary(attempt)
    if (attempt.dispatch && !uncertain) clearAssistantReference(attempt)
    if (!attempt.cancelled) setAssistantError(assistantFailureMessage(failure))
  }

  function settleAttempt(attempt: AssistantAttempt, run: () => Promise<unknown>) {
    if (operation.pending !== run && !attempt.cancelled) rememberAssistantReceipt(null)
    if (operation.pending !== run && assistantRequest.current === attempt && approval.current !== attempt) {
      assistantRequest.current = null
    }
    if (operation.pending === run && attempt.dispatch) void refresh()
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
    files.releaseTemporary(attempt)
    if (attempt.dispatch) clearAssistantReference(attempt)
    if (!preserveConsent && attempt.granting && attempt.chatId) temporarilyDenied.current.add(attempt.chatId)
    if (!operation.running) {
      if (operation.pending === attempt.run) {
        operation.acknowledge()
      }
      assistantRequest.current = null
    }
  }

  function assertCurrent(attempt: AssistantAttempt) {
    if (!mounted.current) attempt.cancelled = true
    if (attempt.cancelled || identity.current.chatId !== attempt.chatId || chatControls.current ||
        (attempt.intent.operation === 'message' && attempt.intent.review?.expired)) {
      throw new ApiError('stopped', "发送已取消，草稿已保留。")
    }
  }

  async function dispatchAssistant(attempt: AssistantAttempt, context?: string) {
    assertCurrent(attempt)
    if (attempt.intent.operation === 'consent') return
    if (!attempt.dispatch) {
      const target = attempt.chatId
      if (!target || !context) throw new ApiError('context_conflict', '')
      attempt.dispatch = assistantDispatch(attempt.intent, target, context, attempt.snapshot?.route)
      files.releaseTemporary(attempt)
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
    if (operation.running || operation.pending || approval.current || chatControls.current || creation.current || !connection) return
    const selected = identity.current.chatId
    if (selected !== chatId || (selected !== null && chat?.session_id !== selected)) return
    if (intent.operation !== 'message' && !chat) return
    if (intent.operation === 'message' && (controls.pendingTurn || (!intent.review && files.reviewOnly))) return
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
    if (!attempt || !snapshot || operation.running || operation.pending || chatControls.current) return
    if (identity.current.chatId !== snapshot.session_id || !sameApprovalScope(snapshot, chat)) {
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

  async function cancelWork() {
    const target = identity.current.chatId
    if (!target) return
    temporarilyDenied.current.add(target)
    cancelAssistantRequest()
    await controlChat(target, 'cancel-work')
  }

  return {
    pendingTurn: controls.pendingTurn,
    canCreateChat: controls.canCreateChat,
    visibleChat: controls.visibleChat,
    startAssistant, cancelAssistantRequest, controlChat,
    restoreReceipt, reconcileChat, clearRestoredAssistantReceipt,
    failAttempt, settleAttempt,
    attemptFor: (run: () => Promise<unknown>) => assistantRequest.current?.run === run ? assistantRequest.current : null,
    approvalOrControlPending: () => Boolean(approval.current || chatControls.current),
    clearFailure: () => setAssistantError(''),
    resetNotices: () => {
      setAssistantError('')
      setAssistantStatus('')
    },
    actions: {
      cancelWork, consent,
      canStopAssistant: controls.canStopAssistant,
      assistantConsentRecorded: controls.assistantConsentRecorded,
      assistantConsentNeedsReview: controls.assistantConsentNeedsReview,
      assistantMayHaveConsent: controls.assistantMayHaveConsent,
      assistantApproval: assistantApproval?.intent.operation ?? null,
      approvingFileReview: assistantApproval?.intent.operation === 'message' && Boolean(assistantApproval.intent.review),
      assistantApprovalReference: assistantApproval?.intent.operation === 'message' ? assistantApproval.intent.reference : null,
      assistantError, assistantStatus, checkAssistantRecords,
      assistantReadbackRequired: Boolean(assistantReadback && assistantReadback.stage !== 'reservation'),
      approveAssistant,
      declineAssistant: () => {if (approval.current) cancelAssistantRequest()},
      chatControlBusy: chatControlCount > 0,
    },
  }
}
