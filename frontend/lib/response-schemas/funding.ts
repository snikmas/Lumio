import {z} from 'zod/v4'
import {BenefitSchema} from './catalogue'
import {CatalogueRequirementSchema} from './catalogue'
import {FeeSchema} from './catalogue'
import {OpportunitySchema} from './catalogue'
import {SourcedDeadlineSchema} from './catalogue'

export const FundingDocumentLinkSchema = z.object({
  requirement_id: z.string(),
  document_id: z.string(),
  document_version: z.number(),
})

export const FundingRecordSchema = z.object({
  revision: z.number(),
  snapshot: OpportunitySchema,
  handoff_url: z.string(),
  reviewed_requirement_ids: z.array(z.string()),
  document_links: z.array(FundingDocumentLinkSchema).optional(),
  funding_preparation_id: z.string(),
  history: z.array(z.object({
    revision: z.number(),
    snapshot: OpportunitySchema,
    handoff_url: z.string(),
    reviewed_requirement_ids: z.array(z.string()),
    document_links: z.array(FundingDocumentLinkSchema).optional(),
    replaced_at: z.string(),
  })).optional(),
})

export const FundingEvidenceSchema = z.object({
  url: z.string(),
  excerpt: z.string(),
  applicable_scope: z.string(),
})

export const FundingChangeValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string()), z.array(FeeSchema), z.array(BenefitSchema), z.array(SourcedDeadlineSchema)])

export const FundingRefreshSchema = z.object({
  review_token: z.string(), retained_requirement_ids: z.array(z.string()),
  requirements: z.array(CatalogueRequirementSchema), requirement_evidence: z.record(z.string(), FundingEvidenceSchema),
  changes: z.array(z.object({field: z.string(), previous: FundingChangeValueSchema, current: FundingChangeValueSchema})),
  evidence_changes: z.array(z.object({previous: FundingEvidenceSchema.nullable(), current: FundingEvidenceSchema.nullable()})),
})

export const FundingPreparationSchema = z.object({
  available: z.boolean(),
  catalogue_present: z.boolean().optional(),
  record: FundingRecordSchema.nullable(),
  source_status: z.enum(['current', 'changed', 'stale', 'closed', 'stale_last_known_closed', 'unavailable']),
  handoff_url: z.string().nullable(),
  refresh: FundingRefreshSchema.optional(),
})

export const FundingListItemSchema = z.object({
  opportunity_id: z.string(),
  name: z.string(),
  intake: z.string().nullable(),
  catalogue_present: z.boolean(),
})

export const FundingRefreshReceiptSchema = z.object({funding_preparation_id: z.string(), revision: z.number()})

export const FundingListItemListSchema = z.array(FundingListItemSchema)
