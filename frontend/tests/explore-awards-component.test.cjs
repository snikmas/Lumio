const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {PenScholarships} = require('../components/pen-scholarships.tsx')
  const root = createRoot(document.getElementById('root'))
  function App({items, entries}) {
    const [view, setView] = React.useState({country:'', scholarshipQuery:'', offset:0})
    window.view = view
    return React.createElement(PenScholarships, {
      view, update: patch => setView(previous => ({...previous,...patch})),
      onFilters: params => {window.params = Object.fromEntries(new URLSearchParams(params))},
      onOpen: id => {window.opened = id},
      items, entries, total: items.length,
      countries: ['Canada', 'China', 'Germany'],
      intent: {degree: 'bachelor', country: 'China', countries: ['China','Canada']},
      saved: () => undefined, savedItems: [], loading: false, error: false,
      pagination: {limit: 24, offset: 0},
    })
  }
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
        items: [
          {id:'one', title:'Travel award', country:'Canada', opportunity_id:'travel'},
          {id:'two', title:'Fee waiver', country:'China', opportunity_id:'waiver'},
        ],
        entries: [
          {opportunity_id:'travel', scholarship:{benefits:[{money:{amount:'10949.25',currency:'CAD'}}]}},
          {opportunity_id:'waiver', scholarship:{benefits:[{tuition_percent:'45'}]}},
        ],
      }))
      await page.waitForFunction(() => window.view.country === 'China,Canada' && window.params.award_level === 'bachelor')
      assert.deepEqual(await page.evaluate(() => window.params),
        {award_sort:'deadline', award_level:'bachelor', award_international:'true'})
      await page.getByText('Canada matches your destination').waitFor()
      const rows = page.getByRole('article')
      assert.match(await rows.first().innerText(), /Level unconfirmed/)
      assert.match(await rows.first().innerText(), /CAD 10949\.25/)
      await page.getByRole('button',{name:'Fee waiver',exact:true}).click()
      await page.getByText('45% of tuition').waitFor()
      await page.getByRole('button',{name:'View award details'}).click()
      assert.equal(await page.evaluate(() => window.opened), 'waiver')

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
      await page.getByRole('checkbox',{name:'Indexed amount with currency'}).check()
      await page.waitForFunction(() => window.params.award_amount === 'true')
      await page.evaluate(() => window.mount({items:[], entries:[]}))
      await page.getByText(/search programmes first/).waitFor()
      await page.getByRole('button',{name:'Include awards without an indexed amount'}).click()
      await page.waitForFunction(() => !window.params.award_amount)
      assert.equal(await page.evaluate(() => window.view.country), 'Canada')
      assert.equal(await page.evaluate(() => window.view.scholarshipQuery), 'Vancouver')
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
