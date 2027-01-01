import {z} from 'zod/v4'
import {EvidenceSchema} from './application'
import {MoneySchema} from './application'

export const FeeSchema = z.object({
  fee_category: z.string().nullable().optional(), student_category: z.string().optional(),
  evidence_state: z.string().optional(),
  description: z.string(),
  money: MoneySchema,
  period: z.string(),
  note: z.string(),
  academic_year: z.string().nullable().optional(),
})

export const BenefitSchema = z.object({
  description: z.string(),
  money: MoneySchema.nullable().optional(),
  tuition_percent: z.string().nullable().optional(),
  period: z.string().nullable().optional(),
})

export const SourcedDeadlineSchema = z.object({
  evidence_state: z.enum(['supported', 'uncertain', 'conflicting', 'unavailable']).optional(),
  event: z.enum(['application', 'funding_application', 'reference', 'document', 'decision']).optional(),
  phase: z.enum(['opening', 'closing']).nullable().optional(),
  label: z.string(),
  source_text: z.string(),
  date: z.string().nullable(),
  time: z.string().nullable(),
  timezone: z.string().nullable(),
  applicable_scope: z.string(),
  evidence_ids: z.array(z.string()),
})

export const CatalogueRequirementSchema = z.object({
  evidence_state: z.string().optional(),
  requirement_id: z.string(),
  text: z.string(),
  evidence_ids: z.array(z.string()),
  document_kind: z.string().nullable(),
  applicable_scope: z.string().optional(),
})

export const OpportunitySchema = z.object({
  opportunity_id: z.string(),
  university_id: z.string().nullable(),
  kind: z.enum(['programme', 'scholarship']),
  name: z.string(),
  name_en: z.string().nullable().optional(),
  name_zh: z.string().nullable().optional(),
  name_translation_reference: z.string().nullable().optional(),
  target: z.object({
    institution: z.string().nullable(),
    programme: z.string().nullable(),
    country: z.string().nullable(),
    intake: z.string().nullable(),
    candidate_url: z.string(),
    qualification: z.string().nullable().optional(),
    campus: z.string().nullable().optional(),
    major: z.string().nullable().optional(),
    study_mode: z.string().nullable().optional(),
  }),
  fees: z.array(FeeSchema),
  evidence: z.array(EvidenceSchema),
  unknowns: z.array(z.string()),
  mode: z.string(),
  scholarship: z.union([z.object({
    conditions: z.array(z.string()),
    note: z.string(),
    benefits: z.array(BenefitSchema),
  }), z.null()]).optional(),
  catalogue: z.object({
    funding_evidence_ids: z.array(z.string()).optional(), application_evidence_ids: z.array(z.string()).optional(),
    scope: z.string().optional(),
    applicable_scope: z.string().nullable().optional(),
    deadlines: z.array(SourcedDeadlineSchema).optional(),
    funding_note: z.string().nullable().optional(),
    provider_category: z.string().nullable().optional(),
    provider_name: z.string().nullable().optional(),
    benefit_type: z.string().optional(),
    subject: z.string(),
    checked_at: z.string(),
    funding_state: z.string(),
    funding_ids: z.array(z.string()),
    programme_ids: z.array(z.string()),
    costs: z.array(FeeSchema),
    requirements: z.array(CatalogueRequirementSchema),
    application_method: z.string(),
    deadline: z.string().nullable(),
    coverage_note: z.string(),
  }),
})

export const UniversitySchema = z.object({
  university_id: z.string(),
  name: z.string(),
  name_zh: z.string().nullable().optional(),
  aliases: z.array(z.string()).optional(),
  country: z.string(),
  city: z.string().nullable().optional(),
  official_url: z.string().nullable().optional(),
  designations: z.array(z.union([z.literal("985"), z.literal("211")])).optional(),
  coverage_status: z.union([z.literal("selected_programmes"), z.literal("institution_directory")]).optional(),
  evidence: z.array(EvidenceSchema).optional(),
  gaps: z.array(z.string()).optional(),
  programme_directory_url: z.string().nullable().optional(),
  degree_offerings: z.array(z.string()).nullable().optional(),
  subject_areas: z.array(z.string()).nullable().optional(),
  programme_count: z.number().nullable().optional(),
  scholarship_directory_count: z.union([z.number(), z.null()]).optional(),
  programme_directory_count: z.union([z.number(), z.null()]).optional(),
  funding_directory_url: z.string().nullable().optional(),
  checked_at: z.string().optional(),
  coverage_note: z.string(),
  funding_coverage: z.string(),
  award_count: z.number(),
})

export const CapabilitySchema = z.object({
  available: z.boolean(),
  reason: z.string().nullable().optional(),
  intake: z.string().nullable().optional(),
  intake_note: z.string().nullable().optional(),
  funding_checklist_available: z.boolean().optional(),
})

export const CatalogueSchema = z.object({
  entries: z.array(OpportunitySchema),
  coverage: z.string(),
  preparation_by_id: z.record(z.string(), CapabilitySchema),
  next_offset: z.union([z.number(), z.null()]),
})

export const SavedItemSchema = z.object({
  opportunity_id: z.string(),
  snapshot: OpportunitySchema,
  current: OpportunitySchema.nullable(),
  note: z.string(),
  revision: z.number(),
  status: z.string(),
  stale: z.boolean(),
})

export const ProfileFieldSchema = z.enum(['description', 'institution_type', 'founded_year', 'address', 'campus_overview', 'student_life_overview', 'official_website', 'admissions_url', 'about_url', 'campus_url', 'contact_url', 'student_life_url'])

export const ProfileFactSchema = z.object({
  field: ProfileFieldSchema,
  value: z.union([z.string(), z.number()]),
  source_key: z.string(),
  additional_source_keys: z.array(z.string()).optional(),
  scope: z.string().nullable().optional(),
})

export const ProfileSourceSchema = z.object({
  key: z.string(),
  url: z.string(),
  kind: z.enum(['official', 'reference', 'commons_search']),
  status: z.enum(['retrieved', 'blocked']),
  checked_at: z.string(),
})

export const CampusPhotoSchema = z.object({
  id: z.string(),
  title: z.string(),
  alt: z.string(),
  author: z.string(),
  source_page: z.string(),
  checked_at: z.string(),
  storage: z.literal('local'),
  status: z.literal('ready'),
  rights_status: z.literal('reusable_licensed'),
  local_path: z.string(),
  license: z.string(),
  license_url: z.string(),
  local_edits: z.string(),
})

export const RemotePhotoSchema = z.object({
  id: z.string(),
  title: z.string(),
  alt: z.string(),
  author: z.string(),
  source_page: z.string(),
  checked_at: z.string(),
  storage: z.literal('remote_reference'),
  status: z.literal('remote_reference'),
  rights_status: z.enum(['unknown', 'all_rights_reserved']),
  rights_note: z.string(),
})

export const UniversityEnrichmentSchema = z.object({
  key: z.string(),
  name: z.string(),
  facts: z.array(ProfileFactSchema),
  sources: z.array(ProfileSourceSchema),
  photos: z.array(z.union([CampusPhotoSchema, RemotePhotoSchema])),
})

export const ContentStatusSchema = z.enum(['available', 'not_indexed', 'unavailable'])

export const UniversityContentDetailSchema = z.object({
  university_id: z.string(),
  enrichment: UniversityEnrichmentSchema.nullable().optional(),
  enrichment_status: ContentStatusSchema.optional(),
})

export const ReviewedValueSchema = z.json()

export const ScholarshipDetailSchema = z.object({
  university_id: z.string(),
  title: z.string(),
  url: z.string(),
  source_url: z.string(),
  checked_on: z.string(),
  published_title_years: z.array(z.string()),
  call_status: z.string(),
  scope_note: z.string(),
  destination_is_external: z.boolean().optional(),
  destination_country: z.string().nullable().optional(),
  reviewed_facts: z.record(z.string(), ReviewedValueSchema),
  provenance: z.array(z.object({
    url: z.string(),
    source_url: z.string(),
    checked_on: z.string(),
  })),
})

export const ScholarshipContextSchema = z.object({
  scope_note: z.string().nullable().optional(),
  call_status: z.string().nullable().optional(),
  checked_on: z.string().nullable().optional(),
  destination_is_external: z.boolean().optional(),
  destination_country: z.string().nullable().optional(),
})

export const ProgrammeDirectorySourceSchema = z.object({
  key: z.string(),
  label: z.string(),
  url: z.string(),
  checked_on: z.string(),
  coverage: z.enum(['linked', 'partial', 'complete']),
  scope: z.string(),
  audience: z.enum(['international', 'general']),
  international_admissions: z.union([z.object({
    url: z.string(),
    scope: z.string(),
  }), z.null()]).optional(),
})

export const ProgrammeDirectoryProgrammeSchema = z.object({
  applicant_scope: z.union([z.literal('domestic_only'), z.literal('not_listed_for_international'), z.null()]).optional(),
  admissions_note: z.string().nullable().optional(),
  name: z.string(),
  name_en: z.string().nullable().optional(),
  name_zh: z.string().nullable().optional(),
  campus: z.string().nullable().optional(),
  additional_levels: z.array(z.enum(['bachelor', 'master', 'phd', 'other'])).optional(),
  level: z.union([z.literal('bachelor'), z.literal('master'), z.literal('phd'), z.literal('other'), z.null()]),
  unit: z.string().nullable(),
  languages: z.array(z.string()),
  url: z.string().nullable(),
  source_key: z.string(),
  opportunity_id: z.string().optional(),
})

export const ProgrammeDirectoryReferenceSchema = z.object({
  key: z.string(),
  label: z.string(),
  url: z.string(),
  checked_on: z.string(),
  coverage: z.enum(['linked', 'partial', 'complete']),
  scope: z.string(),
})

export const ProgrammeAcademicUnitsSchema = z.object({
  sources: z.array(ProgrammeDirectoryReferenceSchema),
  units: z.array(z.object({
    name: z.string(),
    kind: z.enum(['faculty', 'school', 'institute', 'college', 'department', 'division', 'centre', 'other']),
    url: z.string().nullable(),
    source_key: z.string(),
    parent: z.string().nullable().optional(),
  })),
})

const reviewedProgramme = z.strictObject({
  name: z.string().min(1),
  name_zh: z.string().min(1).nullish(),
  qualification: z.literal('bachelor'),
  intake: z.string().min(1),
  url: z.url({protocol: /^https$/}),
}).nullish()

export const ScholarshipDirectorySchema = z.object({
  checked_on: z.string().nullable(),
  details: z.array(ScholarshipDetailSchema).optional(),
  details_status: ContentStatusSchema.optional(),
  sources: z.array(z.object({
    url: z.string(),
    coverage: z.enum(['partial', 'complete', 'blocked']),
    note: z.string(),
  })),
  awards: z.array(z.object({
    reviewed_programme: reviewedProgramme,
    scope_note: z.string().nullable().optional(),
    call_status: z.string().nullable().optional(),
    checked_on: z.string().nullable().optional(),
    destination_is_external: z.boolean().optional(),
    destination_country: z.string().nullable().optional(),
    title: z.string(),
    title_en: z.string().nullable().optional(),
    title_zh: z.string().nullable().optional(),
    url: z.string(),
    source_url: z.string(),
    applicant_scope: z.enum(['domestic_only', 'uk_home_fee_status', 'exchange_only']).nullish(),
    not_expected_for_new_entrants_in: z.string().nullable().optional(),
    closes_on: z.string().nullable().optional(),
  })),
})

export const BookmarkUndoSchema = z.object({
  undo_id: z.string(),
  undo_expires_at: z.string(),
})

export const SavedUniversitySchema = z.object({
  university_id: z.string(),
  saved_at: z.string(),
})

export const UniversityRemovedSchema = z.object({university_id: z.string(), saved: z.literal(false)})

const feeAmount = z.int().positive().max(9999999999)
const feeRange = z.array(feeAmount).min(1).max(2).refine(values =>
  values.length === 1 || values[0] < values[1])
export const ReviewedFeesSchema = z.object({
  annual_insurance_cny: feeRange,
  application_cny: feeAmount,
  self_funded_application_cny: feeAmount,
  annual_triple_room_cny: feeAmount.optional(),
  monthly_room_cny: feeRange.optional(),
  refundable_deposit_cny: feeAmount.optional(),
})

const TuitionWaiverSchema = z.object({
  fees: ReviewedFeesSchema.optional(),
  annual_tuition_cny: z.int().positive().max(9999999999),
  admission_close: z.iso.date(),
  admission_batches: z.array(z.iso.date()),
  time_zone: z.literal('Asia/Shanghai').nullable(),
  award: z.string().min(1),
  award_zh: z.string().min(1),
  award_url: z.url({protocol: /^https$/}),
  award_close: z.iso.date(),
  next_check: z.string().min(1),
  next_check_zh: z.string().min(1),
  terms: z.string().min(1),
  terms_zh: z.string().min(1),
}).refine(row => row.admission_batches.every((date, i, dates) =>
  date <= row.admission_close && (i === 0 || date > dates[i - 1])))

export const ExploreProgrammeSchema = z.object({
  tuition_waiver: TuitionWaiverSchema.optional(),
  intake: z.string().optional(),
  preparation_route: z.string().optional(),
  campus_aliases: z.array(z.string()).optional(),
  unit: z.string().nullable().optional(),
  languages: z.array(z.string()).optional(),
  campus: z.string().nullable().optional(),
  name: z.string(),
  name_en: z.string().nullable().optional(),
  name_zh: z.string().nullable().optional(),
  levels: z.array(z.string()),
  url: z.string().nullable(),
  source_key: z.string().nullable(),
  source_url: z.string().nullable(),
  applicant_scope: z.string().nullable(),
  admissions_note: z.string().nullable().optional(),
  checked_on: z.string().nullable().optional(),
  source_scope: z.string().nullable().optional(),
  opportunity_id: z.string().nullable(),
})

export const ProgrammeDirectorySchema = z.object({
  sources: z.array(ProgrammeDirectorySourceSchema),
  programmes: z.array(ProgrammeDirectoryProgrammeSchema),
  directory_unavailable: z.boolean().optional(),
  reviewed_programmes: z.array(ExploreProgrammeSchema.extend({
    levels: z.array(z.enum(['bachelor','master','phd','other'])).min(1),
    source_key: z.string(),
    applicant_scope: z.enum(['domestic_only','not_listed_for_international']).nullish(),
  })).optional(),
  academic_units: ProgrammeAcademicUnitsSchema.nullable().optional(),
})

export const ExploreUniversitySchema = z.object({
  university: UniversitySchema.nullable(),
  programme_contributed_match: z.boolean(),
  matching_programmes: z.array(ExploreProgrammeSchema),
  matching_programme_count: z.number(),
  matching_opportunity_ids: z.array(z.string()).optional(),
  restricted_opportunity_ids: z.array(z.string()).optional(),
  indexed_campus_aliases: z.record(z.string(), z.array(z.string())).optional(),
})

export const ExploreScholarshipSchema = z.object({
  reviewed_programme: reviewedProgramme,
  id: z.string(),
  title: z.string(),
  title_en: z.string().nullable().optional(),
  title_zh: z.string().nullable().optional(),
  url: z.string().nullable(),
  source_url: z.string().nullable(),
  university_id: z.string().nullable(),
  university_name: z.string().nullable(),
  country: z.string().nullable(),
  listing_country: z.string().nullable().optional(),
  scope_note: z.string().nullable().optional(),
  call_status: z.string().nullable().optional(),
  destination_is_external: z.boolean().optional(),
  details: ScholarshipDetailSchema.nullable().optional(),
  details_status: ContentStatusSchema.optional(),
  applicant_scope: z.string().nullable(),
  not_expected_for_new_entrants_in: z.union([z.string(), z.number(), z.null()]),
  closes_on: z.string().nullable(),
  application_process: z.enum(['automatic','included','application','unknown']).optional(),
  indexed_amount: z.boolean().optional(),
  award_level: z.enum(['bachelor','postgraduate']).nullable().optional(),
  scope_levels: z.array(z.enum(['bachelor','postgraduate'])).optional(),
  opportunity_id: z.string().nullable(),
  checked_on: z.string().nullable(),
})

export const ExploreResponseSchema = z.object({
  coverage: z.object({
    complete: z.boolean(),
    unavailable_sources: z.array(z.object({
      university_id: z.string(),
      university_name: z.string(),
      directory: z.enum(['programmes', 'scholarships']),
    })),
  }).optional(),
  items: z.array(z.union([ExploreUniversitySchema, ExploreScholarshipSchema])),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
  facets: z.object({
    indexed_amount_count: z.number().int().nonnegative().optional(),
    degrees: z.array(z.string()),
    subjects: z.array(z.string()),
    languages: z.array(z.string()).default([]),
    countries: z.array(z.string()).optional(),
  }),
})

export const UniversityListSchema = z.array(UniversitySchema)

export const SavedItemListSchema = z.array(SavedItemSchema)

export const SavedUniversityListSchema = z.array(SavedUniversitySchema)
