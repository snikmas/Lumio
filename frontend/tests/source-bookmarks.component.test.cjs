const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {readFile} = require('node:fs/promises')
const path = require('node:path')
const test = require('node:test')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {institution, award} = require('./navigation-catalogue-fixture.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {SourceBookmarks} = require('../components/source-bookmarks.tsx')
  const {PenScholarships} = require('../components/pen-scholarships.tsx')
  const {UniversityProgrammeDirectory} = require('../components/university-programme-directory.tsx')
  const {UniversityScholarshipDirectory} = require('../components/university-scholarship-directory.tsx')
  const {FundingDraftProvider} = require('../components/funding-draft.tsx')
  const {PenSaved} = require('../components/pen-saved.tsx')
  const h = React.createElement
  const root = createRoot(document.getElementById('root'))
  function App({listing, award, view}) {
    const [query,onQuery] = React.useState('')
    const [kind, onKind] = React.useState('all')
    const campus = {universityId:listing.university_id,opportunities:[]}
    const scholarships = {
      items:[listing, {...listing, title:award.name, title_zh:null, id:'linked', opportunity_id:award.opportunity_id}],
      entries:[award],savedItems:[],saved:()=>undefined,total:2,amountCount:0,view:{country:'',degree:'',query:'',scholarshipQuery:''},
      update(){},onFilters:params=>{window.filters=Object.fromEntries(new URLSearchParams(params))},onOpen:id=>window.opened=id,countries:[],pagination:{limit:24,offset:0},
    }
    if (view === 'saved') return h(PenSaved, {
      query,onQuery,kind,onKind,counts:{all:0,programme:0,scholarship:0,schools:0},
      courses:[],awards:[],schools:[],savedItems:[],compare:{entries:[]},loading:false,
    })
    return h(SourceBookmarks, {blocked:false}, view==='campus'
      ? h(React.Fragment, null, h(UniversityProgrammeDirectory, campus), h(UniversityScholarshipDirectory, campus))
      : h(PenScholarships, scholarships))
  }
  window.mount = props => root.render(h(FundingDraftProvider, null, h(App,props)))
`, path.join(__dirname,'source-bookmarks-entry.cjs'))

const url = 'https://example.invalid'
const checked_on = '2026-12-17'
const listing = {
  id:'award', closes_on:'2027-12-01', title:'Access award', title_zh:'助学奖', university_id:institution.university_id,
  university_name:institution.name, checked_on, url:url+'/award', source_url:url+'/awards',
}
const directory = {
  sources:[{key:'courses', label:'Course guide', url:url+'/courses', checked_on, audience:'general',
    coverage:'partial', scope:'Public programme guide'}],
  programmes:['Computer Science (BSc)','Computer Science with Industrial Experience (BSc)'].map((name,index)=>({
    name, unit:'Science', languages:['English'], level:'bachelor', url:url+'/course/'+index, source_key:'courses',
  })),
}

for(const lang of ['en','zh-CN']) test('Directory links and private notes survive reload and stay distinct in '+lang,async()=>{
  const browser = await chromium.launch({headless:true})
  const en = lang === 'en'
  const records = []
  const errors = []
  let fail = true
  try {
    const page = await browser.newPage({viewport:{width:320,height:810}})
    page.setDefaultTimeout(4000)
    page.on('pageerror', e=>errors.push(e.message))
    await page.route('**/*', route=>{
      const request = route.request()
      const {pathname, searchParams} = new URL(request.url())
      const ok = data=>route.fulfill({json:{ok:true,data}})
      if(pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="'+lang+'"><style>*{box-sizing:border-box}#root{container:workspace / inline-size}</style><body><div id="root"></div></body></html>'})
      if(pathname==='/illustrations/workspace-riverwalk.webp')return route.fulfill({path:path.join(__dirname,'../public',pathname)})
      if(pathname==='/api/bootstrap')return ok({csrf:'synthetic',mode:'fixture',route:'fixture'})
      if(pathname==='/api/funding-comparisons')return ok([])
      if(pathname.endsWith('/programme-directory'))return ok(directory)
      if(pathname.endsWith('/scholarship-directory'))return ok({awards:[listing],checked_on,sources:[]})
      if(pathname==='/api/source-bookmarks') {
        if(request.method()==='GET')return ok(searchParams.has('include_notes')?records:records.map(({note,...item})=>item))
        if(fail){
          fail=false
          return route.fulfill({status:503,json:{ok:false,error:{code:'unavailable',message:'service unavailable'}}})
        }
        const selection=request.postDataJSON()
        const item={bookmark_id:randomUUID(),saved_at:checked_on+'T07:00:00Z',revision:1,
          snapshot:{selection,institution:institution.name,institution_zh:institution.name_zh,checked_on,
            title_en:null,title_zh:selection.kind==='scholarship'?listing.title_zh:null}}
        records.push({...item,note:''})
        return ok(item)
      }
      const found=records.findIndex(record=>pathname.startsWith('/api/source-bookmarks/'+record.bookmark_id))
      if(found<0 && request.method()==='PUT' && pathname.endsWith('/note')) {
        return route.fulfill({status:409,json:{ok:false,error:{code:'conflict',message:'removed'}}})
      }
      if(found>=0 && request.method()==='PUT') {
        const data=request.postDataJSON()
        assert.equal(data.expected_revision,records[found].revision)
        records[found].revision++
        records[found].note=data.note
        return ok(records[found])
      }
      if(found>=0 && request.method()==='DELETE') {
        assert.equal(Number(searchParams.get('expected_revision')),records[found].revision)
        records.splice(found,1)
        return ok(null)
      }
      errors.push(pathname)
      return route.abort()
    })
    const mount = async view=>{
      await page.goto(url)
      await page.addStyleTag({content:bundle.css})
      await page.addScriptTag({content:bundle.script})
      await page.evaluate(props=>window.mount(props),{view,listing,award})
    }
    const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
    const row=page.locator('#explore-award-award')
    const label=en?listing.title:listing.title_zh
    const saveLink=en?'Save link':'收藏链接'
    const savedLink=en?'Link saved':'已收藏链接'
    await mount('awards')
    await button(en?'Save':'收藏',page.locator('#explore-award-linked')).waitFor()
    await row.getByRole('link').waitFor()
    assert.equal(await row.getByRole('button').count(),2)
    await button(en?listing.title:listing.title_zh,row).click()
    assert.equal(await page.evaluate(()=>window.opened),'directory-award-award')
    await button(en?'Filters':'筛选').click()
    await page.getByText(en?'Advanced filters':'更多筛选',{exact:true}).click()
    await page.getByText(en?/0 awards with comparable amounts/:/0 项奖学金可按金额比较/).waitFor()
    assert.equal(await page.locator('option[value="amount"]').count(),0)
    await button(en?'Filters':'筛选').click()
    const save = button(saveLink+' · '+label,row)
    await save.click()
    await row.getByRole('alert').waitFor()
    await save.click()
    await button(savedLink+' · '+label,row).waitFor()
    await button(en?'Filters':'筛选').click()
    const savedOnly=page.getByRole('checkbox',{name:en?'Saved awards and links only (1)':'仅看已收藏的奖项和链接（1）',exact:true})
    await savedOnly.click()
    await page.waitForFunction(()=>window.filters?.award_source_ids==='all')
    assert.equal(await page.evaluate(()=>window.filters.award_ids),'none')
    await savedOnly.click()
    await page.waitForFunction(()=>!('award_source_ids' in window.filters))
    await button(en?'Filters':'筛选').click()
    await page.setViewportSize({width:1320,height:900})
    await button(en?'Details for Access award':'助学奖详情',row).waitFor()
    await page.getByRole('complementary',{name:en?'Selected award':'已选奖学金'}).waitFor()
    await mount('campus')
    await page.locator('[data-award-row] > details > summary').filter({hasText:label}).press('Enter')
    await button(savedLink+' · '+label).waitFor()
    for(const programme of directory.programmes) {
      await page.locator('[data-programme-row] > details > summary').filter({hasText:programme.name}).press('Enter')
      await button(saveLink+' · '+programme.name).click()
      await button(savedLink+' · '+programme.name).waitFor()
    }
    assert.equal(records.length,3)
    assert.deepEqual(records[1].snapshot.selection.levels,['bachelor'])
    assert.deepEqual(records[1].snapshot.selection.languages,['English'])
    await page.setViewportSize({width:320,height:810})
    await mount('saved')
    await button(en?'All saved 3':'全部 3').waitFor()
    await button(en?'Courses 2':'项目 2').click()
    for(const programme of directory.programmes) {
      assert.equal(await page.getByRole('link',{name:programme.name,exact:true}).getAttribute('href'),programme.url)
    }
    assert.equal(await page.getByRole('article').count(),2)
    await button(en?'Scholarships 1':'奖学金 1').click()
    assert.equal(await page.getByRole('link',{name:label,exact:true}).getAttribute('href'),listing.url)
    await button(en?'+ Note':'+ 备注').click()
    await page.getByRole('textbox').fill('private sentinel')
    await button(en?'Save note':'保存备注').click()
    await button('private sentinel').waitFor()
    assert.equal(records[0].note,'private sentinel')
    await mount('saved')
    await button('private sentinel').waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    const download=page.waitForEvent('download')
    await button(en?'Export list':'导出列表').click()
    const csv=await readFile(await (await download).path(),'utf8')
    assert.doesNotMatch(csv,/private sentinel/)
    for(const item of records)assert.ok(csv.includes(item.snapshot.selection.url))
    assert.ok(csv.includes(checked_on))
    await button((en?'Remove link':'移除链接')+' · '+label).click()
    const keepButton=button(en?'Keep link':'保留链接')
    await keepButton.waitFor()
    assert.ok(await keepButton.evaluate(button=>document.activeElement===button))
    records[0].revision++
    records[0].note='updated in another tab'
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await page.getByRole('dialog').getByRole('alert').waitFor()
    assert.ok(await button(en?'Confirm removal':'确认移除').isDisabled())
    await keepButton.click()
    await button(records[0].note).waitFor()
    assert.equal(records.length,3)
    await button((en?'Remove link':'移除链接')+' · '+label).click()
    await button(en?'Confirm removal':'确认移除').click()
    await button(en?'All saved 2':'全部 2').waitFor()
    assert.equal(records.length,2)
    assert.ok(await button(en?'All saved 2':'全部 2').evaluate(button=>button===document.activeElement))
    const draft='private draft\n请保留我的备注'
    await button(en?'+ Note':'+ 备注').first().click()
    await page.getByRole('textbox').fill(draft)
    await button(en?'Scholarships 0':'奖学金 0').click()
    const copyNote=button(en?'Copy note':'复制备注')
    assert.equal(await copyNote.count(),0)
    await button(en?'All saved 2':'全部 2').click()
    assert.equal(await page.getByRole('textbox').inputValue(),draft)
    records.shift()
    const conflict=page.waitForResponse(response=>response.status()===409)
    await button(en?'Save note':'保存备注').click()
    await conflict
    const recovered=page.getByRole('textbox',{name:(en?'Unsaved note':'未保存的备注')+' · '+directory.programmes[0].name})
    assert.equal(await recovered.inputValue(),draft)
    assert.equal(await recovered.isEditable(),false)
    await page.getByText(en?/This link was removed/:/此链接已移除/).waitFor()
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async()=>{throw new DOMException('Denied','NotAllowedError')},
    }}))
    await copyNote.click()
    await page.getByText(en?/Copy the selected text manually/:/请手动复制/).waitFor()
    assert.equal(await recovered.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),draft)
    for(const width of [320,1320]){
      await page.setViewportSize({width,height:810})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      assert.ok(await copyNote.isVisible())
    }
    await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.copied=text}})
    await copyNote.click()
    await page.getByText(en?'Note copied.':'已复制备注。').waitFor()
    assert.equal(await page.evaluate(()=>window.copied),draft)
    assert.equal(await recovered.inputValue(),draft)
    await button(en?'Discard draft':'丢弃草稿').click()
    await recovered.waitFor({state:'detached'})
    assert.ok(await button(en?'All saved 1':'全部 1').evaluate(button=>button===document.activeElement))
    assert.equal(records.length,1)
    await button(en?'+ Note':'+ 备注').click()
    await page.getByRole('textbox').fill('another note')
    records.shift()
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await copyNote.waitFor()
    assert.equal(await page.getByRole('textbox').inputValue(),'another note')
    await button(en?'Discard draft':'丢弃草稿').click()
    await copyNote.waitFor({state:'detached'})
    assert.equal(records.length,0)
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
