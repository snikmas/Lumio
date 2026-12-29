const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const routeName = 'codex-subscription:gpt-6.1-sol:high'
const document = (id, filename, version = 1) => ({entry_type:'original', document_id:id, filename,
  kind:'other', size:128, version, display_name:null, metadata_version:1})
const library = [document('synthetic-cv', 'Synthetic CV.pdf', 2), document('synthetic-plan', 'Synthetic plan.docx'),
  document('synthetic-scan', 'Synthetic scan.png'), document('synthetic-third', 'Synthetic transcript.pdf'),
  document('synthetic-fourth', 'Synthetic fourth.pdf')]
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const Composer = require('../components/wren-composer.tsx').default
  function App() {
    const [draft, setDraft] = React.useState('')
    const [files, setFiles] = React.useState([])
    const [route, setRoute] = React.useState('${routeName}')
    const [context, setContext] = React.useState('context-one')
    const [reference, setReference] = React.useState(null)
    const [blocked, setBlocked] = React.useState(false)
    const [open, setOpen] = React.useState(true)
    const [error, setError] = React.useState('')
    const [unknown, setUnknown] = React.useState(false)
    const [operation,setOperation] = React.useState(null)
    const pending = React.useRef(null)
    const composer = React.useRef(null), form = React.useRef(null)
    const execute = async (run,owner='workspace',id='synthetic-operation') => {
      setOperation({owner,id})
      pending.current = run
      setBlocked(true)
      try {await run(); pending.current = null; setUnknown(false); setError(''); return true}
      catch(error) {setError(error.message);setUnknown(true);return false}
      finally {setBlocked(false)}
    }
    const w = {chatId:'synthetic-chat', chat:{route,context_revision:context}, connection:{route,mode:'live'},
      aiSettings:{choices:[{route:'${routeName}',provider:'openai-codex',model:'gpt-6.1-sol'}]},
      assistantFiles:files,setAssistantFiles:setFiles,assistantDraft:draft,setAssistantDraft:setDraft,
      busy:blocked,uncertain:unknown,assistantReference:reference,execute,refresh:async()=>{},
      recoveryOperation:unknown?operation:null,retryOperation:(id,owner)=>operation?.id===id&&operation.owner===owner?execute(pending.current,owner,id):Promise.resolve(false),
      sendFileReview:(text,route)=>window.sends.push({text,route,files})}
    window.changeContext = setContext
    window.changeRoute = setRoute
    window.changeFiles = setFiles
    window.changeReference = setReference
    window.changeOpen = setOpen
    window.sends ??= []
    window.messages ??= []
    return React.createElement('aside', {role:window.outerModal?'dialog':undefined,
      'aria-modal':window.outerModal?true:undefined,'aria-label':'Wren',onKeyDown:event=>{
        if (!window.outerModal) return
        if (event.key==='Escape') window.outerEscapes=(window.outerEscapes||0)+1
        if (event.key==='Tab') {
          const targets=[...event.currentTarget.querySelectorAll('button:not(:disabled), textarea, summary')]
            .filter(node=>node.getClientRects().length)
          const first=targets[0],last=targets[targets.length-1]
          if (event.shiftKey && document.activeElement===first) {event.preventDefault();last?.focus()}
          else if (!event.shiftKey && document.activeElement===last) {event.preventDefault();first?.focus()}
        }
      }},
      window.outerModal && React.createElement('button',{type:'button'},'Close Wren'),
      React.createElement(Composer,{workspace:w,open,blocked:blocked||unknown,approvalOpen:false,composer,form,
        onSubmit:(text,fromDraft)=>window.messages.push({text,fromDraft})}),
      error && React.createElement('p',{role:'alert'},error),
      unknown && React.createElement('button',{onClick:()=>execute(pending.current)},'Recover local upload'))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(__dirname, 'wren-composer-entry.cjs'))

async function scenario(run, {language = 'en', failUpload = false, failLibrary = false, outerModal = false} = {}) {
  const browser = await chromium.launch({headless:true})
  const writes = [], errors = []
  let failedUpload = false
  try {
    const page = await browser.newPage({viewport:{width:420,height:800},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', async handler => {
      const request = handler.request(), url = new URL(request.url())
      assert.equal(url.origin, 'https://synthetic.example.invalid', 'No live service access')
      const ok = data => handler.fulfill({json:{ok:true,data}})
      if (url.pathname === '/') return handler.fulfill({contentType:'text/html',body:`<!doctype html><html lang="${language}"><head></head><body><div id="root" style="margin-top:300px;width:380px"></div></body></html>`})
      if (url.pathname === '/api/bootstrap') return ok({csrf:'synthetic',route:routeName,mode:'live'})
      if (url.pathname === '/api/library') return failLibrary
        ? handler.fulfill({status:503,json:{ok:false,error:{code:'temporarily_unavailable',message:'Synthetic read failure'}}})
        : ok({entries:library})
      if (url.pathname === '/api/documents' && request.method() === 'POST') {
        writes.push({headers:request.headers(),body:request.postDataBuffer()})
        if (failUpload && !failedUpload) {failedUpload=true;return handler.abort('connectionreset')}
        return ok({...document('synthetic-upload',decodeURIComponent(request.headers()['x-document-name'])), entry_type:undefined})
      }
      throw new Error('Unexpected synthetic request: ' + url.pathname)
    })
    await page.goto('https://synthetic.example.invalid/')
    await page.addStyleTag({content:bundle.css})
    await page.evaluate(value=>{window.outerModal=value},outerModal)
    await page.addScriptTag({content:bundle.script})
    await page.locator('#assistant-input').waitFor()
    await run(page, writes)
    assert.deepEqual(errors, [])
  } finally {await browser.close()}
}

async function pick(page, name = 'Synthetic CV.pdf') {
  await page.getByRole('button',{name:'Add a file',exact:true}).click()
  await page.getByRole('button',{name:'Choose from my documents'}).click()
  await page.getByRole('button',{name:new RegExp(name.replace('.', '\\.'))}).click()
  assert.equal(await page.locator('#assistant-input').evaluate(el=>el===document.activeElement),true)
}

test('file selection pins document version; permission is explicit and only one use', async () => {
  await scenario(async page => {
    await pick(page)
    const chip = page.locator('[data-document-id="synthetic-cv"][data-document-version="2"]')
    assert.equal(await chip.count(), 1)
    await page.locator('#assistant-input').fill('Check my synthetic CV for clarity')
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    const dialog = page.getByRole('region')
    await dialog.waitFor()
    assert.deepEqual(await page.evaluate(()=>window.sends), [])
    assert.match(await dialog.innerText(), /Synthetic CV.pdf · v2/)
    assert.match(await dialog.innerText(), /openai-codex/)
    assert.match(await dialog.innerText(), /gpt-6.1-sol/)
    assert.match(await dialog.innerText(), /Check my synthetic CV for clarity/)
    assert.match(await dialog.innerText(), /Filenames and original files are not sent/)
    assert.match(await dialog.innerText(), /One review\. Lumio won’t retry\./)
    assert.match(await dialog.innerText(), /provider may retry the connection/)
    assert.match(await dialog.innerText(), /question and reply stay in this chat/)
    assert.match(await dialog.innerText(), /cloud permission is separate/)
    assert.equal(await page.getByRole('heading',{name:'Let Wren read these files?'}).evaluate(el=>el===document.activeElement),true)
    await page.getByRole('button',{name:'Go back'}).click()
    assert.equal(await page.locator('#assistant-input').inputValue(),'Check my synthetic CV for clarity')
    assert.equal(await chip.count(),1)
    await page.locator('#assistant-input').press('Enter')
    await page.getByRole('button',{name:'Allow once'}).click()
    assert.deepEqual(await page.evaluate(()=>window.sends),[{text:'Check my synthetic CV for clarity',route:routeName,
      files:[{document_id:'synthetic-cv',version:2,name:'Synthetic CV.pdf'}]}])
    assert.deepEqual(await page.evaluate(()=>window.messages),[])
    await page.getByRole('button',{name:'Remove Synthetic CV.pdf'}).click()
    assert.equal(await chip.count(),0)
  })
})

test('route and context changes invalidate open file permission', async () => {
  await scenario(async page => {
    await pick(page)
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    await page.getByRole('region').waitFor()
    await page.evaluate(()=>window.changeContext('context-two'))
    await page.getByRole('region').waitFor({state:'detached'})
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    await page.getByRole('region').waitFor()
    await page.evaluate(()=>window.changeRoute('fixture'))
    await page.getByRole('region').waitFor({state:'detached'})
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    const dialog = page.getByRole('region')
    await dialog.getByText('The offline demo only checks whether it can extract text. It cannot review the content or answer your question. Nothing goes to the cloud.', {exact: true}).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /No cloud request|provider may retry/)
    await page.keyboard.press('Escape')
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
  })
})

test('file-only send confirms and dispatches the exact default question', async () => {
  await scenario(async page => {
    await pick(page)
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    const dialog = page.getByRole('region')
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /Review the selected files\./)
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
    await page.getByRole('button',{name:'Allow once'}).click()
    assert.deepEqual(await page.evaluate(()=>window.sends),[{text:'Review the selected files.',route:routeName,
      files:[{document_id:'synthetic-cv',version:2,name:'Synthetic CV.pdf'}]}])
    assert.equal(await page.locator('#assistant-input').inputValue(),'')
  })
})

test('new files default to one use and cancellation drops only the temporary file', async () => {
  await scenario(async (page,writes) => {
    await pick(page)
    await page.locator('#assistant-input').fill('Keep my draft')
    for (const cancel of ['Go back', 'Escape', 'minimize']) {
      await page.getByRole('button',{name:'Add a file',exact:true}).click()
      assert(await page.getByRole('radio',{name:'Use once',exact:true}).isChecked())
      await page.locator('input[type=file]').setInputFiles({name:'Temporary file.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF synthetic')})
      const remove=page.getByRole('button',{name:'Remove Temporary file.pdf'})
      await remove.waitFor()
      await page.getByRole('button',{name:'Send message',exact:true}).click()
      const dialog=page.getByRole('region')
      assert.match(await dialog.innerText(),/Temporary file.pdf · v1 · Use once/)
      if (cancel==='Escape') await page.keyboard.press('Escape')
      else if (cancel==='minimize') await page.evaluate(()=>window.changeOpen(false))
      else await dialog.getByRole('button',{name:cancel}).click()
      await dialog.waitFor({state:'detached'})
      if (cancel==='minimize') await page.evaluate(()=>window.changeOpen(true))
      await remove.waitFor({state:'detached'})
      await page.getByRole('button',{name:'Remove Synthetic CV.pdf'}).waitFor()
      assert.equal(await page.locator('#assistant-input').inputValue(),'Keep my draft')
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('lumio-wren-upload')),null)
      assert.deepEqual(await page.evaluate(()=>window.sends),[])
      assert.equal(writes.length,0)
    }
  })
})

test('upload stays local, recovers with one stable action id and retains draft', async () => {
  await scenario(async (page,writes) => {
    await page.locator('#assistant-input').fill('Preserve this draft')
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    await page.getByRole('radio',{name:'Keep in Documents',exact:true}).check()
    await page.getByRole('button',{name:'Upload a file',exact:true}).click()
    await page.locator('input[type=file]').setInputFiles({name:'Synthetic upload.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF synthetic only')})
    await page.getByRole('button',{name:'Recover this upload'}).waitFor()
    assert.equal(writes.length,1)
    assert.equal(await page.locator('#assistant-input').inputValue(),'Preserve this draft')
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
    await page.getByRole('button',{name:'Recover this upload'}).click()
    await page.getByRole('button',{name:'Remove Synthetic upload.pdf'}).waitFor()
    assert.equal(writes.length,2)
    assert.equal(writes[0].headers['x-action-id'],writes[1].headers['x-action-id'])
    assert.equal(writes[0].headers['content-type'],'application/octet-stream')
    assert.equal(decodeURIComponent(writes[0].headers['x-document-name']),'Synthetic upload.pdf')
    assert.equal(writes[0].body.toString(),'%PDF synthetic only')
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
  }, {failUpload:true})
})

test('image upload is local only; unsupported library formats and fourth choices are disabled', async () => {
  await scenario(async (page,writes) => {
    const image={name:'Synthetic image.png',mimeType:'image/png',buffer:Buffer.from('synthetic image')}
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    await page.locator('input[type=file]').setInputFiles(image)
    await page.getByText('For review, choose a text PDF or DOCX.',{exact:true}).waitFor()
    assert.equal(writes.length,0)
    await page.getByRole('radio',{name:'Keep in Documents',exact:true}).check()
    await page.locator('input[type=file]').setInputFiles(image)
    await page.getByText('Saved in Documents.',{exact:false}).waitFor()
    assert.equal(writes.length,1)
    assert.equal(await page.getByRole('button',{name:'Remove Synthetic image.png'}).count(),0)
    await pick(page)
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    await page.getByRole('button',{name:'Choose from my documents'}).click()
    assert.equal(await page.getByRole('button',{name:/Synthetic scan.png/}).isDisabled(),true)
    await page.getByRole('button',{name:/Synthetic plan.docx/}).click()
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    await page.getByRole('button',{name:'Choose from my documents'}).click()
    await page.getByRole('button',{name:/Synthetic transcript.pdf/}).click()
    await page.getByRole('button',{name:'Add a file',exact:true}).click()
    await page.getByRole('button',{name:'Choose from my documents'}).click()
    assert.equal(await page.getByRole('button',{name:/Synthetic fourth.pdf/}).isDisabled(),true)
    await page.getByRole('button',{name:'Close file picker'}).click()
    await page.evaluate(()=>window.changeReference({label:'Synthetic catalogue reference'}))
    await page.getByText('Remove the catalogue reference above',{exact:false}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled(),true)
    assert.match(await page.locator('body').innerText(), /Remove the catalogue reference above/)
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
  })
})

test('ordinary messages retain IME, Shift+Enter and draft submission behavior', async () => {
  await scenario(async page => {
    await page.locator('#assistant-input').fill('Synthetic ordinary question')
    await page.locator('#assistant-input').dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true})
    await page.locator('#assistant-input').press('Shift+Enter')
    assert.deepEqual(await page.evaluate(()=>window.messages),[])
    await page.locator('#assistant-input').press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.messages),[{text:'Synthetic ordinary question\n',fromDraft:true}])
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
  })
})

test('Chinese controls and failed library reads remain usable without disclosure', async () => {
  await scenario(async page => {
    await page.getByRole('button',{name:'添加文件',exact:true}).click()
    await page.getByRole('button',{name:'从我的文档选择'}).click()
    await page.getByRole('button',{name:'重新读取文档'}).waitFor()
    assert.match(await page.getByRole('alert').innerText(), /无法读取文档/)
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
  }, {language:'zh-CN',failLibrary:true})
})

test('narrow panel keeps file picker and confirmation reachable; closing discards permission only', async () => {
  await scenario(async page => {
    await page.evaluate(()=>document.getElementById('root').style.width='298px')
    await pick(page)
    await page.locator('#assistant-input').fill('Synthetic narrow-screen question')
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    const dialog = page.getByRole('region')
    await dialog.waitFor()
    const bounds = await dialog.boundingBox()
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=420)
    assert.ok(bounds.y>=0 && bounds.y+bounds.height<=800)
    await page.evaluate(()=>window.changeOpen(false))
    await dialog.waitFor({state:'detached'})
    await page.evaluate(()=>window.changeOpen(true))
    assert.equal(await page.getByRole('button',{name:'Remove Synthetic CV.pdf'}).count(),1)
    assert.equal(await page.locator('#assistant-input').inputValue(),'Synthetic narrow-screen question')
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
    await page.getByRole('button',{name:'Send message',exact:true}).click()
    await page.getByRole('button',{name:'Allow once'}).click()
    assert.equal(await page.evaluate(()=>window.sends.length),1)
  })
})


test('file picker moves keyboard focus inside and Escape restores its trigger',async()=>{
  await scenario(async page=>{
    await page.setViewportSize({width:640,height:400})
    const trigger=page.getByRole('button',{name:'Add a file',exact:true})
    await trigger.focus();await trigger.press('Enter')
    const upload=page.getByRole('button',{name:'Upload a file',exact:true})
    assert.equal(await upload.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Tab')
    const choose=page.getByRole('button',{name:'Choose from my documents'})
    assert.equal(await choose.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Shift+Tab')
    assert.equal(await upload.evaluate(el=>el===document.activeElement),true)
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#assistant-file-menu').count(),0)
    assert.equal(await trigger.evaluate(el=>el===document.activeElement),true)
    await trigger.press('Enter');await page.keyboard.press('Tab');await page.keyboard.press('Enter')
    await page.getByRole('button',{name:'Back',exact:true}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Back',exact:true}).evaluate(el=>el===document.activeElement),true)
  })
})

for(const [width,height,text] of [[320,560,'Long English question '.repeat(26)],[390,840,'请核对这份材料中的信息。'.repeat(120)]])test(`long-question permission opens at its heading with file and provider visible at ${width}px`,async()=>{
  await scenario(async page=>{
    await page.setViewportSize({width,height})
    await page.evaluate(({width,height})=>{document.getElementById('root').style.cssText='margin-top:'+(height-240)+'px;width:'+(width-16)+'px'},{width,height})
    await pick(page)
    const send=page.getByRole('button',{name:'Send message',exact:true})
    await page.locator('#assistant-input').fill(text)
    await send.click()
    const dialog=page.getByRole('region')
    const heading=page.getByRole('heading',{name:'Let Wren read these files?'})
    assert.equal(await heading.evaluate(el=>el===document.activeElement),true)
    assert.equal(await dialog.evaluate(el=>el.scrollTop),0)
    for(const locator of [heading,dialog.getByText('Synthetic CV.pdf · v2',{exact:true}),dialog.getByText('openai-codex',{exact:true})]){
      const rect=await locator.boundingBox()
      assert.ok(rect.y>=0&&rect.y+rect.height<=height)
    }
    await dialog.locator('details summary').click()
    assert.equal(await dialog.locator('details p').textContent(),text.trim())
    await page.keyboard.press('Escape')
    assert.equal(await send.evaluate(el=>el===document.activeElement),true)
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
  })
})

for (const language of ['en', 'zh-CN']) {
  test(`offline approval discloses the extraction limit before access and cancellation writes nothing in ${language}`, async () => {
    const en = language === 'en'
    await scenario(async (page, writes) => {
      await page.evaluate(() => window.changeRoute('fixture'))
      const file = {name:'example.docx', mimeType:'application/octet-stream', buffer:Buffer.from('synthetic')}
      await page.locator('input[type=file]').setInputFiles(file)
      await page.locator('#assistant-input').fill(en ? 'Check my statement.' : '请检查我的个人陈述。')
      await page.locator('#assistant-input').press('Enter')
      const dialog = page.getByRole('region', {name:en ? 'Test text extraction on this device?' : '允许在本机测试文字提取吗？'})
      await dialog.getByText(en ? /cannot review the content or answer your question/ : /无法审阅内容或回答你的问题/).waitFor()
      assert.doesNotMatch(await dialog.innerText(), /fixture|subscription|提供商|服务商/)
      await dialog.getByRole('button', {name:en ? 'Go back' : '返回'}).click()
      assert.deepEqual(await page.evaluate(() => [...window.sends, ...window.messages]), [])
      assert.deepEqual(writes, [])
      assert.equal(await page.locator('[data-document-id]').count(), 0)
    }, {language})
  })
}


for (const language of ['en', 'zh-CN']) test(`file permission stays inline in Wren, with keyboard cancellation and resize in ${language}`, async()=>{
  const en=language==='en'
  await scenario(async(page,writes)=>{
    await page.setViewportSize({width:1280,height:900})
    await page.evaluate(()=>window.changeFiles([{document_id:'synthetic-cv',version:2,name:'Synthetic CV.pdf'}]))
    const input=page.locator('#assistant-input')
    await input.fill(en?'Review my CV':'请审阅我的简历')
    const send=page.getByRole('button',{name:en?'Send message':'发送消息',exact:true})
    await send.focus();await send.press('Enter')
    const decision=page.getByRole('region',{name:en?'Let Wren read these files?':'允许小渡读取这些文件？'})
    await decision.waitFor()
    assert.equal(await page.getByRole('dialog').count(),1)
    assert.equal(await page.locator('dialog').count(),0)
    assert.equal(await input.isVisible(),false)
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
    assert.equal(writes.length,0)
    await page.keyboard.press('Tab')
    const back=decision.getByRole('button',{name:en?'Go back':'返回'})
    assert.equal(await back.evaluate(node=>node===document.activeElement),true)
    await page.keyboard.press('Tab')
    const allow=decision.getByRole('button',{name:en?'Allow once':'允许一次'})
    assert.equal(await allow.evaluate(node=>node===document.activeElement),true)
    await page.keyboard.press('Tab')
    assert.equal(await page.getByRole('button',{name:'Close Wren'}).evaluate(node=>node===document.activeElement),true)
    await page.keyboard.press('Shift+Tab')
    assert.equal(await allow.evaluate(node=>node===document.activeElement),true)
    await page.setViewportSize({width:320,height:560})
    await page.evaluate(()=>document.getElementById('root').style.cssText='margin-top:0;width:304px')
    const bounds=await decision.boundingBox()
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=320)
    assert.ok(bounds.height<=560*.55+1)
    assert.equal(await decision.evaluate(node=>node.scrollWidth<=node.clientWidth),true)
    await page.keyboard.press('Escape')
    await decision.waitFor({state:'detached'})
    assert.equal(await send.evaluate(node=>node===document.activeElement),true)
    assert.equal(await page.evaluate(()=>window.outerEscapes||0),0)
    assert.deepEqual(await page.evaluate(()=>window.sends),[])
    await send.press('Enter')
    await page.getByRole('button',{name:en?'Allow once':'允许一次'}).click()
    assert.equal(await page.evaluate(()=>window.sends.length),1)
    assert.equal(writes.length,0)
  },{language,outerModal:true})
})
