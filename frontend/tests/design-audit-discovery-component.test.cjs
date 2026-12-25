const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {PenUniversities} = require('../components/pen-universities.tsx')
  const {PenScholarships} = require('../components/pen-scholarships.tsx')
  const {UniversityProgrammeDirectory} = require('../components/university-programme-directory.tsx')
  const {FundingDraftProvider} = require('../components/funding-draft.tsx')
  const root = createRoot(document.getElementById('root'))
  function App({kind, props}) {
    const [view, setView] = React.useState(props.view)
    const update = patch => {window.patch = patch; setView(current => ({...current, ...patch}))}
    const shared = {...props, view, update, onRetry(){}, onFilters(){}, onOpen(){}, onTracker(){},
      saved(){}, savedItems:[], pagination:{limit:24, offset:0, go(){}}}
    return kind === 'schools' ? React.createElement(PenUniversities, {...shared, renderBookmark(){}, onOpenUniversity(){}})
      : kind === 'awards' ? React.createElement(PenScholarships, shared)
      : React.createElement(UniversityProgrammeDirectory, {universityId:'synthetic', opportunities:[], onOpen(){}, compact:true})
  }
  window.mount = (kind, props, lang) => {
    document.documentElement.lang = lang
    root.render(React.createElement(FundingDraftProvider, {key:kind + lang + (props.empty ? '-empty' : '')}, React.createElement(App, {kind, props})))
  }
`, path.join(__dirname, 'design-audit-discovery-entry.cjs'))

const defaultView = {query:'', scholarshipQuery:'', country:'', degree:'', subject:'', language:'', intake:'', offset:0, limit:24}
const schoolProps = () => ({
  view:{...defaultView}, entries:[], intent:null, total:1, loading:false, error:false,
  matches:[{university:F.institution,matching_programmes:[],matching_programme_count:0,programme_contributed_match:false}],
  countries:['China', 'Canada', 'Finland', 'Germany', 'Japan', 'Australia', 'Ireland', 'Netherlands'],
  facets:{degrees:['bachelor'], subjects:Array.from({length:18}, (_,i) => `Subject ${i}`)},
})

async function scenario(run, width=390) {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage({viewport:{width,height:844}})
    page.setDefaultTimeout(5000)
    const errors=[]
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><div id="root"></div></body></html>'})
      if (url.pathname === '/api/bootstrap') return route.fulfill({json:{ok:true,data:{csrf:'synthetic',mode:'fixture',route:'fixture'}}})
      if (url.pathname.endsWith('/programme-directory')) return route.fulfill({json:{ok:true,data:{
        academic_units:null,
        sources:[{key:'official',label:'Official catalogue',url:'https://university.example.invalid/programmes',coverage:'complete',checked_on:'2026-12-01',scope:'Synthetic programme directory',audience:'general'}],
        programmes:[{name:'Synthetic degree',level:'bachelor',unit:'Engineering',languages:['English'],source_key:'official',url:'https://university.example.invalid/course'}],
      }}})
      return route.abort()
    })
    await page.goto('https://discovery-design.example.invalid/')
    await page.addStyleTag({content:'*{box-sizing:border-box}body{margin:0;background:#282624}#root{container:workspace / inline-size;padding:16px}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}'+bundle.css})
    await page.addScriptTag({content:bundle.script})
    await run(page)
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}

for (const lang of ['en','zh-CN']) {
  test(`explicit Wren language choices can be removed and reset without a teaching-language facet (${lang})`, {timeout:30000},()=>scenario(async page=> {
    const props=schoolProps()
    props.view.assistantLanguage='english,chinese'
    props.view.subject='Subject 17'
    await page.evaluate(({props,lang})=>window.mount('schools',props,lang),{props,lang})
    const english=page.getByRole('button',{name:lang==='en'?'Remove filter English':'移除筛选 英语',exact:true})
    const chinese=page.getByRole('button',{name:lang==='en'?'Remove filter Chinese':'移除筛选 中文',exact:true})
    await english.click()
    assert.equal(await page.evaluate(()=>window.patch.assistantLanguage),'chinese')
    assert.equal(await english.count(),0)
    await chinese.waitFor()
    await page.getByRole('button',{name:lang==='en'?'Remove filter Subject 17':'移除筛选 Subject 17',exact:true}).waitFor()
    await page.getByRole('button',{name:lang==='en'?'Filters 2':'筛选 2',exact:true}).click()
    const panel=page.locator('#university-filters')
    assert.equal(await panel.getByText(lang==='en'?'Teaching language':'授课语言',{exact:true}).count(),0)
    await panel.getByRole('button',{name:lang==='en'?'Reset':'重置',exact:true}).click()
    assert.equal(await page.evaluate(()=>window.patch.assistantLanguage),'')
    assert.equal(await page.evaluate(()=>window.patch.subject),'')
    assert.equal(await chinese.count(),0)
  }))

  for (const width of [390,1366]) test(`all university filter categories retain direct choices without inline searches (${lang}, ${width})`, {timeout:30000},()=>scenario(async page=> {
    const props=schoolProps()
    props.entries=[{...F.degree,target:{...F.degree.target,intake:'2027'}}]
    props.facets.languages=['english','chinese']
    await page.evaluate(({props,lang})=>window.mount('schools',props,lang),{props,lang})
    await page.locator('#university-results').waitFor()
    const panel=page.locator('#university-filters')
    if (!await panel.isVisible()) await page.getByRole('button',{name:lang==='en'?'Filters':'筛选',exact:true}).click()
    for (const summary of await panel.locator('summary').all()) {
      if (!await summary.evaluate(node=>node.parentElement.open)) await summary.click()
    }
    assert.equal(await panel.getByRole('searchbox').count(),0)
    assert.equal(await panel.getByRole('textbox').count(),0)
    assert.equal(await panel.getByRole('button',{name:lang==='en'?'Open map':'打开地图',exact:true}).count(),0)
    assert.equal(await panel.getByText(lang==='en'?'Teaching language':'授课语言',{exact:true}).count(),0)
    await panel.getByRole('checkbox',{name:'Subject 17',exact:true}).check()
    assert.equal(await page.evaluate(()=>window.patch.subject),'Subject 17')
    await panel.getByRole('checkbox',{name:lang==='en'?'China':'中国',exact:true}).check()
    assert.equal(await page.evaluate(()=>window.patch.country),'China')
    await panel.getByRole('checkbox',{name:'2027',exact:true}).check()
    assert.equal(await page.evaluate(()=>window.patch.intake),'2027')
    await panel.getByRole('button',{name:lang==='en'?'Close filters':'关闭筛选',exact:true}).click()
    await page.getByRole('textbox',{name:lang==='en'?'Search universities, programmes or cities':'搜索大学、项目或城市'}).fill('Synthetic')
    assert.equal(await page.evaluate(()=>window.patch.query),'Synthetic')
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  },width))

  test(`scholarship destination choices have no inline search (${lang})`,{timeout:30000},()=>scenario(async page=> {
    const props={view:{...defaultView},items:[],entries:[],total:0,countries:schoolProps().countries,intent:null}
    await page.evaluate(({props,lang})=>window.mount('awards',props,lang),{props,lang})
    await page.getByRole('button',{name:lang==='en'?'Filters':'筛选',exact:true}).click()
    const panel=page.locator('#award-filters')
    await panel.locator('summary').filter({hasText:lang==='en'?'Destination':'目的国家'}).click()
    assert.equal(await panel.getByRole('searchbox').count(),0)
    assert.equal(await panel.getByRole('textbox').count(),0)
    await panel.getByRole('checkbox',{name:lang==='en'?'Canada':'加拿大',exact:true}).check()
    assert.equal(await page.evaluate(()=>window.patch.country),'Canada')
    await panel.getByRole('button',{name:lang==='en'?'Close filters':'关闭筛选',exact:true}).click()
    const search=page.getByRole('searchbox',{name:lang==='en'?'Search scholarships':'搜索奖学金'})
    await search.fill('Research')
    assert.equal(await page.evaluate(()=>window.patch.scholarshipQuery),'Research')
  }))

  test(`discovery filters keep focused options and results action visible in both directions (${lang})`, {timeout:30000}, () => scenario(async page => {
    await page.evaluate(({props,lang}) => window.mount('schools',props,lang), {props:schoolProps(),lang})
    await page.getByRole('button',{name:lang==='en'?'Filters':'筛选',exact:true}).click()
    const panel=page.locator('#university-filters')
    await panel.locator('summary').filter({hasText:lang==='en'?'Subject':'专业方向'}).click()
    await panel.getByRole('checkbox',{name:'Subject 17',exact:true}).waitFor()
    assert.equal(await panel.getByRole('searchbox').count(),0)
    assert.equal(await panel.getByRole('textbox').count(),0)
    assert.equal(await panel.getByRole('checkbox',{name:/Subject/}).count(),18)
    await panel.locator('summary').filter({hasText:lang==='en'?'Destination':'国家或地区'}).click()
    const action=panel.getByRole('button',{name:lang==='en'?'Show 1 result':'显示 1 个结果',exact:true})
    const boxes=panel.getByRole('checkbox')
    const count=await boxes.count()
    assert(count>20)
    for (const index of [...Array(count).keys(),...Array(count).keys()].map((i,n)=>n<count?i:count-i-1)) {
      await boxes.nth(index).focus()
      const visible=await boxes.nth(index).evaluate(input=> {
        const row=input.closest('label').getBoundingClientRect()
        const body=input.closest('[class*=filterBody]').getBoundingClientRect()
        return row.top>=body.top-1 && row.bottom<=body.bottom+1
      })
      assert(visible,`Filter ${index} must stay fully visible`)
      assert(await action.isVisible())
      const footer=await action.boundingBox()
      assert(footer.y>=0 && footer.y+footer.height<=844)
    }
    assert.equal(await panel.locator('[class*=filterHead]').evaluate(node=>getComputedStyle(node).position),'static')
    assert.equal(await panel.getByRole('button',{name:lang==='en'?'Open map':'打开地图',exact:true}).count(),0)
    assert.equal(await panel.locator('summary').filter({hasText:lang==='en'?'Teaching language':'授课语言'}).count(),0)
    await panel.getByRole('checkbox',{name:lang==='en'?'China':'中国',exact:true}).check()
    assert.equal(await page.evaluate(()=>window.patch.country),'China')
    await action.click()
    assert.equal(await page.locator('#university-results').evaluate(node=>node===document.activeElement),true)
  }))

  test(`empty university searches keep recovery beside the query without result-only tools (${lang})`, {timeout:30000}, () => scenario(async page => {
    const props=schoolProps()
    props.empty=true
    props.view.query='no-matching-university'
    props.matches=[]
    props.total=0
    await page.evaluate(({props,lang})=>window.mount('schools',props,lang),{props,lang})
    const search=page.getByRole('textbox',{name:lang==='en'?'Search universities, programmes or cities':'搜索大学、项目或城市'})
    await search.waitFor()
    assert.equal(await search.getAttribute('placeholder'),lang==='en'?'University, programme or city':'大学、项目或城市')
    assert(await search.getAttribute('aria-describedby'))
    const filters=page.getByRole('button',{name:lang==='en'?'Filters':'筛选',exact:true})
    assert.equal(await filters.innerText(),lang==='en'?'Filters':'筛选')
    assert.equal(await page.getByRole('combobox').count(),0)
    assert.equal(await page.locator('summary').filter({hasText:lang==='en'?'Compare funding':'比较资助'}).count(),0)
    const reset=page.getByRole('button',{name:lang==='en'?'Show all universities':'显示全部大学',exact:true})
    assert((await reset.boundingBox()).y<(await page.locator('#university-results').boundingBox()).y)
    await reset.click()
    assert.equal(await search.inputValue(),'')
  },320))
}

test('programme filters stay folded behind one counted disclosure and keep the section accessible', {timeout:30000},()=>scenario(async page=> {
  await page.evaluate(()=>window.mount('programmes',{view:{}},'en'))
  await page.getByRole('link',{name:'Synthetic degree',exact:true}).waitFor()
  const heading=page.locator('#university-programme-directory')
  assert.equal(await heading.getAttribute('class'),'sr-only')
  assert.equal(await page.getByRole('combobox').count(),0)
  const disclosure=page.locator('summary').filter({hasText:'Programme filters'})
  await disclosure.click()
  await page.getByRole('combobox',{name:'Degree',exact:true}).selectOption('bachelor')
  assert.match(await disclosure.innerText(),/1/)
  assert.equal(await page.getByRole('link',{name:'Synthetic degree',exact:true}).isVisible(),true)
}))

test('scholarship results group the tracker with accessible page controls and align funding fields', {timeout:30000},()=>scenario(async page=> {
  await page.evaluate(()=>window.mount('awards',{view:{query:'',scholarshipQuery:'',degree:'',country:''},entries:[],items:[{id:'one',title:'Synthetic Scholarship',country:'China',scope_levels:['bachelor'],application_process:'application'}],total:1,countries:[],intent:null},'en'))
  const tracker=page.getByRole('button',{name:'Open tracker',exact:true})
  await tracker.waitFor()
  assert.equal(await tracker.evaluate(node=>Boolean(node.closest('[class*=headTools]'))),true)
  const pageSize=page.getByRole('combobox',{name:'Results per page',exact:true})
  assert((await pageSize.boundingBox()).height>=44)
  assert((await page.getByRole('combobox',{name:'Sort awards'}).boundingBox()).height>=44)
  await pageSize.selectOption('48')
  assert.equal(await page.evaluate(()=>window.patch.limit),48)
  const planner=page.locator('details').filter({has:page.locator('summary').filter({hasText:'Find an affordable route'})}).first()
  assert.equal(await planner.evaluate(node=>getComputedStyle(node.parentElement).borderTopWidth),'0px')
  await planner.locator(':scope > summary').click()
  const degree=page.getByRole('combobox',{name:'Degree for funding comparison'})
  const budget=page.getByRole('textbox',{name:'Maximum out of pocket'})
  assert(Math.abs((await degree.boundingBox()).x-(await budget.boundingBox()).x)<=1)
  assert.equal(await page.getByText('Your degree filters the programmes in this comparison. The award list has separate filters.',{exact:true}).isVisible(),true)
}))

test('a failed university refresh identifies retained results without claiming a cache', {timeout:30000},()=>scenario(async page=> {
  const props=schoolProps()
  props.error=true
  await page.evaluate(props=>window.mount('schools',props,'en'),props)
  const error=page.getByRole('alert')
  await error.waitFor()
  assert.match(await error.innerText(),/Could not refresh university results/)
  assert.match(await error.innerText(),/previous results remain visible and may not match your latest search/)
  assert.doesNotMatch(await error.innerText(),/cached/i)
  assert.equal(await error.getByRole('button',{name:'Retry',exact:true}).isVisible(),true)
  assert.equal(await page.getByRole('article').count(),1)
}))
