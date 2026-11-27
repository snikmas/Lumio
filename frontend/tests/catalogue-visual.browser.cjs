const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {test,before,after}=require('node:test')
const {chromium}=require('playwright')
const origin=process.env.JINGDONG_QA_URL
if(!origin||!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin))throw Error('Use an isolated fixture origin')
let browser
before(async()=>{browser=await chromium.launch({headless:true})})
after(async()=>{await browser?.close()})
async function run(fn){const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),page=await context.newPage();page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',error=>errors.push(error.message));try{const bootstrap=(await(await context.request.get(`${origin}/api/bootstrap`)).json()).data;assert.equal(bootstrap.mode,'fixture');await page.goto(origin);await page.getByText('离线样例',{exact:true}).waitFor();await fn(page);assert.deepEqual(errors,[])}finally{await context.close()}}
const nav=(page,name)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click()
async function read(page,path){return page.evaluate(async path=>(await(await fetch('/api'+path)).json()).data,path)}

test('Home preserves the journey alongside country-filtered university navigation',{timeout:45000},async()=>run(async page=>{
 const journey=page.getByRole('region',{name:'申请旅程',exact:true})
 const milestones=journey.getByRole('list',{name:'申请里程碑'}).getByRole('button')
 await milestones.last().waitFor()
 assert.equal(await milestones.count(),5)
 const map=page.getByRole('region',{name:'留学目的地地图'})
 await map.getByRole('button',{name:/北美，\d+ 所已收录大学/}).click()
 const universities=await read(page,'/catalogue/universities')
 const canadian=universities.filter(u=>u.country==='Canada')
 await map.getByRole('button',{name:new RegExp(`加拿大 ${canadian.length} 所大学`)}).click()
 await page.waitForFunction(()=>document.querySelector('.filter-grid select')?.value==='Canada')
 assert.equal(await page.getByRole('combobox',{name:'国家或地区',exact:true}).inputValue(),'Canada')
 assert.equal(await page.locator('.university-card').count(),canadian.length)
 const title=await page.locator('.university-card h2').first().textContent()
 await page.locator('.university-card-open').first().click()
 await page.locator('.university-profile').getByRole('heading',{name:title,exact:true}).waitFor()
 await page.getByRole('button',{name:'返回大学列表',exact:true}).click()
 assert.equal(await page.getByRole('combobox',{name:'国家或地区',exact:true}).inputValue(),'Canada')
 assert.equal(await page.locator('.university-card').count(),canadian.length)
}))

test('the maintained Manchester record matches its Chinese name in Explore',{timeout:45000},async()=>run(async page=>{
 const universities=await read(page,'/catalogue/universities')
 const manchester=universities.find(university=>university.university_id==='63aeb941-3434-54bd-9add-4cd60040b76b')
 assert.equal(manchester?.name_zh,'曼彻斯特大学')
 await nav(page,'探索')
 await page.getByLabel('搜索大学、项目、学科或资助',{exact:true}).fill(manchester.name_zh)
 const cards=page.locator('.university-card')
 await cards.getByText(manchester.name_zh,{exact:true}).waitFor()
 assert.equal(await cards.count(),1)
 await cards.getByRole('button',{name:`查看大学详情 · ${manchester.name_zh}`,exact:true}).click()
 const profile=page.locator('.university-profile')
 await profile.getByRole('heading',{name:manchester.name_zh,exact:true}).waitFor()
 const original=profile.getByText(manchester.name,{exact:true})
 assert.equal(await original.isVisible(),false)
 await profile.getByText('查看外文名称',{exact:true}).click()
 await original.waitFor()
}))

test('eight sourced dossiers expose exact date gaps and survive save and reopen',{timeout:90000},async()=>run(async page=>{
 const catalogue=await read(page,'/catalogue?limit=100')
 const dossierIds=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../src/study_abroad/infrastructure/sources/data/routes.json'),'utf8')).routes.map(route=>route.opportunity_id)
 const names=(await read(page,'/bootstrap')).academic_names
 const routes=catalogue.entries.filter(item=>dossierIds.includes(item.opportunity_id))
 assert.equal(routes.length,8)
 await nav(page,'探索');await page.getByRole('button',{name:'项目与资助',exact:true}).click()
 for(const item of routes){
   await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助',exact:true}).fill(item.name)
   const title=names[item.name] || item.name
   const row=page.locator('.opportunity-row').filter({has:page.getByRole('button',{name:title,exact:true})})
   await row.getByRole('button',{name:'查看详情',exact:true}).click()
   const detail=page.locator('.opportunity-detail')
   await detail.getByRole('heading',{name:title,exact:true}).waitFor()
   assert.equal(await detail.locator('.sourced-deadlines article').count(),item.catalogue.deadlines.length)
   for(const deadline of item.catalogue.deadlines){
     const event=detail.locator('.sourced-deadlines article').filter({has:page.getByRole('heading',{name:require('../lib/catalogue-copy.zh.json')[deadline.label] || deadline.label,exact:true})})
     if(!deadline.date)await event.getByText('完整日期待核实',{exact:true}).waitFor()
     else assert((await event.textContent()).includes(deadline.date))
     if(!deadline.timezone)assert((await event.textContent()).includes('时区未提供'))
   }
   if(await detail.getByRole('button',{name:'收藏这个条目',exact:true}).count())await detail.getByRole('button',{name:'收藏这个条目',exact:true}).click()
   await detail.getByRole('button',{name:'取消收藏',exact:true}).waitFor()
   await page.getByRole('button',{name:'返回列表',exact:true}).click()
 }
 await page.reload();await nav(page,'收藏')
 const saved=await read(page,'/saved')
 assert(routes.every(route=>saved.some(item=>item.opportunity_id===route.opportunity_id)))
 await page.getByRole('textbox',{name:'搜索大学、项目、学科或资助',exact:true}).fill('')
 assert((await page.locator('.opportunity-row').count())>=8)
}))

test('maps and cards fit narrow and docked layouts with keyboard navigation',{timeout:60000},async()=>run(async page=>{
 for(const width of [1440,1000,760,390]){
   await page.setViewportSize({width,height:1000})
   await page.goto(origin);await page.getByRole('region',{name:'申请旅程',exact:true}).waitFor()
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Home overflows at ${width}`)
   const explore=page.getByRole('region',{name:'留学目的地地图'}).getByRole('button',{name:/浏览全部/})
   await explore.focus();await explore.press('Enter');await page.locator('.university-card').first().waitFor()
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Catalogue overflows at ${width}`)
   await page.getByRole('button',{name:'问小渡',exact:true}).click()
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Docked catalogue overflows at ${width}`)
   await page.getByRole('button',{name:'收起 小渡 助手',exact:true}).click()
 }
}))
