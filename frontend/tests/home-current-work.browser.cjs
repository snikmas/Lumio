const assert = require('node:assert/strict')
const {test} = require('node:test')
const F = require('./navigation-catalogue-fixture.cjs')
const {withReviewFixture,button,nav} = require('./review-preview.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip:!origin,timeout:45000}

function applications() {
  const [north,east] = structuredClone([F.firstApplication,F.secondApplication])
  Object.assign(north.application.draft.target,{institution:'Northbridge',programme:'MSc Data Science'})
  north.journey = {...F.journeyRecord(north),stage:'waiting',
    submission:{state:'institution_acknowledged',receipt:'Northbridge receipt NB-41',recorded_at:F.checkedAt}}
  Object.assign(east.application.draft.target,{institution:'Eastport',programme:'MSc Computing',intake:'September 2028'})
  east.application.draft.requirements = ['Degree certificate','English test result','Transcript'].map((text,index) =>
    ({requirement_id:`2a5be909-18bc-4773-8c62-00000000060${index}`,text,evidence_ids:[],evidence_state:'supported'}))
  east.journey = F.journeyRecord(east)
  east.journey.requirements.slice(0,2).forEach(item => {item.complete=true})
  east.journey.tasks = east.journey.tasks.slice(2)
  return [north,east]
}

for (const width of [320,1600]) test(`Home resumes the selected application's exact requirement across reload at ${width}px`,options,async () => {
  const [north,east] = applications()
  await withReviewFixture(async (page,{requests,reload}) => {
    const select = page.getByRole('combobox',{name:'Active application',exact:true})
    await select.selectOption(east.application.application_id)
    const task = page.getByRole('heading',{name:'Transcript',exact:true})
    await task.waitFor()
    const route = page.getByRole('region',{name:'Your route',exact:true})
    assert.ok((await task.boundingBox()).y < (await route.boundingBox()).y)
    assert.match(await select.locator('option:checked').innerText(),/Eastport.*MSc Computing.*September 2028.*Admission/)
    await reload()
    await task.waitFor()
    assert.equal(await select.inputValue(),east.application.application_id)
    await button(page,'Continue my application').click()
    assert.equal(new URL(page.url()).hash,`#applications/records/${east.application.application_id}/requirement/${east.journey.tasks[0].requirement_id}`)
    await page.waitForFunction(id => document.activeElement?.getAttribute('data-requirement-id') === id,east.journey.tasks[0].requirement_id)
    if(width<=960)await page.locator('.mobile-menu').click()
    await button(nav(page),'Home').click()
    assert.equal(await select.inputValue(),east.application.application_id)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{fixture:F.workspaceFixture({applications:[north,east]}),width})
})

test('Home application rows reopen independent records without claiming a different stage',options,async () => {
  const records = applications()
  await withReviewFixture(async (page,{requests}) => {
    for (const record of records) {
      const target = record.application.draft.target
      await button(page.getByRole('region',{name:'Application overview'}),new RegExp(`^${target.institution}.*${target.programme}.*${target.intake}`)).click()
      const requirement=record.journey.tasks.find(item=>item.kind==='requirement')?.requirement_id
      const suffix=requirement?'/requirement/'+requirement:''
      assert.equal(new URL(page.url()).hash,`#applications/records/${record.application.application_id}${suffix}`)
      if (record.journey.stage==='waiting') {
        await page.goto(`${origin}/#applications/records/${record.application.application_id}/acknowledgement`,{waitUntil:'networkidle'})
        const acknowledgement=page.getByRole('region',{name:'Institution acknowledgement',exact:true})
        await acknowledgement.getByText('Northbridge receipt NB-41',{exact:true}).waitFor()
        assert.equal(new URL(page.url()).hash,`#applications/records/${record.application.application_id}/acknowledgement`)
      }
      await button(nav(page),'Home').click()
    }
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{fixture:F.workspaceFixture({applications:records})})
})

test('failed progress read is unknown rather than empty and explicit retry restores the next action',options,async () => {
  const fixture = F.workspaceFixture({applications:applications()})
  fixture.failing.add('/home/journey')
  await withReviewFixture(async (page,{requests}) => {
    const alert = page.getByRole('alert').filter({hasText:'Could not load your application progress.'})
    await alert.waitFor()
    assert.equal(await page.locator('#home-hero-title').count(),0,'Unknown progress has no assumed next action')
    assert.equal(await button(page,'Explore universities').count(),0)
    assert.equal(await page.getByText('No applications yet.',{exact:true}).count(),0)
    fixture.failing.delete('/home/journey')
    await button(alert,'Try again').click()
    await page.getByRole('combobox',{name:'Active application',exact:true}).waitFor()
    await button(page,'Continue my application').waitFor()
    assert.equal(requests.some(request=>request.path==='/catalogue/universities'),false)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{fixture})
})

test('fresh Home discovery opens the destination map without creating an application',options,async () => withReviewFixture(async (page,{requests}) => {
  const browse = button(nav(page),'Explore')
  await browse.waitFor()
  await browse.press('Enter')
  await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
  await button(page,'Filters').click()
  await button(page,'Open map').click()
  const map = page.getByRole('dialog',{name:'Study destinations map',exact:true})
  await button(map,'Canada').press('Enter')
  await map.waitFor({state:'hidden'})
  await button(page,'Remove filter Canada').waitFor()
  assert.ok(await page.getByRole('checkbox',{name:'Canada',exact:true}).isChecked())
  assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
}))

test('a newly due follow-up appears on open Home without an application revision change',options,async()=>{
  const [north]=applications(),fixture=F.workspaceFixture({applications:[north]})
  await withReviewFixture(async(page,{requests})=>{
    await page.getByRole('heading',{name:north.application.draft.next_action.description,exact:true}).waitFor()
    await page.clock.install()
    north.journey.tasks=[{kind:'follow_up',requirement_id:null,text:'Follow up with the institution'}]
    north.journey.follow_up_at='2026-12-02'
    await page.clock.fastForward(5*60*1000+1)
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await page.getByRole('heading',{name:'Follow up with the institution',exact:true}).waitFor()
    await button(page,'Continue my application').click()
    assert.equal(new URL(page.url()).hash,`#applications/records/${north.application.application_id}`)
    await button(page,'View all application plans').click()
    assert.equal(new URL(page.url()).hash,`#applications/plan/${north.application.application_id}`)
    await button(page,'Record application progress').click()
    await page.getByRole('combobox',{name:'Record type',exact:true}).selectOption('follow_up')
    assert.equal(await page.getByLabel('Follow-up date',{exact:true}).inputValue(),north.journey.follow_up_at)
    assert.equal(await button(page,'Save progress').isDisabled(),true)
    for (const event of ['waitlist','interview','conditional_offer']) {
      await page.getByRole('combobox',{name:'Record type',exact:true}).selectOption(event)
      assert.ok(await button(page,'Save progress').isEnabled())
      assert.equal(await page.getByLabel('Follow-up date (optional)').inputValue(),'')
      await page.getByLabel('Follow-up date (optional)').fill('2027-02-03')
      await page.getByLabel('Note (optional)').fill('Check official instructions')
      assert.equal(await page.getByRole('checkbox',{name:/This decision is final/}).count(),0)
    }
    await page.getByRole('combobox',{name:'Record type',exact:true}).selectOption('result')
    const update=page.getByRole('form',{name:'Record application progress'})
    await update.getByRole('textbox').fill('On waitlist')
    assert.ok(await button(page,'Save progress').isDisabled())
    await update.getByRole('textbox').fill('Final decision received')
    await update.getByRole('checkbox',{name:/This decision is final/}).check()
    assert.ok(await button(page,'Save progress').isEnabled())
    await update.getByRole('textbox').fill('Interview pending')
    assert.ok(await button(page,'Save progress').isDisabled())
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{fixture})
})

test('an empty subject filter offers a deliberate name search while retaining the destination',options,async()=>{
  await withReviewFixture(async(page,{requests})=>{
    await button(nav(page),'Explore').click()
    await button(page,'Filters').click()
    await page.getByRole('checkbox',{name:'United Kingdom',exact:true}).check()
    await page.getByRole('checkbox',{name:'Engineering',exact:true}).check()
    const alternative=page.getByRole('button',{name:'Search by name instead · Engineering'})
    await alternative.waitFor()
    const lookup=page.waitForRequest(request=>{
      const url=new URL(request.url())
      return url.pathname==='/api/catalogue/explore'&&url.searchParams.get('country')==='United Kingdom'&&
        url.searchParams.get('query')==='Engineering'&&!url.searchParams.has('subject')
    })
    await alternative.click()
    await lookup
    await button(page,'Remove filter United Kingdom').waitFor()
    await page.getByText(F.institution.name,{exact:true}).first().waitFor()
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{intercept:async(route,url)=>{
    if(url.pathname!=='/api/catalogue/explore'||url.searchParams.get('subject')!=='Engineering')return false
    await route.fulfill({json:{ok:true,data:{items:[],total:0,offset:0,limit:25,facets:{degrees:['master'],subjects:['Engineering']}}}})
    return true
  }})
})

const mutations = requests => requests.filter(request=>request.method!=='GET')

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
