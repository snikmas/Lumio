const assert = require('node:assert/strict')
const {test} = require('node:test')
const {options, settingsFixture, sol, luna, withAssistant, button, openAssistant, selectedChat, grant} = require('./assistant-fixture.cjs')

async function openSettings(page) {
  await page.locator('.workspace-menu > summary').click()
  await button(page, '设置').click()
  const region = page.getByRole('region', {name: '模型与连接'})
  await region.getByRole('combobox', {name: '模型', exact: true}).waitFor()
  return region
}

test('settings leads with the saved model and history retains its original route and authorization', {...options, skip: !settingsFixture.origin}, async () => {
  await withAssistant(async (page, api) => {
    const initial = await api('/settings/ai')
    assert.equal(initial.route, sol, 'Start with a fresh synthetic workspace')
    assert.equal(initial.choices.find(choice => choice.route === luna)?.selectable, true, 'The settings fixture requires both subscription routes to be selectable')
    const {session_id: oldId} = await api('/chats', 'POST', {
      action_id: crypto.randomUUID(), title: 'Synthetic historical model',
    })
    await grant(api, oldId)
    const oldBefore = await api(`/chats/${oldId}`)
    await page.addInitScript(id => {
      if (!sessionStorage.getItem('jingdong-chat-id')) sessionStorage.setItem('jingdong-chat-id', id)
    }, oldId)

    try {
      await page.goto('/')
      let region = await openSettings(page)
      const model = region.getByRole('combobox', {name: '模型', exact: true})
      const provider = region.getByRole('combobox', {name: '提供方', exact: true})
      assert.equal(await page.locator('.settings-content h2').first().innerText(), '模型与连接')
      assert.equal(await model.inputValue(), sol)
      assert.equal(await provider.inputValue(), 'chatgpt-subscription')
      assert.equal(await region.getByRole('combobox', {name: '推理强度'}).count(), 0)
      await region.getByText('高（固定）', {exact: true}).waitFor()
      const unavailable = provider.locator('option[value="deepseek"]')
      assert.equal(await unavailable.isDisabled(), true)
      await region.getByText('查看暂不可选的模型', {exact: true}).click()
      await region.getByText(/^DeepSeek · DeepSeek Flash：未在当前服务中配置/).waitFor()
      const current = region.locator('.setting-row').filter({has: page.getByText('当前对话', {exact: true})})
      await current.getByText(/GPT-6\.1 Sol/).waitFor()

      await model.selectOption(luna)
      await button(region, '保存新对话默认').click()
      await region.getByText('新对话默认路线已保存。已有对话保持原路线。', {exact: true}).waitFor()
      assert.equal((await api('/settings/ai')).route, luna)
      await current.getByText(/GPT-6\.1 Sol/).waitFor()
      await current.getByText('查看记录的路线', {exact: true}).click()
      await current.getByText(sol, {exact: true}).waitFor()
      assert.deepEqual(await api(`/chats/${oldId}`), oldBefore)

      await button(region, '按已保存默认新建对话').click()
      await page.waitForFunction(oldId => {
        const id = sessionStorage.getItem('jingdong-chat-id')
        return id && id !== oldId
      }, oldId)
      const newId = await selectedChat(page)
      const fresh = await api(`/chats/${newId}`)
      assert.equal(fresh.route, luna)
      assert.equal(fresh.cloud_consent, false)
      assert.deepEqual(fresh.messages, [])

      await page.reload()
      region = await openSettings(page)
      assert.equal(await region.getByRole('combobox', {name: '模型', exact: true}).inputValue(), luna)
      await openAssistant(page)
      const assistant = page.locator('#agent-chat-panel')
      const modelMenu = assistant.locator('summary').filter({hasText: '模型与授权'})
      await modelMenu.click()
      await assistant.getByText(/GPT-6 Luna/).first().waitFor()
      await modelMenu.click()
      await assistant.getByText('对话历史', {exact: true}).click()
      await assistant.getByRole('combobox', {name: '选择对话', exact: true}).selectOption(oldId)
      await modelMenu.click()
      await assistant.getByText(/GPT-6\.1 Sol/).first().waitFor()
      assert.equal(await selectedChat(page), oldId)
      assert.deepEqual(await api(`/chats/${oldId}`), oldBefore)
      assert.equal((await api('/settings/ai')).route, luna)
    } finally {
      const saved = await api('/settings/ai')
      if (saved.route !== initial.route) {
        await api('/settings/ai', 'PUT', {action_id: crypto.randomUUID(), route: initial.route, expected_version: saved.version})
      }
    }
  }, settingsFixture)
})
