const {test} = require('node:test')
const assert = require('node:assert/strict')
require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')
const {emptyEstimate, costResult, costs, fundingTiming, minorUnits, budgetMaximum} = require('../lib/funding-costs.ts')
const {startLead, directoryAwards, routeChoices, linkedOpportunities, compareLeads, suggestions, leadKey, savedLeads, switchAward,
  coverageCounts, routeChanged, refreshLead, leadTiming, deviceLeadChecks} = require('../lib/funding-routes.ts')
const {profileIntent} = require('../lib/profile-intent.ts')
const {universityCards, filterUniversityCards, applicationClose} = require('../lib/explore-university-filters.ts')
const today = '2026-12-12'
const limit = {amount:'30000',minimum:'',currency:'CNY',period:'year'}
function plan(tuition, housing) {
  const estimate = emptyEstimate('CNY')
  for (const key of costs) estimate.lines[key] = {cost:'0',coverage:'excluded',benefit:''}
  estimate.lines.tuition = {cost:tuition,coverage:'direct',benefit:''}
  estimate.lines.housing.cost = housing
  return estimate
}
const match = {university:F.institution,programme_contributed_match:false,matching_programmes:[],matching_programme_count:0}
const [route] = routeChoices(universityCards([match],[F.degree,F.award]),[F.degree,F.award],['master'],today)

test('comparison actions require the exact indexed programme and a current linked award', () => {
  const lead=startLead(route,'GBP')
  const both=[F.degree,F.award]
  assert.deepEqual(linkedOpportunities(lead,both),both)
  const another={...F.degree,opportunity_id:F.second.opportunity_id}
  assert.deepEqual(linkedOpportunities(lead,[another,F.award]),[])
  for(const change of [{candidate_url:'https://elsewhere.invalid/'},{intake:'2028'},{campus:'elsewhere'}]){
    const changed={...F.degree,target:{...F.degree.target,...change}}
    assert.deepEqual(linkedOpportunities(lead,[changed,F.award]),[])
  }
  assert.deepEqual(linkedOpportunities({...lead,award:{...lead.award,linked:false}},both),[F.degree])
  const removed={...F.award,catalogue:{...F.award.catalogue,programme_ids:[]}}
  const course={...F.degree,catalogue:{...F.degree.catalogue,funding_ids:[]}}
  assert.deepEqual(linkedOpportunities(lead,[course,removed]),[course])
})

test('classifies all four budget cases without counting unknowns as zero or assuming awards', () => {
  const cases = [['6000','22000','now'], ['45000','20000','win'], ['24000','','unknown'], ['34000','38000','over']]
  for (const [tuition,housing,group] of cases) {
    const value = costResult(plan(tuition,housing),limit,true)
    assert.equal(value.group,group)
  }
  const conditional = costResult(plan('45000','20000'),limit,true)
  assert.equal(conditional.before,6500000)
  assert.equal(conditional.after,2000000)
  assert.equal(conditional.unfundedGap,3500000)
  assert.equal(costResult(plan('34000','38000'),limit,true).gap,800000)
  assert.equal(costResult(plan('25000','20000'),limit,false).group,'over')
  const missing = plan('45000','20000')
  missing.lines.tuition.coverage = 'unknown'
  assert.equal(costResult(missing,limit,true).group,'unknown')
  assert.equal(costResult(missing,limit,false).group,'over')
})

test('private advances are separate from comparable minimum and complete budget gaps', () => {
  const value = plan('25000','5400')
  Object.assign(value, {upfront:'3000'})
  Object.assign(value.lines.insurance, {cost:'800'})
  Object.assign(value.lines.other, {cost:'600'})
  value.lines.food.cost = value.lines.travel.cost = ''
  const partial = costResult(value,limit,true)
  assert.equal(partial.minimumUnfundedGap,180000)
  assert.equal(partial.minimumGap,null)
  assert.equal(partial.group,'unknown')
  assert.deepEqual([partial.before,partial.after],[3180000,680000])
  assert.deepEqual(partial.missing,['food','travel'])
  for(const patch of [{currency:'GBP'},{period:'total'},{amount:''}]){
    const result = costResult(value,{...limit,...patch},true)
    assert.equal(result.minimumGap,null)
    assert.equal(result.minimumUnfundedGap,null)
  }
  assert.equal(costResult(value,{...limit,period:'month',amount:'2500'},true).minimumUnfundedGap,180000)
  value.lines.food.cost='18000'
  value.lines.travel.cost='3000'
  const full = costResult(value,limit,true)
  assert.deepEqual([full.before,full.after,full.group],[5280000,2780000,'win'])
  assert.deepEqual([full.unfundedGap,full.minimumUnfundedGap,full.minimumGap],[2280000,null,null])
})

test('a partial award can leave a minimum gap with insurance still unconfirmed', () => {
  const value = plan('50000','0')
  value.lines.insurance = {cost:'',coverage:'unknown',benefit:''}
  value.lines.travel.cost = '4000'
  const result = costResult(value,{...limit,amount:'0'},true)
  assert.equal(result.group,'unknown')
  assert.equal(result.minimumGap,400000)
  assert.equal(result.gap,null)
  assert.deepEqual(result.missing,['insurance'])
  assert.deepEqual(result.unclear,['insurance'])
  const repaid = plan('50000','0')
  repaid.lines.travel = {cost:'4000',coverage:'repaid',benefit:'3000'}
  assert.equal(costResult(repaid,limit,true).reimbursed,300000)
  assert.equal(costResult(repaid,limit,true).after,100000)
  assert.deepEqual(coverageCounts([value,repaid],'travel'),{excluded:1,unknown:0,reimbursed:1})
  assert.deepEqual(coverageCounts([value,repaid],'insurance'),{excluded:1,unknown:1,reimbursed:0})
  repaid.lines.travel.benefit='4000.01'
  assert.deepEqual(costResult(repaid,limit,true).invalid,['travel'])
})

test('annualizes monthly budgets, checks range, exact decimals and refuses silent conversions', () => {
  assert.equal(minorUnits('0.29'),29)
  for (const value of ['','-1','1.111','3e5','NaN','0x20','Infinity','2,000']) assert.equal(minorUnits(value),null)
  assert.equal(budgetMaximum({...limit,currency:''}),null)
  const range = {...limit,minimum:'1200',amount:'2500',period:'month'}
  const estimate = plan('45000','20000')
  assert.equal(costResult(estimate,range,true).crossesRange,true)
  assert.equal(costResult(estimate,range,true).group,'win')
  assert.equal(costResult(estimate,{...range,amount:'999'},true).group,'unknown')
  assert.equal(costResult(estimate,{...range,currency:'GBP'},true).group,'unknown')
  assert.equal(costResult(estimate,{...range,period:'total'},true).group,'unknown')
  estimate.years='3'
  estimate.later='130000'
  estimate.renewed='40000'
  const result=costResult(estimate,{...limit,period:'total',amount:'60000'},true)
  assert.equal(result.fullBefore,19500000)
  assert.equal(result.fullAfter,6000000)
  assert.equal(result.notRenewed,15000000)
  assert.equal(result.group,'win')
})

test('uses only evidenced application closes and surfaces earlier prerequisites and payment risk', () => {
  const event = (date,event,phase,evidence_ids=['verified']) => ({date,event,phase,evidence_ids,
    applicable_scope:'Named intake',evidence_state:'supported'})
  const entry = {...F.degree,evidence:[{evidence_id:'verified'}],catalogue:{...F.degree.catalogue,applicable_scope:'Named intake',deadlines:[
    event('2026-12-13','application','opening'),event('2026-12-14','decision'),event('2026-12-15','reference'),
    event('2026-12-16','funding_application','closing'),event('2026-12-17','application','closing',[]),
    event('2027-01-05','application','closing') ]}}
  assert.equal(applicationClose(entry,today),'2027-01-05')
  const dates=fundingTiming('2027-01-05','2027-01-04',{...emptyEstimate('CNY'), prerequisite:'2026-12-19',
    deposit:'2027-02-01',decision:'2027-02-08',payment:'2027-03-01'},today)
  assert.equal(dates.first.kind,'prerequisite')
  assert.equal(dates.beforeDecision,true)
  assert.equal(dates.beforePayment,true)
})

test('school-level filtering does not bring back unrelated or unsourced programmes', () => {
  const second={...F.degree,opportunity_id:'future',target:{...F.degree.target,intake:'2028'}}
  const known={...F.degree,target:{...F.degree.target,intake:'2027'}}
  const matches=[{...match,matching_programmes:[{name:'Another programme',levels:['master'],url:'https://test.invalid/unknown'}]}]
  const cards = universityCards(matches,[known,second])
  const filtered=filterUniversityCards(cards,{today,closing:0,maxTuition:null,intake:['2027'],sort:'az'})
  const routes=routeChoices(filtered,[F.degree,F.award],['master'],today)
  assert.equal(routes.length,1)
  assert.equal(routes[0].intake,'2027')
  assert.equal(routes[0].linked[0].title,F.award.name)
})

test('directory leads retain exact degree and campus, never inherit an award or a guaranteed city', () => {
  const programme={name:'Planning',levels:['bachelor','master'],url:'https://test.invalid/programme',campus:null}
  const rows=routeChoices(universityCards([{...match,matching_programmes:[programme,{...programme,campus:'Shanghai'},
    {...programme,applicant_scope:'domestic_only',name:'Domestic'}]}],[]),[],[],today)
  assert.equal(rows.length,4)
  assert.equal(new Set(rows.map(row=>row.id)).size,4)
  assert.equal(rows[0].linked.length,0)
  assert.equal(suggestions(rows,limit,'Shanghai',true,[])[0].campus,'Shanghai')
  assert.equal(suggestions(rows,limit,match.university.city,true,[]).length,0)
  const listing={title:'Undergraduate and Postgraduate Scholarship',url:'https://test.invalid/award'}
  const directory={awards:[listing,{...listing,title:'Master scholarship'}, {...listing,title:'Domestic',applicant_scope:'domestic_only'},
    {...listing,title:'International exchange scholarship',applicant_scope:'exchange_only'},
    {...listing,title:'Past',closes_on:'2026-01-01'}, {...listing,title:'External',destination_is_external:true}, {...listing,title:'Old',call_status:'historical'}]}
  const options=directoryAwards(rows[0],directory,today,'2027')
  assert.equal(options.length,1)
  assert.equal(options[0].title,listing.title)
  assert.equal(options[0].linked,false)
  assert.equal(startLead(rows[0],'CNY').estimate.lines.tuition.cost,'')
})

test('keeps the same linked route on reload, separates changes and clears award-specific facts', () => {
  const lead=startLead(route,'GBP')
  assert.equal(lead.estimate.lines.tuition.cost,'')
  lead.estimate.lines.tuition.cost='12345'
  assert.equal(lead.award.title,F.award.name)
  lead.estimate.lines.tuition.coverage = 'direct'
  lead.estimate.decision='2027-01-03'
  const [saved] = savedLeads.parse(JSON.parse(JSON.stringify([lead])))
  assert.equal(leadKey(saved),leadKey(lead))
  assert.equal(routeChanged(saved.route,route),false)
  assert.equal(routeChanged(saved.route,{...route,deadline:'2027-10-15'}),true)
  const next=switchAward(lead,null)
  assert.equal(next.estimate.lines.tuition.cost,'12345')
  assert.equal(next.estimate.lines.tuition.coverage,'unknown')
  assert.equal(next.estimate.decision,'')
  assert.notEqual(leadKey(saved),leadKey(next))
  assert.equal(savedLeads.safeParse([{...lead,estimate:{}}]).success,false)
})

test('ranks the smallest comparable shortfall and preserves every chosen destination', () => {
  const saved = startLead(route,'CNY')
  const leads = ['44000','38000','60000'].map(amount=>({...saved,estimate:plan('34000',amount)}))
  assert.deepEqual(compareLeads(leads,limit,today).map(item=>item.index),[1,0,2])
  const profile=profileIntent({destination_choices:[{code:'CN',label:'China'},{code:'GB',label:'UK'}],
    budget:{amount:'0',currency:'CNY',period:'year'}})
  assert.deepEqual(profile.countries,['China','United Kingdom'])
  assert.equal(profile.budget.amount,0)
  const options = [route, {...route,universityId:'second'}, {...route,universityId:'third'}, {...route,universityId:'cn',country:'China'}]
  const picks = suggestions(options,limit,'',false,profile.countries)
  assert.equal(picks.length,3)
  assert.equal(new Set(picks.map(item=>item.country)).size,2)
})

test('current restrictions win over indexed links, including a different intake spelling', () => {
  const linked=route.linked[0]
  const row = {title:linked.title,url:linked.url,source_url:'https://test.invalid/listing'}
  for (const excluded of [{applicant_scope:'domestic_only'}, {not_expected_for_new_entrants_in:'2027/28'},
    {call_status:'historical'},{destination_is_external:true},{closes_on:'2026-01-01'}]) {
    assert.deepEqual(directoryAwards(route,{awards:[{...row,...excluded}]},today,'September 2027'),[])
  }
  const checked={...row,reviewed_facts:{application_deadline_iso:'2026-01-01'}}
  assert.deepEqual(directoryAwards(route,{awards:[row],details:[checked]},today,'September 2027'),[])
  assert.equal(directoryAwards(route,{awards:[{...row,not_expected_for_new_entrants_in:'2027/28'}]},today,'2028')[0].linked,true)
  const cards = universityCards([{...match,restricted_opportunity_ids:[F.degree.opportunity_id]}],[F.degree])
  assert.deepEqual(routeChoices(cards,[F.degree],['master'],today),[])
  const shenzhen = {...route,campus:'深圳校区',aliases:['Shenzhen','深圳']}
  assert.equal(suggestions([shenzhen],limit,'Shenzhen',true,[]).length,1)
})

test('orders affordable options by personal cost without the award and indicates the upper range', () => {
  const saved=startLead(route,'CNY')
  const rows=compareLeads([{...saved,estimate:plan('28000','0')},{...saved,estimate:plan('10000','6000')}],
    {...limit,minimum:'20000'},today)
  assert.deepEqual(rows.map(row=>row.index),[1,0])
  assert.equal(rows[1].result.crossesRange,true)
})

test('only prefills supported tuition for this international intake', () => {
  const quote={...F.degree.fees[0],fee_category:'tuition',student_category:'International',academic_year:'2027/28',evidence_state:'supported'}
  for (const [extra,expected] of [[{},'12345'],[{academic_year:'2024/25'},''],[{evidence_state:'conflicting'},''],[{student_category:'Domestic'},'']]) {
    const entry={...F.degree,catalogue:{...F.degree.catalogue,costs:[{...quote,...extra}]}}
    const [choice]=routeChoices(universityCards([match],[entry]),[entry],['master'],today)
    assert.equal(startLead(choice,'GBP').estimate.lines.tuition.cost,expected)
  }
})

test('a narrower query preserves the indexed identity, restrictions and bilingual campus', () => {
  const entry={...F.degree,target:{...F.degree.target,campus:'深圳校区'}}
  const id=entry.opportunity_id
  const row={name:entry.name,url:entry.target.candidate_url,levels:['master'],campus:'深圳校区',campus_aliases:['Shenzhen','深圳'],
    source_key:'courses',applicant_scope:null,opportunity_id:id}
  const choice=programmes=>routeChoices(universityCards([{...match,matching_programmes:programmes,
    indexed_campus_aliases:{[id]:row.campus_aliases}}],[entry]),[entry,F.award],['master'],today)[0]
  const broad=choice([]), focused=choice([row])
  assert.equal(routeChanged(broad,focused),false)
  assert.equal(suggestions([broad],limit,'Shenzhen',true,[]).length,1)
  const restricted={title:'  Harbour  Tuition Discount ',url:F.award.target.candidate_url,applicant_scope:'domestic_only'}
  assert.deepEqual(directoryAwards(broad,{awards:[restricted]},today,'2027'),[])
})

test('a known intake survives a year filter without lending it to another route',()=>{
  const programme={name:'Computer Science and Technology',levels:['master'],intake:'2027',url:'https://test.invalid/computing',source_key:'verified'}
  const cards=universityCards([{...match,matching_programmes:[programme,{...programme,name:'Other',intake:undefined}]}],[])
  const filters={today,closing:0,maxTuition:null,intake:['2027'],sort:'az'}
  const selected=filterUniversityCards(cards,filters)
  assert.deepEqual(selected[0].programmes,[programme])
  assert.equal(routeChoices(selected,[],['master'],today)[0].intake,'2027')
  assert.equal(filterUniversityCards(cards,{...filters,intake:['2028']}).length,0)
  assert.equal(filterUniversityCards(cards,{...filters,maxTuition:5000}).length,0)
})

test('a reviewed closes_on is date-only, exact to an award and conservative on conflicts',()=>{
  const award={title:'University Award',url:'https://test.invalid/award',source_url:'https://test.invalid/awards'}
  const details=[{...award,reviewed_facts:{closes_on:'2027-04-20'}}]
  const check=(date,row=award)=>directoryAwards({...route,linked:[]},{awards:[row],details},date,'2027')
  for (const date of ['2027-04-19','2027-04-20'])assert.equal(check(date)[0].deadline,'2027-04-20')
  assert.equal(check('2027-04-21').length,0)
  assert.equal(check(today,{...award,closes_on:'2027-05-31'}).length,0)
  assert.equal(check(today,{...award,url:'https://test.invalid/other'})[0].deadline,'')
})

test('a refreshed check date requires acceptance and preserves evidence and estimates across reload',()=>{
  const lead=startLead(route,'GBP')
  lead.estimate.lines.tuition.cost='12345'
  lead.estimate.prerequisite='2026-12-13'
  lead.note='Check nomination'
  const refreshed={...route,checked:'2026-12-16',tuition:[{amount:'15000',currency:'GBP'}]}
  assert.equal(routeChanged(lead.route,refreshed),true)
  assert.equal(leadKey(lead),leadKey({...lead,route:refreshed}))
  const next=refreshLead(lead,refreshed,lead.award)
  assert.equal(next.route.checked,'2026-12-16')
  assert.equal(next.estimateNeedsReview,true)
  assert.deepEqual(next.estimate,lead.estimate)
  assert.equal(next.sourceHistory.length,1)
  assert.deepEqual(next.sourceHistory[0].route,lead.route)
  const [restored]=savedLeads.parse(JSON.parse(JSON.stringify([next])))
  assert.deepEqual(restored,next)
  assert.equal(refreshLead(next,refreshed,next.award),next)
  const award={...next.award,checked:'2026-12-17',terms:['New nomination requirement']}
  const changed=refreshLead(restored,refreshed,award)
  assert.equal(changed.sourceHistory.length,2)
  assert.deepEqual(changed.sourceHistory[1].award,lead.award)
  assert.deepEqual(changed.estimate,lead.estimate)
  assert.equal(refreshLead(lead,{...refreshed,id:'new-source-route'},lead.award),lead)
  assert.equal(refreshLead(lead,refreshed,{...award,id:'new-award'}),lead)
  assert.equal(refreshLead(lead,refreshed,null),lead)
})

test('device checks retain exact leads, overdue and due-today status without accepting malformed dates',()=>{
  const lead=startLead(route,'GBP')
  lead.estimate.prerequisite='2026-12-13'
  assert.deepEqual(leadTiming(lead,today).check,{kind:'prerequisite',date:'2026-12-13'})
  const due={...lead,route:{...route,id:'due',deadline:'2026-12-12'},award:null}
  const overdue={...lead,route:{...route,id:'past',deadline:'2026-12-11'},award:null}
  const invalid={...lead,route:{...route,id:'bad',deadline:'2026-02-30'},award:null,
    estimate:{...lead.estimate,prerequisite:''}}
  const checks=deviceLeadChecks([lead,due,overdue,invalid],today)
  assert.deepEqual(checks.map(({lead,date,overdue,dueToday})=>[lead.route.id,date,overdue,dueToday]),[
    ['past','2026-12-11',true,false],['due','2026-12-12',false,true],[route.id,'2026-12-13',false,false],
  ])
})

test('choosing a different award preserves the previous award and cost assumptions',()=>{
  const lead=startLead(route,'GBP')
  lead.estimate.lines.tuition.coverage='direct'
  const next=switchAward(lead,null)
  assert.deepEqual(next.sourceHistory[0].award,lead.award)
  assert.equal(next.sourceHistory[0].estimate.lines.tuition.coverage,'direct')
  assert.equal(next.estimate.lines.tuition.coverage,'unknown')
})

for(const lang of ['en','zh-CN'])test('saved indexed admission and funding retain their distinct source clocks in '+lang,t=>{
  const {render}=require('./component-loader.cjs')
  const {ComparisonCheck}=require('../components/comparison-check.tsx')
  const {workspaceSnapshot,reopenComparison,publicComparisonTiming}=require('../lib/funding-comparisons.ts')
  const {comparisonDates,savedCsv}=require('../lib/saved-export.ts')
  const {opportunityDates}=require('../lib/opportunity-facts.ts')
  global.document={documentElement:{lang}}
  t.after(()=>{delete global.document})
  const indexed=(entry,time,timezone)=>({...entry,catalogue:{...entry.catalogue,applicable_scope:'Named intake',deadlines:[
    {date:'2027-01-01',phase:'closing',event:'application',time,timezone,evidence_ids:[entry.evidence[0].evidence_id],
      applicable_scope:'Named intake',evidence_state:'supported'},
  ]}})
  const course=indexed(F.degree,'12:00:00','Asia/Shanghai')
  const award=indexed(F.award,'04:03:00','UTC')
  const entries=[course,award]
  const cards=universityCards([match],entries)
  const before=new Date('2027-01-01T03:59:00Z')
  const between=new Date('2027-01-01T04:01:00Z')
  const after=new Date('2027-01-01T04:04:00Z')
  const [route]=routeChoices(cards,entries,[],before)
  const lead=startLead(route,'GBP')
  assert.equal(lead.award.closing.timezone,'UTC')
  assert.equal(routeChoices(cards,entries,[],between).length,0)
  assert.equal(opportunityDates(course,between)[0].countdown,null)
  const snapshot=workspaceSnapshot(lead,{openQuestions:['Campus?'],nextCheck:'Check source'},false,false).data
  const saved={snapshot,saved_at:'2027-01-01T03:59:00Z'}
  const reopened=reopenComparison(saved,'GBP')
  assert.deepEqual(reopened.route.closing,{time:'12:00:00',timezone:'Asia/Shanghai'})
  assert.equal(publicComparisonTiming(snapshot,before).next.kind,'admission')
  assert.equal(publicComparisonTiming(snapshot,between).next.kind,'funding')
  assert.equal(leadTiming(reopened,between).check.kind,'funding')
  assert.equal(leadTiming(reopened,between).elapsed[0].kind,'admission')
  assert.equal(leadTiming(reopened,after).check,undefined)
  assert.equal(leadTiming(reopened,after).elapsed.length,2)
  assert.equal(publicComparisonTiming(snapshot,after).next,undefined)
  const dates=comparisonDates(snapshot,between)
  assert.equal(dates.funding,'2027-01-01 04:03:00 UTC')
  assert.ok(dates.check.includes(dates.funding))
  const passed=lang==='en'?'Date passed':'日期已过'
  assert.equal(dates.admission,'2027-01-01 12:00:00 Asia/Shanghai · '+passed)
  for(const text of [savedCsv([],[],[saved],[],between),render(ComparisonCheck,{snapshot,when:between})]){
    assert.ok(text.includes(dates.admission))
    assert.ok(text.includes(dates.check))
  }
  assert.ok(comparisonDates(snapshot,after).funding.includes(passed))
})

test('directory awards use their own cutoff even on a reviewed Beijing programme',()=>{
  const listing={title:'Separate award',url:'https://example.invalid/grant',source_url:'https://example.invalid',
    closes_on:'2027-01-15'}
  const course={...route,review:{timeZone:'Asia/Shanghai',awardUrl:'https://example.invalid/waiver'},linked:[]}
  const options=(when,change={})=>directoryAwards(course,{awards:[{...listing,...change}]},new Date(when),'2027')
  assert.equal(options('2027-01-15T16:00Z').length,1)
  assert.equal(options('2027-01-16T11:59:59Z').length,1)
  assert.equal(options('2027-01-16T12:00Z').length,0)
  for(const call_status of ['historical','closed'])assert.equal(options('2027-01-15T16:00Z',{call_status}).length,0)
  course.linked=[{...listing,id:'linked',deadline:listing.closes_on,closing:{time:'11:00',timezone:'Europe/London'},
    linked:true,terms:[]}]
  assert.equal(options('2027-01-15T11:00:59Z').length,1)
  assert.equal(options('2027-01-15T11:01Z').length,0)
})

test('equally supported research leads use distinct institutions before course variants', () => {
  const rows = ['A','A','A','B','C'].map((universityId,i)=>({...route, universityId, id:String(i),
    linked:[], supportedTuition:false, tuition:[], deadline:'', hasDirectory:true}))
  assert.deepEqual(suggestions(rows,limit,'',false,[],today).map(item=>item.id),['0','3','4'])
  assert.deepEqual(suggestions(rows.slice(0,3),limit,'',false,[],today).map(item=>item.universityId),['A'])
})

test('directory awards exclude explicit mismatches without treating broad postgraduate titles as proof', () => {
  const masters = ['Masters only', 'Master’s awards', 'Software MSc bursary', '硕士生奖学金']
  const doctoral = ['Doctoral Training Partnership', 'Ph.D. studentship', '博士生奖学金']
  const general = ['Postgraduate fund', 'Research award', 'PhD or MPhil', '硕士、博士研究生奖学金']
  const awards = [...masters, ...doctoral, ...general].map(title => ({
    title, url:'https://test.invalid/fund', source_url:'https://test.invalid/list',
  }))
  const options = level => directoryAwards({...route, linked:[], level}, {awards}, today, '2027')
  assert.deepEqual(options('master').map(item => item.title), [...masters, ...general])
  assert.deepEqual(options('phd').map(item => item.title), [...doctoral, ...general])
  assert.deepEqual(options('bachelor').map(item => item.title), ['Research award'])
  assert.ok(options('master').every(item => !item.linked))
  assert.equal(options('').length, awards.length)
})

test('saved course context stays searchable and cannot silently change an estimate', () => {
  const {leadNames,savedSearch}=require('../lib/saved-search.ts')
  const {programmeReference}=require('../lib/programme-references.ts')
  const url='https://www.manchester.ac.uk/study/masters/courses/list/04342/msc-mechanical-engineering-design/'
  const row={url,source_key:'listing',levels:['master'],name:'Design',name_zh:'设计',languages:['English']}
  const school={...match,university:{...match.university,name_zh:'曼彻斯特大学'},matching_programmes:[row]}
  const [listing]=routeChoices(universityCards([school],[]),[],['master'],today)
  const [lead]=savedLeads.parse([startLead(listing,'GBP')])
  assert.equal(lead.route.referenceDate,'2026-12-20')
  assert.equal(lead.estimate.lines.tuition.cost,'')
  assert.deepEqual(lead.route.languages,['English'])
  assert.ok(savedSearch('曼彻斯特 设计').matches(...leadNames(lead)))
  assert.equal(routeChanged(lead.route,{...listing,universityZh:undefined,titleZh:undefined}),false)
  assert.equal(routeChanged(lead.route,{...listing,languages:['Dutch']}),true)
  assert.equal(programmeReference(url,['master'],lead.route.referenceDate).intake,'2027')
  assert.equal(programmeReference(url,['bachelor']),undefined)
  assert.equal(programmeReference(url,['master'],'2025-11-01'),undefined)
  assert.equal(programmeReference(url+'another',['master']),undefined)
})

test('changing a planned intake retains the award but requires review of existing figures', () => {
  const {changeIntake}=require('../lib/funding-routes.ts')
  const lead={...startLead(route,'GBP'),intake:'',estimate:emptyEstimate('GBP')}
  assert.ok(lead.award)
  const initial=changeIntake(lead,'2027')
  assert.equal(initial.award,lead.award)
  assert.ok(!initial.estimateNeedsReview)
  initial.estimate.lines.tuition.coverage='direct'
  assert.ok(!changeIntake(initial,'2027 ').estimateNeedsReview)
  const changed=changeIntake(initial,'2028')
  assert.equal(changed.award,lead.award)
  assert.equal(changed.estimate.lines.tuition.coverage,'direct')
  assert.equal(changed.estimateNeedsReview,true)
  lead.estimate=emptyEstimate('GBP')
  lead.estimate.deposit='2027-01-01'
  assert.equal(changeIntake(lead,'2027').estimateNeedsReview,true)
})

test('Manchester engineering project award stays available only to doctoral candidates',()=>{
  const {engineeringProjectSource}=require('../lib/programme-references.ts')
  for (const url of [engineeringProjectSource,engineeringProjectSource.replace('www.eps.','www.se.')]) {
    const row={title:'School of Engineering Scholarship (SoE)',url,source_url:url}
    const choices=level=>directoryAwards({...route,linked:[],level},{awards:[row]},today,'')
    assert.equal(choices('phd').length,1)
    assert.deepEqual(choices('master'),[])
    assert.deepEqual(choices('bachelor'),[])
  }
})

test('name or city matches lead a search unless an explicit sort was chosen',()=>{
  const list=['Monash','University of Hong Kong'].map(name=>({university:{...F.institution,name}}))
  const filters={today,query:'Hong Kong',sort:'match',intake:[],maxTuition:null,closing:0}
  assert.equal(filterUniversityCards(list,filters)[0].university.name,'University of Hong Kong')
  assert.equal(filterUniversityCards(list,{...filters,sort:'az'})[0].university.name,'Monash')
})

test('both localized award names survive a browser reload without changing source identity',()=>{
  const {leadNames,savedSearch}=require('../lib/saved-search.ts')
  const {awardChanged}=require('../lib/funding-routes.ts')
  const url='https://example.edu/awa'
  const row={title:'Bourse',title_en:'Engineering award',title_zh:'工程奖学金（SoE）',url,source_url:url}
  const [award]=directoryAwards({...route,linked:[]},{awards:[row]},today,'')
  const [saved]=savedLeads.parse(JSON.parse(JSON.stringify([{...startLead(route,'GBP'),award}])))
  for(const term of ['工程奖学金(SoE)','Engineering award','Bourse']) {
    assert.ok(savedSearch(term).matches(...leadNames(saved)))
  }
  assert.equal(awardChanged(saved.award,{...award,titleZh:undefined,titleEn:undefined}),false)
  assert.equal(awardChanged(saved.award,{...award,terms:['Only for new entrants']}),true)
})

test('registration milestones remain separate from a final admission deadline',()=>{
  const {comparisonDates}=require('../lib/saved-export.ts')
  const url='https://www.tudelft.nl/en/onderwijs/opleidingen/bachelors/computer-science-and-engineering/bachelor-of-computer-science-and-engineering'
  const listed={...route,url,level:'bachelor',referenceDate:'2026-12-20',deadline:'',closing:undefined}
  const dates=comparisonDates({route:listed,award:null},today)
  assert.match(dates.check,/registration|注册/)
  assert.match(dates.labels.admission,/Final admission|最终申请/)
  assert.equal(dates.next,undefined)
  assert.doesNotMatch(comparisonDates({route:{...listed,referenceDate:undefined},award:null},today).check,/registration|注册/)
})
