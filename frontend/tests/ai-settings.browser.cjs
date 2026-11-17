const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const origin = process.env.JINGDONG_AI_SETTINGS_QA_URL
const sol = 'codex-subscription:gpt-6.1-sol:high'
const luna = 'codex-subscription:gpt-6-luna:high'

test('Settings changes real new-chat defaults while original route and consent survive', {skip:!origin,timeout:60000}, async()=>{
  assert.match(origin,/^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
  const browser=await chromium.launch({headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000}})
  try {
    const boot=await context.request.get(`${origin}/api/bootstrap`)
    assert.equal(boot.headers()['x-lumio-test-fixture'],'ai-settings-no-model-calls','Requires dedicated hard-guarded synthetic server')
    const {csrf}= (await boot.json()).data
    async function api(path,method='GET',body){
      const response=await context.request.fetch(`${origin}/api${path}`,{method,headers:{Origin:origin,'X-CSRF-Token':csrf},...(body?{data:body}:{})})
      const result=await response.json();assert.equal(response.ok()&&result.ok,true,JSON.stringify(result));return result.data
    }
    const before=await api('/settings/ai');assert.equal(before.route,sol)
    assert.equal(before.choices.find(c=>c.route===luna).selectable,true,'Codex CLI must be configured for this subscription adapter test')
    const old=await api('/chats','POST',{action_id:crypto.randomUUID(),title:'Synthetic original route'})
    const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000)
    await page.addInitScript(id=>{if(!sessionStorage.getItem('jingdong-chat-id'))sessionStorage.setItem('jingdong-chat-id',id)},old.session_id)
    await page.goto(origin)
    async function settings(){await page.locator('.workspace-menu > summary').click();await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('combobox',{name:'模型',exact:true}).waitFor()}
    await settings()
    assert.equal(await page.getByRole('combobox',{name:'模型',exact:true}).inputValue(),sol)
    await page.getByRole('combobox',{name:'模型',exact:true}).selectOption(luna)
    await page.getByRole('button',{name:'保存新对话默认',exact:true}).click()
    await page.getByText('新对话默认路线已保存。已有对话保持原路线。',{exact:true}).waitFor()
    assert.equal((await api('/settings/ai')).route,luna)
    assert.equal((await api(`/chats/${old.session_id}`)).route,sol)
    await page.getByRole('button',{name:'按已保存默认新建对话',exact:true}).click()
    await page.waitForFunction(oldId=>{const id=sessionStorage.getItem('jingdong-chat-id');return id&&id!==oldId},old.session_id)
    const newId=await page.evaluate(()=>sessionStorage.getItem('jingdong-chat-id'))
    assert.notEqual(newId,old.session_id)
    const fresh=await api(`/chats/${newId}`);assert.equal(fresh.route,luna);assert.equal(fresh.cloud_consent,false);assert.deepEqual(fresh.messages,[])
    await page.reload();await settings();assert.equal(await page.getByRole('combobox',{name:'模型',exact:true}).inputValue(),luna)
    await page.evaluate(id=>sessionStorage.setItem('jingdong-chat-id',id),old.session_id)
    await page.reload();await settings()
    const retained=await api(`/chats/${old.session_id}`);assert.equal(retained.route,sol);assert.equal(retained.cloud_consent,false);assert.deepEqual(retained.messages,[])
    await page.getByText(`当前对话仍使用 ${sol}。可在助手中直接继续；如需新默认，请新建对话。`,{exact:true}).waitFor()
    assert.deepEqual(errors,[])
  } finally {await context.close();await browser.close()}
})
