import type * as responses from './response-schemas'
import {localizedLabels, t} from './language.ts'

export type ProfileSelection = responses.ResponseOf<typeof responses.ProfileSelectionSchema>

export type Destination = responses.ResponseOf<typeof responses.DestinationSchema>
export const intakeTerms = localizedLabels({spring: '春季', summer: '夏季', autumn: '秋季', winter: '冬季'})
export type IntakeTerm = responses.ResponseOf<typeof responses.IntakeTermSchema>
export type IntakeKind = responses.ResponseOf<typeof responses.IntakeKindSchema>
export type IntakeChoice = responses.ResponseOf<typeof responses.IntakeChoiceSchema>

export type ProfileFields = responses.ResponseOf<typeof responses.ProfileFieldsSchema>

export type ProfileData = responses.ResponseOf<typeof responses.ProfileDataSchema>
export type Experience = responses.ResponseOf<typeof responses.ExperienceRecordSchema>
export const experienceKeys = ['role', 'organisation', 'dates', 'contribution', 'outcome', 'evidence'] as const
export type ExperienceKey = typeof experienceKeys[number]
export type ExperienceChoice = 'mine' | 'latest'
export type ReferenceKey = 'school' | 'prior_major' | 'intended_subject'
export type ReferenceEdit = {query: string; selected: ProfileSelection | null}
export type IntakeEdit = {kind: IntakeKind | ''; year: string; term: IntakeTerm; month: number}
export type ProfileDraft = Omit<ProfileFields, ReferenceKey | 'intake_choice'> & {
  experienceEdit?: Experience
  school: ReferenceEdit
  prior_major: ReferenceEdit
  intended_subject: ReferenceEdit
  intake_choice: IntakeEdit
}

export const emptyIntake: IntakeEdit = {kind: '', year: '', term: 'autumn', month: 9}
export const emptyReference: ReferenceEdit = {query: '', selected: null}
const referenceKeys = ['school', 'prior_major', 'intended_subject'] as const

export function profileDraft(fields: ProfileFields): ProfileDraft {
  const reference = (selected?: ProfileSelection | null) => selected ? {query: selected.label, selected} : emptyReference
  const intake = fields.intake_choice
  return {
    ...fields,
    school: reference(fields.school),
    prior_major: reference(fields.prior_major),
    intended_subject: reference(fields.intended_subject),
    destination_choices: fields.destination_choices ?? null,
    intake_choice: intake ? {
      kind: intake.kind,
      year: intake.year?.toString() ?? '',
      term: intake.term ?? emptyIntake.term,
      month: intake.month ?? emptyIntake.month,
    } : emptyIntake,
  }
}

const fieldGroups: (keyof ProfileDraft)[][] = [
  ['experienceEdit'], ['education'], ['school'], ['prior_major'], ['background'], ['degree_goal'],
  ['intended_subject', 'subject_goal'], ['destination_choices', 'destinations'],
  ['intake_choice', 'intake_goal'], ['study_preferences'], ['budget'],
]

function changedFields(base: ProfileDraft, draft: ProfileDraft) {
  return fieldGroups.filter(group => group.some(key => JSON.stringify(base[key]) !== JSON.stringify(draft[key])))
}

export type Editor = {profile: ProfileData; draft: ProfileDraft; external: ProfileData | null}

export function startEditor(profile: ProfileData): Editor {
  return {profile, draft: profileDraft(profile.fields), external: null}
}

export function editedProfileFields(editor: Editor): (keyof ProfileDraft)[] {
  return changedFields(profileDraft(editor.profile.fields), editor.draft).flat()
}

export function hasProfileEdits(editor: Editor): boolean {
  return editedProfileFields(editor).length > 0
}

export function receiveProfile(editor: Editor | null, incoming: ProfileData): Editor {
  if (!editor) return startEditor(incoming)
  if (incoming.version <= (editor.external ?? editor.profile).version) return editor
  if (!hasProfileEdits(editor)) return startEditor(incoming)
  const changedExperiences = editor.draft.experienceEdit &&
    JSON.stringify(editor.profile.fields.experiences) !== JSON.stringify(incoming.fields.experiences)
  if (!changedExperiences && !changedFields(profileDraft(editor.profile.fields), profileDraft(incoming.fields)).length) {
    return {...editor, profile: incoming, external: null}
  }
  return {...editor, external: incoming}
}

export function experienceConflict(editor: Editor) {
  const edit = editor.draft.experienceEdit
  if (!edit || !editor.external) return null
  const previous = editor.profile.fields.experiences?.find(item => item.id === edit.id)
  const records = editor.external.fields.experiences ?? []
  const latest = records.find(item => item.id === edit.id)
  if (!latest) {
    if (records.length >= 30) return {kind: 'full' as const, edit}
    if (previous) return {kind: 'deleted' as const, edit}
    return null
  }
  const changed = experienceKeys.filter(key => edit[key] !== previous?.[key] && edit[key] !== latest[key])
  const conflicts = changed.filter(key => latest[key] !== previous?.[key])
  return {kind: 'updated' as const, edit, latest, changed, conflicts}
}

export function adoptProfile(editor: Editor, keepDraft: boolean, choice?: ExperienceChoice): Editor {
  if (!editor.external) return editor
  const incoming = startEditor(editor.external)
  if (!keepDraft) return incoming
  const experience = experienceConflict(editor)
  if (experience && !choice && (experience.kind !== 'updated' || experience.conflicts.length)) return editor
  if (experience?.kind === 'full' && choice !== 'latest') return editor
  const groups = changedFields(profileDraft(editor.profile.fields), editor.draft)
  for (const group of groups) {
    for (const key of group) {
      if (key !== 'experienceEdit' || !experience) Object.assign(incoming.draft, {[key]: editor.draft[key]})
    }
  }
  if (experience?.kind === 'updated') {
    const {latest, edit, changed, conflicts} = experience
    const keep = changed.filter(key => choice === 'mine' || !conflicts.includes(key))
    if (keep.length) {
      const merged = {...latest}
      for (const key of keep) merged[key] = edit[key]
      incoming.draft.experienceEdit = merged
    }
  } else if (experience?.kind === 'deleted' && choice === 'mine') {
    // A restored entry needs its own identity and must not revive a removed document link.
    const {role, organisation, dates, contribution, outcome, evidence} = experience.edit
    incoming.draft.experienceEdit = {id: crypto.randomUUID(), role, organisation, dates, contribution, outcome, evidence}
  }
  return incoming
}

export function confirmSavedProfile(editor: Editor | null, profile: ProfileData): Editor {
  const latest = editor?.external ?? editor?.profile
  return startEditor(latest && latest.version > profile.version ? latest : profile)
}

export type ProfileErrors = Partial<Record<ReferenceKey | 'intake_choice', string>>

export function validateProfileDraft(draft: ProfileDraft): ProfileErrors {
  const errors: ProfileErrors = {}
  for (const key of referenceKeys) {
    if (draft[key].query.trim() && !draft[key].selected) {
      errors[key] = t("请选择匹配结果，或手动保留已输入的内容。")
    }
  }
  const {kind, year} = draft.intake_choice
  const maximum = kind === 'academic_year' ? 2198 : 2199
  if (kind && kind !== 'undecided' && (!/^\d{4}$/.test(year) || Number(year) < 1900 || Number(year) > maximum)) {
    errors.intake_choice = t("请输入 1900 至 {0} 之间的四位年份。", maximum)
  }
  return errors
}

function intakeValue({kind, year, term, month}: IntakeEdit): IntakeChoice | null {
  if (!kind) return null
  if (kind === 'undecided') return {kind}
  if (kind === 'term') return {kind, year: Number(year), term}
  if (kind === 'month') return {kind, year: Number(year), month}
  if (kind === 'academic_year') return {kind, year: Number(year), end_year: Number(year) + 1}
  return {kind, year: Number(year)}
}

type LegacyPreference = 'subject_goal' | 'destinations' | 'intake_goal'
type ProfileSaveFields = Omit<ProfileFields, LegacyPreference> & Partial<Pick<ProfileFields, LegacyPreference>> & {experiences?: Experience[]}

export function saveProfileFields(draft: ProfileDraft, experiences: Experience[] = []): ProfileSaveFields {
  // Only send fields exposed by this editor. Unknown server fields may have
  // changed in another client; omission preserves their current stored values.
  const fields: ProfileSaveFields = {
    education: draft.education,
    background: draft.background,
    degree_goal: draft.degree_goal,
    subject_goal: draft.subject_goal,
    destinations: draft.destinations,
    destination_choices: draft.destination_choices,
    intake_goal: draft.intake_goal,
    study_preferences: draft.study_preferences,
    budget: draft.budget,
    school: draft.school.selected,
    prior_major: draft.prior_major.selected,
    intended_subject: draft.intended_subject.selected,
    intake_choice: intakeValue(draft.intake_choice),
  }
  const edit = draft.experienceEdit
  if (edit) {
    fields.experiences = experiences.some(item => item.id === edit.id)
      ? experiences.map(item => item.id === edit.id ? edit : item)
      : [...experiences, edit]
  }
  // The server derives compatibility labels from confirmed structured choices.
  if (fields.intended_subject) delete fields.subject_goal
  if (fields.destination_choices) delete fields.destinations
  if (fields.intake_choice) delete fields.intake_goal
  return fields
}

export function intakeLabel(intake: IntakeChoice): string {
  switch (intake.kind) {
    case 'undecided': return t("尚未确定")
    case 'year': return t("{0} 年", intake.year)
    case 'term': return t("{0} 年{1}", intake.year, intakeTerms[intake.term!])
    case 'month': return t("{0} 年 {1} 月", intake.year, intake.month)
    case 'academic_year': return t("{0}–{1} 学年", intake.year, intake.end_year)
  }
}

export function intakePreview(intake: IntakeEdit): string | null {
  if (intake.kind !== 'undecided' && !/^\d{4}$/.test(intake.year)) return null
  const value = intakeValue(intake)
  return value && intakeLabel(value)
}

// Shared by Home, Profile and the navigation rail. Empty collections and objects
// are not recorded facts; structured fields use their actual displayed value.
export function profileFactValues(fields: ProfileFields | null | undefined) {
  return {
    education: fields?.education?.trim() ?? '',
    background: fields?.background?.trim() ?? '',
    degree_goal: fields?.degree_goal?.trim() ?? '',
    intended_subject: fields?.intended_subject?.label?.trim() || fields?.subject_goal?.trim() || '',
    destinations: (fields?.destination_choices?.length || fields?.destinations?.length) ? 'recorded' : '',
    intake_goal: fields?.intake_choice ? intakeLabel(fields.intake_choice) : fields?.intake_goal?.trim() ?? '',
    study_preferences: fields?.study_preferences?.trim() ?? '',
    budget: fields?.budget?.amount?.trim() ?? '',
  }
}
export function profileCompleteness(fields: ProfileFields | null | undefined): number {
  const facts = Object.values(profileFactValues(fields))
  return Math.round(facts.filter(Boolean).length / facts.length * 100)
}
