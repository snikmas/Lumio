const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle, render} = require('./component-loader.cjs')
const Page = require('../app/portal-sandbox/page.tsx').default

const bundle = browserBundle(`
  const React = require('react')
  const {renderToReadableStream} = require('react-dom/server.browser')
  const {hydrateRoot} = require('react-dom/client')
  const Page = require('../app/portal-sandbox/page.tsx').default
  window.hydrate = async () => {
    const root = document.getElementById('root')
    const view = React.createElement(Page)
    const stream = await renderToReadableStream(view)
    root.innerHTML = await new Response(stream).text()
    window.mismatches = []
    hydrateRoot(root, view, {onRecoverableError: error => window.mismatches.push(error.message)})
  }
`, path.join(__dirname, 'portal-sandbox-entry.cjs'), {
  overrides: {[require.resolve('next/link')]: "const React=require('react');module.exports=props=>React.createElement('a',props)"},
})

const mode = 'synthetic_execution'
const destination = 'https://portal.synthetic.invalid'
const handoff = '0a0c511a-0000-4000-8000-000000000001'
const plan = {
  digest:'d'.repeat(64), destination, provenance:mode,
  fields:{legal_name:'Synthetic Applicant',passport_number:'SYNTHETIC-ONLY',registration_email:'synthetic@example.invalid'},
  documents:[{filename:'SYNTHETIC-passport.pdf',version:1,sha256:'a'.repeat(64)}],
  human_steps:['authentication','declarations_signature'],
}

async function rehearsal(language, exercise, {available=true, existing=null}={}) {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage({viewport:{width:375,height:844}})
    page.setDefaultTimeout(5000)
    const unexpected = [], errors = [], actions = []
    let execution = existing
    const transitions = {
      create:'review', authorize_preparation:'authorized', prepare:'human_pause',
      approve_dispatch:'approved', dispatch:'outcome_unknown', reconcile:'received', revoke:'revoked',
    }
    page.on('pageerror', error=>errors.push(error.message))
    await page.route('**/*', async route=>{
      const request = route.request()
      const url = new URL(request.url())
      const ok = data=>route.fulfill({json:{ok:true,data}})
      if (url.origin==='https://rehearsal.example.invalid') {
        if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><body><div id="root"></div></body></html>'})
        if (url.pathname==='/illustrations/workspace-reading-room.webp') return route.fulfill({status:204})
        if (url.pathname==='/api/bootstrap') return ok({csrf:'synthetic',route:'fixture',mode:'fixture'})
        if (url.pathname==='/api/portal-sandbox/status') return ok({available,mode})
        if (available && url.pathname==='/api/portal-sandbox/start') {
          assert.deepEqual(request.postDataJSON(),{confirmed_synthetic_only:true})
          return ok({application_id:'application',handoff_id:handoff,mode})
        }
        if (available && url.pathname==='/api/portal-sandbox/'+handoff) return ok({available,mode,execution})
        if (available && url.pathname==='/api/portal-sandbox') {
          const body = request.postDataJSON()
          assert.equal(body.handoff_id,handoff)
          assert.equal(body.plan_digest,execution?.plan.digest??null)
          assert.equal(body.expected_revision,execution?.revision??0)
          assert.ok(body.action_id)
          assert.equal(body.confirmed_exact_package,['authorize_preparation','approve_dispatch'].includes(body.action))
          assert.equal(body.human_steps_completed,body.action==='approve_dispatch')
          actions.push(body.action)
          const state = transitions[body.action]
          execution = {plan,state,revision:body.expected_revision+1,
            receipt:state==='received'?{receipt_id:'TEST-104',institution_confirmed:false}:null}
          return ok(execution)
        }
      }
      unexpected.push(request.url())
      return route.abort()
    })
    await page.goto('https://rehearsal.example.invalid/')
    await page.evaluate(value=>localStorage.setItem('lumio-language',value),language)
    await page.addStyleTag({content:'*{box-sizing:border-box}'+bundle.css})
    await page.addScriptTag({content:bundle.script})
    await page.evaluate(()=>window.hydrate())
    const en = language === 'en'
    const button = (english,chinese)=>page.getByRole('button',{name:en?english:chinese,exact:true})
    await page.getByRole('heading',{name:en?'Application rehearsal':'申请演练',exact:true}).waitFor()
    await exercise(page, button, actions)
    assert.equal(await page.locator('html').getAttribute('lang'),language)
    assert.deepEqual(await page.evaluate(()=>window.mismatches),[])
    assert.deepEqual(unexpected,[])
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}

test('server output starts in English and promises isolation before any rehearsal action',()=>{
  const html = render(Page,{})
  assert.match(html,/fictional student and a sample file/)
  assert.match(html,/won’t contact a university or open your files/)
  assert.doesNotMatch(html,/Start or resume rehearsal/)
})

for (const language of ['en','zh-CN']) test('rehearsal hydrates, requires both approvals and checks unknown delivery in '+language,async()=>{
  const en = language==='en'
  await rehearsal(language,async(page,button,actions)=>{
    await page.getByText(en?/won’t contact a university or open your files/:/不会联系院校，也不会打开你的文件/).waitFor()
    await button('Start or resume rehearsal','开始或继续演练').waitFor()
    assert.equal(await page.getByRole('listitem').count(),3)
    await button('Start or resume rehearsal','开始或继续演练').click()
    await button('Review form and file','核对表单和文件').click()
    await page.getByText(destination,{exact:true}).waitFor()
    await page.getByText(en?'Passport number':'护照号码',{exact:true}).waitFor()
    await page.getByText('SYNTHETIC-ONLY',{exact:true}).waitFor()
    await page.getByText(en?/Applicant steps.*Sign in.*declarations and sign/:/申请人操作.*登录.*核对声明并签名/).waitFor()
    await page.locator('summary').filter({hasText:'SYNTHETIC-passport.pdf'}).click()
    assert.match(await page.locator('code').innerText(),/SHA-256 · a{64}/)
    const approve = button('Approve test form and upload','批准模拟填表和上传')
    const checks = page.getByRole('checkbox')
    assert(await approve.isDisabled())
    await checks.first().check()
    await button('Reload saved state','重新加载演练记录').click()
    await page.locator('input:not(:checked)').waitFor()
    assert(await approve.isDisabled())
    await checks.first().check()
    await approve.click()
    await button('Fill test form and upload approved files','填写模拟表单并上传已批准的文件').click()
    const finalApproval = button('Approve this exact test submission','批准提交本次核对的模拟申请')
    await finalApproval.waitFor()
    assert.equal(await checks.count(),2)
    assert.equal(await checks.first().isChecked(),false)
    await checks.first().check()
    assert(await finalApproval.isDisabled())
    await checks.last().check()
    await finalApproval.click()
    const submit = button('Submit approved test application','提交已批准的模拟申请')
    await submit.click()
    const reconcile = button('Check this operation before retrying','重试前核实本次操作')
    await reconcile.waitFor()
    assert.equal(await submit.count(),0)
    assert.equal(await button('Revoke approval','撤回授权').count(),0)
    await reconcile.click()
    await page.getByText(en?/Test receipt.*TEST-104.*No application went to a university/:/模拟回执.*TEST-104.*未向任何院校发送申请/).waitFor()
    await button('Start a new rehearsal','开始新的演练').waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    assert.deepEqual(actions,['create','authorize_preparation','prepare','approve_dispatch','dispatch','reconcile'])
  })
})

test('unavailable rehearsal has no start button',async()=>{
  await rehearsal('zh-CN',async(page,button,actions)=>{
    await page.getByText('仅在演示模式下可进行演练。').waitFor()
    assert.equal(await button('Start or resume rehearsal','开始或继续演练').count(),0)
    assert.deepEqual(actions,[])
  },{available:false})
})

test('a resumed rehearsal rejects a changed destination before showing an approval',async()=>{
  await rehearsal('zh-CN',async(page,button,actions)=>{
    await button('Start or resume rehearsal','开始或继续演练').click()
    await page.getByRole('alert').waitFor()
    assert.match(await page.getByRole('alert').innerText(),/无法读取演练记录/)
    assert.equal(await page.getByRole('checkbox').count(),0)
    assert.deepEqual(actions,[])
  },{existing:{plan:{...plan,destination:'https://other.example.invalid'},state:'review',revision:1,receipt:null}})
})
