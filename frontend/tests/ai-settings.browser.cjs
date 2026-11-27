const assert = require('node:assert/strict')
const {test} = require('node:test')
const {options, settingsFixture, sol, luna, withAssistant, button, openAssistant, selectedChat, grant} = require('./assistant-fixture.cjs')

async function openSettings(page) {
  await page.locator('.workspace-menu > summary').click()
  await button(page, '设置').click()
  const region = page.getByRole('region', {name: '模型与连接'})
  await region.getByRole('combobox', {name: '新对话默认模型', exact: true}).waitFor()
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
      const model = region.getByRole('combobox', {name: '新对话默认模型', exact: true})
      const provider = region.getByRole('group', {name: '模型提供方', exact: true})
      assert.equal(await page.locator('.settings-content h2').first().innerText(), '模型与连接')
      assert.equal(await model.inputValue(), sol)
      assert.deepEqual(await model.locator('optgroup').evaluateAll(groups => groups.map(group => group.label)), ['ChatGPT 订阅'])
      assert.deepEqual(await model.locator('option').evaluateAll(items => items.map(item => item.value).sort()), [sol, luna].sort())
      assert.equal(await region.getByRole('combobox', {name: '推理强度'}).count(), 0)
      await region.getByText('推理强度 · 高（固定）', {exact: true}).waitFor()
      const deepseek = provider.locator('details').filter({has: page.locator('summary', {hasText: 'DeepSeek'})})
      const summary = deepseek.locator('summary')
      await summary.getByText('未配置', {exact: true}).waitFor()
      assert.equal(await deepseek.getAttribute('open'), null)
      await summary.click()
      await deepseek.getByText(/当前服务未启用 DeepSeek/).waitFor()
      const current = region.getByRole('group', {name: '当前对话', exact: true})
      await current.getByText(/GPT-6\.1 Sol/).waitFor()

      await model.selectOption(luna)
      const cancelled = page.waitForEvent('dialog').then(dialog => dialog.dismiss())
      await Promise.all([cancelled, button(page.getByRole('navigation', {name: '主导航'}), '首页').click()])
      assert.equal(await model.inputValue(), luna)
      await button(region, '保存默认模型').click()
      await region.getByText('默认模型已保存，仅用于新对话。', {exact: true}).waitFor()
      assert.equal((await api('/settings/ai')).route, luna)
      await current.getByText(/GPT-6\.1 Sol/).waitFor()
      await current.getByText('查看模型连接详情', {exact: true}).click()
      await current.getByText(sol, {exact: true}).waitFor()
      assert.deepEqual(await api(`/chats/${oldId}`), oldBefore)

      await button(region, '使用默认模型新建对话').click()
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
      assert.equal(await region.getByRole('combobox', {name: '新对话默认模型', exact: true}).inputValue(), luna)
      await openAssistant(page)
      const assistant = page.locator('#agent-chat-panel')
      const modelMenu = assistant.locator('summary[title="查看此对话的模型与授权"]')
      await modelMenu.click()
      assert.match(await modelMenu.innerText(), /GPT-6 Luna/)
      await modelMenu.click()
      await assistant.getByText('历史', {exact: true}).click()
      await assistant.getByRole('combobox', {name: '选择对话', exact: true}).selectOption(oldId)
      await modelMenu.click()
      await modelMenu.getByText('GPT-6.1 Sol', {exact: true}).waitFor()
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

test('privacy settings keep a failed revoke visible and retry only for the current chat', {...options, skip: !settingsFixture.origin}, async () => {
  await withAssistant(async (page, api) => {
    const {session_id: id} = await api('/chats', 'POST', {action_id: crypto.randomUUID(), title: 'Synthetic privacy review'})
    await grant(api, id)
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), id)
    await page.goto('/')
    await openSettings(page)
    const privacy = page.getByRole('region', {name: '对话隐私'})
    await page.route('**/api/chats/' + id + '/consent', route => route.fulfill({status: 503, json: {ok: false, error: {code: 'connection_failed'}}}), {times: 1})
    await button(privacy, '撤销此对话授权').click()
    await privacy.getByText(/尚未确认撤销成功/).waitFor()
    assert.equal((await api('/chats/' + id)).cloud_consent, true)
    await button(privacy, '重试撤销此对话授权').click()
    await privacy.getByText('已撤销此对话的云端授权。', {exact: true}).waitFor()
    assert.equal((await api('/chats/' + id)).cloud_consent, false)
    await button(privacy, '打开当前对话管理授权').click()
    await page.locator('#assistant-input').waitFor()
    assert.equal(await selectedChat(page), id)
  }, settingsFixture)
})

test('the companion saves a new-chat default without changing the active model or consent', {...options, skip: !settingsFixture.origin}, async () => {
  await withAssistant(async (page, api) => {
    const initial = await api('/settings/ai')
    const nextRoute = initial.route === sol ? luna : sol
    const initialModel = initial.choices.find(choice => choice.route === initial.route)
    const nextModel = initial.choices.find(choice => choice.route === nextRoute)
    assert.equal(nextModel?.selectable, true)
    const {session_id: oldId} = await api('/chats', 'POST', {
      action_id: crypto.randomUUID(), title: 'Synthetic panel model selection',
    })
    await grant(api, oldId)
    const oldChat = await api(`/chats/${oldId}`)
    await page.addInitScript(id => sessionStorage.setItem('jingdong-chat-id', id), oldId)

    try {
      await page.goto('/')
      await openAssistant(page)
      const panel = page.locator('#agent-chat-panel')
      const modelMenu = panel.locator('summary[title="查看此对话的模型与授权"]')
      await modelMenu.getByText(initialModel.model_label, {exact: true}).waitFor()
      await modelMenu.click()
      await panel.getByText('用于之后创建的对话。已有对话继续使用原模型。', {exact: true}).waitFor()
      await panel.getByRole('combobox', {name: '新对话默认模型', exact: true}).selectOption(nextRoute)
      assert.equal((await api('/settings/ai')).route, initial.route)
      await button(panel, '保存默认模型').click()
      await panel.getByText('默认模型已保存，仅用于新对话。', {exact: true}).waitFor()
      assert.equal((await api('/settings/ai')).route, nextRoute)
      await modelMenu.getByText(initialModel.model_label, {exact: true}).waitFor()
      assert.deepEqual(await api(`/chats/${oldId}`), oldChat)

      await button(panel, '开始新对话').click()
      await modelMenu.getByText(nextModel.model_label, {exact: true}).waitFor()
      const newId = await selectedChat(page)
      assert.notEqual(newId, oldId)
      const fresh = await api(`/chats/${newId}`)
      assert.equal(fresh.route, nextRoute)
      assert.equal(fresh.cloud_consent, false)
      assert.equal(fresh.selected_application_id, null)
      assert.deepEqual(fresh.messages, [])
    } finally {
      const saved = await api('/settings/ai')
      if (saved.route !== initial.route) {
        await api('/settings/ai', 'PUT', {action_id: crypto.randomUUID(), route: initial.route, expected_version: saved.version})
      }
    }
  }, settingsFixture)
})
