const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const bundle = browserBundle(
  "const React = require('react');const {createRoot} = require('react-dom/client');" +
  "const {PenUniversities} = require('../components/pen-universities.tsx');" +
  "const root = createRoot(document.getElementById('root'));" +
  "const {FundingDraftProvider,useFundingDraft} = require('../components/funding-draft.tsx');" +
  "const {PenSaved} = require('../components/pen-saved.tsx');" +
  `function RequestPlanner(){
    const {setExpanded}=useFundingDraft()
    return React.createElement('button',{onClick:()=>setExpanded(true)},'Request planner')
  }
  function Session(props) {
    const [saved,setSaved] = React.useState(false)
    const [query,onQuery] = React.useState('')
    const [kind,setKind] = React.useState('all')
    window.showSaved = () => setSaved(true)
    return React.createElement(FundingDraftProvider, null, React.createElement(RequestPlanner), saved ?
      React.createElement(PenSaved, {query,onQuery,kind,onKind:setKind, counts:{all:0,programme:0,scholarship:0,schools:0},
        courses:[],awards:[],schools:[],savedItems:[],compare:{entries:[]},onExplore:()=>setSaved(false)}) :
      React.createElement(PenUniversities, {...props, update(){},onOpenUniversity(){},
        renderBookmark(){return null},onRetry(){},pagination:{offset:0,limit:24,go(){}}}))
  }
  window.mount = props => root.render(React.createElement(Session,props))`,
  path.join(__dirname,'funding-entry.cjs'))

const school = (name, campus) => ({
  university: {...F.institution, university_id:name, name, city:campus, country:'China', scholarship_directory_count:2},
  matching_programmes:[{name:'Science',levels:['bachelor'],campus, url:'https://school.example.invalid/science',
    source_key:'school',checked_on:'2026-10-01',applicant_scope:null,opportunity_id:null}],
  matching_programme_count:1,programme_contributed_match:true,
})
const awards=['University Award','Local Award',...Array.from({length:10},(_,i)=>'Award '+i)].map(title=>({
  title, title_zh:title==='University Award'?'工程学院奖学金（SoE）':null,url:'https://school.example.invalid/scholarships',
  source_url:'https://school.example.invalid/sources',checked_on:'2026-12-01'}))

test('China funding comparison survives missing tuition, changing the award and reloading a saved lead',
  {timeout:60000},async()=>{
    const browser=await chromium.launch({headless:true})
    try {
      const page=await browser.newPage({viewport:{width:1050,height:875}})
      page.setDefaultTimeout(7500)
      const errors=[], unexpected=[], queries=[]
      const later=school('College A','Shanghai')
      later.matching_programmes[0].source_url=null
      later.matching_programme_count=21
      page.on('pageerror',e=>errors.push(e.message))
      await page.route('**/*',route=>{
        const request=route.request()
        const url=new URL(request.url())
        if(request.resourceType()==='document') return route.fulfill({contentType:'text/html',
          body:'<!doctype html><html lang="en"><style>*{box-sizing:border-box}#root{container:workspace / inline-size}</style><body><div id="root"></div></body></html>'})
        const ok=data=>route.fulfill({json:{ok:true,data}})
        if(request.method()==='GET' && url.pathname==='/api/source-bookmarks') return ok([])
        if(request.method()==='GET' && url.pathname==='/api/funding-comparisons') return ok([])
        if(request.method()==='GET' && url.pathname==='/api/bootstrap') return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
        if(request.method()==='GET' && url.pathname.endsWith('/scholarship-directory')) return ok({awards,checked_on:'2026-12-01',sources:[]})
        if(request.method()==='GET' && url.pathname==='/api/catalogue/explore') {
          queries.push(Object.fromEntries(url.searchParams))
          const campus=url.searchParams.get('query')==='science'?'Shanghai':'Shenzhen'
          const match={...later,matching_programmes:[{...later.matching_programmes[0],campus}]}
          if (url.searchParams.get('query')==='broader') {
            match.matching_programme_count=49
            match.matching_programmes=Array.from({length:20},(_,i)=>({
              ...later.matching_programmes[0],name:'Other course '+(20+i),
            }))
          }
          return ok({items:[match],total:1,offset:0,limit:1,facets:{degrees:['bachelor'],subjects:[]}})
        }
        unexpected.push(request.method()+' '+url.pathname)
        return route.abort()
      })
      const props={matches:[school('College A','Shanghai'),school('College B','Shenzhen')],entries:[],total:2,
        view:{degree:'bachelor',country:'China',subject:'',language:'',query:'',intake:'',limit:24}, countries:['China'],
        intent:{country:'China',degree:'bachelor',budget:{amount:30000,currency:'CNY',period:'year'}},loading:false,error:false}
      const mount=async(language='en')=>{
        await page.goto('https://funding.example.invalid/')
        await page.evaluate(lang=>{document.documentElement.lang=lang},language)
        await page.addStyleTag({content:bundle.css})
        await page.addScriptTag({content:bundle.script})
        await page.evaluate(props=>window.mount(props),props)
        assert.equal(await page.locator('summary').filter({hasText:/Compare funding|比较资助/}).count(),0)
      await page.getByRole('button',{name:'Request planner'}).click()
      }
      await mount('zh-CN')
      const cities=page.getByLabel(/偏好城市/)
      await cities.fill(await cities.getAttribute('placeholder'))
      await page.getByLabel('仅限校区名称匹配').check()
      await page.getByText('自行选择方案',{exact:true}).click()
      const university=page.getByRole('combobox',{name:'选择大学',exact:true})
      await university.waitFor()
      const choices=university.locator('option')
      assert.deepEqual(await choices.allTextContents(),['选择大学','College A','College B'])
      await mount()
      assert.equal(await page.locator('article').count(),2)
      const compare = page.getByRole('button',{name:'Compare research leads'})
      assert.equal(await compare.count(),0)
      await page.getByLabel('Subject or programme name').fill('Economics')
      await page.getByText(/No matching programme in the loaded listings/).waitFor()
      await page.getByLabel('Subject or programme name').fill('Science')
      await page.getByText(/No verified tuition or linked award/).waitFor()
      await compare.click()
      assert.equal(await page.getByText('Year 1 if I win',{exact:true}).count(),0)
      const status=name=>page.getByText(name,{exact:true})
      await status('Cost still unclear').first().waitFor()
      const input=name=>page.getByLabel(name,{exact:true})
      assert.equal(await input('Maximum out of pocket').inputValue(),'30000')
      const selectAward=async name=>{
        await page.locator('select option').filter({hasText:name}).first().waitFor({state:'attached'})
        await page.getByLabel('Scholarship to check').selectOption({label:name})
      }
      const search = page.getByRole('searchbox',{name:/Search award titles/})
      await search.fill('工程学院奖学金(SoE)')
      await selectAward('University Award')
      const award = page.getByLabel('Scholarship to check')
      assert.equal(await award.locator('optgroup option').count(),1)
      const selected = await award.inputValue()
      assert.ok(selected)
      await page.getByLabel('Planned intake').pressSequentially('September 2027')
      assert.equal(await award.inputValue(),selected)
      await search.fill('')
      const fill=async(name,value)=>input(name).fill(String(value))
      for (const [name,value] of Object.entries({Tuition:45000,Housing:18000,Food:2000,Insurance:0,Travel:0,'Fees & other costs':0})) {
        await fill(name,value)
        if(value) await input(name+' coverage').selectOption(name==='Tuition'?'direct':'excluded')
      }
      await status('Only if I win').waitFor()
      assert.equal(await status('CNY 65,000').count(),1)
      assert.equal(await status('CNY 20,000').count(),1)
      await page.getByText('Timing, cash upfront and renewal').click()
      await fill('Deposit due','2027-03-01')
      await fill('Award decision','2027-04-01')
      await page.getByText(/Deposit due before the award decision/).waitFor()
      await page.getByRole('button',{name:'Save lead on this device'}).click()
      await status('Saved in this browser.').waitFor()
      await selectAward('Local Award')
      assert.equal(await input('Tuition coverage').inputValue(),'unknown')
      assert.equal(await input('Award decision').inputValue(),'')
      assert.equal(await status('Only if I win').count(),0)
      await mount()
      await page.getByText(/Saved leads on this device/).click()
      await page.getByRole('button',{name:'Reopen'}).click()
      await status('Only if I win').waitFor()
      assert.equal(await input('Tuition').inputValue(),'45000')
      assert.equal(await input('Tuition coverage').inputValue(),'direct')
      assert.equal(await page.getByText(/current programme record differs/).count(),0)
      await page.getByLabel(/Preferred cities/).fill('Shenzhen')
      await page.getByLabel('Require a matching campus').check()
      await status('Outside current results').waitFor()
      assert.equal(await status('Only if I win').count(),0)
      await page.setViewportSize({width:375,height:820})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      await fill('Tuition',35000)
      await fill('Housing',8000)
      await page.evaluate(()=>window.showSaved())
      await page.getByRole('button',{name:'All saved 1'}).waitFor()
      const [download] = await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Export list'}).click()])
      const contents = await require('node:fs/promises').readFile(await download.path(),'utf8')
      assert.match(contents,/"browser lead","Science","College A"/)
      assert.match(contents,/"September 2027"/)
      assert.match(contents,/"University Award"/)
      assert.doesNotMatch(contents,/45000|30000|18000/)
      await page.getByRole('button',{name:'Courses 0'}).click()
      await status('No courses saved yet.').waitFor()
      await page.getByRole('button',{name:'Scholarships 0'}).click()
      await status('No scholarships saved yet.').waitFor()
      await page.getByRole('button',{name:'View all saved options'}).click()
      await page.getByRole('button',{name:'Open saved comparison'}).click()
      await page.getByRole('button',{name:'Reopen'}).click()
      const edit = page.getByRole('button',{name:'Edit costs'})
      assert.equal(await edit.count(),1)
      assert.equal(await input('Tuition').inputValue(),'35000')
      assert.equal(await input('Housing').inputValue(),'8000')
      await edit.click()
      await page.waitForFunction(()=>document.activeElement.tagName==='H3' && document.activeElement.getBoundingClientRect().bottom<innerHeight)
      await page.getByRole('button',{name:'Reset comparison'}).click()
      await page.getByRole('button',{name:'Discard unsaved changes'}).click()
      assert.equal(await edit.count(),0)
      await page.getByRole('button',{name:'Reopen'}).click()
      assert.equal(await input('Tuition').inputValue(),'45000')
      assert.equal(await input('Housing').inputValue(),'18000')
      // The saved programme now appears on a later page. Recheck its identity using the active filters.
      await page.evaluate(()=>{
        const key='lumio.funding-leads.v1'
        const [lead]=JSON.parse(localStorage.getItem(key))
        localStorage.setItem(key,JSON.stringify([{...lead,programmeOffset:20}]))
      })
      props.matches[0].matching_programme_count=21
      props.matches[0].matching_programmes=Array.from({length:20},(_,i)=>({
        ...props.matches[0].matching_programmes[0],name:'Other course '+i,
      }))
      props.searchParams='tab=universities&degree=bachelor&country=China&query=science'
      await mount()
      await page.getByText(/Saved leads on this device/).click()
      await page.getByRole('button',{name:'Reopen'}).click()
      await status('Only if I win').waitFor()
      assert.deepEqual(queries.at(-1),{tab:'universities',degree:'bachelor',country:'China',query:'science',
        university_id:'College A',offset:'0',limit:'1',programme_offset:'20'})
      props.searchParams=props.searchParams.replace('science','design')
      await page.evaluate(data=>window.mount(data),props)
      await status('Outside current results').waitFor()
      assert.equal(await status('Only if I win').count(),0)
      assert.equal(queries.at(-1).query,'design')
      props.matches[0].matching_programme_count=49
      props.searchParams=props.searchParams.replace('design','broader')
      await page.evaluate(data=>window.mount(data),props)
      await status('Programme not yet verified').waitFor()
      await page.getByText(/A programme may have moved to another page/).waitFor()
      assert.equal(await status('Outside current results').count(),0)
      assert.equal(await status('Only if I win').count(),0)
      assert.equal(await input('Tuition').inputValue(),'45000')
      assert.deepEqual(errors,[])
      assert.deepEqual(unexpected,[])
    } finally {await browser.close()}
  })

test('Workspace saves need a click, keep distinct copies, and reopen with only the opted-in details',
  {timeout:60000},async()=>{
    const browser=await chromium.launch({headless:true})
    try {
      const page=await browser.newPage({viewport:{width:375,height:820}})
      page.setDefaultTimeout(5000)
      const saved=[], posts=[], errors=[], unexpected=[]
      page.on('pageerror',error=>errors.push(error.message))
      await page.route('**/*',route=>{
        const request=route.request()
        const {pathname}=new URL(request.url())
        if(request.resourceType()==='document') return route.fulfill({contentType:'text/html',
          body:'<!doctype html><html lang="en"><style>*{box-sizing:border-box}#root{container:workspace / inline-size}</style><body><div id="root"></div></body></html>'})
        const ok=data=>route.fulfill({json:{ok:true,data}})
        if(request.method()==='GET' && pathname==='/api/bootstrap') return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
        if(request.method()==='GET' && pathname.endsWith('/scholarship-directory')) return ok({awards,checked_on:'2026-12-01',sources:[]})
        if(request.method()==='GET' && pathname==='/api/source-bookmarks') return ok([])
        if(pathname==='/api/funding-comparisons') {
          if(request.method()==='GET') return ok(saved)
          if(request.method()==='POST') {
            const body=request.postDataJSON()
            posts.push(body)
            if(posts.length===1) return route.fulfill({status:503,json:{ok:false,error:{code:'unavailable'}}})
            const item={comparison_id:String(posts.length).repeat(64),saved_at:'2026-12-16T12:00:00Z',snapshot:body.snapshot}
            saved.unshift(item)
            return ok(item)
          }
        }
        unexpected.push(request.method()+' '+pathname)
        return route.abort()
      })
      const props={matches:[school('College A','Shanghai')],entries:[],total:1,
        view:{degree:'bachelor',country:'China',subject:'',language:'',query:'',intake:'',limit:24}, countries:['China'],
        intent:{country:'China',degree:'bachelor',budget:{amount:30000,currency:'CNY',period:'year'}},loading:false,error:false}
      async function mount() {
        await page.goto('https://funding.example.invalid/')
        await page.addStyleTag({content:bundle.css})
        await page.addScriptTag({content:bundle.script})
        await page.evaluate(props=>window.mount(props),props)
      }
      const button=name=>page.getByRole('button',{name,exact:true})
      const input=name=>page.getByLabel(name,{exact:true})
      const status=page.getByText('Comparison saved. Find it in Saved.',{exact:true})
      await mount()
      assert.equal(await page.locator('summary').filter({hasText:/Compare funding|比较资助/}).count(),0)
      await page.getByRole('button',{name:'Request planner'}).click()
      await page.getByLabel('Subject or programme name').fill('Science')
      await button('Compare research leads').click()
      await page.getByLabel('Planned intake').fill('September 2027')
      await page.getByLabel('Scholarship to check').selectOption({label:'University Award'})
      await input('Tuition').fill('45000')
      await input('Why keep this lead?').fill('My private reason')
      await button('Save lead on this device').click()
      await page.getByText('Saved in this browser.',{exact:true}).waitFor()
      await button('Save to workspace').click()
      await input('Include my note').check()
      await input('Include costs, coverage and timing').check()
      await input('Tuition').fill('45500')
      await button('Save comparison').waitFor({state:'hidden'})
      await input('Tuition').fill('45000')
      await button('Save to workspace').click()
      assert.equal(await input('Include my note').isChecked(),false)
      assert.equal(await input('Include costs, coverage and timing').isChecked(),false)
      assert.equal(posts.length,0)
      await button('Save comparison').click()
      await page.getByRole('alert').waitFor()
      assert.equal(saved.length,0)
      await button('Save comparison').click()
      await status.waitFor()
      assert.deepEqual(posts[0],posts[1])
      assert.doesNotMatch(JSON.stringify(posts[0]),/45000|30000|My private reason/)
      assert.equal(posts[0].includeCosts,false)
      assert.equal(posts[0].includeNote,false)
      const snapshot=saved[0].snapshot
      assert.equal(snapshot.route.campus,'Shanghai')
      assert.equal(snapshot.intake,'September 2027')
      assert.equal(snapshot.route.checked,'2026-10-01')
      assert.equal(snapshot.award.checked,'2026-12-01')
      assert.equal(snapshot.award.title,'University Award')
      assert.equal(snapshot.award.titleZh,'工程学院奖学金（SoE）')
      assert.ok(snapshot.openQuestions.length && snapshot.nextCheck)
      await button('Save to workspace').click()
      await input('Include my note').check()
      await input('Include costs, coverage and timing').check()
      await button('Save comparison').click()
      await status.waitFor()
      assert.equal(saved.length,2)
      assert.equal(posts[2].includeCosts,true)
      assert.equal(posts[2].includeNote,true)
      assert.equal(saved[0].snapshot.estimate.lines.tuition.cost,'45000')
      assert.equal(saved[0].snapshot.note,'My private reason')
      assert.doesNotMatch(JSON.stringify(posts[2]),/30000/)
      await mount()
      await page.evaluate(()=>window.showSaved())
      await button('All saved 3').waitFor()
      await page.getByText('Export includes sources and excludes private notes and estimates.',{exact:true}).waitFor()
      await page.getByText('Recheck dates and eligibility before applying.',{exact:true}).waitFor()
      assert.equal(await page.getByText('Compare saved options before starting an application.').count(),0)
      assert.equal(await page.getByText('Next',{exact:true}).count(),2)
      assert.equal(await button('Reopen comparison').count(),2)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      await button('Reopen comparison').last().click()
      assert.equal(await input('Tuition').inputValue(),'')
      assert.equal(await input('Why keep this lead?').inputValue(),'')
      assert.equal(await page.getByLabel('Planned intake').inputValue(),'September 2027')
      await input('Tuition').fill('8000')
      await page.evaluate(()=>window.showSaved())
      await button('Reopen comparison').first().click()
      assert.equal(await input('Tuition').inputValue(),'45000')
      assert.equal(await input('Why keep this lead?').inputValue(),'My private reason')
      assert.equal(await button('Edit costs').count(),2)
      await page.locator('button[aria-pressed="false"]').filter({hasText:'Edit costs'}).click()
      assert.equal(await input('Tuition').inputValue(),'8000')
      await page.evaluate(()=>{document.documentElement.lang='zh-CN';window.showSaved()})
      await page.getByText('导出清单包含来源，不含个人备注和费用估算。',{exact:true}).waitFor()
      await page.getByText('申请前请再次核实日期和申请资格。',{exact:true}).waitFor()
      assert.equal(await page.getByText('下一步',{exact:true}).count(),2)
      assert.equal(await button('重新打开比较').count(),2)
      assert.equal(posts.length,3)
      assert.deepEqual(unexpected,[])
      assert.deepEqual(errors,[])
    } finally {await browser.close()}
  })
