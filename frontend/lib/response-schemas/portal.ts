import {z} from 'zod/v4'

export const PortalSourceSchema = z.object({
  url: z.string(),
  checked_at: z.string(),
  scope: z.string(),
  excerpt: z.string(),
  provenance: z.string(),
})

export const PortalStepSchema = z.object({
  step: z.string(),
  label: z.string(),
  text: z.string(),
})

export const PortalRouteSchema = z.object({
  institution: z.string(),
  faculty: z.string(),
  programme: z.string(),
  intake: z.string(),
  award: z.string(),
  destination: z.string(),
  duration_years: z.string(),
  registration_note: z.string(),
  registration_url: z.string(),
  fact_labels: z.record(z.string(), z.string()),
  documents: z.array(z.object({
    slot: z.string(),
    label: z.string(),
    minimum: z.number(),
    text: z.string(),
  })),
  warnings: z.array(z.string()),
  sources: z.array(PortalSourceSchema),
  human_steps: z.array(PortalStepSchema),
})

export const PortalFactSchema = z.object({
  key: z.string(),
  value: z.string(),
  version: z.number(),
  confirmed_at: z.string(),
})

export const PortalOriginalSchema = z.object({
  document_id: z.string(),
  version: z.number(),
  sha256: z.string(),
  filename: z.string(),
  slot: z.string(),
})

export const PortalPackageSchema = z.object({
  package_id: z.string(),
  application_id: z.string(),
  application_version: z.number(),
  preparation_revision: z.number(),
  actor: z.string(),
  scope: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  instruction_language: z.string(),
  facts: z.array(PortalFactSchema),
  documents: z.array(PortalOriginalSchema),
  warnings: z.array(z.string()),
  destination: z.string(),
  expires_at: z.string(),
  digest: z.string(),
  human_steps: z.array(PortalStepSchema),
  sources: z.array(PortalSourceSchema),
})

export const PortalApprovalSchema = z.object({
  approval_id: z.string(),
  expires_at: z.string(),
  revoked_at: z.string().nullable(),
  consumed_at: z.string().nullable(),
})

export const PortalHandoffSchema = z.object({
  handoff_id: z.string(),
  number: z.number(),
  version: z.number(),
  created_at: z.string(),
  package: PortalPackageSchema,
  progress: z.record(z.string(), z.object({
    state: z.string(),
    recorded_at: z.string(),
    provenance: z.literal('applicant_report'),
  })),
  reconciliations: z.record(z.string(), z.object({
    result: z.string(),
    recorded_at: z.string(),
  })),
})

export const PortalCreatedSchema = z.object({
  application_id: z.string(),
  revision: z.number(),
})

export const PortalChoiceSchema = z.object({
  document_id: z.string(),
  version: z.number(),
})

export const PortalAvailableViewSchema = z.object({
  available: z.boolean(),
  reason: z.string().nullable().optional(),
  route: PortalRouteSchema,
  record: z.object({
    application_id: z.string(),
    revision: z.number(),
    instruction_language: z.string(),
    registration_mode: z.string().nullable(),
    studying_in_china: z.union([z.boolean(), z.null()]),
    documents: z.record(z.string(), z.array(PortalChoiceSchema)),
    handoff_id: z.string().nullable(),
  }),
  application_version: z.number(),
  scope: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  lifecycle: z.object({
    applicant_reported_at: z.string().nullable(),
    submission_unknown_at: z.string().nullable(),
    institution_receipt: z.union([z.object({
      text: z.string(),
    }), z.null()]),
    result: z.union([z.object({
      text: z.string(),
    }), z.null()]),
    award_phase: z.string(),
  }),
  package: PortalPackageSchema.nullable(),
  package_current: z.boolean(),
  approval: PortalApprovalSchema.nullable(),
  handoffs: z.array(PortalHandoffSchema),
  pending_steps: z.array(z.object({
    handoff_id: z.string(),
    step: z.string(),
  })),
  review_issues: z.array(z.string()),
  warnings: z.array(z.string()),
  confirmed_application_facts: z.record(z.string(), PortalFactSchema),
  linked_application_facts: z.record(z.string(), PortalFactSchema),
  fact_conflicts: z.record(z.string(), z.array(z.string())),
})

export const PortalViewSchema = z.union([PortalAvailableViewSchema, z.object({available: z.literal(false), reason: z.string(), record: z.never().optional()})])
