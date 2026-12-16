import {z} from 'zod/v4'
import {DocumentSchema} from './application'

export const ProfileSelectionSchema = z.object({
  kind: z.enum(['reference', 'custom']),
  entity_id: z.string().nullable().optional(),
  label: z.string(),
})

export const DestinationSchema = z.object({
  code: z.string(),
  label: z.string(),
})

export const IntakeKindSchema = z.enum(['undecided', 'year', 'term', 'month', 'academic_year'])

export const IntakeTermSchema = z.enum(['spring', 'summer', 'autumn', 'winter'])

export const IntakeChoiceSchema = z.object({
  kind: IntakeKindSchema,
  year: z.number().optional(),
  term: IntakeTermSchema.optional(),
  month: z.number().optional(),
  end_year: z.number().optional(),
})

export const ProfileFieldsSchema = z.object({
  education: z.string(),
  school: ProfileSelectionSchema.nullable().optional(),
  prior_major: ProfileSelectionSchema.nullable().optional(),
  background: z.string(),
  degree_goal: z.union([z.literal('bachelor'), z.literal('master'), z.literal('phd'), z.null()]),
  subject_goal: z.string(),
  intended_subject: ProfileSelectionSchema.nullable().optional(),
  destinations: z.array(z.string()),
  destination_choices: z.union([z.array(DestinationSchema), z.null()]).optional(),
  intake_goal: z.string(),
  intake_choice: IntakeChoiceSchema.nullable().optional(),
  study_preferences: z.string(),
  budget: z.union([z.object({
    amount: z.string(),
    currency: z.string(),
    period: z.enum(['year', 'month', 'total']),
  }), z.null()]),
})

export const ProfileRecordSchema = z.object({id: z.string(), source_document_id: z.string().nullable().optional(), source_document_version: z.number().nullable().optional()})

export const EducationRecordSchema = ProfileRecordSchema.extend({institution: z.string(), degree: z.string(), dates: z.string(), grade_scale: z.string(), relevant_modules: z.string()})

export const TestScoreRecordSchema = ProfileRecordSchema.extend({test_type: z.enum(['IELTS', 'TOEFL_iBT', 'GRE', 'custom']), test_name: z.string(), overall: z.string().nullable(), component_scores: z.record(z.string(), z.string()), test_date: z.string().nullable(), scale: z.string()})

export const LanguageRecordSchema = ProfileRecordSchema.extend({language: z.string(), assessment: z.enum(['self_assessed', 'certified']), level: z.enum(['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'native', 'other']), level_note: z.string(), certification: z.string()})

export const ExperienceRecordSchema = ProfileRecordSchema.extend({role: z.string(), organisation: z.string(), dates: z.string(), contribution: z.string(), outcome: z.string(), evidence: z.string()})

export const RefereeRecordSchema = ProfileRecordSchema.extend({name: z.string(), relationship: z.string(), email: z.string(), application_note: z.string()})

export const ProfileDataSchema = z.object({
  version: z.number(),
  fields: ProfileFieldsSchema.extend({education_records: z.array(EducationRecordSchema).optional(), test_scores: z.array(TestScoreRecordSchema).optional(), languages: z.array(LanguageRecordSchema).optional(), experiences: z.array(ExperienceRecordSchema).optional(), referees: z.array(RefereeRecordSchema).optional()}),
  documents: z.array(DocumentSchema),
})

export const ProfileSnapshotPreviewSchema = z.object({expected_profile_version: z.number(), expected_application_version: z.number(),
  changes: z.array(z.object({key: z.string(), previous: z.string().nullable(), proposed: z.string().nullable(), status: z.string()})),
  warnings: z.array(z.string()), profile: ProfileDataSchema,
})

export const ProfileSnapshotReceiptSchema = z.object({application_id: z.string(), application_version: z.number(), profile_snapshot: z.object({profile_version: z.number(), fields: ProfileFieldsSchema, documents: z.array(z.object({document_id: z.string(), document_version: z.number()})), applied_at: z.string()})})
