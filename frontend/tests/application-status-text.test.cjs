const assert = require('node:assert/strict')
const {test} = require('node:test')
require('./component-loader.cjs')
const {applicationStatusText, applicationIssues, preparationStateText} = require('../lib/application-status-text.ts')

// Status-localization assertions use Chinese independently of the English MVP default.
global.document = {documentElement: {lang: 'zh-CN'}}

test('generated readiness messages are Chinese while requirement quotations and unknown text stay intact', () => {
  assert.equal(applicationStatusText('Review the listed source gaps and missing evidence with the applicant.'), '请逐项核对下方待处理事项，补充缺少的来源或材料。')
  assert.equal(applicationStatusText('Requirement evidence needs review: IELTS overall 7.0'), '以下要求的来源待核对：IELTS overall 7.0')
  assert.equal(applicationStatusText('Saved preparation; 1 of 2 supplied initial requirements have supported evidence. Applicant fulfilment and submission readiness are unassessed.'), '已保存准备记录，2 项初步要求中有 1 项具备来源支持。尚未确认材料是否满足要求，也未确认可以提交。')
  assert.equal(applicationStatusText('Applicants must provide an official transcript.'), 'Applicants must provide an official transcript.')
  assert.equal(applicationStatusText('A human supplied this unusual warning'), 'A human supplied this unusual warning')
  assert.equal(applicationStatusText('Choose the academic qualification route and review its remaining requirements before preparing a UCAS application.'), '请先确认用于申请的学历，并核对该学历对应的其余要求，再准备 UCAS 申请。')
  assert.equal(applicationStatusText('constructor'), 'constructor')
})

test('the displayed issue count and list use the same unique messages', () => {
  const issue = 'Requirement evidence is uncertain: IELTS overall 7.0'
  const result = applicationIssues({blockers: [issue, issue], unknowns: [issue, 'Fees have not been assessed.']})
  assert.deepEqual(result, ['申请要求的来源待核对：IELTS overall 7.0', '申请费用尚未核实。'])
})

test('known preparation phases and stages are localized without inventing unknown states', () => {
  assert.equal(preparationStateText('preview_ready'), '研究结果待确认')
  assert.equal(preparationStateText('validate_evidence'), '核对来源证据')
  assert.equal(preparationStateText('custom provider stage'), 'custom provider stage')
  assert.equal(preparationStateText('toString'), 'toString')
})

test('saved and new HIT records distinguish applying, holding and accepting awards in both languages', () => {
  const legacy = 'No separate ban on accepting other awards is evidenced. Applying simultaneously and receiving multiple scholarships are distinct restrictions; accepting requires review before any overlapping benefits.'
  const current = 'HIT prohibits simultaneous scholarship applications and receiving multiple scholarships. Duplicate applications cancel admission. Check with HIT before accepting another offer.'
  assert.match(applicationStatusText(legacy), /同时申请.*同时享受.*接受.*确认/)
  assert.equal(applicationStatusText(legacy), applicationStatusText(current))
  global.document.documentElement.lang = 'en'
  try {
    assert.equal(applicationStatusText(legacy), current)
    assert.equal(applicationStatusText(current), current)
    assert.equal(applicationStatusText('Source says ' + legacy), 'Source says ' + legacy)
  } finally {
    global.document.documentElement.lang = 'zh-CN'
  }
})
