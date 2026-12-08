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
  'print(json.dumps(progress_snapshots(Path(sys.argv[1]))))',
].join('\n'),temporary],{cwd:project,encoding:'utf8',maxBuffer:4*1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:[path.join(project,'src'),path.join(project,'tests')].join(path.delimiter)}})
assert.equal(python.status,0,python.stderr)
const evidence=JSON.parse(python.stdout),initial=evidence.frames[0],route=initial.view.route
const target=initial.application.application_id,origin='https://portal-progress.example.invalid'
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
for(const width of [1440,390])for(const mountedReopen of [false,true])test(`${mountedReopen?'same-mounted H1 fresh/old assistant reference':'canonical H1 sequential direct/assistant progress and reopening'} at ${width}px`,{timeout:25000},async()=>{
  const browser=await chromium.launch({headless:true})
  let index=0
  let navigations=0
  const requests=[],errors=[]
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
        if(request.method()==='GET')return ok(evidence.frames[index].view)
        assert.equal(request.method(),'POST')
        const body=request.postDataJSON(),expected=evidence.commands[index]
        assert(expected,'No extra operation or replacement handoff is allowed')
        assert.equal(request.headers()['x-csrf-token'],'synthetic-progress')
        assert.equal(typeof body.action_id,'string')
        assert.deepEqual(Object.fromEntries(Object.entries(body).filter(([key])=>key!=='action_id')),
          Object.fromEntries(Object.entries(expected).filter(([key])=>key!=='action_id')),
          'The exact existing handoff, per-handoff revision and next step must match the canonical service command')
        requests.push(body);index++
        return ok({application_id:target,revision:evidence.frames[index].view.record.revision})
      }
      if(p.startsWith('/workspace/')&&/\.(woff2|webp|png|svg)$/.test(p)){
        const publicRoot=path.join(root,'public'),asset=path.resolve(publicRoot,'.'+p)
        assert(asset.startsWith(publicRoot+path.sep))
        return fs.existsSync(asset)?intercepted.fulfill({body:fs.readFileSync(asset)}):intercepted.fulfill({status:204,body:''})
      }
      assert.fail(`Unexpected ${request.method()} ${p}`)
    })
    async function mount(reference=evidence.frames[index].reference){
      await page.goto(origin+'/')
      await page.evaluate(({application,documents,reference})=>{window.application=application;window.documents=documents;window.reviewReference=reference},{application:initial.application,documents:evidence.documents,reference})
      await page.addStyleTag({content:globals.toString()+bundle.css})
      await page.addScriptTag({content:bundle.script})
      await page.getByRole('region',{name:'Your portal progress',exact:true}).waitFor()
    }
    const name=step=>route.human_steps.find(item=>item.step===step).label
    await mount()
    await page.getByRole('heading',{name:name('registration'),exact:true}).waitFor()
    if(mountedReopen){
      assert.equal(await page.getByLabel('Step to update',{exact:true}).inputValue(),'registration')
      // Another local client already completed registration in the actual service.
      // Only update the reference prop; keep this exact editor instance mounted.
      index=1
      await page.evaluate(reference=>window.openReview(reference),evidence.frames[index].reference)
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
  }finally{await browser.close()}
})
