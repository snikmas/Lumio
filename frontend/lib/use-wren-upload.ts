'use client'

import {useEffect, useRef, useState} from 'react'
import {z} from 'zod/v4'
import {currentLanguage} from './language'
import {api, ApiError} from './workspace-api'
import * as responses from './response-schemas'
import {saveRecoveryMarker, recoveryStorageMessage} from './recovery-storage'
import type {Workspace} from './use-workspace'

const key = 'lumio-wren-upload'
const markerSchema = z.object({
  id: z.string().uuid(), name: z.string(), size: z.number().int().positive(),
  hash: z.string().regex(/^[a-f0-9]{64}$/), chatId: z.string().nullable(), draft: z.string(),
  reviewOnly: z.boolean().default(true),
})
type Marker = z.infer<typeof markerSchema>
type Saved = responses.ResponseOf<typeof responses.DocumentSchema>

function restore(): Marker | null {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    const parsed = markerSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return null
    throw error
  }
}

async function digest(file: File) {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function useWrenUpload(w: Workspace, onSaved: (file: Saved) => void, onNotice: (text: string) => void) {
  const [pending, setPending] = useState<Marker | null>(null)
  const [uploading, setUploading] = useState(false)
  const lock = useRef(false)
  const latest = useRef({w, onSaved, onNotice})
  latest.current = {w, onSaved, onNotice}
  useEffect(() => {setPending(restore())}, [])
  useEffect(() => {
    if (!pending || pending.chatId !== w.chatId) return
    if (!w.assistantDraft) w.setAssistantDraft(pending.draft)
    if (pending.reviewOnly && !w.assistantFiles.length) w.setAssistantFiles([])
  }, [pending, w.chatId])

  async function upload(file: File) {
    if (lock.current || w.busy || (w.uncertain && w.recoveryOperation?.id !== pending?.id)) return
    lock.current = true
    setUploading(true)
    try {
      const hash = await digest(file)
      if (pending && (pending.name !== file.name || pending.size !== file.size || pending.hash !== hash)) {
        onNotice(currentLanguage() === 'en' ? 'The file differs from the interrupted upload. Choose the same original file to recover it.' : '该文件与中断的上传不同。请选择同一原件以恢复上传。')
        return
      }
      const marker = pending ?? {id: crypto.randomUUID(), name: file.name, size: file.size, hash,
        chatId: w.chatId, draft: w.assistantDraft,
        reviewOnly: w.reviewOnly || w.assistantFiles.length > 0 || /\.(pdf|docx)$/i.test(file.name)}
      if (!saveRecoveryMarker(key, marker)) throw new ApiError('recovery_storage_unavailable', recoveryStorageMessage)
      setPending(marker)
      if (w.uncertain) {
        await w.retryOperation(marker.id, 'assistant-upload')
        return
      }
      await w.execute(async () => {
        const saved = await api('/documents', responses.DocumentSchema, {
          method: 'POST', body: file, headers: {
            'Content-Type': 'application/octet-stream', 'X-Document-Name': encodeURIComponent(marker.name),
            'X-Document-Kind': 'other', 'X-Action-ID': marker.id,
          },
        })
        sessionStorage.removeItem(key)
        setPending(null)
        if (latest.current.w.chatId === marker.chatId) latest.current.onSaved(saved)
      }, 'assistant-upload', marker.id, currentLanguage() === 'en' ? `Wren upload: ${marker.name}` : `小渡文件上传：${marker.name}`)
    } catch (error) {
      if (error instanceof ApiError) onNotice(error.message)
      else throw error
    } finally {
      lock.current = false
      setUploading(false)
    }
  }

  return {pending, uploading, upload,
    retry: () => pending ? w.retryOperation(pending.id, 'assistant-upload') : Promise.resolve(false),
    leave: () => {
      if (!pending || w.busy || uploading) return
      if (w.uncertain) {
        if (w.recoveryOperation?.id !== pending.id || w.recoveryOperation.owner !== 'assistant-upload') return
        w.acknowledgeOperation(pending.id, 'assistant-upload')
      }
      sessionStorage.removeItem(key)
      setPending(null)
    },
    retryAvailable: Boolean(pending && w.recoveryOperation?.id === pending.id && w.recoveryOperation.owner === 'assistant-upload'),
  }
}
