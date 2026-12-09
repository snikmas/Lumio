const assert = require('node:assert/strict')
const {test} = require('node:test')
const {
  adoptProfile, confirmSavedProfile, emptyIntake, emptyReference, hasProfileEdits,
  receiveProfile, saveProfileFields, startEditor, validateProfileDraft,
} = require('../lib/profile-editor.ts')

const baseline = {
  version: 1, documents: [], fields: {
    education: '在郑州大学学习两年，后参加交换项目。', background: '', degree_goal: 'master',
    subject_goal: '计算机科学', destinations: ['United Kingdom'], intake_goal: 'Autumn 2027',
    study_preferences: '', budget: null,
  },
}

const remote = (version, fields) => ({...baseline, version, fields: {...baseline.fields, ...fields}})

test('a legacy profile keeps its narrative and preference labels when saving another field', () => {
  const editor = startEditor(baseline)
  assert.equal(hasProfileEdits(editor), false)
  assert.deepEqual(editor.draft.school, emptyReference)
  const saved = saveProfileFields({...editor.draft, background: '已有成绩与经历。'})
  assert.equal(saved.education, baseline.fields.education)
  assert.equal(saved.subject_goal, baseline.fields.subject_goal)
  assert.deepEqual(saved.destinations, baseline.fields.destinations)
  assert.equal(saved.intake_goal, baseline.fields.intake_goal)
})

test('a profile refresh preserves a local search draft and rebases unrelated preferences', () => {
  const editor = startEditor(baseline)
  editor.draft = {...editor.draft, school: {query: '新建中学', selected: null}}
  const latest = remote(3, {destinations: ['Canada'], study_preferences: '交换计划'})
  const conflict = receiveProfile(editor, latest)
  assert.equal(conflict.draft, editor.draft)
  assert.equal(conflict.external, latest)
  assert.equal(receiveProfile(conflict, remote(2, {})), conflict)
  const rebased = adoptProfile(conflict, true)
  assert.equal(rebased.profile.version, 3)
  assert.equal(rebased.external, null)
  assert.equal(rebased.draft.school.query, '新建中学')
  assert.deepEqual(rebased.draft.destinations, ['Canada'])
  assert.equal(rebased.draft.study_preferences, '交换计划')
  assert.equal(hasProfileEdits(rebased), true)
  assert.ok(validateProfileDraft(rebased.draft).school)
  assert.equal(hasProfileEdits(adoptProfile(conflict, false)), false)
})

test('local preference clears survive an assistant update of the same fields', () => {
  const old = remote(1, {
    intended_subject: {kind: 'reference', entity_id: 'computing', label: '计算机科学'},
    intake_choice: {kind: 'term', year: 2027, term: 'autumn'},
  })
  const editor = startEditor(old)
  editor.draft = {...editor.draft, intended_subject: emptyReference, subject_goal: '', intake_choice: emptyIntake, intake_goal: ''}
  const conflict = receiveProfile(editor, remote(2, {subject_goal: '数据科学', intake_goal: 'September 2028'}))
  const saved = saveProfileFields(adoptProfile(conflict, true).draft)
  assert.equal(saved.intended_subject, null)
  assert.equal(saved.subject_goal, '')
  assert.equal(saved.intake_choice, null)
  assert.equal(saved.intake_goal, '')
})

test('confirmed choices and custom labels serialize without transient queries or stale preference mirrors', () => {
  const {draft} = startEditor(baseline)
  draft.school = {query: '一所中学', selected: {kind: 'custom', label: '一所中学'}}
  draft.intended_subject = {query: '智慧农业', selected: {kind: 'custom', label: '智慧农业'}}
  draft.destination_choices = [{code: 'GB', label: '英国'}, {code: 'AU', label: '澳大利亚'}]
  draft.intake_choice = {...emptyIntake, kind: 'academic_year', year: '2027'}
  assert.deepEqual(validateProfileDraft(draft), {})
  const saved = saveProfileFields(draft)
  assert.deepEqual(saved.school, {kind: 'custom', label: '一所中学'})
  assert.deepEqual(saved.intended_subject, {kind: 'custom', label: '智慧农业'})
  assert.deepEqual(saved.destination_choices, [{code: 'GB', label: '英国'}, {code: 'AU', label: '澳大利亚'}])
  assert.deepEqual(saved.intake_choice, {kind: 'academic_year', year: 2027, end_year: 2028})
  assert.equal(Object.hasOwn(saved, 'subject_goal'), false)
  assert.equal(Object.hasOwn(saved, 'destinations'), false)
  assert.equal(Object.hasOwn(saved, 'intake_goal'), false)
})

test('partial intake is invalid and an explicitly undecided intake is valid', () => {
  const {draft} = startEditor(baseline)
  draft.intake_choice = {...emptyIntake, kind: 'year', year: '203'}
  assert.ok(validateProfileDraft(draft).intake_choice)
  draft.intake_choice = {...emptyIntake, kind: 'academic_year', year: '2199'}
  assert.ok(validateProfileDraft(draft).intake_choice)
  draft.intake_choice = {...emptyIntake, kind: 'undecided'}
  assert.deepEqual(validateProfileDraft(draft), {})
  assert.deepEqual(saveProfileFields(draft).intake_choice, {kind: 'undecided'})
})

test('document link updates retain the draft and a stale save receipt cannot roll back a later version', () => {
  const editor = startEditor(baseline)
  editor.draft = {...editor.draft, education: '保留未保存文字'}
  const attached = {...baseline, version: 2, documents: [{document_id: 'fixture-document'}]}
  const refreshed = receiveProfile(editor, attached)
  assert.equal(refreshed.draft, editor.draft)
  assert.equal(refreshed.profile, attached)
  assert.equal(refreshed.external, null)
  assert.equal(confirmSavedProfile(refreshed, baseline).profile, attached)
})


test('the restored editor does not replay hidden records after a record-only profile refresh', () => {
  const original = {version: 1, documents: [], fields: {
    education: 'Original education', background: '', degree_goal: null,
    subject_goal: '', destinations: [], intake_goal: '', study_preferences: '', budget: null,
    education_records: [{id: 'record', institution: 'Old institution'}],
    test_scores: [{id: 'test', overall: '6.5'}], languages: [], experiences: [], referees: [],
  }}
  let editor = startEditor(original)
  editor.draft.background = 'Local narrative edit'
  editor = receiveProfile(editor, {...original, version: 2, fields: {...original.fields,
    education_records: [{id: 'record', institution: 'Updated elsewhere'}],
    test_scores: [{id: 'test', overall: '7.0'}],
  }})
  assert.equal(editor.profile.version, 2)
  const payload = saveProfileFields(editor.draft)
  assert.equal(payload.background, 'Local narrative edit')
  for (const key of ['education_records','test_scores','languages','experiences','referees']) {
    assert.equal(Object.hasOwn(payload, key), false, `${key} must be preserved by omission`)
  }
})
