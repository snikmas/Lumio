'use client'

import {useEffect, useState} from 'react'
import {assistantMutation} from './assistant-actions'
import {currentLanguage} from './language'
import {SessionReceiptSchema} from './response-schemas'
import {ApiError} from './workspace-api'
import type {AssistantAttempt, AssistantFile, AssistantIntent} from './workspace-assistant-types'
export type {AssistantFile} from './workspace-assistant-types'
const empty: readonly AssistantFile[] = []

export function useAssistantFiles(chatId: string | null) {
  const [drafts, setDrafts] = useState<Record<string, readonly AssistantFile[]>>({})
  const key = chatId ?? ''
  useEffect(() => () => {
    setDrafts(previous => previous[key]?.some(file => file.temporary)
      ? {...previous, [key]: previous[key].filter(file => !file.temporary)} : previous)
  }, [key])
  return {
    current: drafts[key] ?? empty,
    drafts,
    set(files: readonly AssistantFile[]) {
      setDrafts(previous => ({...previous, [key]: files}))
    },
    move(from: string, to: string) {
      setDrafts(previous => previous[from]?.length
        ? {...previous, [to]: previous[from], [from]: empty}
        : previous)
    },
    finish(id: string, files: readonly AssistantFile[]) {
      setDrafts(previous => previous[id] === files ? {...previous, [id]: empty} : previous)
    },
    releaseTemporary(attempt: AssistantAttempt) {
      const {intent} = attempt
      if (intent.operation !== 'message' || !intent.review?.files.some(file => file.temporary)) return
      const id = attempt.chatId ?? ''
      const before = intent.review.files
      const kept = before.filter(file => !file.temporary)
      intent.review = {...intent.review, files: kept, expired: !attempt.dispatch}
      setDrafts(previous => previous[id] === before ? {...previous, [id]: kept} : previous)
    },
  }
}

function reviewFields(intent: AssistantIntent, route?: string) {
  if (intent.operation !== 'message' || !intent.review) return {}
  if (intent.review.expired || intent.review.route !== route || intent.reference) {
    throw new ApiError('context_conflict', currentLanguage() === 'en'
      ? 'The chat changed. Review the files again before sending.'
      : '对话已变更，请重新核对文件后再发送。')
  }
  return {file_review: {
    approved_once: true,
    route,
    documents: intent.review.files.map(({document_id, version}) => ({document_id, version})),
  }}
}

export function assistantDispatch(intent: Exclude<AssistantIntent, {operation: 'consent'}>,
  target: string, context: string, route?: string) {
  const path = `/chats/${target}/actions`
  const id = crypto.randomUUID()
  const reference = intent.operation === 'message' ? intent.reference : null
  const review = reviewFields(intent, route)
  const message = {
    ...review,
    operation: intent.operation,
    expected_context: context,
    ...(intent.operation === 'message' ? {message: intent.message, ...(intent.language === 'en' ? {reply_language: 'en'} : {})} : {}),
    ...(reference ? {catalogue_reference: {opportunity_id: reference.opportunity_id, filters: reference.filters}} : {}),
  }
  const pending = intent.operation === 'message' ? intent.review?.files.flatMap(({temporary, document_id}) =>
    temporary ? [{file: temporary, metadata: {document_id, size: temporary.size,
      suffix: temporary.name.toLowerCase().endsWith('.pdf') ? '.pdf' : '.docx'}}] : []) : undefined
  if (pending?.length) {
    // One JSON line and raw bytes in manifest order. Filenames stay in the picker.
    const header = JSON.stringify({action_id: id, ...message, attachments: pending.map(item => item.metadata)})
    const body = new Blob([header, '\n', ...pending.map(item => item.file)], {type: 'application/octet-stream'})
    return assistantMutation(`/chats/${target}/file-review`, SessionReceiptSchema, `${path}/${id}`, id,
      body, {receiptOnlyOnRetry: true})
  }
  return assistantMutation(path, SessionReceiptSchema, `${path}/${id}`, id, message,
    {receiptOnlyOnRetry: Boolean(review.file_review)})
}
