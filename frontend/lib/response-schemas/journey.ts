import {z} from 'zod/v4'
import {ApplicationKindSchema} from './application'
import {DetailSchema} from './application'
import {EvidenceSchema} from './application'
import {TargetSchema} from './application'

export const HomeJourneyStageSchema = z.enum(['choose', 'prepare', 'submit', 'waiting', 'result'])

export const HomeJourneyRequirementSchema = z.object({
  requirement_id: z.string(),
  text: z.string(),
  complete: z.boolean(),
})

export const HomeJourneyTaskSchema = z.union([z.object({
  requirement_id: z.string(),
  text: z.string(),
  kind: z.literal('requirement'),
}), z.object({
  kind: z.enum(['follow_up', 'submission_review', 'document_request']),
  requirement_id: z.null(),
  text: z.string(),
})])

export const HomeJourneyApplicationSchema = z.object({
  application_id: z.string(),
  version: z.number(),
  target: TargetSchema,
  application_kind: ApplicationKindSchema.optional(),
  scholarship_name: z.string().nullable().optional(),
  stage: HomeJourneyStageSchema,
  closed: z.boolean(),
  requirements: z.array(HomeJourneyRequirementSchema),
  tasks: z.array(HomeJourneyTaskSchema),
  applicant_reported: z.boolean(),
  submission: z.union([z.object({
    state: z.enum(['not_submitted', 'simulated_success', 'failed', 'outcome_unknown', 'human_handoff', 'applicant_reported', 'institution_acknowledged']),
    provenance: z.enum(['fixture', 'applicant_report', 'institution_receipt_entered_by_applicant']).optional(),
    receipt: z.string().nullable(),
    recorded_at: z.string().nullable(),
  }), z.null()]),
  document_request: z.object({text:z.string(),recorded_at:z.string()}).nullable().optional(),
  interim_events: z.array(z.object({
    event_id: z.uuid(),
    kind: z.enum(['waitlist', 'interview', 'conditional_offer']),
    note: z.string().nullable(),
    recorded_at: z.string(),
    follow_up_at: z.iso.date().nullable(),
    followed_up_at: z.string().nullable(),
  })).optional(),
  general_follow_up_at: z.string().nullable().optional(),
  follow_up_at: z.string().nullable(),
  result: z.union([z.object({
    text: z.string(),
    recorded_at: z.string(),
  }), z.null()]),
})

export const DeadlineKindSchema = z.enum(['deadline_due', 'deadline_overdue', 'opportunity_opened', 'opportunity_closed'])

export const DeadlineNotificationSchema = z.intersection(z.intersection(z.object({
  id: z.string(),
  event: z.enum(['application', 'funding_application']),
  due_at: z.string(),
  source_calendar_timezone: z.string().nullable(),
  source_url: z.string(),
  title: z.string(),
  read: z.boolean(),
  presentation_allowed: z.boolean(),
}), z.union([z.object({
  kind: DeadlineKindSchema,
  days_remaining: z.number(),
}), z.object({
  kind: z.literal('source_review'),
  provisional: z.boolean().optional(),
  days_remaining: z.null(),
})])), z.union([z.object({
  application_id: z.string(),
  saved_id: z.null(),
  funding_opportunity_id: z.null(),
}), z.object({
  application_id: z.null(),
  saved_id: z.string(),
  funding_opportunity_id: z.null(),
}), z.object({
  application_id: z.null(),
  saved_id: z.null(),
  funding_opportunity_id: z.string(),
})]))

export const DeadlineSettingsSchema = z.object({
  timezone: z.string(),
  quiet_hours_start: z.string().nullable(),
  quiet_hours_end: z.string().nullable(),
  urgent_override: z.boolean(),
})

export const DeadlineInboxSchema = z.object({
  items: z.array(DeadlineNotificationSchema),
  unread_count: z.number(),
  settings: DeadlineSettingsSchema,
  watched_saved_ids: z.array(z.string()),
  quiet_now: z.boolean(),
})

export const DeadlineConfirmationSchema = z.object({
  application_kind: ApplicationKindSchema.optional(),
  application_id: z.string(),
  version: z.number(),
  target: TargetSchema,
  deadline: z.string().nullable(),
  provisional_date: z.iso.date().nullish(),
  deadline_timezone: z.string().nullable(),
  deadline_evidence_id: z.string().nullable(),
  deadline_link: z.url({protocol: /^https$/}).nullish(),
  can_add_deadline_link: z.boolean().optional(),
  source_dates: z.record(z.string(), z.iso.date()).optional(),
  review_source_ids: z.array(z.string()).optional(),
  deadline_needs_review: z.boolean(),
  evidence: z.array(EvidenceSchema),
})

export const PlanItemSchema = z.object({
  application_id: z.string(),
  version: z.number(),
  target: TargetSchema,
  application_kind: ApplicationKindSchema.optional(),
  scholarship_name: z.string().nullable().optional(),
  deadline: z.string().nullable(),
  provisional_date: z.iso.date().nullish(),
  deadline_needs_review: z.boolean(),
  deadline_source_needs_review: z.boolean(),
  deadline_source: z.string().nullable(),
  deadline_timezone: z.string().nullable().optional(),
  deadline_passed: z.boolean().optional(),
  next_action: z.object({
    description: z.string(),
    reason: z.string(),
    blocker: z.string().nullable(),
  }),
  blocker_count: z.number(),
})

export const ApplicationJourneyDetailSchema = DetailSchema.extend({journey: HomeJourneyApplicationSchema})

export const HomeJourneyApplicationListSchema = z.array(HomeJourneyApplicationSchema)

export const PlanItemListSchema = z.array(PlanItemSchema)
