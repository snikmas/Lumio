const {test} = require('node:test')
const assert = require('node:assert/strict')
require('./component-loader.cjs')
const {degree, award} = require('./navigation-catalogue-fixture.cjs')
const {opportunityValue, opportunityDates} = require('../lib/opportunity-facts.ts')
const {nextCatalogueDeadline, sortByCatalogueDeadline, catalogueClosings} = require('../lib/catalogue.ts')
const {applicationClose} = require('../lib/explore-university-filters.ts')
const {savedCsv} = require('../lib/saved-export.ts')
const {OpportunitySchema} = require('../lib/response-schemas/catalogue.ts')
const {routes} = require('../../src/study_abroad/infrastructure/sources/data/routes.json')
const supported = {evidence_state:'supported', applicable_scope:'Named intake'}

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
    const event=(date,phase='closing',event='funding_application')=>({...supported,date,phase,event,
      evidence_ids:[degree.evidence[0].evidence_id],timezone:'Asia/Shanghai'})
    const item=(name,deadlines)=>({...degree,name,catalogue:{...degree.catalogue,applicable_scope:supported.applicable_scope,deadlines}})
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

  test(`Melbourne's July cutoff cannot reopen the February application in ${lang}`, t=>{
    global.document={documentElement:{lang}}
    t.after(()=>{delete global.document})
    const source=routes.find(route => route.identity.intake==='February 2027' && route.identity.campus==='Parkville')
    const course=OpportunitySchema.parse({...degree,opportunity_id:source.opportunity_id,
      target:{...degree.target,...source.identity},evidence:source.evidence,
      catalogue:{...degree.catalogue,applicable_scope:source.applicable_scope,deadlines:source.deadlines}})
    assert.equal(course.catalogue.deadlines.length,2)
    assert.deepEqual(catalogueClosings(course).map(row=>row.date),['2026-11-30'])
    assert.equal(applicationClose(course,'2026-11-29'),'2026-11-30')
    for(const today of ['2026-12-17','2027-01-01']){
      assert.equal(applicationClose(course,today),undefined)
      assert.equal(nextCatalogueDeadline(course,today).date,'2026-11-30')
      const rows=opportunityDates(course,today)
      assert.equal(rows.length,1)
      assert.equal(rows[0].countdown,null)
      assert.ok(rows[0].label.includes(en?'Date passed':'日期已过'))
      const csv=savedCsv([course],[],[],[],today)
      assert.ok(csv.includes(rows[0].label))
      assert.doesNotMatch(csv,/2027-05-31/)
      const open={...course,catalogue:{...course.catalogue,deadlines:[{...course.catalogue.deadlines[0],date:'2027-06-15'}]}}
      assert.deepEqual(sortByCatalogueDeadline([course,open],today),[open,course])
    }
  })
}

test('only supported events with matching scope and all evidence retained can drive an application date',()=>{
  const source=routes.find(route=>route.deadlines.some(date=>date.label==='Stage2 application receipt'))
  const date=source.deadlines.find(date=>date.label==='Stage2 application receipt')
  const course=changes=>OpportunitySchema.parse({...degree,evidence:source.evidence,
    catalogue:{...degree.catalogue,applicable_scope:source.applicable_scope,deadlines:[{...date,...changes}]}})
  const check=changes=>nextCatalogueDeadline(course(changes),'2026-12-17')
  assert.equal(check({}).date,'2027-01-01')
  for(const evidence_state of ['uncertain','conflicting','unavailable',undefined]){
    assert.equal(check({evidence_state}),null)
  }
  assert.equal(check({event:undefined}),null)
  assert.equal(check({evidence_ids:[...date.evidence_ids,'not-retained']}),null)
  assert.deepEqual(opportunityDates(course({applicable_scope:'Another intake',phase:'opening'}),'2026-12-17'),[])
})

test('the legacy Helsinki opening never displaces the actual close or becomes due',()=>{
  const source = routes.find(route =>
    route.deadlines.some(row => row.label === 'Application window opens'))
  const course={...degree,evidence:source.evidence,catalogue:{...degree.catalogue,applicable_scope:source.applicable_scope,deadlines:source.deadlines}}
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
  const event={...supported,event:'application',date:'2027-01-01',time:'12:00:00',timezone:'Asia/Shanghai',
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
  const single={...degree,catalogue:{...degree.catalogue,applicable_scope:event.applicable_scope,deadlines:[event]}}
  const another={...event,date:'2027-01-03'}
  const multi={...degree,catalogue:{...single.catalogue,deadlines:[another,event]}}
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
    applicable_scope:award.catalogue.applicable_scope,evidence_state:'supported',
    evidence_ids:[award.evidence[0].evidence_id]}]}}
  const saved={current:null,stale:true,status:'unavailable'}
  const today='2027-01-01'
  const [date]=opportunityDates(entry,today,saved)
  assert.equal(date.countdown,null)
  assert.ok(date.label.startsWith(lang==='en'?'Funding closes':'资助申请截止'))
  const csv=savedCsv([entry],[],[],[],today,new Map([[entry.opportunity_id,saved]]))
  assert.ok(csv.includes(lang==='en'?'Saved copy only':'仅显示收藏时的记录'))
})

test('an unzoned Manchester stage stays actionable until its last possible calendar day ends',()=>{
  const source=routes.find(route=>route.deadlines.some(date=>date.label==='Stage2 application receipt'))
  const course=OpportunitySchema.parse({...degree,evidence:source.evidence,
    catalogue:{...degree.catalogue,applicable_scope:source.applicable_scope,deadlines:source.deadlines}})
  const before=new Date('2027-01-02T11:59:59.999Z')
  const after=new Date('2027-01-02T12:00:00Z')
  for (const when of [new Date('2027-01-01T16:30:00Z'),before]){
    assert.equal(nextCatalogueDeadline(course,when).date,'2027-01-01')
    assert.equal(applicationClose(course,when),'2027-01-01')
    assert.equal(opportunityDates(course,when)[0].countdown,null)
  }
  assert.equal(nextCatalogueDeadline(course,after).date,'2027-02-26')
})

test('all 25 bundled award benefits retain the original wording and localize the saved value and CSV', t=>{
  const independent = require('../../src/study_abroad/infrastructure/sources/data/awards.json')
  const china = require('../../src/study_abroad/infrastructure/sources/data/china_scholarships.json')
  const items = [
    ...independent,
    ...china.map(row=>({...award, name:row.name,
      scholarship:{benefits:[{description:row.benefit,period:row.benefit_period}]}})),
    {...award, name:'Manchester Alumni Loyalty Discount', scholarship:{benefits:[
      {description:'Tuition discount only',tuition_percent:'10',period:'programme'},
    ]}},
  ]
  assert.equal(items.length,25)
  t.after(()=>{delete global.document})
  global.document={documentElement:{lang:'en'}}
  const english=items.map(opportunityValue)
  const enRows=savedCsv(items,[],[],[],'2026-12-17').split('\r\n')
  global.document.documentElement.lang='zh-CN'
  const translated=items.map(opportunityValue)
  const zhRows=savedCsv(items,[],[],[],'2026-12-17').split('\r\n')
  items.forEach((item,index)=>{
    assert.match(translated[index],/\p{Script=Han}/u,item.name)
    assert.notEqual(translated[index],english[index],item.name)
    assert.ok(enRows[index+1].includes(english[index]))
    assert.ok(zhRows[index+1].includes(translated[index]))
    assert.ok(zhRows[index+1].includes(item.scholarship.benefits[0].description))
    const amounts=value=>value.match(/[0-9][0-9,]*[0-9]%?|[0-9]%?/g)?.sort()
    assert.deepEqual(amounts(translated[index]),amounts(english[index]),item.name)
  })
  const term=title=>translated[items.findIndex(item=>item.name.startsWith(title))]
  assert.match(term('HIT International'),/100%.*50%.*30%.*20%.*生活费仍待核实/)
  assert.match(term('DAAD'),/学费自理/)
  assert.match(term('Copernicus'),/每月 1,400 欧元，最长 24 个月/)
  assert.match(term('Fujian'),/一个学年.*续领须通过评审并获提名/)
  assert.match(term('Shandong'),/全额奖学金.*生活津贴.*部分奖学金涵盖学费和保险费/)
  assert.match(term('Manchester'),/10%/)
})
