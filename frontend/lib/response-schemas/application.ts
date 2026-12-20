import {z} from 'zod/v4'

export const TargetSchema = z.object({
  institution: z.string().nullable(),
  programme: z.string().nullable(),
  country: z.string().nullable(),
  intake: z.string().nullable(),
  qualification: z.string().nullable().optional(), campus: z.string().nullable().optional(),
  major: z.string().nullable().optional(), study_mode: z.string().nullable().optional(),
  candidate_url: z.string(),
})

export const EvidenceSchema = z.object({
  evidence_id: z.string(),
  url: z.string(),
  excerpt: z.string(),
  mode: z.string(),
  checked_at: z.string(),
  applicable_scope: z.string().optional(),
})

export const RequirementSchema = z.object({
  requirement_id: z.string(),
  text: z.string(),
  applicable_scope: z.string().optional(),
  evidence_ids: z.array(z.string()),
  evidence_state: z.string(),
})

export const MoneySchema = z.object({
  amount: z.string().nullable(),
  currency: z.string(),
})

export const DraftFeeSchema = z.object({
  applicable_scope: z.string(),
  evidence_ids: z.array(z.string()),
  evidence_state: z.string(),
  fee_id: z.string(),
  description: z.string(),
  money: MoneySchema,
  period: z.enum(['academic_year', 'semester', 'subject', 'once']),
  academic_year: z.string().nullable(),
  student_category: z.string(),
  fee_category: z.string().nullable(),
  note: z.string(),
})

export const ScholarshipSchema = z.object({
  applicable_scope: z.string(),
  evidence_ids: z.array(z.string()),
  evidence_state: z.string(),
  scholarship_id: z.string(),
  name: z.string(),
  note: z.string(),
  application_url: z.string().nullable(),
  application_method: z.string(),
  benefits: z.array(z.object({
    description: z.string(),
    money: MoneySchema.nullable(),
    tuition_percent: z.string().nullable(),
    period: z.union([z.literal('academic_year'), z.literal('once'), z.literal('programme'), z.null()]),
  })),
  conditions: z.array(z.string()),
  consideration_state: z.enum(['unassessed', 'needs_review', 'not_applicable', 'applicable']),
})

export const ApplicationKindSchema = z.enum(['admission', 'scholarship'])

export const DraftSchema = z.object({
  target: TargetSchema,
  requirements: z.array(RequirementSchema),
  evidence: z.array(EvidenceSchema),
  source_gaps: z.array(z.string()),
  requirements_complete: z.boolean(),
  fees: z.array(DraftFeeSchema).optional(),
  scholarships: z.array(ScholarshipSchema),
  application_kind: ApplicationKindSchema.optional(),
  scholarship_target_id: z.string().nullable().optional(),
  next_action: z.object({
    description: z.string(),
    reason: z.string(),
    blocker: z.string().nullable(),
  }),
})

export const ApplicationSchema = z.object({
  application_id: z.string(),
  version: z.number(),
  draft: DraftSchema,
})

export const DocumentSchema = z.object({
  mode: z.enum(['local', 'fixture']).optional(),
  format: z.enum(['docx', 'pdf', 'txt']).nullable().optional(),
  document_id: z.string(),
  uploaded_at: z.iso.datetime({offset:true}).optional(),
  filename: z.string(),
  kind: z.string(),
  size: z.number(),
  version: z.number(),
  display_name: z.string().nullable().optional(),
  metadata_version: z.number().optional(),
  profile_associated: z.boolean().optional(),
  application_ids: z.array(z.string()).optional(),
})

export const ApplicationJourneySchema = z.object({
  application_id: z.string(),
  stage: z.enum(['choose', 'prepare', 'submit', 'waiting', 'result']),
})

export const ManualFindingSchema = z.object({
  kind: z.enum(['requirement', 'information', 'intake']),
  text: z.string(),
  url: z.string(),
  excerpt: z.string(),
  applicability: z.enum(['exact_programme_intake', 'general_background', 'uncertain', 'conflicting']),
  applicable_scope: z.string(),
  observed_intake: z.string().nullable().optional(),
})

export const ReviewedIntakeSchema = z.object({
  intake: z.string(),
  applicability: z.string(),
  applicable_scope: z.string(),
  evidence_id: z.string(),
  applicant_intended_intake: z.string().nullable(),
  matches_applicant_intention: z.boolean(),
})

export const ReviewTargetSchema = z.object({
  institution: z.string(),
  programme: z.string(),
  qualification: z.enum(['bachelor', 'master', 'phd']),
  intake: z.string().nullable(),
})

export const ManualReviewReceiptSchema = z.object({
  review_id: z.string(),
  job_id: z.string(),
  application_id: z.string(),
  application_version: z.number(),
  operator_kind: z.enum(['human', 'ai_assisted_operator']),
  checked_on: z.string(),
  saved_at: z.string(),
  findings: z.array(ManualFindingSchema),
  unknowns: z.array(z.string()),
  reviewed_intakes: z.array(ReviewedIntakeSchema).optional(),
  operator_target: ReviewTargetSchema.optional(),
  filled_identity_fields: z.array(z.string()).optional(),
})

export const DetailSchema = z.object({
  show_hit_portal: z.boolean().optional(),
  hit_admission_language: z.enum(['Chinese', 'English']).nullish(),
  linked_application_id: z.string().nullish(),
  journey: ApplicationJourneySchema.optional(),
  manual_reviews: z.array(ManualReviewReceiptSchema).optional(),
  application: ApplicationSchema,
  documents: z.array(DocumentSchema),
  status: z.object({
    progress: z.string(),
    blockers: z.array(z.string()),
    unknowns: z.array(z.string()),
    next_action: z.object({
      description: z.string(),
      reason: z.string(),
      blocker: z.string().nullable(),
    }),
    source_modes: z.array(z.string()),
  }),
})

export const WorkflowSchema = z.object({
  workflow_id: z.string(),
  workflow_revision: z.number(),
  label: z.string(),
  phase: z.string(),
  result_application_id: z.string().nullable(),
  pending_clarification: z.union([z.object({
    question_revision: z.number(),
    clarification: z.object({
      question: z.string(),
    }),
  }), z.null()]),
  progress: z.object({
    allowed_actions: z.array(z.string()),
    current_stage: z.string().nullable(),
    execution_state: z.string(),
    error_code: z.string().nullable(),
  }).optional(),
})

export const EligibilityCriterionSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('categorical'), field: z.enum(['nationality', 'residency_country', 'prior_qualification']), accepted_values: z.array(z.string())}),
  z.object({kind: z.literal('numeric'), field: z.enum(['age', 'ielts_overall', 'toefl_total']), minimum: z.string().nullable(), maximum: z.string().nullable()}),
])

export const InspectionAssessmentSchema = z.object({
  fees: z.array(DraftFeeSchema), potential_funding: z.array(ScholarshipSchema),
  eligibility_checks: z.array(z.object({
    requirement_id: z.string(), criterion: z.string(), applicable_scope: z.string(),
    status: z.enum(['matched', 'mismatched', 'unknown']), evidence_state: z.string(),
    evidence_ids: z.array(z.string()), reason: z.string(),
    comparison: EligibilityCriterionSchema.nullable().optional(),
  })),
  sources: z.array(EvidenceSchema),
  fee_status: z.enum(['partial', 'unknown']), funding_status: z.enum(['potential', 'unknown']),
  applicant_eligibility: z.enum(['unknown', 'reported_facts_match', 'reported_fact_mismatch', 'partially_compared']),
  unknowns: z.array(z.string()), next_actions: z.array(z.string()), limit: z.string(),
})

export const PreparationProvenanceSchema = z.object({
  mode: z.enum(['live', 'fixture', 'manual']),
  checked_at: z.string().nullable().optional(), warnings: z.array(z.string()).optional(),
  coverage: z.object({
    scope: z.enum(['initial_admission_requirements', 'source_review', 'draft_validation_only']),
    fees: z.enum(['not_assessed', 'partial', 'unknown']),
    funding: z.enum(['not_assessed', 'potential', 'unknown']),
    applicant_eligibility: z.enum(['not_assessed', 'criteria_review_only']),
    empty_fields_are_absence_evidence: z.literal(false),
  }).nullable().optional(),
  assessment: InspectionAssessmentSchema.nullable().optional(),
})

export const PreparationSchema = z.object({
  ok: z.boolean(),
  kind: z.string().optional(),
  error: z.object({
    code: z.string(),
    message: z.string(),
  }).nullable().optional(),
  data: z.object({
    draft: DraftSchema.optional(),
    provenance: PreparationProvenanceSchema.optional(),
    application: ApplicationSchema.optional(),
    application_id: z.string().nullable().optional(),
    application_version: z.number().optional(),
    document_id: z.string().optional(),
    reason: z.string().optional(),
    fields: z.array(z.string()).optional(),
    question: z.string().optional(),
    workflow_binding_revision: z.number().optional(),
    saved: z.boolean().optional(),
    historical_preview: z.object({
      draft: DraftSchema,
      provenance: PreparationProvenanceSchema.optional(),
    }).optional(),
    workflow: WorkflowSchema.optional(),
  }).nullable().optional(),
}).refine(value => value.ok ? value.data != null : value.error != null)

export const PortalReviewReferenceSchema = z.object({
  application_id: z.string(),
  application_version: z.number(),
  preparation_revision: z.number(),
  package_id: z.string().nullable(),
})

export const TurnProgressSchema = z.object({
  current_human_message_id: z.string().nullable(),
  pending_stage: z.enum(['model', 'tool', 'none', 'unknown']),
  successful_tool_results: z.number(),
  failed_tool_results: z.number(),
  unknown_tool_results: z.number(),
  last_tool: z.union([z.object({
    name: z.string().nullable(),
    outcome: z.enum(['success', 'failed', 'cancelled', 'unknown']),
  }), z.null()]),
  final_answer_retained: z.boolean(),
})

export const ReservedChatSchema = z.object({
  session_id: z.string(),
  route: z.string(),
})

export const ConsentGrantSchema = z.object({
  route: z.string(),
  context_revision: z.string(),
  consent_revision: z.number(),
  granted: z.boolean(),
})

export const ChatSummarySchema = z.object({
  session_id: z.string(),
  title: z.string(),
  route: z.string(),
  status: z.string(),
  selected_application_id: z.string().nullable(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
})

export const AIChoiceSchema = z.object({
  route: z.string(),
  provider: z.string(),
  provider_label: z.string(),
  model: z.string(),
  model_label: z.string(),
  reasoning: z.string(),
  selectable: z.boolean(),
  availability: z.string(),
  reason: z.string(),
})

export const AISettingsSchema = z.object({
  version: z.number(),
  route: z.string(),
  scope: z.literal('new_chats_only'),
  choices: z.array(AIChoiceSchema),
})

export const ConnectionSchema = z.object({
  route: z.string().optional(),
  mode: z.string(),
  local_translation: z.boolean().optional(),
  academic_names: z.record(z.string(), z.string()).optional(),
})

export const ResearchRequestSchema = z.object({
  source_url: z.string().nullable().optional(),
  intake: z.string().nullable().optional(),
  allow_provisional: z.boolean().optional(),
  refresh: z.boolean().optional(),
  application_id: z.string().nullable().optional(),
})

export const ResearchJobSchema = z.object({
  job_id: z.string(),
  chat_id: z.string(),
  workflow_id: z.string(),
  workflow_revision: z.number(),
  current_workflow_revision: z.number(),
  workflow_phase: z.string().optional(),
  request_revision: z.number(),
  request: ResearchRequestSchema,
  state: z.enum(['queued', 'running', 'completed', 'awaiting_clarification', 'failed', 'interrupted', 'cancelled']),
  attempts: z.number(),
  session_route: z.string().nullable(),
  current_stage: z.string().nullable(),
  last_committed_stage: z.string().nullable(),
  manual_review_available: z.boolean().optional(),
  allowed_actions: z.array(z.string()),
  error_code: z.string().nullable(),
  failure: z.object({
    message: z.string(),
  }).optional(),
  result_ref: z.string().nullable(),
  clarification: z.union([z.object({
    question_revision: z.number(),
    clarification: z.object({
      question: z.string(),
    }),
  }), z.null()]).optional(),
  preview: z.object({
    draft: DraftSchema,
    provenance: PreparationProvenanceSchema.optional(),
  }).optional(),
  result_application_id: z.string().nullable().optional(),
  application_id: z.string().optional(),
  preparation: PreparationSchema.optional(),
  dispatched_work_may_finish: z.boolean().optional(),
})

export const ResearchJobListSchema = z.object({
  jobs: z.array(ResearchJobSchema),
  limit: z.number(),
  has_more: z.boolean(),
})
