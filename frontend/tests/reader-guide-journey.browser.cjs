const assert = require('node:assert/strict')
const {test} = require('node:test')
const {withReviewFixture, button} = require('./review-preview.cjs')
const {workspaceFixture, degree} = require('./navigation-catalogue-fixture.cjs')

const options = {skip: !(process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL), timeout: 45000}
const phone = {width:390, height:844}
const zoomed = {width:720, height:460}
const mutations = requests => requests.filter(request => request.method !== 'GET')
const focused = locator => locator.evaluate(element => element === document.activeElement)
const heading = (page, name) => page.getByRole('heading', {name, exact:true})

async function fits(page) {
  await page.evaluate(() => document.fonts.ready)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
}

test('Guide picker shows the new chapter above the fold and preserves keyboard selection', options, async () => {
  await withReviewFixture(async (page, {reload, requests}) => {
    const picker = page.getByRole('combobox', {name:'Chapter'})
    await picker.selectOption('direction')
    await button(page,'On this page').press('Enter')
    await page.getByRole('link', {name:'Confirm before using'}).press('Enter')
    assert(await focused(page.locator('#guide-direction-3')))
    await picker.focus()
    await picker.selectOption('writing')
    const title = heading(page, 'Write to the actual question')
    await title.waitFor()
    await fits(page)
    assert(await focused(picker))
    const box = await title.boundingBox(), toolbar = await picker.boundingBox()
    assert(box.y >= toolbar.y + toolbar.height && box.y + box.height <= phone.height)
    await reload()
    await title.waitFor()
    assert.equal(await picker.inputValue(), 'writing')
    await button(page, 'Next: Funding').press('Enter')
    const funding = heading(page, 'Plan funding as its own decision')
    await funding.waitFor()
    assert(await focused(funding))
    await button(page, 'Explore scholarships').press('Enter')
    await heading(page, 'Scholarships').waitFor()
    assert.deepEqual(mutations(requests), [])
  }, {...phone, hash:'guide'})
})

test('Guide keyboard navigation crosses chapter boundaries at 200% equivalent width', options, async () => {
  await withReviewFixture(async (page, {requests}) => {
    await button(page, /Before you start/).press('End')
    assert(await focused(button(page, /After you apply/)))
    await page.keyboard.press('Enter')
    await heading(page, 'Keep every application’s next step visible').waitFor()
    await button(page, 'Previous: Funding').press('Enter')
    await heading(page, 'Plan funding as its own decision').waitFor()
    await button(page,'On this page').press('Enter')
    await page.getByRole('link', {name:'Use your own budget'}).press('Enter')
    assert(await focused(page.locator('#guide-funding-3')))
    await fits(page)
    await button(page, 'All chapters').press('Enter')
    assert(await focused(heading(page, 'The application guide')))
    assert.deepEqual(mutations(requests), [])
  }, {...zoomed, hash:'guide'})
})

const perspectives = ['sceptical', 'balanced', 'opportunity', 'fit_story']
const fields = {
  education:'Synthetic University', background:'Synthetic lab project', degree_goal:'master',
  subject_goal:'Engineering', destinations:['United Kingdom'], intake_goal:'2027', study_preferences:'', budget:null,
}
const course = {...degree, name:'Synthetic coastal engineering and interdisciplinary environmental research programme '.repeat(3).trim()}
const kind = 'profile_review'

function assessment(version, status) {
  const created = `2026-12-0${version}T12:00:00Z`
  const completed = status === 'succeeded'
  const profile = {version, fields:version === 1 ? {...fields, background:'Earlier research placement'} : fields}
  const evidence = [{text:profile.fields.background, source_refs:['profile.background']}]
  const opportunities = version === 2 ? [{id:course.opportunity_id, label:course.name}] : []
  return {
    assessment_id:`review-${version}`, kind, status, created_at:created,
    started_at:completed ? created : null, completed_at:completed ? created : null,
    route:'fixture', fingerprint:String(version).repeat(64), fixture:true, stale:version === 1,
    source_versions:{profile:version, draft:null, brief:null, opportunities:Object.fromEntries(opportunities.map(item => [item.id, 'fixture-source']))},
    inputs:{
      profile_version:version, draft_id:null, draft_version:null, brief_version:null, opportunities,
      data:{kind, profile, opportunities, writing:null, allowed_source_refs:{'profile.background':{kind:'confirmed_profile_field', field:'background'}}},
    },
    result:completed ? {
      summary:`Synthetic summary v${version}`, evidence, concerns:[], actions:['Verify project dates'],
      readers:perspectives.map(perspective => ({
        perspective, takeaway:`${perspective} feedback v${version}`, impression:'Synthetic opinion', evidence,
        concerns:[{text:'Missing dates', source_refs:['profile.background']}],
      })),
      matches:[], outline:[], suggestions:[], rubric:[],
    } : null,
    error:null, usage:null,
  }
}

function reviewHistory() {
  const entries = [assessment(1, 'succeeded')]
  let failFirstRead = true
  return async (route, url) => {
    const path = url.pathname
    const method = route.request().method()
    const respond = async data => {
      await route.fulfill({json:{ok:true, data}})
      return true
    }
    if (path === '/api/profile' && method === 'GET') return respond({version:2, fields, documents:[]})
    if (path === '/api/assessments' && method === 'GET' && url.searchParams.get('kind') === kind) {
      if (failFirstRead) {
        failFirstRead = false
        await route.fulfill({status:503, json:{ok:false, error:{code:'assessment_storage_error', message:'Synthetic history failure'}}})
        return true
      }
      return respond({entries, total_count:entries.length, next_offset:null})
    }
    if (path === '/api/assessments/preview' && method === 'POST') {
      entries.unshift(assessment(2, 'preview'))
      return respond(entries[0])
    }
    if (path === '/api/assessments/review-2/run' && method === 'POST') {
      entries[0] = assessment(2, 'succeeded')
      return respond(entries[0])
    }
    const match = entries.find(item => path === '/api/assessments/' + item.assessment_id)
    if (match && method === 'GET') return respond(match)
    return false
  }
}

for (const viewport of [phone, zoomed]) {
  test(`Readers recover history and require consent for the exact selection at ${viewport.width}px`, options, async () => {
    await withReviewFixture(async (page, {requests, reload}) => {
      const controls = page.getByRole('region', {name:'profile review assessment'})
      const history = controls.getByText('Assessment history', {exact:true})
      const readers = page.getByRole('tablist', {name:'Review perspectives'})
      const panel = page.getByRole('tabpanel')
      const stale = panel.getByText('Saved inputs have changed since this review.')
      const summary = page.getByRole('complementary', {name:'Panel summary'})
      await page.locator('#review-assessment-controls > summary').press('Enter')
      assert(await focused(page.locator('#review-assessment-controls > summary')))
      await history.press('Enter')
      await controls.getByRole('alert').filter({hasText:'history could not be read'}).waitFor()
      await button(controls, 'Reload history').press('Enter')
      await stale.waitFor()
      await summary.getByText('Synthetic summary v1').waitFor()
      await page.getByText('Current profile v2',{exact:true}).waitFor()
      await readers.getByRole('tab', {name:/Evidence/}).focus()
      for (const [key, index] of [['ArrowLeft',3], ['ArrowRight',0], ['ArrowRight',1], ['ArrowRight',2], ['End',3], ['Home',0]]) {
        await page.keyboard.press(key)
        const active = readers.getByRole('tab', {selected:true})
        assert(await focused(active))
        assert.equal(await active.getAttribute('aria-controls'), await panel.getAttribute('id'))
        assert.equal(await active.getAttribute('id'), await panel.getAttribute('aria-labelledby'))
        await panel.getByText(`${perspectives[index]} feedback v1`, {exact:true}).waitFor()
      }
      await page.keyboard.press('Tab')
      assert(await focused(panel))
      await panel.getByText('Earlier research placement').waitFor()
      await panel.getByText('Missing dates').waitFor()
      await panel.getByText('profile.background').waitFor()
      assert.deepEqual(mutations(requests), [])
      await fits(page)

      const target = controls.getByRole('checkbox', {name:course.name})
      const consent = controls.getByRole('checkbox', {name:/I consent to using this exact synthetic preview/})
      const run = button(controls, 'Run assessment')
      await target.press('Space')
      await button(controls, 'Preview new assessment').press('Enter')
      await consent.and(page.locator(':enabled')).waitFor()
      assert.deepEqual(mutations(requests).map(request => request.payload.opportunity_ids), [[course.opportunity_id]])
      const preview = controls.locator('pre')
      assert.equal(await preview.isVisible(), false)
      await controls.getByText('Exact assessment input and source references').press('Enter')
      await preview.waitFor()
      const data = JSON.parse(await preview.innerText())
      assert.equal(data.opportunities[0].label, course.name)
      assert.equal(data.profile.fields.background, fields.background)
      assert(await run.isDisabled())
      await consent.press('Space')
      assert(await run.isEnabled())
      await target.press('Space')
      assert(await consent.isDisabled())
      await consent.and(page.locator(':not(:checked)')).waitFor()
      assert.equal(await consent.isChecked(), false)
      await target.press('Space')
      assert(await run.isDisabled())
      await fits(page)
      await consent.press('Space')
      await page.keyboard.press('Tab')
      assert(await focused(run))
      await page.keyboard.press('Enter')
      await summary.getByText('Synthetic summary v2').waitFor()
      assert.equal(await stale.count(), 0)
      await reload()
      await panel.getByText('sceptical feedback v2').waitFor()
      await panel.getByText(fields.background).waitFor()
      await page.locator('#review-assessment-controls > summary').press('Enter')
      await history.press('Enter')
      await button(controls, /profile v1 · succeeded · stale/).press('Enter')
      await stale.waitFor()
      await panel.getByText('sceptical feedback v1').waitFor()
      await panel.getByText('Earlier research placement').waitFor()
      assert.equal(await panel.getByText(fields.background).count(), 0)
      await page.getByText('Current profile v2',{exact:true}).waitFor()
      const writes = mutations(requests)
      assert.deepEqual(writes.map(request => request.path), ['/assessments/preview', '/assessments/review-2/run'])
      assert.equal(writes[0].payload.kind, kind)
      assert.equal(writes[1].payload.consent, true)
      assert.equal(writes[1].payload.expected_fingerprint, '2'.repeat(64))
      await fits(page)
    }, {...viewport, hash:'review', fixture:workspaceFixture({bookmarks:[course]}), intercept:reviewHistory()})
  })
}

for (const language of ['en','zh-CN']) {
  const en = language === 'en'
  test('Guide finds chapter text and keeps keyboard focus in filtered results ('+language+')', options, async () => {
    await withReviewFixture(async (page, {requests}) => {
      const search=page.getByRole('searchbox',{name:en?'Search all chapters':'搜索全部章节'})
      await search.fill('xyz-synthetic-miss')
      await page.getByText(en?/No matching chapters/:/没有匹配的章节/).waitFor()
      await search.fill(en?'supervision':'导师')
      await search.press('ArrowDown')
      const match=button(page,en?/Choosing programmes/:/选择项目/)
      assert(await focused(match))
      await match.press('End')
      assert(await focused(match))
      await match.press('Enter')
      const title=heading(page,en?'Read requirements without filling the gaps yourself':'逐项核对申请要求，保留待确认的问题')
      await title.waitFor()
      assert(await focused(title))
      await fits(page)
      await button(page,en?'All chapters':'全部章节').press('Enter')
      assert.equal(await search.inputValue(), en?'supervision':'导师')
      assert.deepEqual(mutations(requests),[])
    }, {...phone,language,hash:'guide'})
  })

  test('Help opens the requested chapter over a remembered one ('+language+')',options,async()=>{
    await withReviewFixture(async (page,{requests})=>{
      const search=page.getByRole('searchbox',{name:en?'Search help articles':'搜索帮助文章'})
      await search.fill(en?'motivation':'动机')
      await button(page,en?/Write a statement/:/撰写申请文书/).press('Enter')
      const title=heading(page,en?'Write to the actual question':'紧扣院校的文书题目')
      await title.waitFor()
      assert(await focused(title))
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-guide-stage')), 'writing')
      await fits(page)
      assert.deepEqual(mutations(requests),[])
    },{...zoomed,language,hash:'settings/help',storage:{'lumio-guide-stage':'funding'}})
  })
}

test('General settings explain local preferences and save the selected language in this browser', options, async()=>{
  await withReviewFixture(async(page,{requests})=>{
    await page.getByRole('combobox',{name:'Workspace language'}).selectOption('zh-CN')
    await heading(page,'界面语言').waitFor()
    assert.equal(await page.evaluate(()=>localStorage.getItem('lumio-language')), 'zh-CN')
    await heading(page,'提醒时区').waitFor()
    assert.equal(await page.getByRole('combobox',{name:'工作区语言'}).inputValue(),'zh-CN')
    await page.getByText(/离线备份整个工作区/).waitFor()
    await page.getByRole('button',{name:'帮助与反馈'}).click()
    await page.getByRole('searchbox',{name:'搜索帮助文章'}).fill('备份')
    await page.getByText('备份与恢复',{exact:true}).click()
    await page.getByText(/ZIP 压缩包未加密/).waitFor()
    await page.getByText(/--destination .\/restored/).waitFor()
    await fits(page)
    assert.deepEqual(mutations(requests),[])
  },{...phone,hash:'settings'})
})

test('Help keeps unsent feedback through a Guide round trip only in workspace memory', options, async()=>{
  await withReviewFixture(async(page,{requests,reload})=>{
    const draft='A synthetic question about selecting my course'
    const category=page.getByRole('combobox',{name:'Category'})
    const message=page.getByRole('textbox',{name:'Your message'})
    await category.selectOption({label:'Design feedback'})
    await message.fill(draft)
    await button(page,/Find the right course/).press('Enter')
    await heading(page,'Read requirements without filling the gaps yourself').waitFor()
    await page.goBack()
    await message.waitFor()
    assert.equal(await message.inputValue(),draft)
    assert.equal(await category.inputValue(),'1')
    await reload()
    await message.waitFor()
    assert.equal(await message.inputValue(),'')
    assert.equal(await category.inputValue(),'0')
    assert.deepEqual(mutations(requests),[])
  },{...phone, hash:'settings/help'})
})
