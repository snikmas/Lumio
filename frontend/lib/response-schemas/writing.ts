import {z} from 'zod/v4'

export const LibraryDraftEntrySchema = z.object({
  entry_type: z.literal('draft'),
  draft_id: z.string(),
  title: z.string(),
  version: z.number(),
  updated_at: z.string(),
})

export const LibraryFileEntrySchema = z.object({
  document_id: z.string(),
  uploaded_at: z.iso.datetime({offset:true}).optional(),
  filename: z.string(),
  kind: z.string(),
  size: z.number(),
  version: z.number(),
  display_name: z.string().nullable(),
  metadata_version: z.number(),
  profile_associated: z.boolean().optional(),
  application_ids: z.array(z.string()).optional(),
})

export const LibraryFileSchema = z.intersection(LibraryFileEntrySchema, z.union([z.object({
  entry_type: z.literal('original'),
}), z.object({
  entry_type: z.literal('export'),
  draft_id: z.string(),
  draft_version: z.number(),
  format: z.enum(['docx', 'pdf', 'txt']),
  sourceTitle: z.string().optional(),
})]))

export const LibraryEntrySchema = z.union([LibraryDraftEntrySchema, LibraryFileSchema])

export const WritingRunSchema = z.object({
  text: z.string(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
})

export const WritingBlockSchema = z.object({
  type: z.enum(['paragraph', 'heading1', 'heading2', 'bullet', 'ordered']),
  runs: z.array(WritingRunSchema),
})

export const WritingContentSchema = z.object({
  schema_version: z.literal(1),
  blocks: z.array(WritingBlockSchema),
})

export const WritingProposalSchema = z.object({
  proposal_id: z.string(),
  base_version: z.number(),
  before: z.string(),
  text: z.string(),
  status: z.string(),
  changed: z.boolean(),
  stale: z.boolean(),
  feedback: z.object({
    counts: z.object({
      paragraphs: z.number(),
      english_words: z.number(),
      han_characters: z.number(),
    }),
    checks: z.array(z.string()),
    review_prompts: z.array(z.string()),
    limitations: z.string(),
  }),
})

export const WritingBriefSchema = z.object({
  opportunity_id: z.string().nullable(), target_label: z.string(),
  kind: z.enum(['programme', 'scholarship', 'custom']), prompt: z.string(),
  word_limit: z.number().int().nullable(), limit_unit: z.enum(['words', 'characters']).nullable().optional(), source_url: z.string(),
})

export const WritingDraftSchema = z.object({
  text: z.string(),
  rich_text: WritingContentSchema.nullable().optional(),
  draft_id: z.string(),
  title: z.string(),
  version: z.number(),
  brief: WritingBriefSchema.nullable().optional(),
  brief_version: z.number().int().optional(),
  versions: z.array(z.object({
    version: z.number(),
    kind: z.string(),
    created_at: z.string(),
    proposal_id: z.string().nullable(),
  })),
  proposal: WritingProposalSchema.nullable(),
})

export const WritingRevisionSchema = z.object({
  text: z.string(),
  rich_text: WritingContentSchema.nullable().optional(),
  version: z.number(),
  kind: z.string(),
  created_at: z.string(),
  proposal_id: z.string().nullable(),
})

export const WritingListingSchema = z.object({
  entries: z.array(z.object({
    draft_id: z.string(),
    title: z.string(),
    version: z.number(),
    updated_at: z.iso.datetime({offset: true}).optional(),
  })),
  total_count: z.number().int().nonnegative(),
  next_offset: z.number().int().positive().nullable(),
})

export const LibrarySchema = z.object({entries: z.array(LibraryEntrySchema)})
