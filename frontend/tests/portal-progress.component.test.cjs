// Actual panel + actual registered assistant/service snapshots. Every request is intercepted.
const assert=require('node:assert/strict')
const {test,after}=require('node:test')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const postcss=require('postcss')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const root=path.resolve(__dirname,'..'),project=path.dirname(root)
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'portal-progress-component-'))
after(()=>fs.rmSync(temporary,{recursive:true,force:true}))
const pythonCommand=process.env.LUMIO_TEST_PYTHON||(fs.existsSync(path.join(project,'.venv/bin/python'))?path.join(project,'.venv/bin/python'):'python3')
const python=spawnSync(pythonCommand,['-c',[
  'import json, sys',
  'from pathlib import Path',
  'from test_portal_pilot_progress import progress_snapshots',
  'print(json.dumps({**progress_snapshots(Path(sys.argv[1]) / \"ordinary\"), \"race\": progress_snapshots(Path(sys.argv[1]) / \"history\", with_history=True)}))',
].join('\n'),temporary],{cwd:project,encoding:'utf8',maxBuffer:4*1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:[path.join(project,'src'),path.join(project,'tests')].join(path.delimiter)}})
assert.equal(python.status,0,python.stderr)
const evidence=JSON.parse(python.stdout),route=evidence.frames[0].view.route
const origin='https://portal-progress.example.invalid'
const globals=postcss.parse(fs.readFileSync(path.join(root,'app/globals.css'),'utf8'))
globals.walkAtRules(rule=>{if(['import','theme','custom-variant'].includes(rule.name))rule.remove()})
const bundle=browserBundle(`
  const React=require('react')
  const {createRoot}=require('react-dom/client')
  const pen=require('../components/pen-workspace.module.css')
  const {PortalPreparationPanel}=require('../components/portal-preparation.tsx')
  function App(){
    const [reference,setReference]=React.useState(window.reviewReference)
    window.openReview=value=>setReference({...value})
    return React.createElement('div',{className:pen.shell},React.createElement('main',{className:'page-content',style:{padding:'24px',maxWidth:'1100px'}},
      React.createElement(PortalPreparationPanel,{application:window.application,documents:window.documents,reviewReference:reference,onUpdated:()=>{}})))
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(root,'tests/portal-progress-entry.cjs'))
for(const width of [1440,390])for(const scenario of ['sequential','mounted','post-historical','get-historical','post-active','get-active','post-returned','get-returned','recover-active'])test(`${scenario} current handoff selection at ${width}px`,{timeout:25000},async()=>{
  const selectionRace=!['sequential','mounted'].includes(scenario),recover=scenario==='recover-active'
  const data=selectionRace?evidence.race:evidence,initial=data.frames[0],target=initial.application.application_id
  const browser=await chromium.launch({headless:true})
  let index=0
  let navigations=0
  const requests=[],errors=[]
  let entered,release,held=false
  const paused=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{entered=resolve})
  try{
    const page=await browser.newPage({viewport:{width,height:1000},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date(initial.view.package.created_at))
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async intercepted=>{
      const request=intercepted.request(),url=new URL(request.url()),p=url.pathname
      assert.equal(url.origin,origin,'No external request is permitted')
      const ok=data=>intercepted.fulfill({json:{ok:true,data}})
      if(p==='/'){navigations++;return intercepted.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><div id="root"></div></html>'})}
      if(p==='/api/bootstrap')return ok({csrf:'synthetic-progress',route:'fixture',mode:'fixture'})
      if(p==='/api/portal-pilot/route')return ok(route)
      if(p===`/api/applications/${target}/portal-preparation`){
        if(request.method()==='GET'){
          if(selectionRace&&!recover&&scenario.startsWith('get-')&&index===1&&!held){held=true;entered();await paused}
          return ok(data.frames[index].view)
        }
        assert.equal(request.method(),'POST')
        const body=request.postDataJSON(),expected=data.commands[recover?0:index]
        assert(expected,'No extra operation or replacement handoff is allowed')
        assert.equal(request.headers()['x-csrf-token'],'synthetic-progress')
        assert.equal(typeof body.action_id,'string')
        assert.deepEqual(Object.fromEntries(Object.entries(body).filter(([key])=>key!=='action_id')),
          Object.fromEntries(Object.entries(expected).filter(([key])=>key!=='action_id')),
          'The exact existing handoff, per-handoff revision and next step must match the canonical service command')
        requests.push(body)
        if(recover){
          index=1
          if(requests.length===1)return intercepted.abort('connectionreset')
          assert.equal(requests.length,2);assert.equal(body.action_id,requests[0].action_id)
        }else index++
        if(selectionRace&&!recover&&scenario.startsWith('post-')&&!held){held=true;entered();await paused}
        return ok({application_id:target,revision:data.frames[index].view.record.revision})
      }
      if(p.startsWith('/workspace/')&&/\.(woff2|webp|png|svg)$/.test(p)){
        const publicRoot=path.join(root,'public'),asset=path.resolve(publicRoot,'.'+p)
        assert(asset.startsWith(publicRoot+path.sep))
        return fs.existsSync(asset)?intercepted.fulfill({body:fs.readFileSync(asset)}):intercepted.fulfill({status:204,body:''})
      }
      assert.fail(`Unexpected ${request.method()} ${p}`)
    })
    async function mount(reference=data.frames[index].reference){
      await page.goto(origin+'/')
      await page.evaluate(({application,documents,reference})=>{window.application=application;window.documents=documents;window.reviewReference=reference},{application:initial.application,documents:data.documents,reference})
      await page.addStyleTag({content:globals.toString()+bundle.css})
      await page.addScriptTag({content:bundle.script})
      await page.getByRole('region',{name:'Your portal progress',exact:true}).waitFor()
    }
    const name=step=>route.human_steps.find(item=>item.step===step).label
    await mount()
    await page.getByRole('heading',{name:name('registration'),exact:true}).waitFor()
    if(selectionRace){
      assert.equal(data.frames[0].view.package_current,true)
      assert.equal(data.frames[1].view.package_current,true,'Use a real current post-report package, not a stale fixture that would bypass auto-advance')
      assert.equal(data.frames[1].view.application_version,data.frames[0].view.application_version)
      const active=initial.view.record.handoff_id,older=initial.view.handoffs.find(item=>item.handoff_id!==active).handoff_id
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),active)
      await page.getByRole('button',{name:'Save my progress',exact:true}).click()
      if(recover)await page.getByRole('button',{name:'Recover earlier request',exact:true}).waitFor()
      else await started
      const historical=scenario.endsWith('historical'),returned=scenario.endsWith('returned')
      const chosenHandoff=historical?older:active,chosenStep=returned?'registration':'fee'
      try{
        if(historical||returned)await page.getByLabel('Handoff to update',{exact:true}).selectOption(older)
        await page.getByLabel('Step to update',{exact:true}).selectOption('fee')
        if(returned){
          await page.getByLabel('Handoff to update',{exact:true}).selectOption(active)
          await page.getByLabel('Step to update',{exact:true}).selectOption('registration')
        }
        if(!returned)await page.getByLabel('Your update',{exact:true}).selectOption('waiting')
      }finally{release()}
      if(recover)await page.getByRole('button',{name:'Recover earlier request',exact:true}).click()
      await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Save my progress').disabled)
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),chosenHandoff)
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),chosenStep)
      assert.equal(await page.getByLabel('Your update',{exact:true}).inputValue(),returned?'user_reported':'waiting')
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).locator('option').count(),2)
      assert.equal(requests.length,recover?2:1)
      assert.equal(requests[0].handoff_id,active);assert.equal(requests[0].step,'registration')
      assert.equal(navigations,1);assert.deepEqual(errors,[])
      if(process.env.LUMIO_PORTAL_POST_REPORT_REPORT_DIR)await page.screenshot({path:path.join(process.env.LUMIO_PORTAL_POST_REPORT_REPORT_DIR,`post-report-${scenario}-${width}.png`),animations:'disabled',fullPage:true})
      return
    }
    if(scenario==='mounted'){
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'registration')
      // Another local client already completed registration in the actual service.
      // Only update the reference prop; keep this exact editor instance mounted.
      index=1
      await page.evaluate(reference=>window.openReview(reference),data.frames[index].reference)
      await page.getByRole('heading',{name:name('authentication'),exact:true}).waitFor()
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'authentication')
      assert.equal(await page.getByRole('button',{name:'Read the current saved review',exact:true}).count(),0)
      await page.evaluate(reference=>window.openReview(reference),initial.reference)
      await page.getByRole('heading',{name:'Check the changed saved review',exact:true}).waitFor()
      await page.getByRole('button',{name:'Read the current saved review',exact:true}).click()
      await page.getByRole('heading',{name:name('authentication'),exact:true}).waitFor()
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'authentication')
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),initial.view.record.handoff_id)
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).locator('option').count(),1)
      assert.equal(await page.getByRole('button',{name:'Approve this handoff',exact:true}).count(),0)
      assert.equal(navigations,1,'Fresh/old reference opens must not remount through page navigation')
      assert.deepEqual(requests,[],'Mounted reopening only reads canonical state')
      assert.deepEqual(errors,[])
      if(process.env.LUMIO_PORTAL_MOUNTED_PROGRESS_REPORT_DIR)await page.screenshot({path:path.join(process.env.LUMIO_PORTAL_MOUNTED_PROGRESS_REPORT_DIR,`mounted-progress-h1-${width}.png`),animations:'disabled',fullPage:true})
      return
    }
    for(const [step,following] of [['registration','authentication'],['authentication','verification'],['verification','form_entry'],['form_entry','upload']]){
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),step)
      await page.getByRole('button',{name:'Save my progress',exact:true}).click()
      await page.getByRole('heading',{name:name(following),exact:true}).waitFor()
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),following)
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).inputValue(),initial.view.record.handoff_id)
      assert.equal(await page.getByLabel('Handoff to update',{exact:true}).locator('option').count(),1)
      assert.equal(await page.getByRole('button',{name:'Approve this handoff',exact:true}).count(),0)
      assert.equal(await page.getByRole('button',{name:'Read the current saved review',exact:true}).count(),0,'Own acknowledged benign progress does not request a new review')
      assert(!(await page.locator('body').innerText()).includes('This handoff is history only'))
      // Reopen using the actual registered assistant's updated canonical reference.
      await mount()
      await page.getByRole('heading',{name:name(following),exact:true}).waitFor()
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),following)
    }
    // A genuinely old reply still needs an explicit current-state read, never a new approval.
    await mount(initial.reference)
    await page.getByRole('heading',{name:'Check the changed saved review',exact:true}).waitFor()
    await page.getByRole('button',{name:'Read the current saved review',exact:true}).click()
    await page.getByRole('heading',{name:name('upload'),exact:true}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Approve this handoff',exact:true}).count(),0)
    assert.equal(requests.length,4)
    assert(requests.every(request=>request.action==='report'&&request.state==='user_reported'))
    assert.deepEqual(errors,[])
    if(process.env.LUMIO_PORTAL_PROGRESS_REPORT_DIR)await page.screenshot({path:path.join(process.env.LUMIO_PORTAL_PROGRESS_REPORT_DIR,`portal-progress-h1-${width}.png`),animations:'disabled',fullPage:true})
  }finally{release();await browser.close()}
})
