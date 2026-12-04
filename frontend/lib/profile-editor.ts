import {currentLanguage, localizedLabels, t} from './language.ts'
import type {Document} from './workspace-api'

export type ProfileSelection = {
  kind: 'reference' | 'custom'
  entity_id?: string | null
  label: string
}

export type Destination = {code: string; label: string}
export const intakeTerms = localizedLabels({spring: '春季', summer: '夏季', autumn: '秋季', winter: '冬季'})
export type IntakeTerm = keyof typeof intakeTerms
export type IntakeKind = 'undecided' | 'year' | 'term' | 'month' | 'academic_year'
export type IntakeChoice = {
  kind: IntakeKind
  year?: number
  term?: IntakeTerm
  month?: number
  end_year?: number
}

export const profileRecordKeys = ['education_records', 'test_scores', 'languages', 'experiences', 'referees'] as const
export type ProfileRecordKey = typeof profileRecordKeys[number]
export type ProfileRecord = {
  id: string
  source_document_id?: string | null
  source_document_version?: number | null
  [key: string]: string | number | null | undefined | Record<string, string>
}
export type ProfileFields = Partial<Record<ProfileRecordKey, ProfileRecord[]>> & {
  education: string
  school?: ProfileSelection | null
  prior_major?: ProfileSelection | null
  background: string
  degree_goal: 'bachelor' | 'master' | 'phd' | null
  subject_goal: string
  intended_subject?: ProfileSelection | null
  destinations: string[]
  destination_choices?: Destination[] | null
  intake_goal: string
  intake_choice?: IntakeChoice | null
  study_preferences: string
  budget: {amount: string; currency: string; period: string} | null
}

export type ProfileData = {version: number; fields: ProfileFields; documents: Document[]}
export type ReferenceKey = 'school' | 'prior_major' | 'intended_subject'
export type ReferenceEdit = {query: string; selected: ProfileSelection | null}
export type IntakeEdit = {kind: IntakeKind | ''; year: string; term: IntakeTerm; month: number}
export type ProfileDraft = Omit<ProfileFields, ReferenceKey | 'intake_choice'> & {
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
  ['education'], ['school'], ['prior_major'], ['background'], ['degree_goal'],
  ['intended_subject', 'subject_goal'], ['destination_choices', 'destinations'],
  ['intake_choice', 'intake_goal'], ['study_preferences'], ['budget'],
  ...profileRecordKeys.map(key => [key]),
]

function changedFields(base: ProfileDraft, draft: ProfileDraft) {
  return fieldGroups.filter(group => group.some(key => JSON.stringify(base[key]) !== JSON.stringify(draft[key])))
}

export type Editor = {profile: ProfileData; draft: ProfileDraft; external: ProfileData | null}

export function startEditor(profile: ProfileData): Editor {
  return {profile, draft: profileDraft(profile.fields), external: null}
}

export function hasProfileEdits(editor: Editor): boolean {
  return changedFields(profileDraft(editor.profile.fields), editor.draft).length > 0
}

export function receiveProfile(editor: Editor | null, incoming: ProfileData): Editor {
  if (!editor) return startEditor(incoming)
  if (incoming.version <= (editor.external ?? editor.profile).version) return editor
  if (!hasProfileEdits(editor)) return startEditor(incoming)
  if (!changedFields(profileDraft(editor.profile.fields), profileDraft(incoming.fields)).length) {
    return {...editor, profile: incoming, external: null}
  }
  return {...editor, external: incoming}
}

export function adoptProfile(editor: Editor, keepDraft: boolean): Editor {
  if (!editor.external) return editor
  const incoming = startEditor(editor.external)
  if (!keepDraft) return incoming
  const groups = changedFields(profileDraft(editor.profile.fields), editor.draft)
  for (const group of groups) {
    for (const key of group) Object.assign(incoming.draft, {[key]: editor.draft[key]})
  }
  return incoming
}

export function confirmSavedProfile(editor: Editor | null, profile: ProfileData): Editor {
  const latest = editor?.external ?? editor?.profile
  return startEditor(latest && latest.version > profile.version ? latest : profile)
}

export type ProfileErrors = Partial<Record<ReferenceKey | 'intake_choice' | ProfileRecordKey, string>>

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
  return {...errors, ...validateProfileRecords(draft)}
}

export function validateProfileRecords(fields: Pick<ProfileFields, ProfileRecordKey>): Partial<Record<ProfileRecordKey, string>> {
  const errors: Partial<Record<ProfileRecordKey, string>> = {}
  const en = currentLanguage() === 'en'
  const required: Record<ProfileRecordKey, string[]> = {
    education_records: ['institution', 'degree'], test_scores: ['test_type'],
    languages: ['language', 'assessment', 'level'], experiences: ['role', 'contribution'], referees: ['name', 'relationship'],
  }
  for (const key of profileRecordKeys) {
    for (const [index, row] of (fields[key] ?? []).entries()) {
      let error = ''
      const has = (field: string) => typeof row[field] === 'string' && Boolean(String(row[field]).trim())
      if (required[key].some(field => !has(field))) error = en ? 'Complete the required fields.' : '请填写必填项。'
      if (!error && key === 'languages') {
        if (row.level === 'other' && !has('level_note')) error = en ? 'Describe the other language level.' : '请说明其他语言等级。'
        if (row.assessment === 'certified' && !has('certification')) error = en ? 'Name the certificate or awarding body.' : '请填写证书或认证机构。'
      }
      if (!error && key === 'test_scores') {
        const components = (row.component_scores ?? {}) as Record<string, string>
        const scores = Object.entries(components)
        if (row.overall !== null && row.overall !== undefined && row.overall !== '') scores.push(['overall', String(row.overall)])
        if (!scores.length) error = en ? 'Enter an overall or component score.' : '请填写总分或分项成绩。'
        else if (row.test_type === 'custom' && (!has('test_name') || !has('scale'))) error = en ? 'Name the custom test and its original scale.' : '请填写考试名称及原评分标准。'
        else if (scores.some(([name, score]) => {
          const number = Number(score)
          if (!name.trim() || !score.trim() || !Number.isFinite(number)) return true
          if (row.test_type === 'custom') return number < 0 || number > 1000000
          if (row.test_type === 'GRE') {
            return name === 'analytical_writing' ? number < 0 || number > 6 || number % 0.5 !== 0
              : !['quantitative','verbal'].includes(name) || number < 130 || number > 170 || number % 1 !== 0
          }
          if (!['overall','listening','reading','writing','speaking'].includes(name)) return true
          return number < 0 || (row.test_type === 'IELTS' ? number > 9 || number % 0.5 !== 0
            : number > (name === 'overall' ? 120 : 30) || number % 1 !== 0)
        })) error = en ? 'Check the component names and scores against the selected test scale.' : '请核对分项名称与所选考试的成绩范围。'
      }
      if (error) {
        errors[key] = `${en ? 'Record' : '记录'} ${index + 1}: ${error}`
        break
      }
    }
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
type ProfileSaveFields = Omit<ProfileFields, LegacyPreference> & Partial<Pick<ProfileFields, LegacyPreference>>

export function saveProfileFields(draft: ProfileDraft): ProfileSaveFields {
  const fields: ProfileSaveFields = {
    ...draft,
    school: draft.school.selected,
    prior_major: draft.prior_major.selected,
    intended_subject: draft.intended_subject.selected,
    intake_choice: intakeValue(draft.intake_choice),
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
