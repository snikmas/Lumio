'use client'

import {createContext, useContext, useEffect, useState, type ReactNode} from 'react'
import type {GmailDraftSchema, ResponseOf} from '@/lib/response-schemas'

type FileChoice = {document_id: string; version: number}
type InquirySave = {draft: ResponseOf<typeof GmailDraftSchema> | null; error: string}

export type InquiryEdit = {
  question: string
  recipient: string
  subject: string
  body: string
  attachments: FileChoice[]
  editing: {draft_id: string; revision: number} | null
}

export type PortalEdit = {
  revision: number
  facts: Record<string, string>
  documents: Record<string, FileChoice[]>
  registration: string
  china: string
}

function createDrafts() {
  return {
    inquiries: new Map<string, InquiryEdit>(),
    inquirySaves: new Map<string, Promise<InquirySave>>(),
    portal: new Map<string, PortalEdit>(),
  }
}

const DraftContext = createContext<ReturnType<typeof createDrafts> | null>(null)
const TimezoneContext = createContext<string | undefined>(undefined)

export function PreparationProvider({children, timezone}: {children: ReactNode; timezone?: string}) {
  // Applicant text stays in this mounted workspace. Approval and consent never enter the cache.
  const [drafts] = useState(createDrafts)
  useEffect(() => {
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      if (drafts.inquiries.size || drafts.portal.size) event.preventDefault()
    }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [drafts])
  return <DraftContext.Provider value={drafts}>
    <TimezoneContext.Provider value={timezone}>{children}</TimezoneContext.Provider>
  </DraftContext.Provider>
}

export function usePreparationDrafts() {
  const shared = useContext(DraftContext)
  const [local] = useState(createDrafts)
  return shared ?? local
}

export function useReminderTimezone() {
  return useContext(TimezoneContext)
}
