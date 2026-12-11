import {z} from 'zod/v4'
import {DraftSchema} from './application'
import {ManualFindingSchema} from './application'
import {ManualReviewReceiptSchema} from './application'
import {ReviewedIntakeSchema} from './application'

export const ManualReviewContextSchema = z.object({
  job_id: z.string(),
  expected_attempt: z.number(),
  job_state: z.string(),
  error_code: z.string().nullable(),
  target_application_id: z.string().nullable(),
  target_application_version: z.union([z.number(), z.null()]),
  target_identity_source: z.enum(['saved_application', 'catalogue_selection', 'retained_research_preview', 'operator_entered_unverified']).optional(),
  target: z.union([z.object({
    institution: z.string().nullable().optional(),
    programme: z.string().nullable().optional(),
    qualification: z.enum(['bachelor', 'master', 'phd']).nullable().optional(),
    intake: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    candidate_url: z.string().optional(),
  }), z.null()]).optional(),
  allowed_source_hosts: z.array(z.string()),
  manual_reviews: z.array(ManualReviewReceiptSchema),
  warnings: z.array(z.string()),
})

export const ManualReviewPreviewSchema = z.object({
  job_id: z.string(),
  expected_attempt: z.number(),
  job_state: z.string(),
  error_code: z.string().nullable(),
  target_application_id: z.string().nullable(),
  target_application_version: z.union([z.number(), z.null()]),
  target_identity_source: z.enum(['saved_application', 'catalogue_selection', 'retained_research_preview', 'operator_entered_unverified']).optional(),
  target: z.union([z.object({
    institution: z.string().nullable().optional(),
    programme: z.string().nullable().optional(),
    qualification: z.enum(['bachelor', 'master', 'phd']).nullable().optional(),
    intake: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    candidate_url: z.string().optional(),
  }), z.null()]).optional(),
  allowed_source_hosts: z.array(z.string()),
  manual_reviews: z.array(ManualReviewReceiptSchema),
  warnings: z.array(z.string()),
  preview_token: z.string(),
  draft: DraftSchema,
  findings: z.array(ManualFindingSchema),
  unknowns: z.array(z.string()),
  reviewed_intakes: z.array(ReviewedIntakeSchema).optional(),
})
