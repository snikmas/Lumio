const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const fs = require('node:fs/promises')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const F = require('./navigation-catalogue-fixture.cjs')

const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const Review = require('../components/review-history.tsx').default
  window.refreshed = 0
  createRoot(document.getElementById('root')).render(React.createElement('aside',{role:'dialog','aria-modal':true,'aria-label':'Wren',onKeyDown:event=>{if(event.key==='Escape')window.outerEscapes=(window.outerEscapes||0)+1}},React.createElement(Review,{
    chatId: '${F.chatId}', questionId: '${F.chatId}', busy: false, refresh: async () => {window.refreshed++},
  })))
`,path.join(__dirname,'review-history-entry.cjs'))

test('file history previews dependencies, exports only this review and confirms each part separately',async()=>{
  const browser = await chromium.launch({headless:true})
  const fixture = F.workspaceFixture()
  const writes = [], errors = []
  const preview = {
    question_id:F.chatId,question:'Synthetic question', reply:'Synthetic response',
    receipt:{destination:'fixture',approved_at:'2026-12-02T09:01:00Z',versions:[3],reply_recorded:true},
    dependencies:{originals:1, applications:2, profile:true, automatic_title:false},revision:'a'.repeat(64),
  }
  try {
    const page = await browser.newPage({viewport:{width:320,height:620},serviceWorkers:'block'})
    page.setDefaultTimeout(6000)
    page.on('pageerror',err=>errors.push(err.message))
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url()),p=url.pathname
      assert.equal(url.origin,'https://review.example.invalid')
      if (p==='/') return route.fulfill({contentType:'text/html',body:'<html lang="en"><div id="root"></div></html>'})
      const endpoint='/api/chats/'+F.chatId+'/file-reviews/'+F.chatId
      if(p===endpoint && req.method()==='GET') return route.fulfill({json:{ok:true,data:preview}})
      if(p===endpoint+'/remove' && req.method()==='POST'){
        const body=req.postDataJSON()
        writes.push(body)
        return route.fulfill({json:{ok:true,data:{removed:body.part}}})
      }
      return fixture.handle(route)
    })
    await page.goto('https://review.example.invalid/')
    await page.addStyleTag({content:bundle.css+'*{box-sizing:border-box}'})
    await page.addScriptTag({content:bundle.script})
    const button = name=>page.getByRole('button',{name,exact:true})
    await button('Manage review history').click()
    const dialog = page.getByRole('region',{name:'File review history'})
    await dialog.getByText(/Linked applications · 2/).waitFor()
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
    const [file]=await Promise.all([page.waitForEvent('download'),button('Export review (.txt)').click()])
    const text=await fs.readFile(await file.path(),'utf8')
    assert.match(text,/Synthetic question[\s\S]+Synthetic response/)
    assert.match(text,/v3/)
    assert.ok(!text.includes(F.chatId) && !text.includes(preview.revision))
    await button('Remove receipt').click()
    await button('Cancel').click()
    assert.deepEqual(writes,[])
    await button('Remove content').click()
    await button('Confirm content removal').click()
    await page.waitForFunction(()=>window.refreshed===1)
    assert.deepEqual(writes,[{part:'content',confirmed:true,revision:preview.revision}])
    preview.question=null
    preview.reply=null
    preview.revision='b'.repeat(64)
    await button('Manage review history').click()
    await button('Remove receipt').waitFor()
    assert.equal(await button('Remove content').count(),0)
    await button('Remove receipt').click()
    await button('Confirm receipt removal').click()
    await page.waitForFunction(()=>window.refreshed===2)
    assert.deepEqual(writes[1],{part:'receipt',confirmed:true,revision:preview.revision})
    assert.deepEqual(errors,[])
    assert.deepEqual(fixture.unexpected,[])
  } finally {await browser.close()}
})


for(const language of ['en','zh-CN']) test(`Wren history stays inline and Escape restores focus without closing Wren in ${language}`,async()=>{
  const browser=await chromium.launch({headless:true})
  const en=language==='en',errors=[],fixture=F.workspaceFixture()
  const preview={question_id:F.chatId,question:'Synthetic question',reply:'Synthetic response',receipt:null,
    dependencies:{originals:0,applications:0,profile:false,automatic_title:false},revision:'a'.repeat(64)}
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url())
      assert.equal(url.origin,'https://review.example.invalid')
      if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<html lang="'+language+'"><div id="root" style="width:380px"></div></html>'})
      assert.equal(request.method(),'GET','Cancellation cannot remove review data')
      if(url.pathname==='/api/bootstrap') return fixture.handle(route)
      assert.equal(url.pathname,'/api/chats/'+F.chatId+'/file-reviews/'+F.chatId)
      return route.fulfill({json:{ok:true,data:preview}})
    })
    await page.goto('https://review.example.invalid/')
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    const trigger=page.getByRole('button',{name:en?'Manage review history':'管理审阅记录'})
    await trigger.focus();await trigger.press('Enter')
    const history=page.getByRole('region',{name:en?'File review history':'文件审阅记录'})
    await history.getByText('Synthetic question',{exact:true}).waitFor()
    assert.equal(await history.getByRole('heading').evaluate(node=>node===document.activeElement),true)
    assert.equal(await page.getByRole('dialog').count(),1)
    assert.equal(await page.locator('dialog').count(),0)
    await page.setViewportSize({width:320,height:560})
    await page.evaluate(()=>document.getElementById('root').style.width='304px')
    assert.equal(await history.evaluate(node=>node.scrollWidth<=node.clientWidth),true)
    await page.keyboard.press('Tab')
    assert.equal(await history.getByRole('button',{name:en?'Export review (.txt)':'导出审阅记录 (.txt)'}).evaluate(node=>node===document.activeElement),true)
    await page.keyboard.press('Escape')
    await history.waitFor({state:'detached'})
    assert.equal(await trigger.evaluate(node=>node===document.activeElement),true)
    assert.equal(await page.evaluate(()=>window.outerEscapes||0),0)
    await trigger.press('Enter')
    await history.getByText('Synthetic question',{exact:true}).waitFor()
    await history.getByRole('button',{name:en?'Close':'关闭',exact:true}).click()
    assert.equal(await trigger.evaluate(node=>node===document.activeElement),true)
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})
