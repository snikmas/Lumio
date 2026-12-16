import {z} from 'zod/v4'

const documentChange = z.object({
  operation: z.enum(['attach', 'undo_attach']),
  target: z.string().min(1),
  metadata_version: z.int().positive(),
  document: z.object({
    application_id: z.uuid(),
    application_version: z.int().positive(),
    document_id: z.uuid(),
    document_version: z.int().positive(),
    kind: z.enum(['transcript', 'language_test', 'identity', 'statement', 'cv', 'other']),
    mode: z.enum(['local', 'fixture']),
    association: z.enum(['attached', 'unattached']),
  }),
})

const bookmark = z.object({
  opportunity_id: z.uuid(),
  target: z.string().min(1),
  source: z.url({protocol: /^https?$/}),
  revision: z.int().nonnegative(),
  watched: z.boolean(),
})

export const LocalChangeCardSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  proposal_message_id: z.uuid(),
  change: z.discriminatedUnion('operation', [
    documentChange,
    bookmark.extend({
      operation: z.enum(['save', 'unsave', 'note']),
      previous_note: z.string().nullable(),
      note: z.string().max(5000).nullable(),
    }),
    bookmark.extend({
      operation: z.literal('undo_unsave'),
      note: z.string(),
      expires_at: z.iso.datetime({offset: true}),
    }),
  ]),
})

export type LocalChangeCard = z.output<typeof LocalChangeCardSchema>
