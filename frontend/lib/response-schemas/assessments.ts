import {z} from 'zod/v4'

const EvidenceSchema = z.object({text: z.string(), source_refs: z.array(z.string())})
const ReaderSchema = z.object({
  perspective: z.enum(['balanced', 'sceptical', 'opportunity', 'fit_story']),
  takeaway: z.string(), impression: z.string(),
  evidence: z.array(EvidenceSchema), concerns: z.array(EvidenceSchema),
})
export const AssessmentSchema = z.object({
  assessment_id: z.string(), kind: z.string(), created_at: z.string(),
  result: z.object({
    summary: z.string(), evidence: z.array(EvidenceSchema), concerns: z.array(EvidenceSchema),
    actions: z.array(z.string()), readers: z.array(ReaderSchema),
  }).nullable(),
})
export const AssessmentListingSchema = z.object({
  entries: z.array(AssessmentSchema), total_count: z.number(), next_offset: z.number().nullable(),
})
