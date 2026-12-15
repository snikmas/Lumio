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
  const root = createRoot(document.getElementById('root'))
  function App({props}) {
    const [view,setView] = React.useState(props.view)
    const update = patch => {window.patches.push(patch);setView(value=>({...value,...patch}))}
    return React.createElement(PenUniversities, {...props,view,update,onOpenUniversity(){},renderBookmark(){return null},onRetry(){},
      pagination:{offset:view.offset,limit:24,go:offset=>update({offset})}})
  }
  window.mount = props => {window.patches=[];root.render(React.createElement(App,{props}))}
`, path.join(__dirname,'explore-universities-entry.cjs'))

function props() {
  const matches=Array.from({length:30},(_,i)=>({
    university:{...F.institution,university_id:`u${i}`,name:`University ${String(i).padStart(2,'0')}`},
    matching_programmes:[],matching_programme_count:0,programme_contributed_match:false,
  }))
  const entries=matches.map((match,i)=>({...F.degree,opportunity_id:`p${i}`,university_id:match.university.university_id,
    fees:[{description:'Tuition',money:{currency:'GBP',amount:i>=27?'1000':'30000'},period:'academic_year',note:''}],
    catalogue:{...F.degree.catalogue,costs:[]}}))
  return {matches,entries,total:30,countries:['China'],loading:false,error:false,
    view:{query:'',degree:'',country:'',subject:'',language:'',intake:'',offset:24},
    intent:{degree:null,country:null,chineseTaught:false,budget:{amount:2000,currency:'GBP',period:'year'}}}
}

test('university controls filter the full catalogue from a later page and do not infer China teaching language', {timeout:30000}, async()=> {
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage()
    page.setDefaultTimeout(5000)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'}))
    await page.goto('https://university-test.example.invalid/')
    await page.addScriptTag({content:bundle.script})
    await page.evaluate(props=>window.mount(props),props())
    await page.getByRole('button',{name:'University 24',exact:true}).waitFor()
    assert.equal(await page.locator('article').count(),6)
    const filters = page.getByRole('button',{name:'Filters',exact:true})
    assert.equal(await filters.getAttribute('aria-expanded'),'false')
    assert.equal(await page.getByRole('checkbox',{name:'Tuition within my budget'}).count(),0)
    await filters.click()
    assert.equal(await filters.getAttribute('aria-expanded'),'true')
    await page.getByText('Advanced filters',{exact:true}).click()
    await page.getByRole('checkbox',{name:'Tuition within my budget'}).check()
    await page.getByText('3 universities match these filters',{exact:true}).waitFor()
    assert.equal(await page.locator('article').count(),3)
    assert.match(await page.locator('article').first().innerText(),/University 27/)
    assert.equal(await page.evaluate(()=>window.patches.at(-1).offset),0)
    const next=props()
    next.intent={...next.intent,degree:'bachelor',country:'China',budget:null}
    await page.evaluate(props=>window.mount(props),next)
    await page.waitForFunction(()=>window.patches.some(patch=>patch.country==='China'))
    const patches=await page.evaluate(()=>window.patches)
    assert.equal(patches.find(patch=>patch.country==='China').degree,'bachelor')
    assert.equal(patches.find(patch=>patch.country==='China').language,undefined)
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})

test('Ember catalogue keeps five complete rows in a desktop pane and preserves filters on narrow screens', {timeout:30000}, async()=> {
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage({viewport:{width:890,height:768}})
    page.setDefaultTimeout(5000)
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'}))
    await page.goto('https://university-test.example.invalid/')
    await page.addStyleTag({content:'*{box-sizing:border-box}body{margin:0}#root{container:workspace / inline-size;padding:20px}'+bundle.css})
    await page.addScriptTag({content:bundle.script})
    const data=props()
    data.view.offset=0
    await page.evaluate(props=>window.mount(props),data)
    await page.getByRole('button',{name:'University 00',exact:true}).waitFor()
    const rows=await page.locator('article').evaluateAll(articles=>articles.map(article=> {
      const rect=article.getBoundingClientRect()
      return {top:rect.top,bottom:rect.bottom,height:rect.height}
    }))
    assert(rows.filter(row=>row.bottom<=768).length>=5)
    assert(rows.every(row=>row.height<=100))
    const filters=page.getByRole('button',{name:/^Filters/})
    await filters.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('checkbox',{name:'China',exact:true}).check()
    await filters.click()
    assert.equal(await filters.getAttribute('aria-expanded'),'false')
    assert.equal(await page.evaluate(()=>window.patches.at(-1).country),'China')
    await page.setViewportSize({width:390,height:844})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    const box=await filters.boundingBox()
    assert(box.height>=44)
    await filters.click()
    assert.equal(await page.getByRole('checkbox',{name:'China',exact:true}).isChecked(),true)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  } finally {await browser.close()}
})
