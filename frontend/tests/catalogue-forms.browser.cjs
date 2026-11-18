const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const origin = process.env.JINGDONG_CATALOGUE_FORMS_QA_URL

// Run against browser_ai_settings_fixture.py with --source-host
// www.southampton.ac.uk --source-host www.monash.edu. No worker or model calls.
test('catalogue preparation preserves academic years and asks for a choice for broad windows', {skip:!origin,timeout:45000}, async () => {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless:true})
  const page = await browser.newPage({viewport:{width:1440,height:1000}})
  page.setDefaultTimeout(15000)
  try {
    const boot = await page.request.get(`${origin}/api/bootstrap`)
    assert.equal(boot.headers()['x-lumio-test-fixture'], 'ai-settings-no-model-calls')
    await page.goto(origin)
    await page.getByRole('button', {name:'探索',exact:true}).click()
    await page.getByRole('button', {name:'项目与资助',exact:true}).click()
    async function prepare(name) {
      await page.getByRole('textbox', {name:'搜索大学、项目、学科或资助'}).fill(name)
      await page.locator('.opportunity-row').filter({hasText:name}).getByRole('button', {name:'查看详情',exact:true}).click()
      await page.getByRole('button', {name:'开始准备这个项目',exact:true}).click()
      await page.locator('.preparation-panel').getByRole('textbox', {name:'入学时间',exact:true}).waitFor()
    }
    await prepare('Nursing (Adult) BSc')
    await page.waitForFunction(() => document.querySelector('.preparation-panel input:not([type])')?.value === '2027/2028 entry')
    assert.equal(await page.locator('.preparation-panel').getByRole('textbox', {name:'入学时间',exact:true}).inputValue(), '2027/2028 entry')
    await page.getByRole('button', {name:'返回列表',exact:true}).click()
    await prepare('Doctor of Philosophy in Law')
    const panel = page.locator('.preparation-panel')
    assert.equal(await panel.getByRole('textbox', {name:'入学时间',exact:true}).inputValue(), '')
    await panel.getByText(/目录时间范围：2027 R1: July–December commencement window/).waitFor()
    assert.equal(await panel.getByRole('checkbox').isChecked(), false)
    await panel.getByRole('textbox', {name:'入学时间',exact:true}).fill('September 2027')
    assert.equal(await panel.getByRole('textbox', {name:'入学时间',exact:true}).inputValue(), 'September 2027')
    // A Canadian budget must survive a real profile save and page reload unchanged.
    await page.getByRole('button', {name:'我的资料',exact:true}).click()
    await page.getByRole('checkbox', {name:'记录预算，比较费用时保留币种与周期'}).check()
    await page.getByLabel('预算金额', {exact:true}).fill('50000')
    await page.getByRole('combobox', {name:'币种',exact:true}).selectOption('CAD')
    await page.getByRole('combobox', {name:'预算周期',exact:true}).selectOption('total')
    await page.getByRole('button', {name:'确认并保存资料',exact:true}).click()
    await page.getByText('资料已保存。已有申请不会自动改写。', {exact:true}).waitFor()
    await page.reload()
    await page.getByRole('button', {name:'我的资料',exact:true}).click()
    assert.equal(await page.getByRole('combobox', {name:'币种',exact:true}).inputValue(), 'CAD')
    assert.equal(await page.getByRole('combobox', {name:'预算周期',exact:true}).inputValue(), 'total')
    assert.equal(await page.getByLabel('预算金额', {exact:true}).inputValue(), '50000')
    const profile = (await (await page.request.get(`${origin}/api/profile`)).json()).data
    assert.deepEqual(profile.fields.budget, {amount:'50000',currency:'CAD',period:'total'})
  } finally {await browser.close()}
})
