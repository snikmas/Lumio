'use client'

import {useState} from 'react'
import {currentLanguage} from './language'
import {ApiError} from './workspace-api'
import type {AssistantFile, AssistantIntent} from './workspace-assistant-types'
export type {AssistantFile} from './workspace-assistant-types'
const empty: readonly AssistantFile[] = []

export function useAssistantFiles(chatId: string | null) {
  const [drafts, setDrafts] = useState<Record<string, readonly AssistantFile[]>>({})
  const key = chatId ?? ''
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
  }
}

export function reviewFields(intent: AssistantIntent, route?: string) {
  if (intent.operation !== 'message' || !intent.review) return {}
  if (intent.review.route !== route || intent.reference) {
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
