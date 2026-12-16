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

for (const width of [320,1600]) test(`Today resumes the selected application's exact requirement across reload at ${width}px`,options,async () => {
  const [north,east] = applications()
  await withReviewFixture(async (page,{requests}) => {
    const select = page.getByRole('combobox',{name:'Active application',exact:true})
    await select.selectOption(east.application.application_id)
    const task = page.getByRole('heading',{name:'Transcript',exact:true})
    await task.waitFor()
    const route = page.getByRole('region',{name:'Your route',exact:true})
    assert.ok((await task.boundingBox()).y < (await route.boundingBox()).y)
    assert.match(await select.locator('option:checked').innerText(),/Eastport.*MSc Computing.*September 2028.*Admission/)
    await page.reload({waitUntil:'networkidle'})
    assert.equal(await select.inputValue(),east.application.application_id)
    await task.waitFor()
    await button(page,'Continue my application').click()
    assert.equal(new URL(page.url()).hash,`#applications/records/${east.application.application_id}/requirement/${east.journey.tasks[0].requirement_id}`)
    await page.waitForFunction(id => document.activeElement?.getAttribute('data-requirement-id') === id,east.journey.tasks[0].requirement_id)
    await button(nav(page),'Today').click()
    assert.equal(await select.inputValue(),east.application.application_id)
    assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
  },{fixture:F.workspaceFixture({applications:[north,east]}),width})
})

test('Today application rows reopen independent records without claiming a different stage',options,async () => {
  const records = applications()
  await withReviewFixture(async (page,{requests}) => {
    for (const record of records) {
      const target = record.application.draft.target
      await button(page,new RegExp(`${target.institution}.*${target.programme}.*${target.intake}`)).click()
      assert.equal(new URL(page.url()).hash,`#applications/records/${record.application.application_id}`)
      if (record.journey.stage==='waiting') {
        await page.goto(`${origin}/#applications/records/${record.application.application_id}/acknowledgement`,{waitUntil:'networkidle'})
        const acknowledgement=page.getByRole('region',{name:'Institution acknowledgement',exact:true})
        await acknowledgement.getByText('Northbridge receipt NB-41',{exact:true}).waitFor()
        assert.equal(new URL(page.url()).hash,`#applications/records/${record.application.application_id}/acknowledgement`)
      }
      await button(nav(page),'Today').click()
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
    await page.getByRole('heading',{name:'Your next step is unknown until progress can be read.',exact:true}).waitFor()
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

test('fresh Today discovery opens the destination map without creating an application',options,async () => withReviewFixture(async (page,{requests}) => {
  const browse = button(page,'Explore universities')
  await browse.waitFor()
  await browse.press('Enter')
  await page.getByRole('heading',{name:'Universities',exact:true}).waitFor()
  await button(page,'Map').click()
  const map = page.getByRole('dialog',{name:'Study destinations map',exact:true})
  await button(map,'Canada').press('Enter')
  await map.waitFor({state:'hidden'})
  assert.equal(await page.getByRole('combobox',{name:'Country',exact:true}).inputValue(),'Canada')
  assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
}))

test('a newly due follow-up appears on open Today without an application revision change',options,async()=>{
  const [north]=applications(),fixture=F.workspaceFixture({applications:[north]})
  await withReviewFixture(async(page,{requests})=>{
    await page.getByRole('heading',{name:'This application has no recorded requirements yet.',exact:true}).waitFor()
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
