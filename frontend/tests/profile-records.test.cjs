const assert = require('node:assert/strict')
const {test} = require('node:test')
const {adoptProfile, confirmSavedProfile, hasProfileEdits, profileRecordKeys, receiveProfile, saveProfileFields, startEditor} = require('../lib/profile-editor.ts')

const education = [{id:'00000000-0000-4000-8000-000000000001', institution:'Fixture College',degree:'BSc',grade_scale:'3.6 / 4.0'}]
const score = [{id:'00000000-0000-4000-8000-000000000002',test_type:'IELTS',overall:'7.5',component_scores:{writing:'7'},source_document_id:'00000000-0000-4000-8000-000000000099',source_document_version:2}]
const baseline = {version:1,documents:[],fields:{education:'Existing narrative', background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null}}
const incoming = (version,fields) => ({...baseline,version,fields:{...baseline.fields,...fields}})

test('legacy drafts omit untouched record arrays; explicitly clearing them stays explicit',()=>{
  const editor=startEditor(baseline)
  assert.equal(hasProfileEdits(editor),false)
  const fields=saveProfileFields(editor.draft)
  for(const key of profileRecordKeys)assert.equal(Object.hasOwn(fields,key),false)
  const cleared={...editor,draft:{...editor.draft,test_scores:[]}}
  assert.equal(hasProfileEdits(cleared),true)
  assert.deepEqual(saveProfileFields(cleared.draft).test_scores,[])
})

test('record edits survive remote conflicts and merge other latest sections',()=>{
  let editor=startEditor(incoming(1,{education_records:education,test_scores:score}))
  editor={...editor,draft:{...editor.draft,education_records:[{...education[0],grade_scale:'3.7 / 4.0'}]}}
  const latestScore=[{...score[0],overall:'8'}]
  editor=receiveProfile(editor,incoming(2,{education_records:education,test_scores:latestScore}))
  assert.equal(editor.external.version,2)
  assert.equal(editor.draft.education_records[0].grade_scale,'3.7 / 4.0')
  const merged=adoptProfile(editor,true)
  assert.equal(merged.profile.version,2)
  assert.equal(merged.draft.education_records[0].grade_scale,'3.7 / 4.0')
  assert.deepEqual(merged.draft.test_scores,latestScore)
  assert.equal(hasProfileEdits(merged),true)
  const discarded=adoptProfile(editor,false)
  assert.equal(discarded.draft.education_records[0].grade_scale,'3.6 / 4.0')
  assert.equal(hasProfileEdits(discarded),false)
})

test('clearing a record section participates in conflicts and preserves unrelated sections',()=>{
  let editor=startEditor(incoming(1,{education_records:education,test_scores:score}))
  editor={...editor,draft:{...editor.draft,test_scores:[]}}
  const latest=incoming(2,{education_records:[{...education[0],degree:'MSc'}],test_scores:score})
  editor=receiveProfile(editor,latest)
  const merged=adoptProfile(editor,true)
  assert.deepEqual(saveProfileFields(merged.draft).test_scores,[])
  assert.equal(merged.draft.education_records[0].degree,'MSc')
})

test('record IDs, original score values and exact source versions roundtrip unchanged',()=>{
  const profile=incoming(2,{education_records:education,test_scores:score,languages:[{id:'language-fixture',language:'French',assessment:'self_assessed',level:'A2'}],experiences:[],referees:[]})
  const editor=startEditor(profile)
  const fields=saveProfileFields(editor.draft)
  for(const key of profileRecordKeys)assert.deepEqual(fields[key],profile.fields[key])
  const saved=confirmSavedProfile(editor,{...profile,version:3})
  assert.equal(hasProfileEdits(saved),false)
  assert.equal(saved.draft.test_scores[0].source_document_version,2)
})

test('draft validation explains missing scores and rejects invalid scales without changing entries',()=>{
  const {validateProfileRecords}=require('../lib/profile-editor.ts')
  const empty={test_scores:[{id:'fixture',test_type:'IELTS'}]}
  assert.ok(validateProfileRecords(empty).test_scores)
  const invalid={test_scores:[{id:'fixture',test_type:'IELTS',overall:'7.1'}]}
  assert.ok(validateProfileRecords(invalid).test_scores)
  assert.equal(invalid.test_scores[0].overall,'7.1')
  assert.deepEqual(validateProfileRecords({test_scores:score}),{})
  assert.ok(validateProfileRecords({languages:[{id:'fixture',language:'French',assessment:'certified',level:'A2'}]}).languages)
  assert.deepEqual(validateProfileRecords({languages:[{id:'fixture',language:'French',assessment:'self_assessed',level:'A2'}]}),{})
})
