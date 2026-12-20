const assert = require('node:assert/strict')
const {test} = require('node:test')
const {readFile} = require('node:fs/promises')
const {withReviewFixture, button} = require('./review-preview.cjs')
const {workspaceFixture, degree, third, fourth, award, firstApplication} = require('./navigation-catalogue-fixture.cjs')
const {emptyEstimate} = require('../lib/funding-costs.ts')

const fits = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
const download = async (page, trigger) => {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()])
  return readFile(await file.path(), 'utf8')
}
const options = {timeout: 45000}
const grant = {...award, name: 'Travel grant', opportunity_id: fourth.opportunity_id, fees: [
  {description:'Tuition',period:'academic_year',fee_category:'tuition',money:{currency:'CAD',amount:'40000'},note:''},
],scholarship: {...award.scholarship, benefits:[{description:'Travel grant', period:'once', money:{currency:'CAD',amount:'10949.25'}}]}}
const versions = ['a','b','c'].map((id, index) => {
  const estimate = emptyEstimate('CNY')
  estimate.lines.tuition.cost = '12567.25'
  const url = 'https://school.example.invalid/'
  return {
    comparison_id: id.repeat(64), saved_at: `2026-12-${17+index}T09:00:00Z`,
    snapshot: {
      route:{university:'University '+id, universityId:id, title:'Statistics', id, url:url+'programme', checked:'2026-12-16',
        country:'China', campus:'Campus one', level:'bachelor', intake:'2027', location:'', aliases:[], tuition:[],
        supportedTuition:false,hasDirectory:false,linked:[],deadline:'2027-05-20',terms:[],
        review:{course:url+'course-list',awardUrl:url+'award',alternateName:'统计学',awardZh:'奖学金',terms:'Tuition only',
          termsZh:'仅限学费',nextCheck:'Check the language',nextCheckZh:'请核实授课语言',timeZone:'Asia/Shanghai',batches:['2026-12-31','2027-02-28']}},
      award:{title:'Bursary', id:'award',url:url+'award',checked:'2026-12-11',terms:[],linked:true,deadline:'2027-03-01'},
      programmeOffset:0, intake:'2027', openQuestions:['Check housing'], nextCheck:'Old reminder 2026-12-31',
      estimate, estimateNeedsReview:false, note:'Private note '+id,
    },
  }
})

for (const language of ['en','zh-CN']) {
  const en = language === 'en'
  test(`Saved compares and removes four options across phone sizes with exact amounts in ${language}`, options, async () => {
    await withReviewFixture(async page => {
      const list = page.getByRole('region', {name: en ? 'Saved list' : '收藏列表', exact:true})
      for (const width of [320,390,1440]) {
        await page.setViewportSize({width,height:850})
        const add = list.getByRole('button', {name: en ? /^Add .* to comparison$/ : /^加入对比：/})
        for (let i=0; i<4; i++) {
          if (width!==320) await add.first().click()
          else await add.first().press('Space')
        }
        const table = list.getByRole('table')
        await table.getByText('Travel grant',{exact:true}).waitFor()
        assert.equal(await table.getByRole('columnheader').count(),5)
        if (width <= 390) {
          const columnControls = list.getByRole('group', {name:en?'Show option':'查看选项'})
          for (const index of [3, 1, 0, 2]) {
            const target = table.getByRole('columnheader').nth(index + 1)
            await columnControls.getByRole('button').nth(index).press('Enter')
            await page.waitForFunction(el => {
              const bounds = el.getBoundingClientRect()
              const label = el.parentElement.cells[0].getBoundingClientRect()
              const table = el.closest('[role=region]').getBoundingClientRect()
              return document.activeElement === el && bounds.left >= label.right - 1 && bounds.right <= table.right + 1
            }, await target.elementHandle())
          }
        }
        const terms = ['CAD 10949.25', en?'One-time':'一次性','20%', 'GBP 12345', en?'Per academic year':'每学年', 'GBP 2300', en?'Per semester':'每学期']
        const csv = await download(page,button(list,en?'Export list':'导出列表'))
        for (const text of [await table.innerText(),csv]) {
          for (const term of terms) assert.ok(text.includes(term),term)
          assert.doesNotMatch(text,/40000|40,000/)
        }
        await fits(page)
        for(let i=0;i<4;i++){
          const remove = table.getByRole('button').last()
          if(width!==320) await remove.click()
          else await remove.press('Enter')
        }
        await table.waitFor({state:'detached'})
        await fits(page)
      }
    }, {language, width:320, hash:'saved', fixture:workspaceFixture({bookmarks:[degree,third,award,grant]})})
  })

  test(`Saved keeps the note and baseline through rejection and conflict in ${language}`, options, async () => {
    const fixture = workspaceFixture({bookmarks:[degree]})
    let reject = true
    const note = en ? 'Confirm the transcript by Friday' : '周五前确认成绩单'
    await withReviewFixture(async (page,{requests,reload})=>{
      const action = button(page,en?'+ Note':'+ 备注')
      const field = page.getByRole('textbox',{name:en?/Note for MSc/:/备注：MSc/})
      const save = button(page,en?'Save note':'保存备注')
      await action.click()
      await field.fill(note)
      await save.click()
      await page.getByRole('alert').filter({hasText:en?/Note not saved/:/备注保存失败/}).waitFor()
      assert.equal(await field.inputValue(),note)
      await fits(page)
      await save.click()
      await field.waitFor({state:'hidden'})
      assert.equal(fixture.saved.get(degree.opportunity_id).revision,2)
      await reload()
      await button(page,note).click()
      assert.equal(await field.inputValue(),note)
      await field.fill(note+' 2')
      Object.assign(fixture.saved.get(degree.opportunity_id),{note:'Changed elsewhere',revision:3})
      await save.click()
      await page.getByText(/Changed elsewhere/).waitFor()
      assert.equal(await save.isDisabled(),true)
      assert.equal(await field.inputValue(),note+' 2')
      await button(page,en?'Overwrite with my text':'保留我的文字，确认覆盖').click()
      await save.click()
      await field.waitFor({state:'hidden'})
      assert.equal(fixture.saved.get(degree.opportunity_id).note,note+' 2')
      assert.deepEqual(requests.filter(r=>r.path.endsWith('/note')).map(r=>r.payload.expected_revision),[1,1,2,3])
    },{language,hash:'saved',width:en?320:390,fixture,intercept:async(route,url)=>{
      if (reject && url.pathname.endsWith('/note')) {
        reject=false
        await route.fulfill({status:503,json:{ok:false,error:{code:'test_rejection',message:'Synthetic failure'}}})
        return true
      }
      return false
    }})
  })

  test(`A lost note response uses the same action during explicit recovery in ${language}`, options, async () => {
    const fixture = workspaceFixture({bookmarks:[degree]})
    let interrupted = false
    await withReviewFixture(async (page,{requests}) => {
      await button(page,en?'+ Note':'+ 备注').click()
      const field = page.getByRole('textbox',{name:en?/Note for MSc/:/备注：MSc/})
      const save = button(page,en?'Save note':'保存备注')
      await field.fill('Keep the same action')
      await save.click()
      await page.getByRole('alert').filter({hasText:en?/Save unconfirmed/:/保存结果待确认/}).waitFor()
      assert.equal(await field.inputValue(),'Keep the same action')
      assert.equal(await save.isDisabled(),true)
      await button(page,en?'Retry the same request':'重试同一请求').click()
      await field.waitFor({state:'hidden'})
      const actions = requests.filter(r=>r.path.endsWith('/note')).map(r=>r.payload)
      assert.equal(actions.length,2)
      assert.deepEqual(actions[0],actions[1])
      assert.equal(fixture.saved.get(degree.opportunity_id).revision,2)
    }, {language,width:en?1440:390,hash:'saved',fixture,intercept:async(route,url)=>{
      if (!interrupted && url.pathname.endsWith('/note')) {
        interrupted=true
        await route.abort('connectionreset')
        return true
      }
      return false
    }})
  })

  test(`Only the chosen versions and opted-in estimates reach family preview in ${language}`,options,async()=>{
    await withReviewFixture(async(page,{requests,reload})=>{
      await page.clock.setFixedTime(new Date('2027-01-01T01:00:00Z'))
      await reload()
      const dialog = page.getByRole('dialog',{name:en?'Family comparison':'家庭对比'})
      const csv = await download(page,button(page,en?'Export list':'导出列表'))
      assert.match(csv,/2027-02-28/)
      assert.doesNotMatch(csv,/2026-12-31|Private note|12567|12,567/)
      await button(page,en?'Family preview':'家庭对比预览').click()
      const choose = async id => dialog.getByRole('checkbox',{name:new RegExp('University '+id)}).check()
      await choose('a')
      await choose('b')
      const preview = button(dialog,en?'Preview two versions':'预览两个版本')
      const consent = dialog.getByRole('checkbox',{name:en?/Include my first-year/:/加入我的首年/})
      assert.equal(await consent.isChecked(),false)
      await preview.click()
      const references = await page.evaluate(({versions, language}) => versions.map(({saved_at,comparison_id}) =>
        new Date(saved_at).toLocaleString(language, {dateStyle:'medium', timeStyle:'long'})
          + (language === 'en' ? ' · Ref. ' : ' · 编号 ') + comparison_id.slice(0,10)
      ), {versions,language})
      for (const withCosts of [false,true]) {
        if(withCosts) {
          await button(dialog,en?'Edit selection':'更改选择').click()
          await consent.check()
          await preview.click()
        }
        const file = await download(page,button(dialog,en?'Download this comparison':'下载此对比'))
        for (const text of [file,await dialog.innerText()]) {
          for (const term of ['University a','University b',references[0],references[1],
            '2026-12-16','2026-12-11','Check housing','course-list','2027-02-28','2027-05-20']) assert.ok(text.includes(term),term)
          assert.ok(!text.includes(references[2]))
          assert.doesNotMatch(text,/Private note|University c|2026-12-19|2026-12-31|T09:00:00Z/)
          assert.equal(text.includes('CNY 12,567.25'),withCosts)
        }
        assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
      }
      await button(dialog,en?'Edit selection':'更改选择').click()
      await dialog.getByRole('checkbox',{name:/University b/}).uncheck()
      await choose('c')
      assert.equal(await consent.isChecked(),false)
      assert.equal(requests.some(request=>request.method!=='GET'),false)
    },{language,width:en?1440:320,hash:'saved',intercept:async(route,url)=>{
      if(url.pathname!=='/api/funding-comparisons')return false
      await route.fulfill({json:{ok:true,data:versions}})
      return true
    }})
  })

  test(`Plan preserves title, action order and source hit area in ${language}`,options,async()=>{
    await withReviewFixture(async page=>{
      const row = page.locator('.plan-row').first()
      await row.waitFor()
      for(const width of [320,390,1440]){
        await page.setViewportSize({width,height:860})
        const source = row.locator('.plan-source')
        const action = row.getByRole('button',{name:en?/^View application requirements/:/^查看申请要求与材料/})
        assert.ok((await source.boundingBox()).height>=44)
        assert.ok((await action.boundingBox()).y<(await source.boundingBox()).y)
        assert.ok((await action.innerText()).trim())
        const crumb = page.locator('.ember-crumb')
        await crumb.getByText(en?'Plan':'申请计划',{exact:true}).filter({visible:true}).waitFor()
        assert.ok(await crumb.evaluate(node=>node.clientWidth>=node.scrollWidth))
        await source.focus()
        await page.keyboard.press('Tab')
        assert.ok(await source.evaluate(node=>node.nextElementSibling===document.activeElement))
        assert.ok(await action.evaluate(node=>node===node.closest('.plan-row').querySelector('button')))
        await fits(page)
        if (width===320) {
          await button(page,en?'Records':'申请记录').click()
          await crumb.getByText(en?'Records':'申请记录',{exact:true}).filter({visible:true}).waitFor()
          assert.ok(await crumb.evaluate(node=>node.clientWidth>=node.scrollWidth))
          await button(page,en?'Plan':'申请计划').click()
          await row.waitFor()
        }
      }
    },{language,width:320,hash:'applications/plan',fixture:workspaceFixture({applications:[firstApplication]})})
  })
}
