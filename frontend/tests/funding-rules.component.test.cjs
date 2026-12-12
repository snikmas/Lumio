const {test}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const bundle=browserBundle(`
 const React=require('react');const {createRoot}=require('react-dom/client')
 const {FundingRulesPanel}=require('../components/funding-rules-panel.tsx')
 const root=createRoot(document.getElementById('root'))
 window.draw=(revision)=>root.render(React.createElement(FundingRulesPanel,{applicationId:'synthetic-award',revision}))
 window.draw(1)
`,path.join(__dirname,'funding-rules-entry.cjs'))
test('funding rule action and application revisions invalidate saved checks',async()=>{
 const browser=await chromium.launch({headless:true})
 try{
  const page=await browser.newPage();let reads=0
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url())
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'})
   if(url.pathname==='/api/bootstrap')return route.fulfill({json:{ok:true,data:{mode:'fixture',csrf:'synthetic'}}})
   const action=url.searchParams.get('action')||'applying';reads++
   return route.fulfill({json:{ok:true,data:{action,application_version:1,reviews:[],rules:[],source_urls:[],conflicts:action==='applying'?[{application_id:'other-synthetic-award',institution:'Synthetic University B',phase:'applying',rule:'Synthetic applying restriction',source_urls:[]}]:[],unknowns:action==='holding'?['No official holding restriction is recorded.']:[],linked_admission_id:null,dependency:null}}})
  })
  await page.goto('https://funding.example.invalid/');await page.addScriptTag({content:bundle.script})
  await page.getByText('Funding steps and award conflicts',{exact:true}).click()
  await page.getByText('Synthetic applying restriction',{exact:true}).waitFor()
  await page.getByRole('combobox').selectOption('holding')
  await page.getByText('No official holding restriction is recorded.',{exact:true}).waitFor()
  assert.equal(await page.getByText('Synthetic applying restriction',{exact:true}).count(),0)
  const previous=reads;await page.evaluate(()=>window.draw(2))
  await page.waitForFunction(()=>document.querySelector('[role="status"]')?.textContent==='No official holding restriction is recorded.')
  assert.ok(reads>previous)
  await page.getByRole('button',{name:'Recheck current records'}).click()
  await page.getByText('No official holding restriction is recorded.',{exact:true}).waitFor()
 }finally{await browser.close()}
})
