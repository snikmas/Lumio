import {z} from 'zod/v4'

const JsonObjectSchema = z.record(z.string(), z.json())
const TimestampSchema = z.iso.datetime({offset: true})
const EvidenceSchema = z.object({text: z.string(), source_refs: z.array(z.string())})
const ReaderSchema = z.object({
  perspective: z.enum(['balanced', 'sceptical', 'opportunity', 'fit_story']),
  takeaway: z.string(), impression: z.string(),
  evidence: z.array(EvidenceSchema), concerns: z.array(EvidenceSchema),
})
export const AssessmentKindSchema = z.enum(['profile_review', 'matches', 'writing_review', 'writing_outline'])
export const AssessmentSchema = z.object({
  review_mode: z.literal('independent_v1').optional(),
  reader_runs: z.array(z.object({
    perspective: ReaderSchema.shape.perspective,
    status: z.enum(['succeeded','failed','invalid','sample']),
    usage: z.record(z.string(), z.union([z.number().int().nonnegative(),z.record(z.string(), z.number().int().nonnegative())])).nullable(),
  })).length(4).optional(),
  assessment_id: z.string(), kind: AssessmentKindSchema,
  status: z.enum(['preview', 'running', 'cancelled', 'succeeded', 'failed', 'interrupted']),
  dispatch_count: z.number().int().nonnegative().optional(),
  created_at: TimestampSchema, started_at: TimestampSchema.nullable(), completed_at: TimestampSchema.nullable(),
  route: z.string(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  fixture: z.boolean(), stale: z.boolean(),
  source_versions: z.object({
    profile: z.number().int(), draft: z.number().int().nullable(), brief: z.number().int().nullable(),
    opportunities: z.record(z.string(), z.string()),
  }),
  inputs: z.object({
    profile_version: z.number().int(), draft_id: z.string().nullable(),
    draft_version: z.number().int().nullable(), brief_version: z.number().int().nullable(),
    opportunities: z.array(z.object({id: z.string(), label: z.string()})),
    data: z.object({
      kind: AssessmentKindSchema,
      profile: z.object({version: z.number().int(), fields: JsonObjectSchema}),
      opportunities: z.array(JsonObjectSchema),
      writing: z.object({
        draft_id: z.string(), version: z.number().int(), brief_version: z.number().int(),
        title: z.string(), text: z.string(), brief: JsonObjectSchema,
      }).nullable(),
      allowed_source_refs: z.record(z.string(), JsonObjectSchema),
    }),
  }),
  result: z.object({
    summary: z.string(), evidence: z.array(EvidenceSchema), concerns: z.array(EvidenceSchema),
    actions: z.array(z.string()), readers: z.array(ReaderSchema),
    matches: z.array(z.object({
      opportunity_id: z.string(), status: z.enum(['aligned', 'needs_review', 'unknown']), rationale: z.string(),
      requirements: z.array(z.object({text: z.string(), status: z.enum(['supported', 'gap', 'unknown']), source_refs: z.array(z.string())})),
    })),
    outline: z.array(z.object({heading: z.string(), points: z.array(z.string())})),
    suggestions: z.array(z.object({before: z.string(), after: z.string(), reason: z.string()})),
    rubric: z.array(z.object({criterion: z.string(), assessment: z.string()})),
  }).nullable(),
  error: z.object({code: z.string(), message: z.string()}).nullable(),
  usage: z.record(z.string(), z.union([z.number().int().nonnegative(), z.record(z.string(), z.number().int().nonnegative())])).nullable(),
})
export const AssessmentListingSchema = z.object({
  entries: z.array(AssessmentSchema), total_count: z.number().int(), next_offset: z.number().int().nullable(),
})
