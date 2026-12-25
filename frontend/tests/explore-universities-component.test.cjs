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
    const filters = page.getByRole('complementary',{name:'Filters',exact:true})
    await filters.waitFor()
    assert.equal(await filters.getByRole('checkbox',{name:'Tuition within my budget'}).count(),0)
    await filters.locator('summary').filter({hasText:'Annual tuition'}).click()
    await page.getByRole('checkbox',{name:'Tuition within my budget'}).check()
    await page.getByText('3 universities found',{exact:true}).waitFor()
    assert.equal(await page.locator('article').count(),3)
    assert.match(await page.locator('article').first().innerText(),/University 27/)
    assert.equal(await page.evaluate(()=>window.patches.at(-1).offset),0)
    const next=props()
    next.intent={...next.intent,degree:'bachelor',country:'China',chineseTaught:true,budget:null}
    await page.evaluate(props=>window.mount(props),next)
    await page.waitForFunction(()=>window.patches.some(patch=>patch.country==='China'))
    const patches=await page.evaluate(()=>window.patches)
    assert.equal(patches.find(patch=>patch.country==='China').degree,'bachelor')
    assert.equal(patches.find(patch=>patch.country==='China').language,undefined)
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})

test('Ember shows two complete rows of three cards, switches to a list and preserves filters on narrow screens', {timeout:30000}, async()=> {
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage({viewport:{width:890,height:768}})
    page.setDefaultTimeout(5000)
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'}))
    await page.goto('https://university-test.example.invalid/')
    await page.addStyleTag({content:'*{box-sizing:border-box}body{margin:0}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}#root{container:workspace / inline-size;padding:20px}'+bundle.css})
    await page.addScriptTag({content:bundle.script})
    const data=props()
    data.view.offset=0
    await page.evaluate(props=>window.mount(props),data)
    await page.getByRole('button',{name:'University 00',exact:true}).waitFor()
    const panel=page.getByRole('complementary',{name:'Filters',exact:true})
    await panel.waitFor()
    const cards=page.getByRole('button',{name:'Card view'})
    const list=page.getByRole('button',{name:'List view'})
    assert.equal(await cards.getAttribute('aria-pressed'),'true')
    const rows=await page.locator('article').evaluateAll(articles=>articles.map(article=> {
      const rect=article.getBoundingClientRect()
      return {top:rect.top,bottom:rect.bottom,left:rect.left,height:rect.height}
    }))
    assert(rows.filter(row=>row.bottom<=768).length>=6)
    assert.equal(new Set(rows.slice(0,6).map(row=>row.top)).size,2)
    assert.equal(new Set(rows.slice(0,6).map(row=>row.left)).size,3)
    assert((await panel.boundingBox()).x<rows[0].left)
    await list.press('Enter')
    assert.equal(await list.getAttribute('aria-pressed'),'true')
    const listRows=await page.locator('article').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().left))
    assert.equal(new Set(listRows).size,1)
    await cards.click()
    await panel.getByRole('button',{name:'Close filters'}).click()
    const filters=page.getByRole('button',{name:/^Filters/})
    await filters.focus()
    await page.keyboard.press('Enter')
    await panel.locator('summary').filter({hasText:'Destination'}).click()
    await page.getByRole('checkbox',{name:'China',exact:true}).check()
    await panel.getByRole('button',{name:'Close filters'}).press('Enter')
    assert.equal(await filters.getAttribute('aria-expanded'),'false')
    assert.equal(await page.evaluate(()=>window.patches.at(-1).country),'China')
    await page.setViewportSize({width:390,height:844})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    const box=await filters.boundingBox()
    assert(box.height>=44)
    await filters.click()
    const dialog=page.getByRole('dialog',{name:'Filters'})
    await dialog.locator('summary').filter({hasText:'Destination'}).click()
    assert.equal(await dialog.getByRole('checkbox',{name:'China',exact:true}).isChecked(),true)
    await page.keyboard.press('Escape')
    await filters.and(page.locator(':focus')).waitFor()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  } finally {await browser.close()}
})
