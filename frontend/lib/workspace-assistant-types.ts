import type { AssistantMutation } from './assistant-actions'
import type { CatalogueFilters } from './catalogue'
import type { Language } from './language'
import type * as responses from './response-schemas'
import type { Chat } from './workspace-api'

export type CatalogueReference = {opportunity_id: string; label: string; filters: Partial<CatalogueFilters>}

export type AssistantIntent =
  | {operation: 'message'; language: Language; message: string; draft?: string; reference: CatalogueReference | null}
  | {operation: 'continue'; draft?: string}
  | {operation: 'consent'}

export type AssistantAttempt = {
  intent: AssistantIntent
  chatId: string | null
  snapshot: Chat | null
  cancelled: boolean
  run?: () => Promise<void>
  dispatch?: AssistantMutation<responses.ResponseOf<typeof responses.SessionReceiptSchema>>
  granting?: boolean
}
