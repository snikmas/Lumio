// Called after the empty-workspace journey has saved its one synthetic HIT application.
const assert = require('node:assert/strict')

async function checkApplicationQuestions(page, origin, applicationId, language, width) {
  const en = language === 'en'
  const writes = []
  const track = request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/') && request.method() !== 'GET') writes.push(path)
  }
  page.on('request', track)
  await page.setViewportSize({width, height: 900})
  await page.evaluate(({language, applicationId}) => {
    localStorage.setItem('lumio-language', language)
    localStorage.setItem('lumio-welcome', 'dismissed')
    sessionStorage.removeItem('jingdong-chat-id')
    history.replaceState(null, '', '#applications/plan/' + applicationId)
  }, {language, applicationId})
  const bootstrap = page.waitForResponse(origin + '/api/bootstrap')
  await page.reload()
  assert.equal((await (await bootstrap).json()).data.mode, 'fixture')
  const panel = page.locator('#agent-chat-panel')
  const button = name => panel.getByRole('button', {name, exact:true})
  const launch = async () => {
    const opener = page.getByRole('button', {name: en ? 'Open Wren' : '打开小渡', exact:true})
    await opener.or(panel.locator('#assistant-input')).filter({visible:true}).first().waitFor()
    if (await opener.isVisible()) await opener.click()
    await panel.locator('#assistant-input').waitFor()
  }
  await launch()
  await panel.getByRole('button', {name: en ? /^New application chat/ : /^新建申请对话/}).click()
  await panel.locator('.assistant-selected-application').waitFor()
  await button(en ? 'Which deadline is closest?' : '最近的截止日期是哪个？').click()
  await button(en ? 'Send message' : '发送消息').click()
  const deadline = panel.locator('.assistant-message-agent').filter({hasText:'2027-05-31'})
  await deadline.waitFor()
  assert.match(await deadline.innerText(), en ? /closing time and time zone/ : /截止时间和时区仍待核实/)
  assert.doesNotMatch(await panel.innerText(), /task selection|retained task|选择准备任务/)
  const verify = en ? 'Verify application deadline' : '核对申请截止时间'
  await button(verify).click()
  const form = page.getByRole('form', {name:verify, exact:true})
  await form.waitFor()
  assert.equal(new URL(page.url()).hash, '#applications/records/' + applicationId + '/deadline')
  assert.match(await form.innerText(), /2027-05-31/)
  await launch()
  await panel.locator('#assistant-input').fill(en
    ? 'Please draft an email asking about my application deadline. Do not send anything.'
    : '请帮我起草一封询问申请截止日期的邮件，不要发送。')
  await button(en ? 'Send message' : '发送消息').click()
  const inquiry = button(en ? 'Open inquiry form' : '打开咨询邮件表单')
  await inquiry.waitFor()
  assert.match(await panel.innerText(), en ? /No email has been sent/ : /尚未发送任何邮件/)
  assert.doesNotMatch(await panel.innerText(), /task selection|retained task|选择准备任务/)
  await inquiry.click()
  const question = page.getByRole('textbox', {name: en ? 'Your question' : '你的问题', exact:true})
  await question.waitFor()
  assert.equal(new URL(page.url()).hash, '#applications/records/' + applicationId + '/inquiry')
  assert.equal(await question.evaluate(el => document.activeElement === el), true)
  assert.equal(await question.inputValue(), '')
  assert.equal(writes.filter(path => path.includes('/gmail')).length, 0)
  assert.equal(writes.filter(path => path.endsWith('/actions')).length, 3)
  page.off('request', track)
}

module.exports = {checkApplicationQuestions}
