const {test} = require('node:test')
const assert = require('node:assert/strict')
require('./component-loader.cjs')
const {degree, award} = require('./navigation-catalogue-fixture.cjs')
const {opportunityValue, opportunityDates} = require('../lib/opportunity-facts.ts')
const {nextCatalogueDeadline, sortByCatalogueDeadline, catalogueClosings} = require('../lib/catalogue.ts')
const {applicationClose} = require('../lib/explore-university-filters.ts')
const {savedCsv} = require('../lib/saved-export.ts')

for(const lang of ['en','zh-CN']){
  const en=lang==='en'
  test(`Multiple tuition quotes, a discount and a descriptive waiver agree with CSV in ${lang}`, t=>{
    global.document={documentElement:{lang}}
    t.after(()=>{delete global.document})
    const fee=(fee_category,amount,period)=>({...degree.fees[0],fee_category,money:{amount,currency:'GBP'},period})
    const course={...degree,fees:[fee('tuition','2300','semester'),fee('tuition','12345','academic_year'),
      fee('living','100','academic_year'),fee('application','20','once')]}
    const waiver={...award,fees:course.fees,scholarship:{...award.scholarship,benefits:[{description:'Tuition waiver only'}]}}
    const unknown={...waiver,scholarship:null}
    assert.equal(opportunityValue(waiver),'Tuition waiver only')
    assert.equal(opportunityValue(unknown),en?'Check terms':'请核实资助条款')
    assert.match(opportunityValue(award),/20%/)
    const tuition=opportunityValue(course)
    assert.equal(tuition.split('12345').length,2)
    assert.ok(tuition.includes(en?'GBP 2300 · Per semester':'GBP 2300 · 每学期'))
    assert.ok(tuition.includes(en?'GBP 12345 · Per academic year':'GBP 12345 · 每学年'))
    assert.doesNotMatch(tuition,/GBP 20|GBP 100/)
    const items=[course,award,waiver,unknown]
    const rows=savedCsv(items,[],[],[],'2027-01-01').split('\r\n')
    items.forEach((item,index)=>assert.ok(rows[index+1].includes(opportunityValue(item))))
    for (const row of rows.slice(2)) assert.doesNotMatch(row,/GBP/)
  })

  test(`Upcoming openings and decisions cannot appear due or displace closes in ${lang}`, t=>{
    global.document={documentElement:{lang}}
    t.after(()=>{delete global.document})
    const today='2027-01-01'
    const event=(date,phase='closing',event='funding_application')=>({date,phase,event,
      evidence_ids:[degree.evidence[0].evidence_id],timezone:'Asia/Shanghai'})
    const item=(name,deadlines)=>({...degree,name,catalogue:{...degree.catalogue,deadlines}})
    const mixed=item('Course with funding',[event('2027-01-02','opening'),event('2027-01-06'),
      event('2027-01-02','closing','decision'),event('2027-02-01','closing','application')])
    const old=item('Expired',[event('2026-12-31')])
    const due=item('Due',[event('2027-01-02')])
    const opens=item('Opens',[event('2027-01-02','opening')])
    assert.equal(nextCatalogueDeadline(opens,today),null)
    assert.equal(nextCatalogueDeadline(mixed,today).date,'2027-01-06')
    assert.equal(catalogueClosings(mixed).length,2)
    assert.equal(applicationClose(mixed,today),'2027-02-01')
    assert.equal(applicationClose(old,today),undefined)
    assert.deepEqual(sortByCatalogueDeadline([opens,old,mixed,due],today),[due,mixed,old,opens])
    const [opening,funding,admission]=opportunityDates(mixed,today)
    assert.equal(opening.countdown,null)
    assert.ok(opening.label.includes(en?'Funding opens':'资助申请开放'))
    assert.ok(funding.label.includes(en?'Funding closes':'资助申请截止'))
    assert.ok(admission.label.includes(en?'Admission closes':'入学申请截止'))
    assert.equal(opportunityDates(due,today)[0].countdown,en?'Due in 1 day':'1 天后截止')
    const expired=opportunityDates(old,new Date('2026-12-31T16:30:00Z'))[0]
    assert.equal(expired.countdown,null)
    assert.ok(expired.label.includes(en?'Date passed':'日期已过'))
    assert.ok(savedCsv([mixed],[],[],[],today).includes([opening,funding,admission].map(d=>d.label).join(' / ')))
  })
}

test('the legacy Helsinki opening never displaces the actual close or becomes due',()=>{
  const source = require('../../src/study_abroad/infrastructure/sources/data/routes.json').routes.find(route =>
    route.deadlines.some(row => row.label === 'Application window opens'))
  const course={...degree,evidence:source.evidence,catalogue:{...degree.catalogue,deadlines:source.deadlines}}
  const today='2027-01-01'
  const milestones=opportunityDates(course,today)
  assert.equal(milestones.length,2)
  assert.equal(milestones[0].event.phase,'opening')
  assert.equal(milestones[0].countdown,null)
  assert.deepEqual(catalogueClosings(course).map(event=>event.date),['2027-01-19'])
  assert.equal(applicationClose(course,today),'2027-01-19')
  assert.equal(nextCatalogueDeadline(course,today).date,'2027-01-19')
  const explicit=structuredClone(course)
  explicit.catalogue.deadlines[0].phase='closing'
  assert.equal(applicationClose(explicit,today),'2027-01-05')
})

test('documented closing minute, fixed offsets and ambiguous local times respect source precision',()=>{
  const {cataloguePassed}=require('../lib/catalogue.ts')
  const event={event:'application',date:'2027-01-01',time:'12:00:00',timezone:'Asia/Shanghai',
    evidence_ids:[degree.evidence[0].evidence_id]}
  const after=new Date('2027-01-01T04:01:00Z')
  const earlier=new Date('2027-01-01T04:00:59Z')
  assert.equal(cataloguePassed(event,earlier),false)
  assert.equal(cataloguePassed(event,after),true)
  for(const timezone of ['UTC+08:00','+08:00','GMT+08:00'])assert.equal(cataloguePassed({...event,timezone},after),true)
  assert.equal(cataloguePassed({...event,timezone:'CET',date:'2027-07-01'},new Date('2027-07-01T10:30:00Z')),false)
  assert.equal(cataloguePassed({...event,timezone:'America/New_York',date:'2027-11-07',time:'01:30:00'},
    new Date('2027-11-07T06:35:00Z')),false)
  assert.equal(cataloguePassed({...event,timezone:'not verified'},after),false)
  assert.equal(cataloguePassed({...event,time:'12:00:03'},new Date('2027-01-01T04:00:03Z')),true)
  const single={...degree,catalogue:{...degree.catalogue,deadlines:[event]}}
  const another={...event,date:'2027-01-03'}
  const multi={...degree,catalogue:{...degree.catalogue,deadlines:[another,event]}}
  assert.equal(applicationClose(single,after),undefined)
  assert.equal(nextCatalogueDeadline(multi,earlier).date,event.date)
  assert.equal(nextCatalogueDeadline(multi,after).date,another.date)
  assert.deepEqual(sortByCatalogueDeadline([single,multi],after),[multi,single])
  assert.equal(opportunityDates(single,after)[0].countdown,null)
})

for(const lang of ['en','zh-CN'])test('retained award deadlines remain labelled as funding, without a live countdown in '+lang,t=>{
  global.document={documentElement:{lang}}
  t.after(()=>{delete global.document})
  const entry={...award,catalogue:{...award.catalogue,deadlines:[{date:'2027-01-02',event:'application',
    evidence_ids:[award.evidence[0].evidence_id]}]}}
  const saved={current:null,stale:true,status:'unavailable'}
  const today='2027-01-01'
  const [date]=opportunityDates(entry,today,saved)
  assert.equal(date.countdown,null)
  assert.ok(date.label.startsWith(lang==='en'?'Funding closes':'资助申请截止'))
  const csv=savedCsv([entry],[],[],[],today,new Map([[entry.opportunity_id,saved]]))
  assert.ok(csv.includes(lang==='en'?'Saved copy only':'仅显示收藏时的记录'))
})
