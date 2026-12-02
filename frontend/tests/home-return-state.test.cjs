const assert = require('node:assert/strict')
const {test} = require('node:test')
const {homeReturnState} = require('../lib/home-return-state.ts')
const empty = {data: [], loading: false, error: false}
const unknown = {data: null, loading: true, error: false}
const failed = {data: null, loading: false, error: true}
const programme = {current: null, snapshot: {kind: 'programme'}}
const award = {current: {kind: 'scholarship'}, snapshot: {kind: 'programme'}}
const read = data => ({data, loading: false, error: false})

for (const [description, journey, selected, saved, schools, expected] of [
  ['journey loading cannot claim a fresh workspace', 'loading', false, empty, empty, {kind:'journey-loading'}],
  ['journey failure cannot claim a fresh workspace', 'error', false, read([programme]), empty, {kind:'journey-error'}],
  ['ready application wins over failed saved reads', 'ready', true, failed, failed, {kind:'application'}],
  ['programme-only resumes Courses', 'ready', false, read([programme]), empty, {kind:'saved',section:'programme',retained:false}],
  ['award-only uses current snapshot kind', 'ready', false, read([award]), empty, {kind:'saved',section:'scholarship',retained:false}],
  ['institution-only resumes All saved, not an application', 'ready', false, empty, read([{university_id:'school'}]), {kind:'saved',section:'all',retained:false}],
  ['mixed opportunity saves resume All saved', 'ready', false, read([programme,award]), empty, {kind:'saved',section:'all',retained:false}],
  ['institution and programme saves resume All saved', 'ready', false, read([programme]), read([{}]), {kind:'saved',section:'all',retained:false}],
  ['known programme remains useful when schools fail', 'ready', false, read([programme]), failed, {kind:'saved',section:'programme',retained:true}],
  ['known institution remains useful when opportunities fail', 'ready', false, failed, read([{}]), {kind:'saved',section:'all',retained:true}],
  ['initial opportunity read is not zero', 'ready', false, unknown, empty, {kind:'saved-loading'}],
  ['initial institution read is not zero', 'ready', false, empty, unknown, {kind:'saved-loading'}],
  ['failed opportunity read is not empty', 'ready', false, failed, empty, {kind:'saved-error'}],
  ['failed institution read is not empty', 'ready', false, empty, failed, {kind:'saved-error'}],
  ['retained lead is labelled after refresh failure', 'ready', false, {...read([award]),error:true}, empty, {kind:'saved',section:'scholarship',retained:true}],
  ['retained empty snapshot with failure cannot claim empty', 'ready', false, {...empty,error:true}, empty, {kind:'saved-error'}],
  ['refreshing empty snapshot cannot claim fresh', 'ready', false, {...empty,loading:true}, empty, {kind:'saved-loading'}],
  ['both successful empty reads permit fresh discovery', 'ready', false, empty, empty, {kind:'fresh'}],
]) test(description, () => assert.deepEqual(homeReturnState(journey,selected,saved,schools),expected))

test('recovery from unknown and repeated error selects the actual application without interpreting saved leads as one', () => {
  assert.equal(homeReturnState('loading',false,unknown,unknown).kind,'journey-loading')
  assert.equal(homeReturnState('error',false,failed,empty).kind,'journey-error')
  assert.equal(homeReturnState('error',false,failed,empty).kind,'journey-error')
  assert.equal(homeReturnState('ready',true,failed,empty).kind,'application')
  assert.equal(homeReturnState('ready',false,empty,empty).kind,'fresh')
})
