import {z} from 'zod/v4'
import {LocalChangeCardSchema} from './local-change'
import {actionReceiptSchema} from './common'
import {ChatSummarySchema} from './application'
import {ConsentGrantSchema} from './application'
import {PortalReviewReferenceSchema} from './application'
import {PreparationSchema} from './application'
import {ResearchJobSchema} from './application'
import {ReservedChatSchema} from './application'
import {TurnProgressSchema} from './application'
import {WorkflowSchema} from './application'

export const SessionReceiptSchema = z.object({session_id: z.string()})

export const PreferenceReviewReceiptSchema = z.object({receipt_id: z.string(), proposal_message_id: z.string(), operation: z.string(), status: z.enum(['confirmed', 'dismissed']), saved: z.boolean()})

export const ChatMutationSchema = z.union([SessionReceiptSchema, z.object({result: PreparationSchema}), PreferenceReviewReceiptSchema])

export const ResearchSaveSchema = z.union([ResearchJobSchema, z.object({job_id: z.string(), application_id: z.string(), job_details_refresh_required: z.literal(true), preparation: PreparationSchema.optional()})])

export const ChatActionResultSchema = z.union([ReservedChatSchema, ConsentGrantSchema, ChatMutationSchema, ResearchSaveSchema])

export const ChatActionReceiptSchema = actionReceiptSchema(ChatActionResultSchema)

export const AnswerCitationSchema = z.object({
  evidence_id: z.string(),
  opportunity_id: z.string().nullable(),
  title: z.string(),
  url: z.string(),
  excerpt: z.string(),
  checked_at: z.string(),
  applicability: z.string().nullable(),
  intake: z.string().nullable(),
  review_method: z.enum(['human_checked', 'ai_assisted', 'unspecified']).optional(),
  source_version: z.string().nullable().optional(),
  provenance: z.enum(['maintained', 'live', 'fixture', 'manual']),
})

export const ExploreFiltersSchema = z.object({
  tab: z.enum(['universities', 'scholarships']),
  query: z.string().max(200),
  country: z.string().max(2048),
  degree: z.string().regex(/^(?:(?:bachelor|master|phd|other)(?:,(?:bachelor|master|phd|other)){0,3})?$/),
  language: z.string().regex(/^(?:[a-z]{1,40}(?:,[a-z]{1,40}){0,10})?$/),
  subject: z.string().max(1009),
  award_levels: z.array(z.enum(['bachelor', 'postgraduate'])).max(2),
  award_international: z.boolean(),
})

export const ChatMessageSchema = z.object({
  explore_filters: ExploreFiltersSchema.optional(),
  local_change: LocalChangeCardSchema.optional(),
  id: z.string(),
  role: z.string(),
  text: z.string(),
  review_history: z.enum(['content', 'receipt']).optional(),
  file_review_reply_retained: z.boolean().optional(),
  file_review: z.object({
    documents: z.array(z.object({document_id: z.uuid(), version: z.int().positive(), use_once: z.literal(true).optional()})).min(1).max(3),
    route: z.string().min(1),
    approved_once: z.literal(true),
  }).optional(),
  created_at: z.string().optional(),
  display_text: z.string().optional(),
  name: z.string().optional(),
  citations: z.array(AnswerCitationSchema).optional(),
  preference_reply: z.enum(['proposal', 'cancelled', 'forgotten', 'saved']).optional(),
  preference_review_status: z.enum(['pending', 'confirmed', 'dismissed', 'expired']).optional(),
  research_job_id: z.string().optional(),
  application_form: z.object({application_id: z.uuid(), kind: z.enum(['deadline', 'inquiry'])}).optional(),
  portal_review: PortalReviewReferenceSchema.optional(),
})

export const ChatSchema = z.object({
  session_id: z.string(),
  title: z.string(),
  route: z.string(),
  reservation: z.boolean(),
  status: z.string(),
  error_code: z.string().nullable(),
  pending: z.array(z.string()),
  selected_application_id: z.string().nullable(),
  workflow_selection_required: z.boolean(),
  context_revision: z.string(),
  cloud_consent: z.boolean(),
  consent_revision: z.number(),
  workflow_summary: WorkflowSchema.nullable(),
  messages: z.array(ChatMessageSchema),
  workflows: z.array(WorkflowSchema),
  preparation: PreparationSchema.nullable(),
  actions: z.array(ChatActionReceiptSchema),
  turn_progress: TurnProgressSchema.optional(),
})

export const ChatSummaryListSchema = z.array(ChatSummarySchema)
