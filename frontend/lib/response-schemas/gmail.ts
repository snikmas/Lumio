import {z} from 'zod/v4'

export const GmailOAuthFlowSchema = z.object({
  id: z.string(),
  expires_at: z.number(),
})

export const GmailStatusSchema = z.object({
  state: z.string(),
  generation: z.string().nullable().optional(),
  account: z.string().nullable(),
  last_successful_check: z.union([z.number(), z.null()]),
  monitoring_problem: z.enum(['internal', 'provider', 'busy', 'storage']).nullable().optional(),
  monitoring_failed_at: z.number().nullable().optional(),
  revocation: z.string().nullable().optional(),
  local_removal: z.string().nullable().optional(),
  restore_notice: z.boolean().nullable().optional(),
  oauth_error: z.string().nullable().optional(),
  oauth_flow: GmailOAuthFlowSchema.nullable().optional(),
})

export const GmailAuthorizationSchema = z.object({
  authorization_url: z.string(),
  flow_id: z.string(),
  expires_at: z.number(),
})

export const GmailFileVersionSchema = z.object({
  document_id: z.string(),
  version: z.number(),
  filename: z.string(),
  sha256: z.string(),
  size: z.number(),
})

export const GmailDraftSchema = z.object({
  draft_id: z.string(),
  revision: z.number(),
  digest: z.string(),
  application_id: z.string(),
  application_label: z.string(),
  application_version: z.number(),
  account: z.string().nullable(),
  recipient: z.string(),
  subject: z.string(),
  body: z.string(),
  question: z.string(),
  attachments: z.array(GmailFileVersionSchema),
  approved_until: z.union([z.number(), z.null()]),
})

export const GmailAttemptSchema = z.object({
  draft_id: z.string(),
  state: z.enum(['sent', 'not_sent', 'outcome_unknown']),
  error_code: z.string().optional(),
  message_id: z.string(),
  provider_message_id: z.string().optional(),
})

export const GmailThreadSchema = z.object({
  thread_id: z.string(),
  account: z.string(),
  generation: z.string(),
  active: z.boolean(),
  monitoring: z.string(),
  application_label: z.string(),
  last_successful_check: z.union([z.number(), z.null()]),
  error: z.string().nullable().optional(),
})

export const GmailEvidenceSchema = z.object({
  id: z.string(),
  account: z.string(),
  application_id: z.string(),
  application_label: z.string(),
  thread_id: z.string(),
  provider_message_id: z.string(),
  from: z.string(),
  subject: z.string(),
  text: z.string(),
  received_check: z.number(),
  attachments: z.array(z.object({
    filename: z.string(),
    size: z.number(),
  })),
})

export const GmailAssociationSchema = z.object({
  last_message_subject: z.string().nullable().optional(),
  thread_id: z.string(),
  application_id: z.string(),
  application_label: z.string(),
  application_version: z.number(),
  revision: z.number(),
})

export const GmailCorrectionSchema = z.object({
  old_label: z.string(),
  new_label: z.string(),
  at: z.number(),
})

export const GmailMailViewSchema = z.object({
  drafts: z.array(GmailDraftSchema),
  attempts: z.array(GmailAttemptSchema),
  threads: z.array(GmailThreadSchema),
  messages: z.array(GmailEvidenceSchema),
  associations: z.array(GmailAssociationSchema),
  corrections: z.array(GmailCorrectionSchema),
})

export const GmailEvidenceListSchema = z.array(GmailEvidenceSchema)
