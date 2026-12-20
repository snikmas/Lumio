const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {emptyEstimate} = require('../lib/funding-costs.ts')
const {workspaceSnapshot} = require('../lib/funding-comparisons.ts')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {flushSync} = require('react-dom')
  const {PenSaved} = require('../components/pen-saved.tsx')
  const {WorkspaceComparisons} = require('../components/workspace-funding.tsx')
  const trackerStyles = require('../components/funding-tracker.module.css')
  const root = createRoot(document.getElementById('root'))
  window.mount = (item, placement) => {
    const props = {query:'',onQuery(){},kind:'all',onKind(){},counts:{all:0,programme:0,scholarship:0,schools:0},
      courses:[],awards:[],schools:[],savedItems:[],compare:{entries:[],selected:[]},loading:false,hasApplications:true,
      today:new Date('2027-01-01T00:00Z'),onPlan(){window.openedPlan=true},onExplore(){},
      renderPreparation(){return React.createElement('button',null,'Synthetic next action')}}
    flushSync(() => root.render(placement === 'saved' ? React.createElement(PenSaved,props)
      : React.createElement('div',{className:trackerStyles.tracker},
        React.createElement(WorkspaceComparisons,{items:[item],placement,onCompare(){}}),
        React.createElement('div',{className:trackerStyles.browse},React.createElement('button',null,'Browse')))))
  }
`, path.join(__dirname,'saved-design-details-entry.cjs'))

const route = {id:'route',universityId:'synthetic',university:'Synthetic University',title:'Computing programme',
  titleZh:'计算机项目',level:'master',country:'China',campus:'Campus',intake:'2027',location:'',aliases:[],
  tuition:[],terms:[],linked:[],url:'https://synthetic.invalid/programme',checked:'2026-12-10',
  deadline:'2027-04-01',hasDirectory:false,supportedTuition:false}
const award = {id:'award',title:'University Award',titleZh:'大学奖学金',url:'https://synthetic.invalid/award',
  checked:'2026-12-11',deadline:'2027-02-01',linked:false,terms:[]}
const lead = {route,award,intake:'2027',note:'Private synthetic note',estimate:emptyEstimate('CNY')}
lead.estimate.prerequisite = '2027-01-20'
const parsed = workspaceSnapshot(lead,{openQuestions:['Verify citizenship'],nextCheck:'Check official rules'},true,true)
assert.ok(parsed.success)
const item = {comparison_id:'f'.repeat(64),saved_at:'2026-12-12T10:00:00Z',snapshot:parsed.data}

for (const lang of ['en','zh-CN']) test('saved cards prioritize dates and actions while retaining sharing controls in '+lang,
  {timeout:60000},async()=>{
  const en = lang === 'en'
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}})
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date('2027-01-01T00:00Z'))
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',r=>{
      const p=new URL(r.request().url()).pathname
      if(p==='/')return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${lang}"><div id="root"></div></html>`})
      const ok=data=>r.fulfill({json:{ok:true,data}})
      if(p==='/api/bootstrap')return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
      if(p==='/api/funding-comparisons')return ok([item])
      if(p==='/api/source-bookmarks')return ok([])
      return r.abort()
    })
    await page.goto('https://saved-details.example.invalid/')
    await page.addStyleTag({content:`*{box-sizing:border-box}body{margin:0;background:#282624;color:#eee}#root{padding:16px;container:workspace / inline-size;--display-font:Georgia,serif;--ink:#eee;--ink2:#b9b5ad;--line:#555;--surface:#302d29}button{min-height:44px}`+bundle.css})
    await page.addScriptTag({content:bundle.script})
    for (const placement of ['saved','matches','tracker']) {
      await page.evaluate(({item,placement})=>window.mount(item,placement),{item,placement})
      const heading=page.getByRole('heading',{name:en?'Synthetic University · Computing programme':'Synthetic University · 计算机项目',exact:true})
      await heading.waitFor()
      const card=heading.locator('..').locator('..')
      for (const width of [320,390,1440]) {
        await page.setViewportSize({width,height:844})
        assert.equal(await heading.evaluate(el=>getComputedStyle(el).fontSize),'18px')
        assert.equal(await heading.evaluate(el=>getComputedStyle(el).fontFamily),'Georgia, serif')
        const date=card.locator('[class*=calendarDate]').filter({hasText:'2027-02-01'})
        assert.equal(await date.count(),1)
        assert.equal(await date.evaluate(el=>getComputedStyle(el).whiteSpace),'nowrap')
        assert.equal(await date.evaluate(el=>getComputedStyle(el).display),'block')
        const source=card.getByRole('link',{name:en?/Programme source/:/项目来源/})
        const second=card.getByRole('link',{name:en?/Award source/:/奖项来源/})
        const firstBox=await source.boundingBox(), secondBox=await second.boundingBox()
        assert(firstBox.height>=44 && secondBox.height>=44)
        assert(firstBox.width>width/2 || width===1440)
        assert(secondBox.y>=firstBox.y+firstBox.height)
        assert((await date.boundingBox()).y<firstBox.y)
        assert.equal(await source.getAttribute('href'),route.url)
        assert.equal(await second.getAttribute('href'),award.url)
        assert((await card.innerText()).includes(en?'Check closing time and time zone':'请核实截止时刻和时区'))
        assert((await card.innerText()).includes('2027-04-01'))
        const details=card.locator('details').filter({has:page.locator('summary').filter({hasText:en?'Saved version details':'保存版本详情'})})
        assert.equal(await details.getAttribute('open'),null)
        await details.locator('summary').click()
        assert((await details.innerText()).includes('ffffffffff'))
        await details.locator('summary').click()
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      }
      if(placement==='saved') {
        const search=page.getByRole('searchbox')
        const share=page.getByRole('region',{name:en?'Sharing and export':'分享与导出'})
        assert((await search.boundingBox()).y<(await card.boundingBox()).y)
        assert((await card.boundingBox()).y<(await share.boundingBox()).y)
        assert.equal(await page.getByRole('banner').getByRole('button',{name:en?'View applications':'查看申请'}).count(),0)
        const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:en?'Export list':'导出列表',exact:true}).click()])
        assert.equal(download.suggestedFilename(),'lumio-saved-list.csv')
        const csv=await fs.readFile(await download.path(),'utf8')
        assert(!csv.includes(lead.note) && !csv.includes(lead.estimate.prerequisite))
        await page.getByRole('button',{name:en?'Family preview':'家庭对比预览',exact:true}).click()
        const dialog=page.getByRole('dialog')
        await dialog.getByRole('checkbox').first().check()
        assert.equal(await dialog.getByRole('checkbox',{name:en?/Include my first-year/:/加入我的首年/}).isChecked(),false)
        assert.equal(await dialog.getByRole('checkbox',{name:en?/personal dates/:/个人计划日期/}).isChecked(),false)
        await dialog.getByRole('button',{name:en?'Close':'关闭',exact:true}).click()
      } else {
        const browse=page.getByRole('button',{name:'Browse',exact:true}).locator('..')
        assert.equal(await browse.evaluate(el=>getComputedStyle(el).marginTop),'16px')
      }
    }
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
