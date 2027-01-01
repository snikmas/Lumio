// This needs an isolated fixture, including the real local catalogue and chat runtime.
const assert = require('node:assert/strict')

async function checkStudentDecision(page, language) {
  const en = language === 'en'
  const panel = page.locator('#agent-chat-panel')
  const input = panel.locator('#assistant-input')
  const button = (name, scope = page) => scope.getByRole('button', {name, exact:true})
  const open = button(en ? 'Open Wren' : '打开小渡')
  const reply = panel.locator('.assistant-message-agent')
  // A fresh desktop opens Wren automatically once the layout is ready.
  await page.locator('#workspace-navigation').waitFor({state:'attached'})
  if (page.viewportSize().width > 960) await input.waitFor()
  async function ask(text) {
    await open.or(input).filter({visible:true}).first().waitFor()
    if (await open.isVisible()) await open.click()
    const count = await reply.count()
    await input.fill(text)
    await button(en ? 'Send message' : '发送消息', panel).click()
    const answer = reply.nth(count)
    await answer.locator('time').waitFor()
    await page.waitForFunction(index => {
      const transcript = document.querySelector('#agent-chat-panel .assistant-messages')
      const article = transcript?.querySelectorAll('.assistant-message-agent')[index]
      const action = article?.querySelector('button.outline-button')
      if (!action) return false
      const {top, bottom} = transcript.getBoundingClientRect()
      const replyTop = article.getBoundingClientRect().top
      const link = action.getBoundingClientRect()
      return replyTop >= top - 1 && link.top >= top && link.bottom <= bottom
    }, count, {timeout:5000})
    return answer
  }
  const start = await ask(en ? 'I want to study in China' : '我想去中国留学')
  assert.match(await start.innerText(), en ? /degree/i : /本科/)
  const degree = await ask(en ? 'bachelor' : '本科')
  assert.match(await degree.innerText(), en ? /scholarships\?/ : /奖学金/)
  const awards = await ask(en ? 'yes' : '好的')
  const name = en ? 'NPU President Scholarship' : '西北工业大学校长奖学金'
  assert((await awards.innerText()).includes(name))
  const awardSearch = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/catalogue/explore' &&
      url.searchParams.get('tab') === 'scholarships' &&
      url.searchParams.get('country') === 'China' &&
      url.searchParams.get('award_level') === 'bachelor'
  })
  await button(en ? 'View matching scholarships' : '查看匹配的奖学金', awards).click()
  assert((await awardSearch).ok())
  const search = page.getByRole('searchbox', {name:en ? 'Search scholarships' : '搜索奖学金'})
  const found = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/catalogue/explore' && url.searchParams.get('query') === name
  })
  await search.fill(name)
  assert.equal((await (await found).json()).data.total, 1)
  await page.locator('main article').filter({hasText:name}).first().waitFor()
  const comparison = await ask(en
    ? 'I need a scholarship for a bachelor’s in computer science taught in English in China. My budget is CNY 30,000 a year.'
    : '我想在中国读英文授课的计算机科学本科，需要奖学金，每年预算为人民币30000元。')
  const response = await comparison.innerText()
  for (const price of ['31,800', '6,800', '37,100', '11,200']) assert(response.includes(price), response)
  const matching = page.waitForResponse(result => {
    const url = new URL(result.url())
    return url.pathname === '/api/catalogue/explore' && url.searchParams.get('tab') === 'universities' &&
      url.searchParams.get('degree') === 'bachelor' && url.searchParams.get('country') === 'China' &&
      url.searchParams.get('language') === 'english' && url.searchParams.get('subject') === 'Computer Science' &&
      !url.searchParams.has('query')
  })
  await button(en ? 'View matching programmes' : '查看匹配的项目', comparison).click()
  assert((await matching).ok())
  await page.locator('#university-results').waitFor()
  assert.equal(await page.locator('summary').filter({hasText:/Compare funding|比较资助/}).count(), 0)
  const sections = page.getByRole('navigation', {name: en ? 'Explore sections' : '探索分区'})
  await button(en ? 'Scholarships' : '奖学金', sections).click()
  await page.locator('summary').filter({hasText: en ? 'Find an affordable route' : '寻找负担得起的方案'}).click()
  await page.getByLabel(en ? 'Degree for funding comparison' : '资助比较的学位', {exact:true}).selectOption('bachelor')
  await page.getByLabel(en ? 'Subject or programme name' : '专业或项目名称', {exact:true}).fill('Computer Science')
  const budget = page.getByRole('textbox', {name:en ? 'Maximum out of pocket' : '自付上限'})
  await budget.fill('30000')
  await button(en ? 'Compare matching routes' : '对比匹配方案').click()
  const cards = page.locator('main section[data-active]')
  await cards.filter({hasText:/31,800/}).first().waitFor()
  await cards.filter({hasText:/37,100/}).first().waitFor()
  const costs = (await cards.allInnerTexts()).join(' ')
  for (const amount of ['6,800', '11,200', '1,800', '3,000']) assert(costs.includes(amount), costs)
  assert.match(costs, en ? /food/i : /餐|饮食|伙食/)
  assert.doesNotMatch(costs, /Within budget|Only if I win|目前预算内|仅获奖后可负担/)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}

module.exports = {checkStudentDecision}
