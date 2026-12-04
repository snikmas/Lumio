const assert = require('node:assert/strict')
const {test} = require('node:test')
const {homeApplicationState,homeDeadlineParts,homeUpcomingDeadlines} = require('../lib/home-content.ts')

const application = (application_id, fields = {}) => ({application_id,version:1,stage:'prepare',closed:false,...fields})
const deadline = (application_id, value, fields = {}) => ({application_id,version:1,deadline:value,
  deadline_needs_review:false,deadline_source_needs_review:false,deadline_source:'https://example.invalid/dates',...fields})

test('a closed preparation is not still preparing, while a closed result retains its result status', () => {
  assert.equal(homeApplicationState(application('closed',{closed:true})), 'closed')
  assert.equal(homeApplicationState(application('result',{stage:'result',closed:true})), 'result')
  assert.equal(homeApplicationState(application('waiting',{stage:'waiting'})), 'waiting')
  assert.equal(homeApplicationState(application('review',{stage:'submit'})), 'submit')
})

test('recorded dates preserve their source calendar day, clock and zone instead of the viewer day', () => {
  assert.deepEqual(homeDeadlineParts('2026-12-05T00:30:00+14:00','Pacific/Kiritimati'),
    {date:'2026-12-05',time:'00:30:00',timezone:'Pacific/Kiritimati'})
  assert.deepEqual(homeDeadlineParts('2026-12-04T23:30:00-08:00'),
    {date:'2026-12-04',time:'23:30:00',timezone:'UTC-08:00'})
  assert.deepEqual(homeDeadlineParts('2026-12-05T10:30:00Z'),
    {date:'2026-12-05',time:'10:30:00',timezone:'UTC'})
  assert.deepEqual(homeDeadlineParts('2026-12-05'), {date:'2026-12-05',time:null,timezone:null})
})

test('upcoming compares instants across offsets, omits elapsed and exact-now dates, and sorts chronologically', () => {
  const records = [
    deadline('later','2026-12-04T23:30:00-08:00'),
    deadline('past','2026-12-05T00:30:00+14:00'),
    deadline('earlier','2026-12-05T01:00:00+08:00'),
    deadline('now','2026-12-04T16:00:00Z'),
  ]
  const result = homeUpcomingDeadlines(records,records.map(record=>application(record.application_id)),new Date('2026-12-04T16:00:00Z'))
  assert.deepEqual(result.map(record=>record.application_id), ['earlier','later'])
  assert.equal(result[1].deadline,'2026-12-04T23:30:00-08:00')
})

test('date-only today and future dates remain unchanged; yesterday never appears as upcoming', () => {
  // Local constructors make this test independent of the test runner's time zone.
  const now = new Date(2026,11,4,23,59,59)
  const records = [deadline('future','2026-12-05'),deadline('past','2026-12-03'),deadline('today','2026-12-04')]
  const result = homeUpcomingDeadlines(records,records.map(record=>application(record.application_id)),now)
  assert.deepEqual(result.map(record=>record.deadline), ['2026-12-04','2026-12-05'])
  assert.deepEqual(homeUpcomingDeadlines([records[2]],[application('today')],new Date(2026,11,5)), [])
})

test('dates stay tied to current open applications, without dropping source-review uncertainty', () => {
  const future = '2027-01-10T12:00:00Z'
  const records = ['active','waiting','closed','result','deleted','stale','passed'].map(id=>deadline(id,future,
    id==='active'?{deadline_needs_review:true,deadline_source_needs_review:true,deadline_source:null}:
    id==='passed'?{deadline_passed:true}:{}))
  const applications = [application('active'),application('waiting',{stage:'waiting'}),application('closed',{closed:true}),
    application('result',{stage:'result',closed:true}),application('stale',{version:2}),application('passed')]
  const result = homeUpcomingDeadlines(records,applications,new Date('2026-12-04T12:00:00Z'))
  assert.deepEqual(result.map(record=>record.application_id), ['active','waiting'])
  assert.equal(result[0].deadline_needs_review,true)
  assert.equal(result[0].deadline_source_needs_review,true)
  assert.equal(result[0].deadline_source,null)
})

test('unknown, invalid and unzoned clock times are not promoted to upcoming deadlines', () => {
  const records = [deadline('missing',null),deadline('invalid','not a date'),deadline('bad-day','2027-02-30'),
    deadline('unzoned','2027-01-10T12:00:00'),deadline('empty','')]
  assert.deepEqual(homeUpcomingDeadlines(records,records.map(record=>application(record.application_id)),new Date('2026-12-04T12:00:00Z')), [])
  assert.deepEqual(homeUpcomingDeadlines([],[],new Date('2026-12-04T12:00:00Z')), [])
})
