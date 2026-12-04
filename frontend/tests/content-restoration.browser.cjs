const assert = require('node:assert/strict')
const {test} = require('node:test')
const {mkdirSync} = require('node:fs')
const path = require('node:path')
const F = require('./navigation-catalogue-fixture.cjs')
const {withReviewFixture, button} = require('./review-preview.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL
const options = {skip: !origin, timeout: 90000}
const evidence = process.env.JINGDONG_QA_SCREENSHOT_DIR
const uuid = number => `5f760f45-dd8c-4bd6-87fa-${String(number).padStart(12,'0')}`
const ok = (route,data) => route.fulfill({json:{ok:true,data}})
const records = ['education_records','test_scores','languages','experiences','referees']

function profileFixture() {
  let profile = {version:2,confirmed_at:F.checkedAt,documents:[],extraction:{available:false,reason:'Synthetic manual profile'},fields:{
    education:'Synthetic legacy education narrative',background:'Synthetic legacy achievement notes',degree_goal:'master',subject_goal:'Engineering',
    destinations:['United Kingdom'],intake_goal:'September 2027',study_preferences:'Synthetic study goal',budget:null,
    languages:[{id:uuid(1),language:'French',assessment:'self_assessed',level:'A2',level_note:'Synthetic applicant self-assessment',certification:''}],
  }}
  const writes=[]
  return {writes,get profile(){return profile},intercept:async(route,url)=>{
    if(url.pathname!=='/api/profile')return false
    if(route.request().method()==='GET'){await ok(route,profile);return true}
    if(route.request().method()!=='PUT')return false
    const body=route.request().postDataJSON()
    assert.equal(body.expected_version,profile.version)
    assert.equal(body.confirmed,true)
    assert.match(body.action_id,/^[\da-f-]{36}$/)
    writes.push(structuredClone(body))
    profile={...profile,version:profile.version+1,fields:{...profile.fields,...body.fields}}
    await ok(route,profile)
    return true
  }}
}
async function screenshot(page,name) {
  if (!evidence) return
  mkdirSync(evidence,{recursive:true})
  await page.screenshot({path:path.join(evidence,name+'.png'),fullPage:true})
}
async function noHorizontalOverflow(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Page must fit viewport without horizontal overflow')
}
const section=(page,name)=>page.getByRole('region',{name,exact:true}).filter({visible:true})

for(const width of [390,1440]) {
  test(`structured profile saves, reloads and preserves legacy fields at ${width}px`,options,async()=>{
    const fixture=profileFixture()
    await withReviewFixture(async(page,{requests})=>{
      await page.getByRole('heading',{name:'About you',exact:true}).waitFor()
      await button(section(page,'Education records'),'Add').click()
      const education=section(page,'Education records')
      await button(education,'Add record').click()
      await education.getByLabel('Institution *',{exact:true}).fill('Synthetic Harbour College')
      await education.getByLabel('Degree *',{exact:true}).fill('BSc Synthetic Computing')
      await education.getByLabel('Study dates',{exact:true}).fill('2020–2024')
      await education.getByLabel('Grade / original grading scale',{exact:true}).fill('3.6 / 4.0')
      await education.getByLabel('Relevant modules',{exact:true}).fill('Synthetic algorithms; statistics')
      const scores=section(page,'Test scores')
      await button(scores,'Add record').click()
      await scores.getByLabel(/^Test \*/).selectOption('IELTS')
      await scores.getByLabel('Overall score',{exact:true}).fill('7.5')
      await scores.getByLabel('Writing',{exact:true}).fill('7')
      await scores.getByLabel('Test date',{exact:true}).fill('2025-11-01')
      const referees=section(page,'Referees')
      await button(referees,'Add record').click()
      await referees.getByLabel('Referee name *',{exact:true}).fill('Synthetic Referee')
      await referees.getByLabel('Relationship *',{exact:true}).fill('Synthetic project supervisor')
      await referees.getByLabel('Email',{exact:true}).fill('fixture@example.org')
      await referees.getByLabel('Supporting application / note',{exact:true}).fill('Synthetic MSc context')
      await button(page,'Confirm and save profile').click()
      await page.getByText('Profile saved. Existing applications keep their original details.',{exact:true}).waitFor()
      assert.equal(fixture.writes.length,1)
      const saved=fixture.writes[0].fields
      assert.equal(saved.education,'Synthetic legacy education narrative')
      assert.equal(saved.background,'Synthetic legacy achievement notes')
      assert.equal(saved.study_preferences,'Synthetic study goal')
      assert.equal(saved.languages[0].id,uuid(1))
      assert.equal(saved.languages[0].assessment,'self_assessed')
      assert.equal(saved.test_scores[0].overall,'7.5')
      assert.equal(saved.test_scores[0].component_scores.writing,'7')
      for(const key of ['education_records','test_scores','referees'])assert.match(saved[key][0].id,/^[\da-f-]{36}$/)
      await page.reload({waitUntil:'networkidle'})
      await section(page,'Education records').getByRole('heading',{name:'Synthetic Harbour College',exact:true}).waitFor()
      await section(page,'Test scores').getByText('7.5',{exact:true}).waitFor()
      await section(page,'Languages').getByText('Self-assessed (not certified)',{exact:true}).waitFor()
      await section(page,'Referees').getByText('fixture@example.org',{exact:true}).waitFor()
      await button(section(page,'Education records'),'Edit Education records 1').click()
      assert.equal(await section(page,'Education records').getByLabel('Institution *',{exact:true}).inputValue(),'Synthetic Harbour College')
      await section(page,'Education records').getByLabel('Grade / original grading scale',{exact:true}).fill('3.7 / 4.0')
      await button(page,'Confirm and save profile').click()
      await page.getByText('Profile saved. Existing applications keep their original details.',{exact:true}).waitFor()
      assert.equal(fixture.writes.at(-1).fields.education_records[0].id,saved.education_records[0].id)
      await button(page,'View saved profile').click()
      await page.getByRole('navigation',{name:'Profile sections',exact:true}).getByRole('button',{name:'Experience',exact:true}).click()
      await button(section(page,'Experience records'),'Add').click()
      const experience=section(page,'Experience records')
      await button(experience,'Add record').click()
      await experience.getByLabel('Role / project *',{exact:true}).fill('Synthetic project lead')
      await experience.getByLabel('Organisation',{exact:true}).fill('Synthetic lab')
      await experience.getByLabel('Dates',{exact:true}).fill('2024–2025')
      await experience.getByLabel('Your contribution *',{exact:true}).fill('Built a synthetic demonstration dataset')
      await experience.getByLabel('Outcome',{exact:true}).fill('Completed a fixture report')
      await experience.getByLabel('Evidence / referee note',{exact:true}).fill('Synthetic supporting note')
      await button(page,'Confirm and save profile').click()
      await page.getByText('Profile saved. Existing applications keep their original details.',{exact:true}).waitFor()
      await page.reload({waitUntil:'networkidle'})
      await section(page,'Experience records').getByRole('heading',{name:'Synthetic project lead',exact:true}).waitFor()
      assert.equal(fixture.profile.fields.education_records[0].grade_scale,'3.7 / 4.0')
      for(const key of records)assert.equal(fixture.profile.fields[key].length,1)
      assert.ok(requests.filter(r=>r.method!=='GET').every(r=>r.method==='PUT'&&r.path==='/profile'))
      await noHorizontalOverflow(page)
      await screenshot(page,`profile-records-${width}`)
    },{hash:'profile',width,intercept:fixture.intercept})
  })

  test(`Guide text search, explicit reading and bookmarks persist at ${width}px`,options,async()=>{
    await withReviewFixture(async(page,{requests})=>{
      await page.getByRole('heading',{name:'The application guide',exact:true}).waitFor()
      await page.getByLabel('Search chapters',{exact:true}).fill('renewal conditions')
      await page.getByText('1 of 5 chapters shown',{exact:true}).waitFor()
      await page.getByRole('heading',{name:'Funding',exact:true}).click()
      await page.getByRole('heading',{name:'Plan funding as its own decision',exact:true}).waitFor()
      await page.getByText('Not marked read',{exact:false}).waitFor()
      await button(page,'Bookmark: Funding').click()
      await button(page,'Mark read: Funding').click()
      await page.reload({waitUntil:'networkidle'})
      await page.getByRole('heading',{name:'Plan funding as its own decision',exact:true}).waitFor()
      assert.equal(await button(page,'Remove bookmark: Funding').getAttribute('aria-pressed'),'true')
      assert.equal(await button(page,'Mark unread: Funding').getAttribute('aria-pressed'),'true')
      await page.getByRole('tab',{name:'All chapters',exact:true}).click()
      await page.getByText('1 of 5 chapters read · 1 bookmarked',{exact:true}).waitFor()
      await page.getByLabel(/^Reading list/).selectOption('bookmarks')
      await page.getByText('1 of 5 chapters shown',{exact:true}).waitFor()
      await button(page,'Mark unread: Funding').click()
      await button(page,'Remove bookmark: Funding').click()
      await page.getByText('0 of 5 chapters shown',{exact:true}).waitFor()
      await button(page,'Show all chapters').click()
      await page.getByText('5 of 5 chapters shown',{exact:true}).waitFor()
      assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
      await noHorizontalOverflow(page)
      await screenshot(page,`guide-reading-${width}`)
    },{hash:'guide',width})
  })

  test(`Home restored overview, checklist and source-bound dates at ${width}px`,options,async()=>{
    const application=structuredClone(F.firstApplication)
    application.application.draft.requirements=[{requirement_id:uuid(101),text:'Synthetic transcript requirement',evidence_ids:[],evidence_state:'supported'},{requirement_id:uuid(102),text:'Synthetic language requirement',evidence_ids:[],evidence_state:'supported'}]
    application.journey=F.journeyRecord(application)
    application.journey.requirements[0].complete=true
    application.journey.tasks=application.journey.tasks.slice(1)
    const deadline={application_id:application.application.application_id,version:1,deadline:'2099-12-31T12:00:00+08:00',deadline_timezone:'Asia/Shanghai',deadline_needs_review:false,deadline_source_needs_review:false,deadline_source:'https://navigation-fixture.example.invalid/deadline'}
    await withReviewFixture(async(page,{requests})=>{
      await page.getByRole('heading',{name:'Your workspace at a glance',exact:true}).waitFor()
      await page.getByText('1 open · 0 waiting · 0 with results · 0 closed',{exact:true}).waitFor()
      await page.getByText('1 of 2 recorded requirements complete across applications',{exact:true}).waitFor()
      const current=page.getByRole('region',{name:'The application on your desk',exact:true})
      await current.getByText('Synthetic transcript requirement',{exact:true}).waitFor()
      await current.getByText('Synthetic language requirement',{exact:true}).waitFor()
      assert.equal(await current.getByRole('progressbar').getAttribute('value'),'1')
      const dates=page.getByRole('region',{name:'Next recorded deadlines',exact:true})
      await dates.getByText('2099-12-31',{exact:true}).waitFor()
      await dates.getByText('12:00:00 · Asia/Shanghai',{exact:true}).waitFor()
      await dates.getByText(deadline.deadline_source,{exact:true}).waitFor()
      await noHorizontalOverflow(page)
      await screenshot(page,`home-restored-${width}`)
      await current.getByRole('button').filter({hasText:'Synthetic language requirement'}).click()
      assert.equal(new URL(page.url()).hash,`#applications/records/${application.application.application_id}/requirement/${uuid(102)}`)
      assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
    },{width,fixture:F.workspaceFixture({applications:[application],bookmarks:[F.degree,F.award]}),intercept:async(route,url)=>{
      if(url.pathname==='/api/plan'&&route.request().method()==='GET'){await ok(route,[deadline]);return true}return false
    }})
  })

  test(`university and programme restored content preserves unknowns at ${width}px`,options,async()=>{
    await withReviewFixture(async(page,{requests})=>{
      await page.locator(`#university-${F.institution.university_id}`).click()
      await page.getByRole('heading',{name:'A closer look',exact:true}).waitFor()
      await page.getByText('Synthetic coverage record',{exact:true}).waitFor()
      await page.getByRole('heading',{name:'Before you apply',exact:true}).waitFor()
      await page.getByText(/Counts describe this catalogue’s retained listings/).waitFor()
      const requirements=page.locator('details').filter({has:page.locator('summary').getByText('Requirements in selected programme records',{exact:true})})
      await requirements.locator('summary').click()
      await requirements.getByRole('button',{name:F.degree.name,exact:true}).click()
      const detail=page.locator('.opportunity-detail')
      await detail.getByRole('heading',{name:F.degree.name,exact:true}).waitFor()
      await detail.getByRole('heading',{name:'Catalogue coverage',exact:true}).waitFor()
      await detail.getByText('Synthetic indexed programme',{exact:true}).waitFor()
      await detail.getByRole('heading',{name:'Entry requirements',exact:true}).waitFor()
      await detail.getByText('Entry requirements are not yet recorded here. Verify them on the official programme page; this does not mean there are no requirements.',{exact:true}).waitFor()
      await detail.getByRole('heading',{name:'Application documents',exact:true}).waitFor()
      await detail.getByText('Application documents are not yet verified. Check the official application instructions before preparing your files.',{exact:true}).waitFor()
      await detail.getByText('Tuition · this programme',{exact:true}).waitFor()
      await detail.getByText('Study mode',{exact:true}).waitFor()
      await noHorizontalOverflow(page)
      await screenshot(page,`catalogue-restored-${width}`)
      assert.deepEqual(requests.filter(r=>r.method!=='GET'),[])
    },{hash:'explore',width})
  })
}
