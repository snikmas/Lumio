const assert = require('node:assert/strict')
const {test} = require('node:test')
const F = require('./navigation-catalogue-fixture.cjs')
const {withReviewFixture,button,nav} = require('./review-preview.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip:!origin,timeout:45000}
const mutations = requests => requests.filter(request=>request.method!=='GET')
const frame = page => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
const json = (route,data) => route.fulfill({json:{ok:true,data}})

function cloudFixture({progress=null,failed=false,approved=true}={}) {
  const route = 'synthetic-cloud-only'
  const chat = {session_id:F.chatId,title:'Synthetic retained conversation',route,status:failed?'error':'idle',
    reservation:false,error_code:failed?'provider_timeout':null,pending:failed?['model']:[],
    selected_application_id:F.firstApplication.application.application_id,context_revision:'retained-context',
    cloud_consent:approved,consent_revision:approved?1:0,workflow_selection_required:false,
    workflow_summary:null,workflows:[],preparation:null,actions:failed?[{id:'2a5be909-18bc-4773-8c62-000000000901',operation:'message',state:'pending',result:null}]:[],
    messages:[{id:'synthetic-turn',role:'human',text:'Inspect my retained synthetic shortlist without changing it.'}],
    ...(progress?{turn_progress:progress}:{})}
  return {chat,async intercept(request,url) {
    if(request.request().method()!=='GET')return false
    const path=url.pathname.slice(4)
    if(path==='/bootstrap') {await json(request,{csrf:'synthetic-browser-only',route,mode:'live'});return true}
    if(path==='/settings/ai') {await json(request,{version:1,route,scope:'new_chats_only',choices:[{
      route,provider:'synthetic',provider_label:'Synthetic provider',model:'synthetic',model_label:'Synthetic model',
      reasoning:'high',selectable:true,availability:'available',reason:'',
    }]});return true}
    if(path==='/chats') {await json(request,[{session_id:chat.session_id,title:chat.title,route,status:chat.status,selected_application_id:chat.selected_application_id}]);return true}
    if(path===`/chats/${F.chatId}`) {await json(request,chat);return true}
    if(path===`/chats/${F.chatId}/research-jobs`) {await json(request,F.researchJobList([]));return true}
    return false
  }}
}

function sameCourseApplications() {
  const [a,b,c] = structuredClone([F.firstApplication,F.secondApplication,F.previewApplication])
  b.application.draft.target = {...a.application.draft.target,intake:'September 2028'}
  c.application.draft.target = {...b.application.draft.target}
  c.application.draft.application_kind='scholarship'
  c.application.draft.scholarship_target_id=F.award.opportunity_id
  const award=F.award
  c.application.draft.evidence=award.evidence
  c.application.draft.scholarships=[{scholarship_id:award.opportunity_id,name:award.name,
    applicable_scope:award.catalogue.applicable_scope,evidence_ids:award.evidence.map(e=>e.evidence_id),
    evidence_state:'supported',note:award.scholarship.note,application_url:award.target.candidate_url,
    application_method:award.catalogue.application_method,conditions:award.scholarship.conditions,
    benefits:award.scholarship.benefits.map(benefit=>({...benefit,money:null,period:null})),consideration_state:'unassessed'}]
  for(const record of [a,b,c]) record.journey={...F.journeyRecord(record),
    application_kind:record.application.draft.application_kind,
    scholarship_name:record===c?F.award.name:null}
  return [a,b,c]
}

for(const language of ['en','zh-CN']) test(`Today full labels distinguish the same programme by intake and admission versus funding identity (${language})`,options,async()=>{
  const records=sameCourseApplications()
  const en=language==='en'
  await withReviewFixture(async(page,{requests,reload})=>{
    const select=page.getByRole('combobox',{name:en?'Active application':'当前申请',exact:true})
    const roadmap=page.getByRole('region',{name:en?'Your route':'申请路线',exact:true})
    const home=button(page.getByRole('navigation',{name:en?'Main navigation':'主导航',exact:true}),en?'Home':'首页')
    const hero=page.locator('section[aria-labelledby="home-hero-title"]')
    const names=await select.evaluate(element=>Array.from(element.options,option=>option.label))
    assert.equal(names.length,3)
    assert.match(names[0],en?/MSc Tidal Engineering.*September 2027.*Admission application/:/MSc Tidal Engineering.*2027 年 9 月.*录取申请/)
    assert.match(names[1],en?/MSc Tidal Engineering.*September 2028.*Admission application/:/MSc Tidal Engineering.*2028 年 9 月.*录取申请/)
    assert.match(names[2],en?/MSc Tidal Engineering.*September 2028.*Scholarship application.*Harbour Tuition Discount/:/MSc Tidal Engineering.*2028 年 9 月.*奖学金申请.*Harbour Tuition Discount/)
    for(let index=0;index<records.length;index++) {
      const id=records[index].application.application_id
      await select.selectOption({label:names[index]})
      await reload()
      const label=roadmap.locator('p').filter({hasText:names[index]})
      await label.waitFor()
      assert.equal(await select.inputValue(),id)
      await hero.getByText(names[index],{exact:true}).waitFor()
      await roadmap.getByRole('button',{name:en?/Plan applications/:/规划申请/}).click()
      await hero.getByText(names[index],{exact:true}).waitFor()
      await button(page.locator('#roadmap-tasks'),en?'Open the application':'打开申请').click()
      await page.waitForURL(`**/#applications/records/${id}`)
      await home.click()
      await label.waitFor()
      assert.equal(await select.inputValue(),id)
    }
    await hero.getByText(names[2],{exact:true}).waitFor()
    await button(hero,en?'Continue my application':'继续申请').click()
    await page.waitForURL(`**/#applications/records/${records[2].application.application_id}`)
    await home.click()
    assert.equal(await select.inputValue(),records[2].application.application_id)
    assert.deepEqual(mutations(requests),[])
  },{language,fixture:F.workspaceFixture({applications:records})})
})

test('Today B documents handoff keeps the selected full identity when another application is viewed',options,async()=>{
  const records=sameCourseApplications(), target=records[1].application.application_id
  await withReviewFixture(async(page,{requests})=>{
    await page.getByRole('combobox',{name:'Active application',exact:true}).selectOption(target)
    await button(page.getByRole('region',{name:'Knowledge library'}),'Documents').click()
    await page.waitForURL('**/#documents')
    const destination=page.getByRole('region',{name:'Application to link',exact:true})
    await destination.getByText(/MSc Tidal Engineering.*September 2028.*Admission application/).waitFor()
    const upload=button(page,'Choose file')
    await upload.waitFor()
    assert.equal(await upload.getAttribute('type'),'file')
    assert.ok(await button(page,'Save original locally').isDisabled())
    await button(nav(page),'Home').click()
    assert.equal(await page.getByRole('combobox',{name:'Active application',exact:true}).inputValue(),target)
    assert.deepEqual(mutations(requests),[])
  },{fixture:F.workspaceFixture({applications:records}),storage:{'jingdong-application-id':records[0].application.application_id}})
})

const shortlistStep=page=>page.getByRole('region',{name:'Your route'}).getByRole('button',{name:/Programmes/})
const firstVisit=page=>page.getByRole('region',{name:'Where are you starting from?',exact:true})
const savedReadError=page=>page.getByRole('alert').filter({hasText:'The next action or deadline list may be incomplete.'})

async function assertNoEmptyShortlistPrompt(page) {
  assert.equal(await firstVisit(page).count(),0)
  assert.equal(await page.getByText(/\b0 saved/).count(),0)
  assert.equal(await page.getByText('Nothing saved yet',{exact:true}).count(),0)
  assert.equal(await button(page,'Explore programmes').count(),0)
  assert.equal(await button(page,'Explore universities').count(),0)
}

async function openShortlist(page) {
  const step=shortlistStep(page)
  if(await step.getAttribute('aria-pressed')!=='true')await step.click()
  const review=button(page.locator('#roadmap-tasks'),'Review saved options')
  if(await review.isVisible())await review.click()
  else await button(page.locator('section[aria-labelledby="home-hero-title"]'),'Open Saved').click()
  await page.waitForURL('**/#saved/universities')
  const list=page.getByRole('region',{name:'Saved list',exact:true})
  await list.waitFor()
  return list
}

for(const [name,bookmarks,school] of [
  ['institution-only',[],true],
  ['programme-only',[F.degree],false],
  ['award-only',[F.award],false],
  ['mixed',[F.degree,F.award],true],
]) test(`saved-only Today resumes ${name} leads without creating an application`,options,async()=>{
  const fixture=F.workspaceFixture({bookmarks})
  if(school)fixture.savedUniversities.set(F.institution.university_id,{university_id:F.institution.university_id,saved_at:F.checkedAt})
  await withReviewFixture(async(page,{requests})=>{
    const items=school?[...bookmarks,F.institution]:bookmarks
    await page.getByText(`${items.length} saved ${items.length===1?'option':'options'}`,{exact:true}).waitFor()
    assert.equal(requests.some(({path})=>path==='/catalogue'||path.startsWith('/catalogue/')),false)
    await assertNoEmptyShortlistPrompt(page)
    const list=await openShortlist(page)
    const types=list.getByRole('navigation',{name:'Saved type'})
    assert.equal(await button(types,`All saved ${items.length}`).getAttribute('aria-pressed'),'true')
    for(const item of items)await button(list,item.name).waitFor()
    for(const item of bookmarks) {
      const tab=button(types,item.kind==='programme'?'Courses 1':'Scholarships 1')
      await tab.click()
      assert.equal(await tab.getAttribute('aria-pressed'),'true')
      await button(list,item.name).waitFor()
    }
    assert.deepEqual(mutations(requests),[])
  },{fixture})
})

for(const path of ['/saved','/saved/universities']) test(`Today does not infer empty from unavailable ${path} and retry restores saved work`,options,async()=>{
  const fixture=F.workspaceFixture({bookmarks:path==='/saved'?[F.degree]:[]})
  if(path.endsWith('universities'))fixture.savedUniversities.set(F.institution.university_id,{university_id:F.institution.university_id,saved_at:F.checkedAt})
  fixture.failing.add(path)
  await withReviewFixture(async(page,{requests})=>{
    const alert=savedReadError(page)
    await alert.waitFor()
    await shortlistStep(page).getByText('Saved options unavailable',{exact:true}).waitFor()
    await assertNoEmptyShortlistPrompt(page)
    const reads=()=>requests.filter(request=>request.path===path).length
    const failedReads=reads()
    assert.ok(failedReads>0)
    fixture.failing.delete(path)
    await button(alert,'Try again').click()
    await page.getByText('1 saved option',{exact:true}).waitFor()
    assert.ok(reads()>failedReads)
    await alert.waitFor({state:'hidden'})
    const list=await openShortlist(page)
    await button(list,path==='/saved'?F.degree.name:F.institution.name).waitFor()
    assert.deepEqual(mutations(requests),[])
  },{fixture})
})

test('a known saved programme remains actionable while the institution collection fails',options,async()=>{
  const fixture=F.workspaceFixture({bookmarks:[F.degree]})
  fixture.failing.add('/saved/universities')
  await withReviewFixture(async(page,{requests})=>{
    await savedReadError(page).waitFor()
    await shortlistStep(page).getByText('Saved options unavailable',{exact:true}).waitFor()
    await assertNoEmptyShortlistPrompt(page)
    const list=await openShortlist(page)
    await button(list,F.degree.name).waitFor()
    assert.deepEqual(mutations(requests),[])
  },{fixture})
})

test('held shortlist reads remain loading rather than known-empty until both collections finish',options,async()=>{
  let release,started
  const gate=new Promise(resolve=>{release=resolve}),requested=new Promise(resolve=>{started=resolve})
  try {
    await withReviewFixture(async(page,{requests})=>{
      await requested
      const loading=page.getByRole('status',{name:'Loading roadmap'})
      await loading.waitFor()
      assert.equal(await loading.count(),1)
      assert.equal(await page.locator('#roadmap-tasks').count(),0)
      await assertNoEmptyShortlistPrompt(page)
      release()
      await firstVisit(page).waitFor()
      assert.equal(await loading.count(),0)
      assert.equal(await page.locator('[aria-label="Your route"] ol button').count(),6)
      assert.equal(await shortlistStep(page).getByText('Reading saved options…',{exact:true}).count(),0)
      assert.equal(await shortlistStep(page).getByText('Nothing saved yet',{exact:true}).count(),0)
      await button(firstVisit(page),'Skip').click()
      await firstVisit(page).waitFor({state:'hidden'})
      assert.doesNotMatch(await page.getByRole('main').innerText(),/0 saved|Nothing saved yet/)
      assert.equal(await page.locator('#roadmap-tasks ul li button').count(),3)
      await button(page.locator('section[aria-labelledby="home-hero-title"]'),'Explore programmes').waitFor()
      assert.deepEqual(mutations(requests),[])
    },{intercept:async(route,url)=>{
      if(url.pathname!=='/api/saved/universities')return false
      started();await gate;await json(route,[]);return true
    }})
  } finally {release()}
})

for(const state of ['existing','unknown','fresh']) test(`Route puts ${state==='fresh'?'the starter guide':'the next application action'} before the roadmap for ${state} application state`,options,async()=>{
  const fixture=F.workspaceFixture({applications:state==='fresh'?[]:structuredClone([F.firstApplication,F.secondApplication])})
  if(state==='unknown')fixture.failing.add('/applications')
  await withReviewFixture(async(page,{requests})=>{
    await page.getByRole('heading',{name:'Application plan',exact:true}).waitFor()
    const empty=page.getByText('No applications yet.',{exact:true})
    if(state==='fresh') {
      await empty.waitFor()
      await button(page,'Explore universities').waitFor()
      assert.equal(await page.locator('.plan-row').count(),0)
    } else {
      const target=F.secondApplication.application.application_id
      const row=page.getByRole('article',{name:/MSc Materials Design.*September 2027.*Admission application/})
      await row.waitFor()
      assert.equal(await empty.count(),0)
      assert.equal(await page.locator('.plan-row').count(),2)
      if(state==='unknown') {
        const retry=button(page.getByRole('alert'),'Reload records')
        await retry.waitFor()
        fixture.failing.delete('/applications')
        await retry.click()
        await retry.waitFor({state:'hidden'})
        assert.ok(requests.filter(({path})=>path==='/applications').length>=2)
      }
      await row.getByRole('button',{name:/^View application requirements and documents for/}).click()
      await page.waitForURL(`**/#applications/records/${target}/requirements`)
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Application requirements and sources')
    }
    await button(nav(page),'Home').click()
    const route=page.getByRole('region',{name:'Your route',exact:true})
    const first=state==='fresh'?firstVisit(page):button(page,'Continue my application')
    await first.waitFor()
    await route.waitFor()
    assert.ok((await first.boundingBox()).y < (await route.boundingBox()).y)
    if(state==='fresh') {
      await button(page.locator('#roadmap-tasks'),'Before you start').click()
      await page.getByRole('heading',{name:'Build your application on confirmed facts',exact:true}).waitFor()
    }
    assert.deepEqual(mutations(requests),[])
  },{fixture,hash:'applications/plan'})
})

test('Money tracker distinguishes a saved award, its watch and actual scholarship preparations',options,async()=>{
  const fixture=F.workspaceFixture({applications:structuredClone([F.firstApplication])})
  await withReviewFixture(async(page,{requests})=>{
    await button(nav(page),'Explore').click()
    await button(page.getByRole('navigation',{name:'Explore sections'}),'Scholarships').click()
    const award=page.getByRole('article').filter({has:button(page,F.award.name)})
    await button(award,`Details for ${F.award.name}`).click()
    await button(page.locator('.opportunity-detail'),'Save this item').click()
    await button(page.locator('.opportunity-detail'),'Remove from Saved').waitFor()
    await button(page,'Close scholarship details').click()
    await button(page,'Open tracker').click()
    const leads=page.getByRole('region',{name:'Saved funding leads',exact:true})
    await leads.getByRole('heading',{name:F.award.name,exact:true}).waitFor()
    await leads.getByText('Date unknown — enabling a watch does not schedule a deadline.',{exact:true}).waitFor()
    const watch=button(leads,'Date reminders')
    assert.equal(await watch.getAttribute('aria-pressed'),'false')
    await watch.click()
    await leads.getByRole('button',{name:'Date reminders',exact:true,pressed:true}).waitFor()
    await leads.getByText('Automatic reminders need a published deadline. Saving an award doesn’t submit an application.',{exact:true}).waitFor()
    await page.getByText('No scholarship applications yet.',{exact:true}).waitFor()
    assert.equal(await page.locator('.plan-row').count(),0,'admission plan must not appear as a scholarship application')
    await button(leads,'Open saved funding details').click()
    await page.waitForURL(`**/#saved/universities/opportunity/${F.award.opportunity_id}`)
    await page.locator('.opportunity-detail').getByRole('heading',{name:F.award.name,exact:true}).waitFor()
    assert.deepEqual(mutations(requests).map(({method,path})=>({method,path})),[
      {method:'PUT',path:`/saved/${F.award.opportunity_id}`},
      {method:'PATCH',path:`/deadline-notifications/watch/${F.award.opportunity_id}`},
    ])
    assert.equal(mutations(requests)[1].payload.watch,true)
  },{fixture})
})

async function openWrenPanel(page,en) {
  await page.locator('#workspace-navigation').waitFor({state:'attached'})
  await frame(page)
  const panel=page.locator('#agent-chat-panel')
  if(await panel.getAttribute('aria-hidden')==='true') await button(page,en?'Open Wren':'打开小渡').click()
  await panel.locator('#assistant-input').waitFor()
}

for(const language of ['en','zh-CN']) test(`exact localized Documents Enter uses guarded navigation and arbitrary text searches catalogue (${language})`,options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    const en=language==='en', navigation=page.getByRole('navigation',{name:en?'Main navigation':'主导航',exact:true})
    await button(navigation,en?'Writing':'写作').click()
    const title=page.getByRole('textbox',{name:en?'Draft title':'文稿标题',exact:true})
    await title.fill('Keep this guarded synthetic draft')
    await page.keyboard.press('Control+k')
    const dialog=page.getByRole('dialog',{name:en?'Search workspace':'搜索工作台',exact:true})
    const search=dialog.getByRole('textbox',{name:en?'Search':'搜索',exact:true})
    await search.fill('   ')
    await search.press('Enter');await frame(page)
    assert.equal(await dialog.isVisible(),true)
    assert.equal(new URL(page.url()).hash,'#writing')
    assert.deepEqual(mutations(requests),[])
    await search.fill(en?'  dOcUmEnTs  ':'  文档  ')
    page.once('dialog',notice=>notice.dismiss())
    await search.press('Enter')
    assert.equal(await dialog.isVisible(),true)
    assert.equal(await search.inputValue(),en?'  dOcUmEnTs  ':'  文档  ')
    assert.equal(await title.inputValue(),'Keep this guarded synthetic draft')
    page.once('dialog',notice=>notice.accept())
    await search.press('Enter')
    await dialog.waitFor({state:'hidden'})
    assert.equal(new URL(page.url()).hash,'#documents')
    await page.keyboard.press('Control+k')
    await search.fill(en?'Documents':'文档')
    await button(dialog,en?/^Search the catalogue for.*Documents/:/^搜索大学和项目.*文档/).click()
    await dialog.waitFor({state:'hidden'})
    assert.equal(new URL(page.url()).hash,'#explore/universities')
    assert.equal(await page.getByRole('textbox',{name:en?'Search universities, programmes or cities':'搜索大学、项目或城市',exact:true}).inputValue(),en?'Documents':'文档')
    await page.keyboard.press('Control+k')
    await search.fill('Tideline')
    await search.press('Enter')
    await dialog.waitFor({state:'hidden'})
    assert.equal(new URL(page.url()).hash,'#explore/universities')
    assert.equal(await page.getByRole('textbox',{name:en?'Search universities, programmes or cities':'搜索大学、项目或城市',exact:true}).inputValue(),'Tideline')
    assert.deepEqual(mutations(requests),[])
  },{language,intercept:async(route,url)=>{
    if(url.pathname!=='/api/writing')return false
    await json(route,{entries:[],total_count:0,next_offset:null});return true
  }})
})

for(const entry of ['explore','saved']) test(`directory-only ${entry} requires an explicit exact official link and retains failed entry`,options,async()=>{
  const cloud=cloudFixture()
  const fixture=F.workspaceFixture()
  const school={...F.institution,programme_count:0,award_count:0,programme_directory_url:null,funding_directory_url:null,
    coverage_status:'institution_directory',official_url:'https://directory-fixture.example.invalid/',
    coverage_note:'Institution identity only; admission and eligibility unverified.',gaps:['Exact programme and intake need evidence.']}
  if(entry==='saved')fixture.savedUniversities.set(school.university_id,{university_id:school.university_id,saved_at:F.checkedAt})
  await withReviewFixture(async(page,{requests})=>{
    await button(page,school.name).click()
    await button(page,'Prepare from an official programme link').click()
    const form=page.locator('.preparation-panel'),url=form.getByRole('textbox',{name:'Official programme link',exact:true})
    await url.waitFor()
    assert.equal(await url.inputValue(),'')
    assert.equal(await url.getAttribute('readonly'),null)
    assert.equal(await url.evaluate(element=>element===document.activeElement),true)
    await form.getByText(new RegExp(`Institution navigation context: ${school.name}`)).waitFor()
    const research=button(form,'Research programme requirements')
    await research.click();await frame(page)
    assert.deepEqual(mutations(requests),[])
    await url.fill('not-an-official-url');await research.click();await frame(page)
    assert.deepEqual(mutations(requests),[])
    const exact='https://programme-fixture.example.invalid/2028/msc-tidal'
    await url.fill(exact)
    await form.getByRole('textbox',{name:'Intake',exact:true}).fill('September 2028')
    const result=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/chats/${F.chatId}/research-jobs`&&response.request().method()==='POST')
    await research.click();await result
    await page.getByRole('main').getByRole('alert').filter({hasText:'Synthetic research enqueue unavailable'}).waitFor()
    assert.equal(await url.inputValue(),exact)
    const writes=mutations(requests)
    assert.equal(writes.length,1)
    assert.equal(writes[0].path,`/chats/${F.chatId}/research-jobs`)
    assert.deepEqual(writes[0].payload.request,{source_url:exact,intake:'September 2028',allow_provisional:false})
    assert.equal(Object.hasOwn(writes[0].payload,'opportunity_id'),false)
    assert.equal(cloud.chat.selected_application_id,F.firstApplication.application.application_id)
    await button(page,'Cancel programme-link entry').click()
    assert.equal(await button(page,'Prepare from an official programme link').evaluate(element=>element===document.activeElement),true)
  },{fixture,hash:entry,storage:{'jingdong-chat-id':F.chatId},intercept:async(route,url)=>{
    if(await cloud.intercept(route,url))return true
    const path=url.pathname.slice(4)
    if(path==='/catalogue/universities'){await json(route,[school]);return true}
    if(path==='/catalogue'){await json(route,{entries:[],coverage:'Synthetic institution-only catalogue',updated_at:F.checkedAt,total_count:0,next_offset:null,preparation:{available:true,mode:'live',reason:null},preparation_by_id:{}});return true}
    if(path==='/catalogue/explore'){await json(route,{items:[{university:school,programme_contributed_match:false,matching_programme_count:0,matching_programme_offset:0,matching_programmes:[]}],total:1,offset:0,limit:25,facets:{degrees:[],subjects:[]}});return true}
    if(path===`/chats/${F.chatId}/research-jobs`&&route.request().method()==='POST'){
      await route.fulfill({status:503,json:{ok:false,error:{code:'source_unavailable',message:'Synthetic research enqueue unavailable'}}});return true
    }
    return false
  }})
})

test('Wren Model settings opens Agent preferences and focuses the model section without changing its conversation',options,async()=>{
  const cloud=cloudFixture()
  await withReviewFixture(async(page,{requests})=>{
    await openWrenPanel(page,true)
    const panel=page.locator('#agent-chat-panel')
    await panel.getByText('Inspect my retained synthetic shortlist without changing it.',{exact:true}).waitFor()
    assert.equal(await button(panel,'Model settings').getAttribute('title'),'Synthetic model')
    await button(panel,'Model settings').click()
    assert.equal(new URL(page.url()).hash,'#settings/agent')
    await page.getByRole('heading',{name:'Agent preferences',exact:true}).waitFor()
    await page.waitForFunction(()=>document.activeElement?.id==='settings-models')
    assert.equal(await page.getByRole('combobox',{name:'Default model for new conversations',exact:true}).inputValue(),cloud.chat.route)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),F.chatId)
    assert.deepEqual(mutations(requests),[])
  },{storage:{'jingdong-chat-id':F.chatId},intercept:cloud.intercept})
})

for(const language of ['en','zh-CN'])for(const [name,progress] of [
  ['before any retained tool',{successful_tool_results:0,failed_tool_results:0,unknown_tool_results:0,last_tool:null}],
  ['after a committed tool',{successful_tool_results:1,failed_tool_results:0,unknown_tool_results:0,last_tool:{name:'catalogue_bookmark',outcome:'success'}}],
  ['after a failed tool',{successful_tool_results:0,failed_tool_results:1,unknown_tool_results:0,last_tool:{name:'catalogue_bookmark',outcome:'failed'}}],
  ['with a retained reply',{successful_tool_results:1,failed_tool_results:0,unknown_tool_results:0,last_tool:{name:'catalogue_bookmark',outcome:'success'},final_answer_retained:true}],
  ['with an unconfirmed tool outcome',{successful_tool_results:0,failed_tool_results:0,unknown_tool_results:1,last_tool:{name:'catalogue_bookmark',outcome:'unknown'}}],
]) test(`timeout ${name} retains records and offers direct catalogue fallback without replay (${language})`,options,async()=>{
  const cloud=cloudFixture({failed:true,progress:{current_human_message_id:'synthetic-turn',pending_stage:'model',final_answer_retained:false,...progress}})
  const fixture=F.workspaceFixture({bookmarks:[F.degree],applications:structuredClone([F.firstApplication])})
  fixture.saved.get(F.degree.opportunity_id).note='Retain this committed course note'
  const en=language==='en'
  await withReviewFixture(async(page,{requests,reload})=>{
    await openWrenPanel(page,en)
    const panel=page.locator('#agent-chat-panel'),input=panel.locator('#assistant-input')
    const retained=panel.getByRole('region',{name:en?'Retained turn progress':'本轮已保留进度',exact:true})
    await retained.waitFor()
    const copy=await retained.innerText()
    if(name==='before any retained tool')assert.match(copy,en?/No results.*retained.*request/:/本次请求.*尚未保留结果/)
    else {
      for(const pattern of en?[
        new RegExp(`\\b${progress.successful_tool_results} successful results retained\\b`),
        new RegExp(`\\b${progress.failed_tool_results} failed or cancelled\\b`),
        new RegExp(`\\b${progress.unknown_tool_results} unconfirmed\\b`),
      ]:[
        new RegExp(`成功 ${progress.successful_tool_results}`),
        new RegExp(`失败或取消 ${progress.failed_tool_results}`),
        new RegExp(`未确认 ${progress.unknown_tool_results}`),
      ])assert.match(copy,pattern)
    }
    if(progress.final_answer_retained){
      assert.match(copy,en?/A reply is retained/:/已保留回复/)
      assert.match(copy,en?/reply alone does not confirm.*application was saved.*change completed/:/仅有回复不能确认申请已保存.*变更已完成/)
    }else assert.match(copy,en?/Wren did not finish this reply.*saved work is still available/s:/助手未完成回复.*已保存的工作仍可查看/)
    assert.match(copy,en?/Check retained records, then continue.*Do not repeat a save/s:/请检查保留记录.*核对结果前.*请勿重复保存/s)
    await panel.getByText(en?/^Your request is being checked\./:/^正在核对请求。/).waitFor()
    assert.equal(await retained.locator('details').evaluate(element=>element.open),false)
    assert.equal(await retained.locator('details code').first().isVisible(),false)
    assert.doesNotMatch(copy,/Retained checkpoint:|Provider dispatch|Last retained tool:|已保留检查点：|最后保留的工具：/,'technical diagnostics belong in optional Details, not the default recovery flow')
    await input.fill('Preserve the unsent follow-up draft')
    await button(panel,en?'Check retained records':'检查保留记录').click()
    assert.equal(await input.inputValue(),'Preserve the unsent follow-up draft')
    assert.deepEqual(mutations(requests),[])
    await button(panel,en?'Browse catalogue directly':'直接浏览目录').click()
    await page.getByRole('heading',{name:en?'Universities':'大学',exact:true}).waitFor()
    await page.waitForFunction(()=>document.activeElement?.matches('main input[data-catalogue-search]'))
    const view=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('lumio-catalogue-view:explore')))
    assert.equal(view.query,'Tideline')
    for(const key of ['selected','selectedUniversityId','preparing'])assert.equal(view[key],null)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),F.chatId)
    assert.equal(cloud.chat.cloud_consent,true)
    await openWrenPanel(page,en)
    assert.equal(await input.inputValue(),'Preserve the unsent follow-up draft')
    await button(panel,en?'Minimize Wren':'收起 小渡 助手').click()
    if (await page.locator('.mobile-menu').isVisible()) await button(page,en?'Toggle sidebar':'切换侧栏').click()
    await button(page.getByRole('navigation',{name:en?'Main navigation':'主导航',exact:true}),en?'Open saved':'打开收藏').click()
    await button(page.getByRole('region',{name:en?'Saved list':'收藏列表',exact:true}),F.degree.name).waitFor()
    assert.equal(fixture.saved.get(F.degree.opportunity_id).note,'Retain this committed course note')
    await reload()
    await button(page.getByRole('region',{name:en?'Saved list':'收藏列表',exact:true}),F.degree.name).waitFor()
    assert.equal(fixture.saved.get(F.degree.opportunity_id).note,'Retain this committed course note')
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),F.chatId)
    assert.deepEqual(mutations(requests),[],'inspect, fallback and reload must not resume, regrant, rebind or edit records')
  },{language,width:progress.unknown_tool_results?390:progress.successful_tool_results?710:1600,fixture,storage:{'jingdong-chat-id':F.chatId,'lumio-catalogue-view:explore':JSON.stringify({query:'Tideline',selected:F.degree.opportunity_id,selectedUniversityId:F.institution.university_id,preparing:F.degree.opportunity_id})},intercept:cloud.intercept})
})

for(const language of ['en','zh-CN'])for(const width of [700,701,768,855,856])test(`visible navigation names reach their destinations by keyboard at ${width}px (${language})`,options,async()=>{
  const en=language==='en'
  await withReviewFixture(async(page,{requests})=>{
    const navigation=page.getByRole('navigation',{name:en?'Main navigation':'主导航',exact:true})
    for(const [visible,hash,name=visible] of en?[
      ['Home',''],['Applications','applications/records','My applications'],['Saved','saved','Open saved'],
      ['Writing','writing'],['Explore','explore/universities'],['Profile','profile'],
    ]:[
      ['首页',''],['申请','applications/records','查看我的申请'],['收藏','saved','打开收藏'],
      ['写作','writing'],['探索','explore/universities'],['我的资料','profile'],
    ]) {
      await button(page,en?'Toggle sidebar':'切换侧栏').press('Enter')
      const target=button(navigation,name)
      assert.equal((await target.innerText()).trim(),visible)
      await target.press('Enter')
      await page.waitForURL(url=>url.hash===(hash?'#'+hash:''))
      if(hash==='writing')await page.getByRole('textbox',{name:en?'Draft title':'文稿标题',exact:true}).waitFor()
      if(hash==='applications/records'||hash==='explore/universities'){
        const plan=hash==='applications/records'
        const tabs=page.getByRole('navigation',{name:plan?(en?'Application sections':'申请分区'):(en?'Explore sections':'探索分区')})
        const tab=button(tabs,plan?(en?'Plan':'申请计划'):(en?'Scholarships':'奖学金'))
        await tab.press('Enter')
        assert.equal(await tab.getAttribute('aria-current'),'page')
        await page.waitForURL(plan?'**/#applications/plan':'**/#explore/scholarships')
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    }
    assert.deepEqual(mutations(requests),[])
  },{language,width,intercept:async(route,url)=>{
    if(url.pathname!=='/api/writing')return false
    await json(route,{entries:[],total_count:0,next_offset:null});return true
  }})
})

for(const width of [320,390,1600]) test(`Review exposes setup before sample guidance and opens Writing from History at ${width}px`,options,async()=>withReviewFixture(async(page,{requests})=>{
  await page.getByText('Example guidance · these perspectives have not reviewed your profile.',{exact:true}).waitFor()
  const setup=page.locator('#review-assessment-controls > summary')
  await setup.getByText('Set up review',{exact:true}).waitFor()
  const bounds=await setup.boundingBox(),readers=await page.getByRole('tablist',{name:'Review perspectives'}).boundingBox()
  assert.ok(bounds.y+bounds.height<=readers.y)
  assert.ok(bounds.y>=0&&bounds.y+bounds.height<=1000,'real next action must not require scrolling past example guidance')
  await button(page.getByRole('navigation',{name:'Review sections'}),'History').press('Enter')
  await page.getByText('No assessments recorded.',{exact:true}).waitFor()
  await button(page,'Open writing workspace').press('Enter')
  assert.equal(new URL(page.url()).hash,'#writing')
  await page.getByRole('textbox',{name:'Draft title',exact:true}).waitFor()
  assert.deepEqual(mutations(requests),[])
},{width,hash:'review',intercept:async(route,url)=>{
  if(!['/api/assessments','/api/writing'].includes(url.pathname))return false
  await json(route,{entries:[],total_count:0,next_offset:null});return true
}}))

for(const width of [390,1600]) test(`direct catalogue recovery respects dirty Writing guard and preserves the current chat at ${width}px`,options,async()=>{
  const cloud=cloudFixture({failed:true})
  await withReviewFixture(async(page,{requests})=>{
    const title=page.getByRole('textbox',{name:'Draft title',exact:true})
    await title.fill('Retain this unsaved synthetic title')
    await openWrenPanel(page,true)
    const panel=page.locator('#agent-chat-panel'),input=panel.locator('#assistant-input')
    await input.fill('Retain this conversation draft too')
    page.once('dialog',dialog=>dialog.dismiss())
    await button(panel,'Browse catalogue directly').click()
    assert.equal(await panel.getAttribute('aria-hidden'),'false')
    assert.equal(new URL(page.url()).hash,'#writing')
    assert.equal(await title.inputValue(),'Retain this unsaved synthetic title')
    assert.equal(await input.inputValue(),'Retain this conversation draft too')
    page.once('dialog',dialog=>dialog.accept())
    await button(panel,'Browse catalogue directly').click()
    await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
    assert.equal(await panel.getAttribute('aria-hidden'),'false')
    assert.equal(await panel.getAttribute('aria-modal'),null)
    await page.waitForFunction(()=>document.activeElement?.matches('main input[data-catalogue-search]'))
    assert.equal(await input.inputValue(),'Retain this conversation draft too')
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id')),F.chatId)
    assert.equal(cloud.chat.cloud_consent,true)
    assert.deepEqual(mutations(requests),[])
  },{width,hash:'writing',storage:{'jingdong-chat-id':F.chatId},intercept:async(route,url)=>{
    if(await cloud.intercept(route,url))return true
    if(url.pathname!=='/api/writing')return false
    await json(route,{entries:[],total_count:0,next_offset:null});return true
  }})
})

function fundingMatrix({empty=false}={}) {
  const id=number=>`2a5be909-18bc-4773-8c62-${String(number).padStart(12,'0')}`
  const awards=['Dated harbour award','Undated harbour award','Retained harbour award'].map((name,index)=>{
    const item=structuredClone(F.award),source=`https://funding-fixture.example.invalid/call/${index}`
    Object.assign(item,{opportunity_id:id(940+index),name})
    item.target={...item.target,candidate_url:source}
    item.evidence=[{...item.evidence[0],evidence_id:id(950+index),url:source,excerpt:`Synthetic public source for ${name}`}]
    item.catalogue={...item.catalogue,applicable_scope:'Named award intake only',deadlines:index===1?[]:[{
      event:'funding_application',evidence_state:'supported',
      label:'Closing date',source_text:`Synthetic sourced closing date for ${name}`,
      date:index===0?'2099-06-15':'2099-06-17',time:index===0?'17:00':'09:00',
      timezone:index===0?'Europe/London':null,applicable_scope:'Named award intake only',evidence_ids:[id(950+index)],
    }]}
    return item
  })
  const [dated,undated,retained]=awards
  retained.catalogue.requirements=[
    {requirement_id:id(961),text:'Retained transcript certification rule',document_kind:'transcript',evidence_ids:[id(952)]},
    {requirement_id:id(962),text:'Retained award eligibility question',document_kind:null,evidence_ids:[id(952)]},
  ]
  const records=empty?[]:structuredClone([F.firstApplication,F.secondApplication])
  if(records.length){
    records[0].application.draft.next_action.description='Prepare the admission record only'
    const draft=records[1].application.draft
    draft.target={...records[0].application.draft.target,intake:'September 2028'}
    draft.application_kind='scholarship'
    draft.scholarship_target_id=dated.opportunity_id
    draft.scholarships=[{...dated.scholarship,scholarship_id:dated.opportunity_id,name:dated.name,
      consideration_state:'unknown',evidence_state:'supported',evidence_ids:[id(950)]}]
    draft.next_action.description='Check the named award intake separately'
    for(const detail of records)detail.journey={...F.journeyRecord(detail),
      application_kind:detail.application.draft.application_kind,
      scholarship_name:detail===records[1]?dated.name:null}
  }
  const fixture=F.workspaceFixture({bookmarks:empty?[]:awards,applications:records})
  if(!empty)Object.assign(fixture.saved.get(retained.opportunity_id),{current:null,stale:true,note:'Keep this retained funding note'})
  const preparation={funding_preparation_id:id(970),revision:4,snapshot:retained,
    handoff_url:retained.target.candidate_url,reviewed_requirement_ids:[id(961)],document_links:[]}
  const state={fixture,awards,records,preparation,readFailures:new Set(),holds:new Map(),
    watched:new Set(empty?[]:[dated.opportunity_id,retained.opportunity_id]),watchFailures:0,onRead:()=>{}}
  const preparations=()=>empty?[]:[{opportunity_id:retained.opportunity_id,name:retained.name,
    intake:retained.target.intake,catalogue_present:false}]
  const inbox=()=>({items:state.watched.has(retained.opportunity_id)?[{
    id:id(980),event:'funding_application',kind:'source_review',due_at:'2099-06-17T09:00:00Z',
    source_calendar_timezone:null,source_url:retained.target.candidate_url,title:retained.name,
    read:true,presentation_allowed:true,days_remaining:null,application_id:null,saved_id:retained.opportunity_id,funding_opportunity_id:null,
  }]:[],unread_count:0,watched_saved_ids:[...state.watched],quiet_now:false,
    settings:{timezone:'UTC',quiet_hours_start:null,quiet_hours_end:null,urgent_override:false}})
  const reads=new Set(['/saved','/plan','/funding-preparations',`/funding-preparations/${retained.opportunity_id}`,'/deadline-notifications'])
  state.intercept=async(route,url)=>{
    const path=url.pathname.slice(4),request=route.request()
    const fail=message=>route.fulfill({status:503,json:{ok:false,error:{code:'synthetic_funding_unavailable',message}}})
    if(request.method()==='GET'&&reads.has(path)){
      state.onRead(path)
      if(state.holds.has(path))await state.holds.get(path)
      if(state.readFailures.has(path)){await fail(`Synthetic funding read unavailable: ${path}`);return true}
      if(path==='/saved')await json(route,[...fixture.saved.values()])
      else if(path==='/plan')await json(route,records.map(({application})=>({
        application_id:application.application_id,version:application.version,target:application.draft.target,
        application_kind:application.draft.application_kind,scholarship_name:application.draft.application_kind==='scholarship'?dated.name:null,
        deadline:'2099-06-15T16:00:00Z',deadline_timezone:'Europe/London',deadline_needs_review:false,deadline_source_needs_review:false,
        deadline_source:dated.target.candidate_url,next_action:application.draft.next_action,blocker_count:0,
      })))
      else if(path==='/funding-preparations')await json(route,preparations())
      else if(path==='/deadline-notifications')await json(route,inbox())
      else await json(route,{available:false,catalogue_present:false,source_status:'unavailable',handoff_url:null,record:preparation})
      return true
    }
    const watch=path.match(/^\/deadline-notifications\/watch\/([\da-f-]+)$/)
    if(request.method()==='PATCH'&&watch&&awards.some(item=>item.opportunity_id===watch[1])){
      const payload=request.postDataJSON()
      assert.deepEqual(Object.keys(payload),['watch'])
      assert.equal(typeof payload.watch,'boolean')
      if(state.watchFailures){state.watchFailures--;await fail('Synthetic reminder write unavailable');return true}
      if(payload.watch)state.watched.add(watch[1])
      else state.watched.delete(watch[1])
      await json(route,inbox())
      return true
    }
    return false
  }
  state.surface={fixture,hash:'explore/tracker',storage:{'lumio-catalogue-view:explore':JSON.stringify({tab:'scholarships'})},intercept:state.intercept}
  return state
}

const fundingLead=(page,item)=>page.getByRole('region',{name:'Saved funding leads',exact:true})
  .getByRole('article').filter({has:page.getByRole('heading',{name:item.name,exact:true})})

for(const language of ['en','zh-CN'])test(`funding matrix separates sourced dates, retained leads, scholarship applications and preparation records (${language})`,options,async()=>{
  const state=fundingMatrix(),[dated,undated,retained]=state.awards,en=language==='en'
  const english=require('../lib/messages.en.json'),copy=value=>en?english[value]||value:value
  await withReviewFixture(async(page,{requests})=>{
    const leads=page.getByRole('region',{name:en?'Saved funding leads':'已收藏的资助线索',exact:true})
    const card=item=>leads.getByRole('article').filter({has:page.getByRole('heading',{name:item.name,exact:true})})
    await leads.getByText(en?'Automatic reminders need a published deadline. Saving an award doesn’t submit an application.':'公布截止日期后才能收到自动提醒。收藏奖学金不会提交申请。',{exact:true}).waitFor()
    await card(dated).getByText(en?'Check eligibility and intake.':'请核实申请资格和入学批次。',{exact:true}).waitFor()
    const prefix=en?'Funding deadline ':'资助申请截止日 '
    assert.equal(await card(dated).locator('time[datetime="2099-06-15"]').innerText(),'2099-06-15')
    await card(dated).getByText(prefix+'2099-06-15 17:00 · Europe/London',{exact:true}).waitFor()
    await card(dated).getByText(dated.catalogue.deadlines[0].source_text,{exact:true}).waitFor()
    await card(undated).getByText(en?'Date unknown — enabling a watch does not schedule a deadline.':'日期未知 — 开启关注不代表已安排截止提醒。',{exact:true}).waitFor()
    await card(retained).getByText(prefix+'2099-06-17 09:00 · '+(en?'Source time zone unconfirmed':'来源时区待核实'),{exact:true}).waitFor()
    await card(retained).getByText(en?/Retained bookmark snapshot.*current source information is unavailable or changed/:/已保留的收藏快照.*最新来源不可用或已变化/).waitFor()
    assert.equal(await button(card(dated),copy('日期提醒')).getAttribute('aria-pressed'),'true')
    assert.equal(await button(card(undated),copy('日期提醒')).getAttribute('aria-pressed'),'false')
    await card(retained).getByText(new RegExp(copy('上次记录日期，需复核'))).waitFor()
    assert.equal(await card(retained).getByRole('link',{name:copy('日期来源'),exact:true}).getAttribute('href'),retained.target.candidate_url)
    const plan=page.locator('.plan-row')
    await plan.getByText('Check the named award intake separately',{exact:true}).waitFor()
    assert.equal(await plan.count(),1,'admission and funding application must not be merged')
    assert.match(await plan.getAttribute('aria-label'),en?/September 2028.*Scholarship application.*Dated harbour award/:/2028 年 9 月.*奖学金申请.*Dated harbour award/)
    assert.equal(await page.getByText('Prepare the admission record only',{exact:true}).count(),0)
    const retainedPreparations=page.getByRole('region',{name:copy('资助申请准备记录'),exact:true})
    const opener=button(retainedPreparations,new RegExp(`^${retained.name}`))
    await opener.waitFor()
    await retainedPreparations.getByText(copy('已从目录撤下'),{exact:true}).waitFor()
    await opener.click()
    const preparation=page.getByRole('region',{name:copy('资助申请准备'),exact:true})
    await preparation.getByText(state.preparation.funding_preparation_id,{exact:true}).waitFor()
    await preparation.getByText(/1 \/ 2/).waitFor()
    const transcript=preparation.getByRole('checkbox',{name:'Retained transcript certification rule',exact:true})
    assert.equal(await transcript.isChecked(),true)
    assert.equal(await transcript.isDisabled(),true)
    assert.equal(await preparation.getByRole('checkbox',{name:'Retained award eligibility question',exact:true}).isDisabled(),true)
    assert.equal(await preparation.getByRole('button',{name:copy('打开官方申请公告（新标签页）'),exact:true}).count(),0)
    for(const link of await preparation.getByRole('link',{name:new RegExp(`^${copy('官方来源')}`)}).all())assert.equal(await link.getAttribute('href'),retained.target.candidate_url)
    assert.deepEqual(mutations(requests),[],'reading retained sources and preparations must not refresh, recreate or link records')
    const response=page.waitForResponse(result=>new URL(result.url()).pathname===`/api/deadline-notifications/watch/${undated.opportunity_id}`&&result.request().method()==='PATCH')
    await button(card(undated),copy('日期提醒')).click()
    await response
    await card(undated).getByRole('status').getByText(copy('已开启。仅提醒有来源的开放和截止日期。'),{exact:true}).waitFor()
    assert.equal(state.watched.has(undated.opportunity_id),true)
    await card(undated).getByText(en?'Date unknown — enabling a watch does not schedule a deadline.':'日期未知 — 开启关注不代表已安排截止提醒。',{exact:true}).waitFor()
    assert.deepEqual(mutations(requests).map(({method,path,payload})=>({method,path,payload})),[
      {method:'PATCH',path:`/deadline-notifications/watch/${undated.opportunity_id}`,payload:{watch:true}},
    ])
    assert.equal(state.preparation.revision,4)
    assert.equal(state.fixture.saved.get(retained.opportunity_id).note,'Keep this retained funding note')
    await plan.getByRole('button',{name:en?/^View application requirements and documents for/:/^查看申请要求与材料/}).click()
    assert.equal(new URL(page.url()).hash,`#applications/records/${state.records[1].application.application_id}`)
    assert.equal(mutations(requests).length,1)
  },{...state.surface,language})
})

for(const [path,retry,loading] of [
  ['/saved','Retry saved funding','Loading saved funding…'],
  ['/plan','Reload plan','Loading plan…'],
  ['/funding-preparations','Reload funding records',null],
  ['/deadline-notifications','Reload date reminders','Loading date reminders…'],
])test(`funding matrix keeps ${path} unknown through a held read and failure until explicit retry`,options,async()=>{
  const state=fundingMatrix()
  let release,signal
  const gate=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{signal=resolve})
  state.holds.set(path,gate);state.readFailures.add(path)
  state.onRead=read=>{if(read===path)signal()}
  try{
    await withReviewFixture(async(page,{requests})=>{
      await started
      if(loading)await page.getByText(loading,{exact:true}).first().waitFor()
      if(path==='/saved')assert.equal(await page.getByText('No saved funding leads yet.',{exact:true}).count(),0)
      if(path==='/plan')assert.equal(await page.getByText(/^No scholarship applications yet\./).count(),0)
      if(path==='/funding-preparations')await fundingLead(page,state.awards[0]).getByRole('heading',{name:state.awards[0].name,exact:true}).waitFor()
      assert.deepEqual(mutations(requests),[])
      release()
      await button(page,retry).first().waitFor()
      if(path==='/saved')assert.equal(await page.getByText('No saved funding leads yet.',{exact:true}).count(),0)
      if(path==='/plan')assert.equal(await page.getByText(/^No scholarship applications yet\./).count(),0)
      state.holds.delete(path);state.readFailures.delete(path)
      await button(page,retry).first().click()
      if(path==='/saved')await fundingLead(page,state.awards[0]).getByRole('heading',{name:state.awards[0].name,exact:true}).waitFor()
      if(path==='/plan')await page.locator('.plan-row').getByText('Check the named award intake separately',{exact:true}).waitFor()
      if(path==='/funding-preparations')await page.getByRole('region',{name:'Funding preparation records',exact:true}).getByRole('button',{name:new RegExp(`^${state.awards[2].name}`)}).waitFor()
      if(path==='/deadline-notifications')await fundingLead(page,state.awards[0]).getByRole('button',{name:'Date reminders',exact:true}).waitFor()
      assert.deepEqual(mutations(requests),[])
    },state.surface)
  }finally{release()}
})

test('funding matrix retains known leads, plans and preparations when refresh fails independently',options,async()=>{
  const state=fundingMatrix()
  await withReviewFixture(async(page,{requests})=>{
    await fundingLead(page,state.awards[0]).getByRole('heading',{name:state.awards[0].name,exact:true}).waitFor()
    await page.locator('.plan-row').waitFor()
    await page.getByRole('region',{name:'Funding preparation records',exact:true}).waitFor()
    for(const path of ['/saved','/plan','/funding-preparations'])state.readFailures.add(path)
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await page.getByText('Could not read saved funding. Showing the last retained shortlist.',{exact:true}).waitFor()
    await button(page,'Reload plan').waitFor()
    await button(page,'Reload funding records').waitFor()
    await fundingLead(page,state.awards[0]).getByRole('heading',{name:state.awards[0].name,exact:true}).waitFor()
    assert.equal(await page.locator('.plan-row').count(),1)
    await page.getByRole('region',{name:'Funding preparation records',exact:true}).getByRole('button',{name:new RegExp(`^${state.awards[2].name}`)}).waitFor()
    state.readFailures.clear()
    for(const retry of ['Retry saved funding','Reload plan','Reload funding records'])await button(page,retry).click()
    await button(page,'Retry saved funding').waitFor({state:'hidden'})
    await button(page,'Reload plan').waitFor({state:'hidden'})
    await button(page,'Reload funding records').waitFor({state:'hidden'})
    assert.deepEqual(mutations(requests),[])
  },state.surface)
})

test('funding matrix confirms independent empty collections without creating an application',options,async()=>{
  const state=fundingMatrix({empty:true})
  await withReviewFixture(async(page,{requests})=>{
    await page.getByText('No saved funding leads yet.',{exact:true}).waitFor()
    await page.getByText(/^No scholarship applications yet\./).waitFor()
    assert.equal(await page.locator('.plan-row').count(),0)
    assert.equal(await page.getByRole('region',{name:'Funding preparation records',exact:true}).count(),0)
    assert.equal(await button(page,'Date reminders').count(),0)
    await button(page.getByRole('region',{name:'Saved funding leads',exact:true}),'Find scholarships').click()
    await page.getByRole('heading',{name:'Scholarships',exact:true}).waitFor()
    assert.deepEqual(mutations(requests),[])
  },state.surface)
})

test('funding matrix failed reminder update retains prior status and only explicit retry changes it',options,async()=>{
  const state=fundingMatrix(),dated=state.awards[0]
  state.watchFailures=1
  await withReviewFixture(async(page,{requests})=>{
    const card=fundingLead(page,dated),watch=button(card,'Date reminders')
    await watch.waitFor()
    assert.equal(await watch.getAttribute('aria-pressed'),'true')
    await watch.click()
    await card.getByRole('alert').waitFor()
    assert.equal(await watch.getAttribute('aria-pressed'),'true')
    assert.equal(state.watched.has(dated.opportunity_id),true)
    assert.equal(mutations(requests).length,1)
    const response=page.waitForResponse(result=>new URL(result.url()).pathname===`/api/deadline-notifications/watch/${dated.opportunity_id}`&&result.request().method()==='PATCH')
    await watch.click();await response
    await card.getByText('Date reminders are off.',{exact:true}).waitFor()
    assert.equal(await watch.getAttribute('aria-pressed'),'false')
    assert.equal(state.watched.has(dated.opportunity_id),false)
    assert.deepEqual(mutations(requests).map(({method,path,payload})=>({method,path,payload})),Array.from({length:2},()=>({
      method:'PATCH',path:`/deadline-notifications/watch/${dated.opportunity_id}`,payload:{watch:false},
    })))
    assert.equal(state.records.length,2)
    assert.equal(state.preparation.revision,4)
  },state.surface)
})
