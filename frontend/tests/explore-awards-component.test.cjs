const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {PenScholarships} = require('../components/pen-scholarships.tsx')
  const {useCatalogueLocation} = require('../lib/use-catalogue-location.ts')
  const root = createRoot(document.getElementById('root'))
  function App({items, entries, amountCount}) {
    const [view, setView] = React.useState({country:'', degree:'', query:'', scholarshipQuery:'', offset:0})
    window.view = view
    return React.createElement(PenScholarships, {
      view, update: patch => setView(previous => ({...previous,...patch})),
      onFilters: params => {window.params = Object.fromEntries(new URLSearchParams(params))},
      onOpen: id => {window.opened = id},
      items, entries, amountCount, total: items.length,
      countries: ['Canada', 'China', 'Germany'],
      intent: {degree: 'bachelor', country: 'China', countries: ['China','Canada']},
      saved: () => undefined, savedItems: [], loading: false, error: false,
      pagination: {limit: 24, offset: 0},
    })
  }
  function Mobile() {
    const navigation = useCatalogueLocation('explore')
    const items = Array.from({length:24}, (_, i)=>({id:String(i), title:'Award '+(i+1), country:'Canada'}))
    return React.createElement('div', {ref:navigation.body,tabIndex:-1},
      React.createElement('div',{hidden:navigation.location!=='list'},
        React.createElement(PenScholarships,{items,entries:[],total:24,view:navigation.view,
          update:navigation.update,onFilters(){},countries:[],onOpen:navigation.openOpportunity,
          savedItems:[],pagination:{limit:24,offset:0}})),
      navigation.location==='opportunity' && React.createElement('button',{onClick:navigation.back},'Close details'))
  }
  window.mobile = () => root.render(React.createElement(Mobile))
  window.mount = props => root.render(React.createElement(App, props))
`, path.join(__dirname,'explore-awards-entry.cjs'))

test('award defaults include all profile destinations and preserve leads until explicit filtering',
  {timeout:30000}, async () => {
    const browser = await chromium.launch({headless:true})
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', route => route.fulfill({contentType:'text/html',
        body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'}))
      await page.goto('https://award-test.example.invalid/')
      await page.addScriptTag({content:bundle.script})
      await page.evaluate(() => window.mount({
        amountCount: 1,
        items: [
          {id:'one', title:'Travel award', country:'Canada', opportunity_id:'travel', indexed_amount:true},
          {id:'two', title:'Fee waiver', country:'China', opportunity_id:'waiver', application_process:'application', scope_levels:['bachelor']},
          {id:'three', title:'Visiting award', country:'China', applicant_scope:'exchange_only',award_level:'postgraduate'},
        ],
        entries: [
          {opportunity_id:'travel', scholarship:{benefits:[{period:'once',money:{amount:'10949.25',currency:'CAD'}}]}},
          {opportunity_id:'waiver', scholarship:{benefits:[{tuition_percent:'45'}]}},
        ],
      }))
      await page.waitForFunction(() => window.view.country === 'China,Canada' && window.params.award_level === 'bachelor')
      assert.deepEqual(await page.evaluate(() => window.params),
        {award_sort:'deadline', award_level:'bachelor', award_international:'true'})
      await page.getByText('Canada matches your destination').waitFor()
      const rows = page.getByRole('article')
      const unknown = page.getByText('Degree level and application method are unverified unless listed.',{exact:true})
      assert.equal(await unknown.count(),1)
      assert.equal(await rows.getByText(/Level unconfirmed|Method unconfirmed/).count(),0)
      for (const name of ['Travel award', 'Fee waiver', 'Visiting award']) {
        assert.equal(await rows.getByRole('button',{name:'Details for '+name,exact:true}).count(),1)
      }
      assert.match(await rows.nth(1).innerText(),/Separate application/)
      assert.match(await rows.nth(1).innerText(),/Bachelor/)
      assert.match(await rows.last().innerText(),/Title suggests Postgraduate/)
      assert.match(await rows.first().innerText(), /CAD 10949\.25/)
      assert.match(await rows.last().innerText(), /Exchange or visiting students only/)
      await page.getByRole('button',{name:'Visiting award',exact:true}).click()
      await page.getByText('Only for incoming non-degree exchange or visiting students.').waitFor()
      await page.getByRole('button',{name:'Fee waiver',exact:true}).click()
      await page.getByText('45% of tuition').waitFor()
      await page.getByRole('button',{name:'View award details'}).click()
      assert.equal(await page.evaluate(() => window.opened), 'waiver')

      await page.getByRole('complementary',{name:'Filters',exact:true}).waitFor()
      const level = page.getByRole('checkbox',{name:'Postgraduate',exact:true})
      await level.check()
      await page.waitForFunction(() => window.params.award_known_level === 'true' && window.params.award_level === 'postgraduate')
      await level.uncheck()
      await page.waitForFunction(() => !window.params.award_known_level && window.params.award_level === 'bachelor')
      await page.getByRole('button',{name:'All awards'}).click()
      await page.waitForFunction(() => window.view.country === '' && !window.params.award_level)
      await page.getByRole('button',{name:'For you'}).click()
      await page.waitForFunction(() => window.view.country === 'China,Canada')
      await page.getByRole('button',{name:'Remove filter: China'}).click()
      await page.waitForFunction(() => window.view.country === 'Canada')
      await page.getByRole('searchbox',{name:'Search scholarships'}).fill('Vancouver')
      await page.getByText('Advanced filters',{exact:true}).click()
      await page.getByRole('checkbox',{name:'Indexed amount with currency (1)'}).check()
      await page.waitForFunction(() => window.params.award_amount === 'true')
      await page.evaluate(() => window.mount({items:[], entries:[], amountCount:0}))
      await page.getByText(/search programmes first/).waitFor()
      assert.equal(await unknown.count(),0)
      await page.getByRole('button',{name:'Include awards without an indexed amount'}).click()
      await page.waitForFunction(() => !window.params.award_amount)
      await page.getByText(/0 awards with comparable amounts/).waitFor()
      assert.equal(await page.getByRole('checkbox',{name:/Indexed amount/}).count(),0)
      assert.equal(await page.locator('option[value="amount"]').count(),0)
      assert.equal(await page.evaluate(() => window.view.country), 'Canada')
      assert.equal(await page.evaluate(() => window.view.scholarshipQuery), 'Vancouver')
      await page.setViewportSize({width:390,height:844})
      await page.addStyleTag({content:'*{box-sizing:border-box}#root{container:workspace / inline-size}'+bundle.css})
      await page.evaluate(()=>window.mobile())
      await page.getByRole('searchbox',{name:'Search scholarships'}).fill('Award')
      const title = page.getByRole('button',{name:'Award 18',exact:true})
      await title.evaluate(button=>button.scrollIntoView({block:'center'}))
      const y = await title.evaluate(button=>button.getBoundingClientRect().top)
      await title.click()
      await page.getByRole('button',{name:'Close details'}).click()
      assert.equal(await title.evaluate(button=>document.activeElement===button),true)
      assert(Math.abs((await title.boundingBox()).y - y)<2)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await page.evaluate(()=>{
        document.documentElement.lang='zh-CN'
        window.mount({entries:[],items:[
          {id:'one', title:'Travel award', country:'Canada',application_process:'unknown'},
          {id:'two', title:'Fee waiver', country:'China',application_process:'application',scope_levels:['bachelor']},
          {id:'three', title:'Visiting award', country:'China',applicant_scope:'exchange_only'},
        ]})
      })
      await page.getByText('未注明的学位层次和申请方式仍待核实。',{exact:true}).waitFor()
      assert.equal(await rows.getByText(/层次待核实|申请方式未确认/).count(),0)
      for (const name of ['Travel award', 'Fee waiver', 'Visiting award']) {
        assert.equal(await rows.getByRole('button',{name,exact:true}).count(),1)
        assert.equal(await rows.getByRole('button',{name:name+'详情',exact:true}).count(),0)
      }
      assert.match(await rows.nth(1).innerText(),/需单独申请/)
      assert.match(await rows.nth(1).innerText(),/本科/)
      assert.match(await rows.last().innerText(),/仅限交流或访学学生/)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
