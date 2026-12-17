const assert=require('node:assert/strict')
const {test}=require('node:test')
const path=require('node:path')
const {chromium}=require('playwright')
const {browserBundle,render}=require('./component-loader.cjs')
const F=require('./navigation-catalogue-fixture.cjs')
const {Applications}=require('../components/connected-workspace.tsx')
const profile={version:1,documents:[],fields:{education:'',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null}}
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const {Profile}=require('../components/profile-workspace.tsx')
  const Guide=require('../components/guide-page.tsx').default
  const {Documents}=require('../components/documents-workspace.tsx')
  const workspace={busy:false,uncertain:false,chat:null,applicationId:null,documents:[],connection:{mode:'fixture'}}
  const component=location.search.includes('guide')?React.createElement(Guide,{workspace,breadcrumb:null,onNavigate:page=>window.destination=page,onOpenApplication:()=>{},onAsk:()=>{}})
    :location.search.includes('documents')?React.createElement(Documents,{workspace:{...workspace,applications:[]},openDraft:()=>{},onStartWriting:()=>{}})
    :React.createElement(Profile,{workspace,section:location.search.includes('experience')?'experience':'facts'})
  createRoot(document.getElementById('root')).render(component)
`,path.join(__dirname,'applicant-audit-entry.cjs'))
async function fixture(run,{language='en',view='profile',width=390}={}){
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[]
    page.setDefaultTimeout(5000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url())
      assert.equal(url.origin,'https://applicant.example.invalid')
      assert.equal(request.method(),'GET','No applicant action or real mutation permitted')
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${language}"><div id="root"></div></html>`})
      if(url.pathname==='/api/bootstrap')return route.fulfill({json:{ok:true,data:{csrf:'synthetic-applicant',route:'fixture',mode:'fixture'}}})
      if(url.pathname==='/api/library')return route.fulfill({json:{ok:true,data:{entries:[]}}})
      if(url.pathname==='/api/profile')return route.fulfill({json:{ok:true,data:profile}})
      if(url.pathname.startsWith('/ember/')||url.pathname.startsWith('/illustrations/')||url.pathname.startsWith('/workspace/'))return route.fulfill({status:204,body:''})
      assert.fail('Unexpected request '+url.pathname)
    })
    await page.goto(`https://applicant.example.invalid/?${view}`)
    await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script})
    try{await run(page)}catch(error){assert.fail(error.message+'\nPage: '+await page.locator('body').innerText()+'\nErrors: '+JSON.stringify(errors))}
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
}
const fields=[
  ['education history','教育经历','profile-education'],
  ['degree goal','目标学位','profile-goals'],
  ['intended subject','意向专业','profile-subject'],
  ['destinations','意向地区','profile-destinations'],
  ['intake','入学时间','profile-intake'],
  ['study preferences','学习偏好','profile-preferences'],
]
for(const language of ['en','zh-CN'])test(`Profile missing facts focus their exact editor control in ${language}`,async()=>{
  await fixture(async page=>{
    await page.getByRole('heading',{name:language==='en'?'Your profile':'你的资料',exact:true}).waitFor()
    const en=language==='en'
    assert.equal(await page.getByRole('list',{name:en?'Profile targets':'申请目标'}).count(),0)
    for(const [name,action] of en ? [['Education','Add education'],['Languages','Add language notes'],['Test scores','Add a test score']]
      : [['教育背景','添加教育背景'],['语言','添加语言备注'],['考试成绩','添加考试成绩']]){
      const section=page.getByRole('region',{name,exact:true})
      assert.equal(await section.getByRole('button').count(),1)
      assert.equal(await section.getByRole('button',{name:action,exact:true}).count(),1)
    }
    for(const [english,chinese,id] of fields){
      const trigger=page.getByRole('button',{name:language==='en'?`Add ${english}`:`添加${chinese}`,exact:true})
      await trigger.click()
      const target=page.locator(`[data-profile-field="${id}"]`).locator('input,select,textarea').first()
      assert.ok(await target.evaluate(element=>element===document.activeElement),id)
      await page.getByRole('button',{name:language==='en'?'View saved profile':'查看已保存资料',exact:true}).click()
      assert.ok(await trigger.evaluate(element=>element===document.activeElement),'Focus returns to the missing-fact link')
    }
    for(const [name,selector] of language==='en'
      ?[['experience and grades','textarea'],['budget','input[type="checkbox"]']]
      :[['经历与成绩','textarea'],['预算','input[type="checkbox"]']]){
      await page.getByRole('button',{name:language==='en'?`Add ${name}`:`添加${name}`,exact:true}).click()
      assert.ok(await page.locator('form:not([hidden])').locator(selector).first().evaluate(element=>element===document.activeElement))
      await page.getByRole('button',{name:language==='en'?'View saved profile':'查看已保存资料',exact:true}).click()
    }
    await page.getByRole('button',{name:language==='en'?'Add degree goal':'添加目标学位',exact:true}).click()
    await page.locator('[data-profile-field="profile-goals"] select').selectOption('phd')
    await page.getByText(language==='en'?'Include your degree, institution, graduation date, thesis topic and grade with its scale.':'请注明学位、学校、毕业时间、论文题目，以及成绩和评分标准。',{exact:true}).waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  },{language})
})
for(const language of ['en','zh-CN'])test(`Guide opens chapters without repeated instructions in ${language}`,async()=>{
  await fixture(async page=>{
    await page.getByRole('heading',{level:1}).waitFor()
    assert.equal(await page.getByText(language==='en'?'Start with any chapter.':'从你需要的章节开始。',{exact:true}).count(),0)
    assert.equal(await page.getByRole('heading',{name:language==='en'?'How to use this guide':'如何使用指南'}).count(),0)
    assert.equal(await page.getByRole('searchbox').getAttribute('placeholder'),language==='en'?'Search guide':'搜索指南')
    assert.equal(await page.getByText(language==='en'?'Open':'打开',{exact:true}).count(),0)
    await page.getByRole('searchbox').focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter')
    const contents=page.getByRole('button',{name:language==='en'?'On this page':'本章目录',exact:true})
    assert.equal(await contents.getAttribute('aria-expanded'),'false')
    assert.equal(await page.locator('#guide-contents').isVisible(),false)
    await contents.press('Enter')
    assert.equal(await page.locator('#guide-contents').getByRole('link').count(),4)
    assert.doesNotMatch(await page.getByRole('article').innerText(),/verified documents|已核实的文件/)
    await page.getByRole('button',{name:language==='en'?'Open profile':'打开个人资料',exact:true}).click()
    assert.equal(await page.evaluate(()=>window.destination),'我的资料')
    await page.getByRole('button',{name:language==='en'?'All chapters':'全部章节',exact:true}).click()
    await page.getByRole('searchbox').waitFor()
  },{language,view:'guide'})
})
test('Applications keeps selected record and next action before collapsed creation',()=>{
  const detail=structuredClone(F.firstApplication)
  const markup=render(Applications,{workspace:{applicationId:detail.application.application_id,applications:[detail.application],detail,chat:null,connection:{mode:'fixture'},canCreateChat:false},journey:{applications:[],ongoing:[],status:'ready'},openAssistant:()=>{},openPlan:()=>{},openDocuments:()=>{},onExplore:()=>{}})
  assert.ok(markup.indexOf('Saved application')<markup.indexOf('Start an application'))
  assert.ok(markup.indexOf('Next step')<markup.indexOf('Start an application'))
  assert.match(markup,/<details[^>]*aria-label="Start an application"/)
  assert.doesNotMatch(markup,/<details[^>]*open=""[^>]*aria-label="Start an application"/)
})

for (const language of ['en','zh-CN']) {
  const en=language==='en'
  test(`Experience invites student projects before employment details in ${language}`,async()=>{
    await fixture(async page=>{
      const section=page.getByRole('region',{name:en?'Experience':'个人经历',exact:true})
      await section.waitFor()
      assert.equal(await section.getByRole('button').count(),1)
      assert.doesNotMatch(await section.innerText(),/Years of experience|Team size|工作年限|团队规模/)
      await section.getByRole('button',{name:en?'Add experience':'添加经历'}).click()
      const notes=page.getByRole('textbox',{name:en?'Your experience':'个人经历',exact:true})
      assert.ok(await notes.evaluate(el=>el===document.activeElement))
      await page.getByText(en?/not automatically sent to a model/:/不会自动发送给模型/).waitFor()
    },{language,view:'experience'})
  })
  test(`Documents gives precise errors and retains consent and storage notices in ${language}`,async()=>{
    await fixture(async page=>{
      await page.getByRole('heading',{name:en?'Your library is empty':'文档库为空'}).waitFor()
      await page.getByText(en?/Files stay on this device/:/文件保存在本机/).waitFor()
      await page.getByText(en?/Linking a file won’t verify it/:/关联文件不会验证内容/).waitFor()
      await page.getByRole('button',{name:en?'Upload document':'上传文档'}).click()
      await page.getByText(en?/Backups may retain copies/:/备份也可能保留副本/).waitFor()
      await page.getByText(en?/Saving won’t submit this file/:/保存文件不会提交给学校/).waitFor()
      const input=page.getByLabel(en?'Choose file':'选择文件',{exact:true})
      const submit=page.getByRole('button',{name:en?'Save original locally':'保存本地原件'})
      for(const [filename,size,reason] of [
        ['wrong.txt',1,en?'TXT files aren’t supported.':'不支持 TXT 文件。'],
        ['empty.pdf',0,en?'This file is empty.':'文件为空。'],
        ['large.pdf',20*1024*1024+1,en?'This file exceeds 20 MiB.':'文件超过 20 MiB。'],
      ]){
        await input.evaluate((node,{filename,size})=>{
          const transfer=new DataTransfer()
          transfer.items.add(new File([new Uint8Array(size)],filename))
          node.files=transfer.files
          node.dispatchEvent(new Event('change',{bubbles:true}))
        },{filename,size})
        assert.equal(await page.getByRole('alert').count(),0)
        await submit.click()
        assert.equal(await page.getByRole('alert').textContent(),reason)
        assert.equal(await input.getAttribute('aria-invalid'),'true')
      }
    },{language,view:'documents'})
  })
}
