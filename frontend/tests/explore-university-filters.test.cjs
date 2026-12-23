const {test} = require('node:test')
const assert = require('node:assert/strict')
const {render} = require('./component-loader.cjs')
const {annualTuition,filterUniversityCards,universityCards,universityDeadline} = require('../lib/explore-university-filters.ts')
const {PenUniversities} = require('../components/pen-universities.tsx')
const F = require('./navigation-catalogue-fixture.cjs')
const filters = {intake:[],maxTuition:null,currency:'GBP',closing:0,withinBudget:false,budget:null,sort:'az',today:'2026-12-12'}
const fee = (currency,amount,period='academic_year') => ({description:'Tuition',money:{currency,amount},period,note:''})
const entry = (id, costs, intake='September 2027') => ({...F.degree,opportunity_id:id,fees:costs,target:{...F.degree.target,intake},catalogue:{...F.degree.catalogue,costs:[]}})
const group = (id,name) => ({university:{...F.institution,university_id:id,name},matching_programmes:[],matching_programme_count:0,programme_contributed_match:false})

test('annual tuition compares recorded currency and period and retains zero fees', () => {
  const row = entry('one',[fee('EUR','100'),fee('GBP','200','semester'),fee('GBP','0'),fee('GBP',null),fee('GBP','no')])
  assert.deepEqual(annualTuition(row),[{currency:'EUR',amount:'100'},{currency:'GBP',amount:'0'}])
  const cards = universityCards([group(F.institution.university_id,'North')],[row])
  assert.equal(filterUniversityCards(cards,{...filters,maxTuition:50}).length,1)
  assert.equal(filterUniversityCards(cards,{...filters,maxTuition:50,currency:'EUR'}).length,0)
  assert.equal(filterUniversityCards(cards,{...filters,withinBudget:true,budget:{amount:500,currency:'USD',period:'year'}}).length,0)
  assert.equal(filterUniversityCards(cards,{...filters,withinBudget:true,budget:{amount:500,currency:'GBP',period:'month'}}).length,0)
})

test('programme filters cannot combine intake and tuition facts from different routes or scholarship rows', () => {
  const one=entry('one',[fee('GBP','500')],'2027'), two=entry('two',[fee('GBP','100')],'2028')
  const award={...entry('award',[fee('GBP','1')],'2027'),kind:'scholarship'}
  const match={...group(F.institution.university_id,'North'),programme_contributed_match:true,matching_opportunity_ids:['one','two'],matching_programmes:[]}
  const cards=universityCards([match],[one,two,award])
  assert.deepEqual(cards[0].entries.map(row=>row.opportunity_id),['one','two'])
  assert.equal(filterUniversityCards(cards,{...filters,intake:['2027'],maxTuition:200}).length,0)
  assert.equal(filterUniversityCards(cards,{...filters,intake:['2028'],maxTuition:200}).length,1)
  assert.equal(universityCards([{...match,matching_opportunity_ids:['two']}],[one,two])[0].entries.length,1)
})

test('university shelf orders the full set before slicing and shows the filtered global count', () => {
  const matches=Array.from({length:30},(_,i)=>group(`u${i}`,`University ${String(29-i).padStart(2,'0')}`))
  const entries=matches.map((match,i)=>({...entry(`p${i}`,[fee('GBP',String(i*100))]),university_id:match.university.university_id}))
  const cards=universityCards(matches,entries)
  assert.equal(filterUniversityCards(cards,filters)[0].university.name,'University 00')
  assert.equal(filterUniversityCards(cards,{...filters,maxTuition:200}).length,3)
  const view={query:'',degree:'',country:'',subject:'',language:'',intake:''}
  const html=render(PenUniversities,{matches,entries,total:999,view,update:()=>{},countries:[],onOpenUniversity:()=>{},renderBookmark:()=>null,loading:false,error:false,onRetry:()=>{},intent:null,pagination:{offset:24,limit:24,go:()=>{}}})
  assert.match(html,/>30 universities</)
  assert.doesNotMatch(html,/999 universities/)
  assert.equal((html.match(/<article/g)||[]).length,6)
  assert.match(html,/University 24/)
  assert.doesNotMatch(html,/University 00/)
})

test('closing order uses sourced live programme dates globally and puts expired or unknown dates last',()=> {
  const matches=[group('old','Expired'),group('late','Later'),group('near','Soon'),group('unknown','Unknown')]
  const entries=matches.map((match,i)=>{
    const row={...entry(`p${i}`,[]),university_id:match.university.university_id,evidence:[{evidence_id:'source'}]}
    row.catalogue.applicable_scope='September 2027'
    row.catalogue.deadlines=[{date:['2026-01-01','2027-01-10','2026-12-20','2026-12-21'][i],evidence_ids:i===3?[]:['source'],
      event:'application',evidence_state:'supported',applicable_scope:row.catalogue.applicable_scope}]
    return row
  })
  const cards=universityCards(matches,entries)
  assert.equal(universityDeadline(cards[0],filters.today),null)
  assert.deepEqual(filterUniversityCards(cards,{...filters,sort:'close'}).map(card=>card.university.name),['Soon','Later','Expired','Unknown'])
  assert.deepEqual(filterUniversityCards(cards,{...filters,closing:10}).map(card=>card.university.name),['Soon'])
})

test('university transport collects all server pages and preserves every programme filter', async t => {
  const oldFetch=global.fetch, requests=[]
  t.after(()=>{global.fetch=oldFetch})
  global.fetch=async url=> {
    if(url==='/api/bootstrap') return Response.json({ok:true,data:{csrf:'synthetic',route:'fixture',mode:'fixture'}})
    const params=new URL(url,'http://fixture.invalid').searchParams
    requests.push(params)
    const offset=Number(params.get('offset'))
    return Response.json({ok:true,data:{items:[group(`u${offset}`,`University ${offset}`)],total:201,offset,limit:100,facets:{degrees:[],subjects:[],languages:['english','german']},coverage:{complete:offset===0,unavailable_sources:offset===0?[]:[{university_id:'failed',university_name:'Synthetic University',directory:'programmes'}]}}})
  }
  delete require.cache[require.resolve('../lib/workspace-api.ts')]
  delete require.cache[require.resolve('../lib/read-university-results.ts')]
  const {readUniversityResults}=require('../lib/read-university-results.ts')
  const results=await readUniversityResults('tab=universities&offset=24&limit=24&country=China,Canada&degree=master,phd&subject=CS&language=english')
  assert.equal(results.items.length,3)
  assert.deepEqual(results.facets.languages,['english','german'])
  assert.deepEqual(results.coverage,{complete:false,unavailable_sources:[{university_id:'failed',university_name:'Synthetic University',directory:'programmes'}]})
  assert.deepEqual(requests.map(params=>params.get('offset')),['0','100','200'])
  for(const params of requests) {
    assert.equal(params.get('country'),'China,Canada')
    assert.equal(params.get('degree'),'master,phd')
    assert.equal(params.get('subject'),'CS')
    assert.equal(params.get('language'),'english')
  }
})

test('subject labels containing punctuation remain a single selected facet',()=>{
  const {subjectChoices}=require('../lib/explore-university-filters.ts')
  const value='Arts, Humanities and Social Sciences'
  assert.deepEqual(subjectChoices(value,[value]),[value])
  assert.deepEqual(subjectChoices(value+'|History',[value,'History']),[value,'History'])
})

test('matching keeps the alphabetical default and prioritises a named institution in text search', () => {
  const ordinary=group('a','Alpine University')
  const route={...group('z','Zenith University'),matching_programmes:[{
    name:'Engineering',levels:['master'],opportunity_id:null,preparation_route:'example',
  }]}
  const cards=universityCards([ordinary,route],[])
  assert.equal(filterUniversityCards(cards,{...filters,sort:'match'})[0].university.name,'Alpine University')
  assert.equal(filterUniversityCards(cards,{...filters,sort:'match',query:'Zenith'})[0].university.name,'Zenith University')
  assert.equal(filterUniversityCards(cards,{...filters,sort:'az'})[0].university.name,'Alpine University')
})

test('tuition sorting uses only the displayed programme in the chosen currency and keeps unknown fees last', () => {
  const matches=[group('a','Alpha'),group('b','Beta'),group('c','Charlie'),group('d','Delta'),{
    ...group('e','Echo'),programme_contributed_match:true,matching_opportunity_ids:['hidden','shown'],
    matching_programmes:[{name:'Coastal studies',levels:['bachelor'],opportunity_id:'shown'}],
  }]
  const rows=[['a','a','GBP','1100'],['b','b','GBP','0'],['c','c','USD','10'],['e','hidden','GBP','100'],['e','shown','GBP','1200']]
    .map(([university_id,id,currency,amount])=>({...entry(id,[fee(currency,amount)]),university_id}))
  const cards=universityCards(matches,rows)
  const order=sort=>filterUniversityCards(cards,{...filters,sort}).map(card=>card.university.name)
  assert.deepEqual(order('tuition-asc'),['Beta','Alpha','Echo','Charlie','Delta'])
  assert.deepEqual(order('tuition-desc'),['Echo','Alpha','Beta','Charlie','Delta'])
})

test('independent programmes remain separate from university counts and respect the intake filter', () => {
  const row={...entry('joint',[fee('GBP','4200')]),university_id:null,name:'Joint engineering programme'}
  const matches=[{university:null,matching_programmes:[{name:row.name,opportunity_id:'joint',levels:['master']}],
    matching_programme_count:1,programme_contributed_match:true}]
  const view={query:'',degree:'',country:'',subject:'',language:'',intake:''}
  const html=intake=>render(PenUniversities,{matches,entries:[row],total:1,view:{...view,intake},update(){},countries:[],
    onOpenUniversity(){},onOpenProgramme(){},renderBookmark(){},loading:false,error:false,onRetry(){},
    intent:null,pagination:{offset:0,limit:24,go(){}}})
  assert.match(html('2027'),/Joint engineering programme/)
  assert.doesNotMatch(html('2027'),/1 university|No university matches/)
  assert.doesNotMatch(html('2028'),/Joint engineering programme/)
})

test('Closing soon sorts by the programme date shown on each card', () => {
  const matches = [{
    ...group('a','Alpha'), programme_contributed_match:true, matching_opportunity_ids:['hidden','shown'],
    matching_programmes:[{name:'Coastal studies',levels:['bachelor'],opportunity_id:'shown'}],
  },group('b','Beta')]
  const rows = [['a','hidden','2027-01-01'],['a','shown','2027-01-30'],['b','other','2027-01-10']]
    .map(([university_id,id,date])=>{
      const row={...entry(id,[]),university_id,evidence:[{evidence_id:'source'}]}
      row.catalogue.applicable_scope='September 2027'
      row.catalogue.deadlines=[{date,evidence_ids:['source'],event:'application',evidence_state:'supported',applicable_scope:row.catalogue.applicable_scope}]
      return row
    })
  const cards = universityCards(matches,rows)
  assert.equal(universityDeadline(cards[0],filters.today),'2027-01-01')
  assert.deepEqual(filterUniversityCards(cards,{...filters,sort:'close'}).map(card=>card.university.name),['Beta','Alpha'])
})
