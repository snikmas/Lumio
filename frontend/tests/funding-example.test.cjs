const {test} = require('node:test')
const assert = require('node:assert/strict')
const {render} = require('./component-loader.cjs')
const {FundingSummary} = require('../components/funding-summary.tsx')
const {fundingExample} = require('../lib/funding-example.ts')
const {routeChoices, startLead, switchAward, reviewedAwardRoute, directoryAwards} = require('../lib/funding-routes.ts')
const {reopenComparison, workspaceSnapshot} = require('../lib/funding-comparisons.ts')
const {ExploreProgrammeSchema, ScholarshipDirectorySchema} = require('../lib/response-schemas.ts')
const {universityCards} = require('../lib/explore-university-filters.ts')
const {institution} = require('./navigation-catalogue-fixture.cjs')

const limit = {currency:'CNY', amount:'30000', minimum:'', period:'year'}
const annual = {annual_triple_room_cny:5400, annual_insurance_cny:[800,1800], application_cny:600,
  self_funded_application_cny:600, refundable_deposit_cny:3000}
const monthly = {monthly_room_cny:[800,1000], annual_insurance_cny:[1000], application_cny:600,
  self_funded_application_cny:500}
const today = '2026-12-21'

function listing(fees, tuition = 25000) {
  const course = ExploreProgrammeSchema.parse({
    levels:['bachelor'], name:'Computer Science', intake:'2027/2028', url:'https://school.example.invalid/entry',
    source_key:'computer', source_url:'https://school.example.invalid/guide', checked_on:today,
    applicant_scope:null, opportunity_id:null, tuition_waiver:{
      fees, annual_tuition_cny:tuition, admission_batches:['2026-12-31'], admission_close:'2027-05-31',
      time_zone:'Asia/Shanghai', award_close:'2027-04-20', award_url:'https://school.example.invalid/award',
      award:'Tuition waiver', award_zh:'免学费', terms:'Confirm availability.', terms_zh:'核实名额。',
      next_check:'Check the test dates.', next_check_zh:'核实考试日期。',
    },
  })
  const cards = universityCards([{university:{...institution,country:'China'}, matching_programme_count:1,
    matching_programmes:[course],programme_contributed_match:true}],[])
  return routeChoices(cards,[],['bachelor'],today)[0]
}

test('annual illustration compares ranges without charging a refundable deposit or entering any costs',()=>{
  const route = listing(annual)
  const lead = startLead(route,'CNY')
  const unchanged = structuredClone(lead)
  const calc = fundingExample(lead,route,limit)
  assert.deepEqual(calc.direct,{low:3180000,high:3280000})
  assert.deepEqual(calc.awarded,{low:680000,high:780000})
  assert.equal(calc.ceiling,3000000)
  assert.deepEqual(lead,unchanged)
  const noAward = fundingExample(switchAward(lead,null),route,limit)
  assert.deepEqual(noAward.direct,calc.direct)
  assert.equal(noAward.awarded,null)
})

test('monthly housing uses an explicit example period and separate application fees',()=>{
  const route = listing(monthly,26000)
  const lead = startLead(route,'CNY')
  const calc = fundingExample(lead,route,{...limit,period:'month',amount:'2500'})
  assert.deepEqual(calc.direct,{low:3710000,high:3950000})
  assert.deepEqual(calc.awarded,{low:1120000,high:1360000})
  assert.equal(calc.ceiling,3000000)
  for(const patch of [{period:'total'},{amount:''},{minimum:'31000'},{currency:'USD'}])
    assert.equal(fundingExample(lead,route,{...limit,...patch}).ceiling,null)
  const html=render(FundingSummary,{leads:[lead], listings:[route], limit, today, active:0, exclusions:[]})
  assert.match(html,/CNY 800–1,000\/month × 12 months/)
  assert.match(html,/CNY 7,100–9,500 over budget/)
  assert.match(html,/CNY 16,400–18,800 left for other costs/)
  assert.match(html,/food, travel, utilities, internet, visa/)
  assert.match(html,/First due.*Next batch 2026-12-31/)
  assert.match(html,/Funding · 2027-04-20/)
  assert.match(html,/Final admission deadline · 2027-05-31/)
  assert.doesNotMatch(html,/Within budget now|Only if I win|Cost still unclear/)
})

test('reopening can show a current example without storing it, refilling withheld estimates or hiding edits',()=>{
  const route = listing(annual)
  const lead = startLead(route,'CNY')
  const checks = {openQuestions:['Campus?'], nextCheck:'Check sources'}
  for (const include of [false,true]) {
    const saved = workspaceSnapshot(lead,checks,false,include).data
    assert.equal(Object.hasOwn(saved.route,'fees'),false)
    const restored = reopenComparison({snapshot:saved},'CNY')
    assert.equal(fundingExample(restored,undefined,limit),null)
    assert.equal(fundingExample(restored,route,limit).awarded.low,680000)
    assert.equal(restored.estimate.lines.tuition.cost,include?'25000':'')
    assert.equal(restored.estimate.lines.housing.cost,'')
    assert.equal(fundingExample({...restored,estimateNeedsReview:true},route,limit),null)
    restored.estimate.lines.housing.cost='0'
    assert.equal(fundingExample(restored,route,limit),null)
    assert.equal(restored.estimate.lines.housing.cost,'0')
  }
  for (const exclusion of ['Outside current results','Recheck award terms']) {
    const html = render(FundingSummary,{leads:[lead], listings:[route], limit, today, active:0, exclusions:[exclusion]})
    assert.doesNotMatch(html,/Year 1 example|31,800/)
  }
  assert.equal(fundingExample(lead,listing(undefined),limit),null)
  assert.equal(fundingExample(lead,listing({...annual,...monthly}),limit),null)
  lead.estimate.lines.tuition.coverage='partial'
  assert.equal(fundingExample(lead,route,limit),null)
})

test('the reviewed tier belongs only to the linked programme, including when optional details are absent',()=>{
  const route = listing(annual)
  const award = route.linked[0]
  const scope = {name:route.title, qualification:'bachelor', intake:route.intake, url:route.url}
  const item = {title:award.title,url:award.url,source_url:award.url,university_id:route.universityId,
    reviewed_programme:scope,closes_on:award.deadline}
  const general = {...item,reviewed_programme:null,title:'General award'}
  const directory = ScholarshipDirectorySchema.parse({checked_on:today,sources:[],awards:[item,general]})
  assert.deepEqual(directoryAwards(route,directory,today,route.intake),[award])
  const other = {...route,review:undefined,linked:[],title:'Economics'}
  assert.deepEqual(directoryAwards(other,directory,today,route.intake).map(a=>a.title),['General award'])
  assert.equal(reviewedAwardRoute([route,other],item),route)
  assert.equal(reviewedAwardRoute([route,route],item),undefined)
  for (const patch of [{qualification:'master'},{name:'Economics'},{intake:'2028'},{url:award.url}]) {
    assert.equal(reviewedAwardRoute([route],{...item,reviewed_programme:{...scope,...patch}}),undefined)
  }
  for (const patch of [{university_id:'other'},{title:'Another tier'},{closes_on:'2028-01-01'},{url:route.url}]) {
    assert.equal(reviewedAwardRoute([route],{...item,...patch}),undefined)
  }
})

test('reviewed detail uses one localized version of each condition and retains the programme URL',t=>{
  const {ScholarshipContent} = require('../components/scholarship-content.tsx')
  const previous = global.document
  t.after(()=>{global.document = previous})
  const route = listing(annual)
  const detail = {...route.linked[0],scope_note:'International students only.',source_url:route.url,checked_on:today,
    call_status:'published_deadline_not_passed_open_status_not_independently_confirmed',published_title_years:[],provenance:[],
    reviewed_facts:{
      scope:{programme:route.title,qualification:'bachelor',intake:route.intake,teaching_language:'English',programme_url:route.url},
      scope_note_zh:'面向本科国际申请者。',benefit:'Conditional waiver',benefit_zh:'有条件减免',
      requirements:'Check CSCA maths.',requirements_zh:'请核实 CSCA 数学要求。',
      published_terms:'Deposit CNY 3,000.',published_terms_zh:'押金 CNY 3,000。',
    }}
  for(const lang of ['en','zh-CN']){
    global.document = {documentElement:{lang}}
    const html=render(ScholarshipContent,{detail,closesOn:route.linked[0].deadline})
    for (const text of lang==='en'?['International students only.', 'Conditional waiver','Check CSCA maths.', 'Deposit CNY 3,000.']
      : ['面向本科国际申请者。','有条件减免','请核实 CSCA 数学要求。','押金 CNY 3,000。']) {
      assert.equal(html.split(text).length,2)
    }
    assert.doesNotMatch(html,/译文暂未提供|来源字段|Requirements zh|Benefit zh|Scope note zh/)
    assert.ok(html.includes(route.url))
  }
})
