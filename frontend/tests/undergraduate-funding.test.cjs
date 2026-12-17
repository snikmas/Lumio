const {test} = require('node:test')
const assert = require('node:assert/strict')
const {render} = require('./component-loader.cjs')
const {FundingSummary} = require('../components/funding-summary.tsx')
const {ExploreProgrammeLink} = require('../components/discovery-workspace.tsx')
const {institution} = require('./navigation-catalogue-fixture.cjs')
const {ExploreProgrammeSchema} = require('../lib/response-schemas.ts')
const {universityCards, filterUniversityCards, universityDeadline} = require('../lib/explore-university-filters.ts')
const {costResult} = require('../lib/funding-costs.ts')
const {routeChoices, directoryAwards, startLead, leadTiming, routeChanged, switchAward} = require('../lib/funding-routes.ts')
const {workspaceSnapshot, reopenComparison} = require('../lib/funding-comparisons.ts')

const date = '2026-12-17'
const offer = {
  annual_tuition_cny:25000, admission_close:'2027-05-20', admission_batches:['2026-12-31','2027-02-28','2027-04-15','2027-05-20'],
  time_zone:'Asia/Shanghai', award:'First prize', award_zh:'一等奖',
  award_url:'https://school.example.invalid/prize', award_close:'2027-05-20',
  next_check:'Verify places', next_check_zh:'确认名额', terms:'Confirm the room type', terms_zh:'核实房型',
}
const row = {
  name:'Computer Science and Technology (English)', name_zh:'计算机科学与技术（英文授课）',
  intake:'2027/2028', levels:['bachelor'], source_key:'international-2027',
  source_url:'https://school.example.invalid/majors', url:'https://school.example.invalid/admissions',
  checked_on:date, applicant_scope:null, opportunity_id:null, tuition_waiver:offer,
}
function listing(programme) {
  return universityCards([{
    university:{...institution, country:'China', scholarship_directory_count:1},
    matching_programme_count:1, programme_contributed_match:true,
    matching_programmes:[ExploreProgrammeSchema.parse(programme)],
  }],[])
}

test('matching programmes keep each distinct check once and retain the preparation action',()=>{
  const detail = admissions_note => render(ExploreProgrammeLink, {
    programme:{...row,admissions_note}, hasOpportunity:()=>false, onPrepareSource(){},
  })
  const repeated = detail(offer.next_check)
  assert.equal(repeated.split(offer.next_check).length-1,1)
  assert.match(repeated,/Check admission and funding separately\./)
  assert.match(repeated,/Prepare from source/)
  const distinct = detail('Apply before the final batch.')
  assert.match(distinct,/Verify places/)
  assert.match(distinct,/Apply before the final batch\./)
})

test('first due marks an earlier award once while admission and time uncertainty stay visible',()=>{
  const cards = listing({...row, tuition_waiver:{...offer,admission_batches:[],time_zone:null,
    admission_close:'2027-05-31',award_close:'2027-04-20'}})
  const [route] = routeChoices(cards,[],[],date)
  const html = render(FundingSummary,{leads:[startLead(route,'CNY')],today:date,active:0,exclusions:[],
    limit:{period:'year',currency:'CNY',amount:'30000',minimum:''}})
  assert.equal(html.split('2027-04-20').length-1,1)
  assert.match(html,/First due.*Funding 2027-04-20/)
  assert.match(html,/Final admission deadline · 2027-05-31/)
  assert.match(html,/Time zone unverified/)
  assert.match(html,/Cost still unclear/)
})

test('Chinese programme detail uses the localised check once and keeps a distinct admission note',t=>{
  const previous = global.document
  t.after(()=>{global.document = previous})
  global.document = {documentElement:{lang:'zh-CN'}}
  const detail = admissions_note => render(ExploreProgrammeLink, {
    programme: {...row,admissions_note}, hasOpportunity:()=>false, onPrepareSource(){},
  })
  const repeated = detail(offer.next_check)
  assert.equal(repeated.split(offer.next_check_zh).length-1,1)
  assert.doesNotMatch(repeated,/Verify places/)
  assert.match(repeated,/请分别核实录取和资助条件。/)
  assert.match(detail('名额有限。'),/名额有限。/)
})

test('a degree search applies the starting year, annual fee and next batch to the same course',()=>{
  const cards = listing(row)
  const filters = {intake:['2027'],currency:'CNY',maxTuition:25000,closing:14,today:date,sort:'az'}
  assert.equal(filterUniversityCards(cards,filters).length,1)
  for (const patch of [{currency:'GBP'},{maxTuition:24999},{closing:13},{intake:['2028']}]) {
    assert.equal(filterUniversityCards(cards,{...filters,...patch}).length,0)
  }
  assert.equal(universityDeadline(cards[0],date),'2026-12-31')
  assert.equal(routeChoices(cards,[],['master'],date).length,0)
  assert.equal(routeChoices(listing({...row,applicant_scope:'domestic_only'}),[],[],date).length,0)
  assert.equal(ExploreProgrammeSchema.safeParse({...row,tuition_waiver:{...offer,admission_batches:['2028-01-01']}}).success,false)
})

test('a conditional tuition waiver leaves living costs unknown, survives saving and advances by batch',()=>{
  const [route] = routeChoices(listing(row),[],['bachelor'],date)
  const lead = startLead(route,'GBP')
  assert.equal(lead.estimate.lines.tuition.cost,'25000')
  assert.equal(lead.estimate.currency,'CNY')
  assert.equal(lead.estimate.years,'4')
  assert.equal(lead.award.title,'First prize')
  const limit = {period:'year',currency:'CNY',amount:'30000',minimum:''}
  assert.equal(costResult(lead.estimate,limit,true).group,'unknown')
  assert.equal(lead.estimate.lines.housing.cost,'')
  assert.equal(leadTiming(lead,date).check.date,'2026-12-31')
  const restored = switchAward(switchAward(lead,null),lead.award)
  assert.equal(restored.estimate.lines.tuition.coverage,'direct')
  const noGrant = switchAward(lead,null)
  assert.equal(noGrant.estimate.lines.tuition.coverage,'unknown')
  const checks = {nextCheck:'Check places',openQuestions:['Campus?']}
  for (const costs of [true,false]) {
    const saved = workspaceSnapshot(lead,checks,false,costs)
    assert.equal(saved.success,true)
    const copy = reopenComparison({snapshot:saved.data},'CNY')
    assert.equal(copy.estimate.lines.tuition.cost,costs?'25000':'')
    assert.equal(copy.route.review.timeZone,'Asia/Shanghai')
    assert.equal(leadTiming(copy,'2027-01-01').check.date,'2027-02-28')
    assert.equal(leadTiming(copy,'2027-05-21').elapsed.length,2)
    assert.equal(routeChanged(copy.route,route),false)
    assert.equal(routeChanged(copy.route,{...route,review:{...route.review,batches:['2027-05-20']}}),true)
  }
})

test('the earlier funding deadline cannot reappear as a general award after it closes',()=>{
  const cards = listing({...row, tuition_waiver:{...offer,admission_batches:[],time_zone:null,
    admission_close:'2027-05-31',award_close:'2027-04-20'}})
  const directory = {awards:[{url:offer.award_url,title:'University scholarship',source_url:row.url}]}
  const [route] = routeChoices(cards,[],[],date)
  assert.equal(leadTiming(startLead(route,'CNY'),date).check.date,'2027-04-20')
  assert.equal(directoryAwards(route,directory,date,row.intake).length,1)
  const [later] = routeChoices(cards,[],[],'2027-04-21')
  assert.equal(startLead(later,'CNY').award,null)
  assert.equal(directoryAwards(later,directory,'2027-04-21',row.intake).length,0)
  assert.equal(routeChoices(cards,[],[],'2027-06-01').length,0)
})

test('Beijing batch and final closing day turn over at midnight in the published zone',()=>{
  const cards=listing(row)
  const midnight=new Date('2026-12-31T16:00:00Z')
  const before=new Date(midnight.getTime()-1)
  const [route]=routeChoices(cards,[],[],before)
  const lead=startLead(route,'CNY')
  for(const [instant, expected] of [[before,'2026-12-31'],[midnight,'2027-02-28']]){
    assert.equal(universityDeadline(cards[0],instant),expected)
    assert.equal(leadTiming(lead,instant).check.date,expected)
  }
  const closed=new Date('2027-05-20T16:00:00Z')
  assert.equal(routeChoices(cards,[],[],closed).length,0)
  assert.equal(universityDeadline(cards[0],closed),null)
  assert.equal(leadTiming(lead,closed).elapsed.length,2)
})

test('advanced filters carry a complete local match into detail, without paging back into unfiltered rows',()=>{
  const {degree} = require('./navigation-catalogue-fixture.cjs')
  const allowed = {...degree,target:{...degree.target,intake:'2027'}}
  const unrelated = {...degree,opportunity_id:'other',target:{...degree.target,intake:'2026'}}
  const raw={...listing(row)[0].match,university:institution,matching_programme_count:120,
    matching_opportunity_ids:[allowed.opportunity_id,unrelated.opportunity_id],
    restricted_opportunity_ids:[allowed.opportunity_id]}
  const [card]=filterUniversityCards(universityCards([raw],[allowed,unrelated]),
    {intake:['2027'],maxTuition:null,closing:0,today:date,sort:'az'})
  assert.equal(card.match.matching_programme_count,2)
  assert.equal(card.match.matching_programmes.length,2)
  assert.equal(card.match.matching_programmes[1].applicant_scope,'restricted')
  assert.deepEqual(card.match.matching_opportunity_ids,[allowed.opportunity_id])
  assert.equal(routeChoices([card],[allowed,unrelated],[],date).length,1)
})

test('an open comparison rolls to the next published batch without losing the draft',async()=>{
  const {browserBundle}=require('./component-loader.cjs')
  const {chromium}=require('playwright')
  const path=require('node:path')
  const bundle=browserBundle(`
    const React=require('react')
    const {createRoot}=require('react-dom/client')
    const {useCatalogueDay}=require('../lib/use-catalogue-day.ts')
    const {FundingSummary}=require('../components/funding-summary.tsx')
    function OpenComparison({lead,limit}){
      const [draft,edit]=React.useState(lead)
      const today=useCatalogueDay()
      return React.createElement(FundingSummary,{leads:[draft],limit,today,active:0,
        exclusions:[''],select(){},remove(){},changeNote:note=>edit({...draft,note})})
    }
    window.mount=props=>createRoot(document.getElementById('root')).render(React.createElement(OpenComparison,props))
  `,path.join(__dirname,'open-comparison-entry.cjs'))
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage({timezoneId:'UTC'})
    page.setDefaultTimeout(5000)
    await page.clock.install({time:new Date('2026-12-31T15:59:30Z')})
    await page.setContent('<html lang="en"><body><div id="root"></div></body></html>')
    await page.addScriptTag({content:bundle.script})
    const [route]=routeChoices(listing(row),[],['bachelor'],date)
    await page.evaluate(props=>window.mount(props),{
      lead:startLead(route,'CNY'), limit:{period:'year',currency:'CNY',amount:'30000',minimum:''},
    })
    const note=page.locator('input[maxlength="240"]')
    await note.fill('Keep my note')
    const first=page.locator('p').filter({hasText:/Next batch|下一批次/}).filter({has:page.locator('strong')})
    assert.match(await first.innerText(),/2026-12-31/)
    await page.clock.fastForward(61000)
    await first.filter({hasText:'2027-02-28'}).waitFor()
    assert.equal(await note.inputValue(),'Keep my note')
  } finally {await browser.close()}
})
