const assert = require('node:assert/strict')
const {test} = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
const source = fs.readFileSync(require.resolve('../lib/application-status-text.ts'), 'utf8')
const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText
const target = {exports: {}}
new Function('module', 'exports', compiled)(target, target.exports)
const {applicationStatusText, applicationIssues, preparationStateText} = target.exports

test('generated readiness messages are Chinese while requirement quotations and unknown text stay intact', () => {
  assert.equal(applicationStatusText('Review the listed source gaps and missing evidence with the applicant.'), '请逐项核对下方待处理事项，补充缺少的来源或材料。')
  assert.equal(applicationStatusText('Requirement evidence needs review: IELTS overall 7.0'), '以下要求的来源待核对：IELTS overall 7.0')
  assert.equal(applicationStatusText('Saved preparation; 1 of 2 supplied initial requirements have supported evidence. Applicant fulfilment and submission readiness are unassessed.'), '已保存准备记录，2 项初步要求中有 1 项具备来源支持。尚未确认材料是否满足要求，也未确认可以提交。')
  assert.equal(applicationStatusText('Applicants must provide an official transcript.'), 'Applicants must provide an official transcript.')
  assert.equal(applicationStatusText('A human supplied this unusual warning'), 'A human supplied this unusual warning')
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
