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
  createRoot(document.getElementById('root')).render(React.createElement(Review,{
    chatId: '${F.chatId}', questionId: '${F.chatId}', busy: false, refresh: async () => {window.refreshed++},
  }))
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
    const dialog = page.getByRole('dialog',{name:'File review history'})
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
