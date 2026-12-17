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
const conflict={
  application_id:'other-synthetic-award',institution:'Synthetic University B',phase:'applying',
  rule:'Synthetic applying restriction',rule_application_id:'other-synthetic-award',
  rule_award:'Harbour scholarship',rule_institution:'Synthetic University B',
  source_urls:['https://example.invalid/harbour-policy'],
}
test('funding rule action and application revisions invalidate saved checks',async()=>{
 const browser=await chromium.launch({headless:true})
 try{
  const page=await browser.newPage();let reads=0
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url())
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'})
   if(url.pathname==='/api/bootstrap')return route.fulfill({json:{ok:true,data:{mode:'fixture',csrf:'synthetic'}}})
   const action=url.searchParams.get('action')||'applying';reads++
   return route.fulfill({json:{ok:true,data:{action,application_version:1,reviews:[],rules:[],source_urls:[],conflicts:action==='applying'?[conflict]:[],unknowns:action==='holding'?['No official holding restriction is recorded.']:[],linked_admission_id:null,dependency:null}}})
  })
  await page.goto('https://funding.example.invalid/');await page.addScriptTag({content:bundle.script})
  await page.getByText('Funding steps and award conflicts',{exact:true}).click()
  await page.getByText('Synthetic applying restriction',{exact:true}).waitFor()
  await page.getByText('Rule from Harbour scholarship · Synthetic University B',{exact:true}).waitFor()
  assert.equal(await page.getByRole('link',{name:'Read the official restriction'}).getAttribute('href'),conflict.source_urls[0])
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

test('Chinese funding guidance keeps source text verbatim and distinguishes review from permission', async t => {
  const browser=await chromium.launch()
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:390,height:844}})
  page.setDefaultTimeout(5000)
  const text='Official wording · 2027 only'
  const instructions='No official applying restriction is recorded. This is not confirmation that combining awards is allowed. Research the exact award/intake or prepare an inquiry for your approval.'
  const requests=[]
  const data={
    action:'applying',application_version:3,reviews:[{token:'review-1',reviewed:false}],
    rules:[{award_key:'Harbour',intake:'2027',applicant_category:'Undergraduate',action:'applying',scope:'all_awards',text}],
    source_urls:['https://example.invalid/award'],conflicts:[conflict],unknowns:[instructions],
    linked_admission_id:null,dependency:null,
  }
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    assert.equal(route.request().method(),'GET')
    requests.push(url.pathname)
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html lang="zh-CN"><div id="root"></div></html>'})
    if(url.pathname==='/api/bootstrap')return route.fulfill({json:{ok:true,data:{mode:'fixture',csrf:'synthetic'}}})
    return route.fulfill({json:{ok:true,data}})
  })
  await page.goto('https://funding.example.invalid/')
  await page.addScriptTag({content:bundle.script})
  await page.getByText('奖学金申请步骤与冲突',{exact:true}).click()
  await page.getByText(/申请奖学金的限制尚未核实/).waitFor()
  await page.getByText('规则来源：Harbour scholarship · Synthetic University B',{exact:true}).waitFor()
  assert.equal(await page.getByRole('link',{name:'查看官方限制'}).getAttribute('href'),conflict.source_urls[0])
  await page.getByText('核对规则及适用范围',{exact:true}).click()
  await page.getByText(/不会授权访问文件或账户/).waitFor()
  await page.getByRole('button',{name:/我已对照官方来源核实/}).waitFor()
  assert.deepEqual(await page.locator('option').allTextContents(),['申请奖学金','接受奖学金','领取资助'])
  assert.ok((await page.getByRole('listitem').innerText()).includes(text))
  assert.equal(await page.getByRole('link',{name:'查看奖学金说明'}).getAttribute('href'),data.source_urls[0])
  assert.equal(await page.getByText(instructions).count(),0)
  assert.equal(requests.filter(path=>path.endsWith('/funding-rules')).length,1)
})
