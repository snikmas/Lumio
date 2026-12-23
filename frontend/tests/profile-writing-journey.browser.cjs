const assert = require('node:assert/strict')
const {test} = require('node:test')
const {withReviewFixture, button, nav} = require('./review-preview.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 45000}
const textbox = (page, name) => page.getByRole('textbox', {name, exact: true})
const heading = (page, name) => page.getByRole('heading', {name, exact: true})

async function respond(route, data) {
  await route.fulfill({json: {ok: true, data}})
  return true
}

async function fits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
}

const education = 'BSc Mathematics, 2021–2025\nExchange semester in 2024.'
const background = 'Research assistant, 2025. GPA 3.7/4.0.'
const goals = 'Study statistics with a research placement.'
const report = {
  document_id: '0797ba5a-629e-4cf2-a5e4-ff1faf0adc73', filename: 'Synthetic-score.pdf',
  kind: 'language_test', size: 1000, version: 2, metadata_version: 1, profile_associated: true,
}
const records = {
  education_records: [{
    id: 'education-1', institution: 'Synthetic College', degree: 'BSc Mathematics',
    dates: '2021–2025', grade_scale: '3.7/4.0', relevant_modules: 'Probability',
  }],
  test_scores: [{
    id: 'test-1', test_type: 'IELTS', test_name: 'IELTS', overall: '7.5',
    component_scores: {Listening: '8.0'}, test_date: '2026-03-02', scale: '0–9',
    source_document_id: report.document_id, source_document_version: report.version,
  }],
}

for (const [width, structured] of [[1440, false], [390, true]]) {
  test(`Profile preserves ${structured ? 'sourced scores' : 'legacy notes'} through save and reload at ${width}px`, options, async () => {
    const profile = {
      version: 3, documents: structured ? [report] : [],
      fields: {
        education, background, budget: null, degree_goal: 'master', subject_goal: 'Statistics',
        intake_goal: 'Autumn 2027', destinations: [], study_preferences: '',
        ...(structured ? records : {}),
      },
    }
    await withReviewFixture(async (page, {requests, reload}) => {
      const sections = page.getByRole('navigation', {name:'Profile sections'})
      await button(sections, 'Overview').waitFor()
      assert.equal(await button(sections, 'Overview').getAttribute('aria-current'), 'page')
      assert.equal(await button(page, 'Edit profile').count(), 1)
      await button(page, 'Edit profile').press('Enter')
      await heading(page, 'Edit profile').waitFor()
      assert.ok(await page.locator('form.profile-form input').first()
        .evaluate(node => node === document.activeElement))
      const intake = page.locator('[data-profile-field="profile-intake"] select').first()
      const savedIntake = intake.locator('option:checked')
      assert.equal(await savedIntake.innerText(), 'Keep saved intake · Autumn 2027')
      await intake.selectOption('year')
      await intake.selectOption('')
      assert.equal(await savedIntake.innerText(), 'Keep saved intake · Autumn 2027')
      await textbox(page, 'Study preferences and personal goals').fill(goals)
      await fits(page)
      await button(page, 'Confirm and save profile').press('Enter')
      await page.getByRole('status').filter({hasText: 'Profile saved.'}).waitFor()
      const writes = requests.filter(item => item.method !== 'GET')
      assert.deepEqual(writes.map(item => [item.method, item.path]), [['PUT', '/profile']])
      const {fields, expected_version, confirmed} = writes[0].payload
      assert.equal(expected_version, 3)
      assert.equal(confirmed, true)
      assert.equal(fields.education, education)
      assert.equal(fields.background, background)
      assert.equal(fields.study_preferences, goals)
      assert.equal(fields.subject_goal, 'Statistics')
      assert.equal(fields.intake_goal, 'Autumn 2027')
      for (const key of Object.keys(records)) assert.ok(!Object.hasOwn(fields, key))

      await reload()
      await page.locator('.profile-content').getByText(goals, {exact:true}).filter({visible:true}).waitFor()
      await page.getByRole('region', {name:'Study plans'}).getByText('Statistics', {exact:true}).waitFor()
      await fits(page)
      if (structured) {
        const scores = page.getByRole('region', {name: 'Test scores'})
        for (const text of ['IELTS', '7.5 · Listening: 8.0', '2026-03-02 · 0–9', 'From document']) {
          await scores.getByText(text, {exact: true}).waitFor()
        }
        const college = page.getByRole('region', {name: 'Education'})
        await college.getByText('BSc Mathematics · 3.7/4.0').waitFor()
        await college.getByText('2021–2025', {exact: true}).waitFor()
        await page.getByText(report.filename, {exact: true}).filter({visible: true}).waitFor()
      } else {
        await page.getByRole('region', {name: 'Education'}).getByText('From your notes', {exact: true}).waitFor()
      }
      await button(sections, 'Résumé').click()
      await button(page, 'Print résumé').waitFor()
      assert.equal(await button(sections, 'Résumé').getAttribute('aria-current'), 'page')
      assert.equal(new URL(page.url()).hash, '#profile/experience')
      await page.locator('.profile-content').getByText(goals, {exact:true}).filter({visible:true}).waitFor()
      await fits(page)
      await button(page, 'Edit profile').press('Enter')
      assert.equal(await savedIntake.innerText(), 'Keep saved intake · Autumn 2027')
      assert.equal(await textbox(page, 'Education').inputValue(), education)
      assert.equal(await textbox(page, 'Experience and grades').inputValue(), background)
      assert.equal(await textbox(page, 'Study preferences and personal goals').inputValue(), goals)
    }, {width, hash: 'profile', intercept: async (route, url) => {
      if (url.pathname === '/api/documents') return respond(route, profile.documents)
      if (url.pathname !== '/api/profile' || !['GET', 'PUT'].includes(route.request().method())) return false
      if (route.request().method() === 'PUT') {
        profile.version++
        Object.assign(profile.fields, route.request().postDataJSON().fields)
      }
      return respond(route, profile)
    }})
  })
}


for (const language of ['en', 'zh-CN']) test(`Profile edits from the header can be cancelled or saved in ${language}`, options, async () => {
  const en = language === 'en'
  const profile = {version:3, documents:[], fields:{
    education, background, budget:null, degree_goal:'master', subject_goal:'Statistics',
    intake_goal:'Autumn 2027', destinations:[], study_preferences:'',
  }}
  await withReviewFixture(async (page, {requests}) => {
    const edit = button(page, en ? 'Edit profile' : '编辑个人资料')
    const preferences = textbox(page, en ? 'Study preferences and personal goals' : '学习偏好与个人目标')
    await edit.click()
    await preferences.fill('Synthetic discarded preference')
    page.once('dialog', dialog => dialog.accept())
    await button(page, en ? 'Cancel' : '取消').click()
    await edit.waitFor()
    assert.equal(requests.filter(request => request.method !== 'GET').length, 0)
    assert.ok(await edit.evaluate(node => document.activeElement === node))
    await edit.click()
    assert.equal(await preferences.inputValue(), '')
    await preferences.fill(goals)
    await button(page, en ? 'Save changes' : '保存修改').click()
    await edit.waitFor()
    await page.locator('.profile-content').getByText(goals, {exact:true}).filter({visible:true}).waitFor()
    assert.equal(requests.filter(request => request.method === 'PUT').length, 1)
    assert.equal(profile.fields.study_preferences, goals)
    await fits(page)
  }, {language, width:en ? 1366 : 390, hash:'profile', intercept:async (route,url) => {
    if (url.pathname !== '/api/profile') return false
    if (route.request().method() === 'PUT') {
      profile.version++
      Object.assign(profile.fields, route.request().postDataJSON().fields)
    }
    return respond(route, profile)
  }})
})

const draftId = '0c1472a8-b854-49b4-b74b-d4ba18908cc4'
const title = 'Synthetic motivation statement'
const original = 'I studied mathematics.'
const revision = 'I studied mathematics and modelled river flows.'
const brief = {
  kind: 'custom', opportunity_id: null, target_label: 'Synthetic MSc',
  prompt: 'Describe one project.\nWhat did you learn?', word_limit: 120, limit_unit: 'characters',
  source_url: 'https://example.invalid/synthetic-prompt',
}

function writingRoutes() {
  const versions = []
  const draft = {draft_id: draftId, version: 0, versions: [], proposal: null, brief: null, brief_version: 0}
  return async (route, url) => {
    const path = url.pathname.slice(4)
    const request = route.request()
    const method = request.method()
    const entry = '/writing/' + draftId
    if (method === 'GET') {
      if (path === '/assessments') return respond(route, {entries: [], total_count: 0, next_offset: null})
      if (path === '/writing') {
        const entries = draft.version ? [{draft_id: draftId, title: draft.title, version: draft.version}] : []
        return respond(route, {entries, total_count: entries.length, next_offset: null})
      }
      if (path === entry) return respond(route, draft)
      if (path === entry + '/versions/1') return respond(route, versions[0])
      return false
    }
    const body = request.postDataJSON()
    if (method === 'PUT' && path === entry + '/brief') {
      draft.brief = body.brief
      draft.brief_version++
      return respond(route, draft)
    }
    if ((method === 'POST' && path === '/writing') || (method === 'PUT' && path === entry)) {
      if (method === 'POST') {
        assert.ok(body.text.trim() || body.brief?.prompt.trim(), 'An empty draft needs a real brief')
        draft.title = body.title
        if (body.brief) {
          draft.brief = body.brief
          draft.brief_version = 1
        }
      }
      draft.version++
      const meta = {version: draft.version, kind: draft.version === 1 ? 'original' : 'manual',
        created_at: '2026-12-12T10:00:00Z', proposal_id: null}
      draft.versions.unshift(meta)
      draft.text = body.text
      draft.rich_text = body.rich_text
      versions.push({...meta, text: body.text, rich_text: body.rich_text})
      return respond(route, draft)
    }
    return false
  }
}

async function newDraftFromEmptyLibrary(page) {
  await textbox(page,'Draft title').waitFor()
  await page.getByRole('region', {name:'Drafts', exact:true}).waitFor({state:'detached'})
  await page.getByText('More', {exact:true}).press('Enter')
  await button(page, 'New draft').press('Enter')
}

async function openPrompt(page) {
  const tab = page.getByRole('tab', {name: 'Review', exact: true})
  await tab.press('Home')
  await page.getByRole('tab', {name: 'Prompt', selected: true}).waitFor()
}

for (const width of [1440, 390]) {
  test(`Writing keeps the exact brief, original and revision distinct after reload at ${width}px`, options, async () => {
    await withReviewFixture(async (page, {requests, reload}) => {
      const content = textbox(page, 'Draft content')
      const meta = page.getByTestId('writing-draft-meta')
      await newDraftFromEmptyLibrary(page)
      await textbox(page, 'Draft title').fill(title)
      await content.fill(original)
      await meta.filter({hasText: 'Version 1'}).waitFor()
      assert.equal(new URL(page.url()).hash, '#writing/' + draftId)
      await openPrompt(page)
      await textbox(page, 'Target label (required)').fill(brief.target_label)
      await textbox(page, 'Exact official prompt').fill(brief.prompt)
      await page.getByRole('spinbutton', {name: 'Length limit (optional)'}).fill(String(brief.word_limit))
      await page.getByRole('combobox', {name: 'Institution counting unit'}).selectOption(brief.limit_unit)
      await textbox(page, 'Official source URL (optional)').fill(brief.source_url)
      await fits(page)
      await page.keyboard.press('Tab')
      assert.ok(await button(page, 'Save prompt').evaluate(node => node === document.activeElement))
      await page.keyboard.press('Enter')
      await heading(page, 'Prompt v1').waitFor()
      assert.equal(await meta.textContent(), 'Version 1')
      assert.equal(await content.textContent(), original)
      await content.fill(revision)
      await meta.filter({hasText: 'Version 2'}).waitFor()
      const writes = requests.filter(item => item.method !== 'GET')
      const entry = '/writing/' + draftId
      assert.deepEqual(writes.map(item => [item.method, item.path]), [
        ['POST', '/writing'], ['PUT', entry + '/brief'], ['PUT', entry],
      ])
      assert.equal(writes[0].payload.text, original)
      assert.equal(writes[1].payload.expected_brief_version, 0)
      assert.deepEqual(writes[1].payload.brief, brief)
      assert.equal(writes[2].payload.expected_version, 1)
      assert.equal(writes[2].payload.text, revision)
      assert.ok(!Object.hasOwn(writes[2].payload, 'brief'))

      await reload()
      await meta.filter({hasText: 'Version 2'}).waitFor()
      assert.equal(await textbox(page, 'Draft title').inputValue(), title)
      assert.equal(await content.textContent(), revision)
      await openPrompt(page)
      await heading(page, 'Prompt v1').waitFor()
      assert.equal(await textbox(page, 'Target label (required)').inputValue(), brief.target_label)
      assert.equal(await textbox(page, 'Exact official prompt').inputValue(), brief.prompt)
      assert.equal(await textbox(page, 'Official source URL (optional)').inputValue(), brief.source_url)
      assert.equal(await page.getByRole('spinbutton', {name: 'Length limit (optional)'}).inputValue(), String(brief.word_limit))
      assert.equal(await page.getByRole('combobox', {name: 'Institution counting unit'}).inputValue(), brief.limit_unit)
      await fits(page)
      await button(page, /^v1/).press('Enter')
      const history = page.getByTestId('writing-history')
      await history.getByText(original, {exact: true}).waitFor()
      await page.keyboard.press('Escape')
      await history.waitFor({state: 'hidden'})
      assert.ok(await button(page, /^v1/).evaluate(node => node === document.activeElement))
      assert.equal(await content.textContent(), revision)
      for (const section of ['Home', 'Writing']) {
        if (width <= 960) await page.locator('.mobile-menu').click()
        await button(nav(page),section).click()
      }
      await meta.filter({hasText:'Version 2'}).waitFor()
      assert.equal(new URL(page.url()).hash, '#writing/' + draftId)
      assert.equal(await content.textContent(),revision)
      assert.equal(requests.filter(item => item.method !== 'GET').length, 3)
    }, {width, hash: 'writing', intercept: writingRoutes()})
  })
}

for (const width of [1440, 320]) {
  test(`A prompt can start a saved zero-word draft and survive the first paragraph at ${width}px`, options, async () => {
    const prompt = '  Explain your motivation.\nWhat did you learn?  '
    const routeWriting = writingRoutes()
    let loseResponse = width === 320
    await withReviewFixture(async (page, {requests, reload}) => {
      await newDraftFromEmptyLibrary(page)
      const field = textbox(page, 'Draft title')
      await field.fill(title)
      await button(page, 'Add a prompt').press('Enter')
      const panel = page.getByRole('dialog', {name: 'Add a prompt'})
      const create = button(panel, 'Save prompt and create draft')
      assert.equal(await textbox(panel, 'Draft title').inputValue(), title)
      assert.ok(await create.isDisabled())
      await textbox(panel, 'Target label (required)').fill(brief.target_label)
      await textbox(panel, 'Exact official prompt').fill(prompt)
      const limit = panel.getByRole('spinbutton', {name: 'Length limit (optional)'})
      await limit.fill('0')
      assert.ok(await create.isDisabled())
      await limit.fill(String(brief.word_limit))
      await panel.getByRole('combobox', {name: 'Institution counting unit'}).selectOption(brief.limit_unit)
      await textbox(panel, 'Official source URL (optional)').fill(brief.source_url)
      assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
      assert.ok(await create.isEnabled())
      assert.deepEqual(requests.filter(item => item.method !== 'GET'), [])
      await create.press('Enter')
      if (width === 320) {
        await button(panel, 'Retry the same request').waitFor()
        assert.equal(await textbox(panel, 'Exact official prompt').inputValue(), prompt)
        assert.ok(await create.isDisabled())
        await button(panel, 'Retry the same request').press('Enter')
      }
      await panel.waitFor({state: 'hidden'})
      await page.locator('[contenteditable=true]:focus').waitFor()
      assert.ok(await textbox(page, 'Draft content').evaluate(node => node === document.activeElement))
      const meta = page.getByTestId('writing-draft-meta')
      await meta.filter({hasText: 'Version 1'}).waitFor()
      const posts = requests.filter(item => item.method === 'POST')
      assert.equal(posts.length, width === 320 ? 2 : 1)
      assert.equal(posts[0].path, '/writing')
      assert.equal(posts[0].payload.title, title)
      assert.equal(posts[0].payload.text, '')
      assert.deepEqual(posts[0].payload.brief, {...brief, prompt})
      assert.deepEqual(posts.at(-1).payload, posts[0].payload)
      await reload()
      await meta.filter({hasText: 'Version 1'}).waitFor()
      assert.equal(await textbox(page, 'Draft content').textContent(), '')
      await openPrompt(page)
      assert.equal(await textbox(page, 'Exact official prompt').inputValue(), prompt)
      await textbox(page, 'Draft content').fill(original)
      await meta.filter({hasText: 'Version 2'}).waitFor()
      const updates = requests.filter(item => item.method === 'PUT')
      assert.equal(updates.length, 1)
      assert.equal(updates[0].path, '/writing/' + draftId)
      assert.equal(updates[0].payload.expected_version, 1)
      assert.equal(updates[0].payload.text, original)
      assert.ok(!Object.hasOwn(updates[0].payload, 'brief'))
      await reload()
      await meta.filter({hasText: 'Version 2'}).waitFor()
      assert.equal(await textbox(page, 'Draft content').textContent(), original)
      await openPrompt(page)
      assert.equal(await textbox(page, 'Exact official prompt').inputValue(), prompt)
      await fits(page)
    }, {width, hash: 'writing', intercept: async (route, url) => {
      if (loseResponse && url.pathname === '/api/writing' && route.request().method() === 'POST') {
        loseResponse = false
        await route.abort('failed')
        return true
      }
      return routeWriting(route, url)
    }})
  })
}

test('New draft focuses the title once and respects the next keyboard selection', options, async () => {
  await withReviewFixture(async (page, {requests}) => {
    const start = button(page, 'Add a prompt')
    const field = textbox(page, 'Draft title')
    await field.evaluate(title => {
      window.draftTitleFocusCount = 0
      title.addEventListener('focus', () => { window.draftTitleFocusCount++ })
    })
    await newDraftFromEmptyLibrary(page)
    assert.ok(await field.evaluate(node => node === document.activeElement))
    await start.focus()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await page.evaluate(() => window.draftTitleFocusCount), 1)
    assert.ok(await start.evaluate(node => node === document.activeElement))
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', {name: 'Add a prompt'}).waitFor()
    assert.deepEqual(requests.filter(item => item.method !== 'GET'), [])
  }, {hash: 'writing', intercept: writingRoutes()})
})

test('Closing an unfinished prompt asks before discarding and leaves the paper unchanged', options, async () => {
  await withReviewFixture(async (page, {requests}) => {
    await newDraftFromEmptyLibrary(page)
    await button(page, 'Add a prompt').press('Enter')
    const panel = page.getByRole('dialog', {name:'Add a prompt'})
    await textbox(panel, 'Draft title').fill(title)
    await textbox(panel, 'Exact official prompt').fill(brief.prompt)
    page.once('dialog', dialog => dialog.dismiss())
    await page.keyboard.press('Escape')
    assert.equal(await textbox(panel, 'Exact official prompt').inputValue(), brief.prompt)
    page.once('dialog', dialog => dialog.accept())
    await button(panel, 'Close writing panel').click()
    await panel.waitFor({state:'hidden'})
    assert.equal(await textbox(page, 'Draft title').inputValue(), '')
    assert.equal(await textbox(page, 'Draft content').textContent(), '')
    assert.deepEqual(requests.filter(item => item.method !== 'GET'), [])
  }, {hash:'writing', intercept:writingRoutes()})
})

async function startPrompt(page) {
  await newDraftFromEmptyLibrary(page)
  await textbox(page, 'Draft title').fill('Initial')
  await button(page, 'Add a prompt').click()
  const panel = page.getByRole('dialog', {name: 'Add a prompt'})
  await textbox(panel, 'Draft title').fill(title)
  await textbox(panel, 'Target label (required)').fill(brief.target_label)
  await textbox(panel, 'Exact official prompt').fill(brief.prompt)
  return panel
}

test('A dismissed prompt with an unknown result cannot absorb edits from another paper', options, async () => {
  const routeWriting = writingRoutes()
  let first = true
  await withReviewFixture(async (page, {requests}) => {
    const panel = await startPrompt(page)
    await button(panel, 'Save prompt and create draft').press('Enter')
    await panel.locator('[role=alert]:focus').waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({state: 'hidden'})
    assert.equal(await textbox(page, 'Draft title').inputValue(), 'Initial')
    assert.ok(await textbox(page, 'Draft title').isDisabled())
    const paper = textbox(page, 'Draft content')
    assert.equal(await paper.getAttribute('contenteditable'), 'false')
    await paper.focus()
    await page.keyboard.type('Unrelated paragraph')
    assert.equal(await paper.textContent(), '')
    await button(page, 'Retry the same request').press('Enter')
    await page.getByTestId('writing-draft-meta').filter({hasText: 'Version 1'}).waitFor()
    assert.equal(await textbox(page, 'Draft title').inputValue(), title)
    assert.equal(await paper.getAttribute('contenteditable'), 'true')
    assert.equal(await paper.textContent(), '')
    const writes = requests.filter(item => item.method !== 'GET')
    assert.deepEqual(writes.map(item => item.method), ['POST', 'POST'])
    assert.deepEqual(writes[1].payload, writes[0].payload)
  }, {hash: 'writing', intercept: async (route, url) => {
    if (first && url.pathname === '/api/writing' && route.request().method() === 'POST') {
      first = false
      await route.abort('failed')
      return true
    }
    return routeWriting(route, url)
  }})
})

test('Source links are validated and server corrections receive focus inside the prompt panel', options, async () => {
  const routeWriting = writingRoutes()
  let reject = true
  await withReviewFixture(async (page, {requests}) => {
    const panel = await startPrompt(page)
    const create = button(panel, 'Save prompt and create draft')
    const source = textbox(panel, 'Official source URL (optional)')
    for (const link of ['invalid', 'ftp://example.invalid', 'https://name@example.invalid', 'https://example.invalid/two words']) {
      await source.fill(link)
      assert.ok(await create.isDisabled())
      assert.equal(await source.getAttribute('aria-invalid'), 'true')
    }
    assert.deepEqual(requests.filter(item => item.method !== 'GET'), [])
    await source.fill(brief.source_url)
    await create.press('Enter')
    await panel.locator('[role=alert]:focus').filter({hasText: 'Use a valid public URL.'}).waitFor()
    assert.equal(await textbox(panel, 'Exact official prompt').inputValue(), brief.prompt)
    await source.fill('')
    await create.press('Enter')
    await panel.waitFor({state: 'hidden'})
    await page.getByTestId('writing-draft-meta').filter({hasText: 'Version 1'}).waitFor()
    const writes = requests.filter(item => item.method !== 'GET')
    assert.equal(writes.length, 2)
    assert.notEqual(writes[0].payload.action_id, writes[1].payload.action_id)
    assert.equal(writes[1].payload.brief.source_url, '')
  }, {hash: 'writing', intercept: async (route, url) => {
    if (reject && url.pathname === '/api/writing' && route.request().method() === 'POST') {
      reject = false
      await route.fulfill({status: 422, json: {ok: false, error: {code: 'validation_error', message: 'Use a valid public URL.'}}})
      return true
    }
    return routeWriting(route, url)
  }})
})

test('A saved scholarship stays distinct from a programme or custom target after reload', options, async () => {
  const {award, degree, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
  const fixture = workspaceFixture({bookmarks: [degree, award]})
  await withReviewFixture(async (page, {requests, reload}) => {
    const panel = await startPrompt(page)
    const select = (scope, item) => scope.getByRole('radio', {name: item.name, exact: true})
    await select(panel, degree).check()
    await button(panel, 'Use a custom target').click()
    assert.equal(await textbox(panel, 'Target label (required)').inputValue(), brief.target_label)
    await select(panel, award).check()
    assert.ok(await textbox(panel, 'Target label (required)').isHidden())
    await button(panel, 'Save prompt and create draft').click()
    await page.getByTestId('writing-draft-meta').filter({hasText: 'Version 1'}).waitFor()
    const writes = requests.filter(item => item.method !== 'GET')
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].payload.brief, {
      kind: 'scholarship', opportunity_id: award.opportunity_id, target_label: award.name,
      prompt: brief.prompt, word_limit: null, limit_unit: null, source_url: '',
    })
    await reload()
    await openPrompt(page)
    await select(page, award).waitFor()
    assert.ok(await select(page, award).isChecked())
    assert.ok(!(await select(page, degree).isChecked()))
    await fits(page)
  }, {hash: 'writing', width: 390, fixture, intercept: writingRoutes()})
})

test('A rejected global retry restores an unsaved prompt even when the paper started blank', options, async () => {
  const routeWriting = writingRoutes()
  let attempts = 0
  await withReviewFixture(async (page, {requests}) => {
    await newDraftFromEmptyLibrary(page)
    await button(page, 'Add a prompt').click()
    const panel = page.getByRole('dialog', {name: 'Add a prompt'})
    await textbox(panel, 'Draft title').fill(title)
    await textbox(panel, 'Target label (required)').fill(brief.target_label)
    await textbox(panel, 'Exact official prompt').fill(brief.prompt)
    await button(panel, 'Save prompt and create draft').click()
    await panel.locator('[role=alert]:focus').waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({state: 'hidden'})
    await button(page, 'Retry the same request').click()
    await panel.locator('[role=alert]:focus').filter({hasText: 'Check target.'}).waitFor()
    assert.equal(await textbox(panel, 'Draft title').inputValue(), title)
    assert.equal(await textbox(panel, 'Target label (required)').inputValue(), brief.target_label)
    assert.equal(await textbox(panel, 'Exact official prompt').inputValue(), brief.prompt)
    await textbox(panel, 'Target label (required)').fill('Corrected target')
    await button(panel, 'Save prompt and create draft').click()
    await page.getByTestId('writing-draft-meta').filter({hasText: 'Version 1'}).waitFor()
    const writes = requests.filter(item => item.method !== 'GET')
    assert.equal(writes.length, 3)
    assert.deepEqual(writes[1].payload, writes[0].payload)
    assert.notEqual(writes[2].payload.action_id, writes[1].payload.action_id)
    assert.equal(writes[2].payload.brief.target_label, 'Corrected target')
    assert.equal(writes[2].payload.brief.prompt, brief.prompt)
  }, {hash: 'writing', intercept: async (route, url) => {
    if (url.pathname === '/api/writing' && route.request().method() === 'POST') {
      attempts++
      if (attempts === 1) {
        await route.abort('failed')
        return true
      }
      if (attempts === 2) {
        await route.fulfill({status: 422, json: {ok: false, error: {code: 'validation_error', message: 'Check target.'}}})
        return true
      }
    }
    return routeWriting(route, url)
  }})
})

test('Profile scores and languages open the shared note directly and keep the saved text visible', options, async () => {
  const profile = {version: 1, documents: [], fields: {
    education, background: '', budget: null, degree_goal: 'master', subject_goal: 'Statistics',
    intake_goal: 'Autumn 2027', destinations: [], study_preferences: '',
  }}
  await withReviewFixture(async (page, {requests}) => {
    const notes = textbox(page, 'Experience and grades')
    await button(page,'Add a test score').click()
    await notes.waitFor()
    assert.ok(await notes.evaluate(el => el === document.activeElement))
    assert.equal(await textbox(page, 'Education').count(),0)
    await notes.fill('IELTS 7.5 in November 2026')
    await button(page,'Confirm and save profile').click()
    await button(page,'Return to profile').click()
    await page.getByRole('region',{name:'Test scores'}).getByText('IELTS 7.5 in November 2026').waitFor()
    assert.ok(await button(page,'Edit grade notes').evaluate(node=>node===document.activeElement))
    await button(page,'Edit language notes').click()
    assert.equal(await notes.inputValue(),'IELTS 7.5 in November 2026')
    assert.equal(requests.filter(item => item.method !== 'GET').length,1)
    await fits(page)
  }, {width:390,hash:'profile',intercept:async (route,url)=>{
    if(url.pathname!=='/api/profile')return false
    if(route.request().method()==='PUT'){
      profile.version++
      Object.assign(profile.fields,route.request().postDataJSON().fields)
    }
    return respond(route,profile)
  }})
})

for (const language of ['en', 'zh-CN']) {
  test(`Same course names retain institution and intake in Matches and Writing (${language})`,options,async()=>{
    const {degree, second, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
    const other = {...second, name:degree.name, target:{...second.target, institution:'Second College', programme:degree.name, intake:'January 2028'}}
    const fixture = workspaceFixture({bookmarks:[degree,other]})
    await withReviewFixture(async(page,{requests})=>{
      const en = language==='en'
      await page.getByRole('checkbox',{name:/Tideline Institute.*September 2027/}).waitFor()
      await page.getByRole('checkbox',{name:/Second College.*January 2028/}).check()
      await button(page,en?'Preview assessment':'预览评估').waitFor()
      await page.locator('.mobile-menu').click()
      await button(page,en?'Writing':'写作').click()
      await button(page,en?'Add a prompt':'添加写作要求').click()
      await page.getByRole('radio',{name:/Tideline Institute.*September 2027/}).waitFor()
      await page.getByRole('radio',{name:/Second College.*January 2028/}).check()
      await textbox(page,en?'Exact official prompt':'官方题目原文').waitFor()
      await fits(page)
      assert.equal(requests.filter(item=>item.method!=='GET').length,0)
    },{width:390,language,fixture,hash:'explore/matches',intercept:writingRoutes()})
  })
}

test('Experience keeps unfinished Facts visible and focuses an incomplete budget before saving', options, async()=>{
  const profile={version:2, documents:[], fields:{
    education, background, budget:null, degree_goal:'master', subject_goal:'Statistics',
    intake_goal:'Autumn 2027', destinations:[], study_preferences:'',
  }}
  await withReviewFixture(async(page,{requests})=>{
    const amount=page.getByRole('spinbutton',{name:'Budget amount'})
    const preferences=textbox(page,'Study preferences and personal goals')
    const experience=textbox(page,'Your experience')
    const save=button(page,'Confirm and save profile')
    await button(page,'Set a budget').click()
    await page.getByRole('checkbox',{name:'Record budget'}).check()
    await button(page,'Experience').click()
    await experience.waitFor()
    assert(await amount.isVisible())
    await save.click()
    assert(await amount.evaluate(node=>document.activeElement===node && !node.validity.valid))
    assert.deepEqual(requests.filter(item=>item.method!=='GET'),[])
    await amount.fill('25000')
    await button(page,'Facts').click()
    await preferences.fill(goals)
    await button(page,'Experience').click()
    assert(await preferences.isVisible())
    assert.equal(await preferences.inputValue(),goals)
    await experience.fill('Updated internship and coursework')
    await textbox(page,'Role or project name').fill('Statistics project')
    await page.getByText(/Saving will confirm both/).waitFor()
    await fits(page)
    await save.click()
    await page.getByRole('status').filter({hasText:'Profile saved.'}).waitFor()
    const writes=requests.filter(item=>item.method!=='GET')
    assert.deepEqual(writes.map(item=>[item.method,item.path]),[['PUT','/profile']])
    assert.deepEqual(writes[0].payload.fields.budget,{amount:'25000',currency:'CNY',period:'year'})
    assert.equal(writes[0].payload.fields.study_preferences,goals)
    assert.equal(writes[0].payload.fields.background,background)
    assert.equal(writes[0].payload.fields.experiences.length,1)
    assert.equal(writes[0].payload.fields.experiences[0].role,'Statistics project')
    assert.equal(writes[0].payload.fields.experiences[0].contribution,'Updated internship and coursework')
    assert.equal(await amount.isVisible(),false)
    assert.equal(await experience.inputValue(),'Updated internship and coursework')
  },{width:390,hash:'profile',intercept:async(route,url)=>{
    if(url.pathname!=='/api/profile')return false
    if(route.request().method()==='PUT'){
      profile.version++
      Object.assign(profile.fields,route.request().postDataJSON().fields)
    }
    return respond(route,profile)
  }})
})

for(const language of ['en','zh-CN']) test(`A score stays under tests and a project counts as one experience in ${language}`,options,async()=>{
  const en=language==='en'
  const score='IELTS 7.5, November 2026'
  const profile={version:1,documents:[],fields:{
    education,background:score,budget:null,degree_goal:null,subject_goal:'',intake_goal:'',destinations:[],study_preferences:'',
  }}
  await withReviewFixture(async(page,{requests,reload})=>{
    const experience=page.getByRole('region',{name:en?'Experience':'个人经历',exact:true})
    const sections=page.getByRole('navigation',{name:en?'Profile sections':'个人资料分区',exact:true})
    const tab=button(sections,en?'Résumé':'简历')
    await experience.waitFor()
    assert.doesNotMatch(await experience.innerText(),/IELTS/)
    assert.equal(await tab.getAttribute('aria-current'),'page')
    assert.equal(await experience.getByRole('article').count(),0)
    await button(experience,en?'Add experience':'添加经历').click()
    const body=textbox(page,en?'Your experience':'个人经历')
    assert.equal(await body.inputValue(),'')
    await textbox(page,en?'Role or project name':'角色或项目名称').fill('Tidal models')
    await body.fill('   ')
    await button(page,en?'Confirm and save profile':'确认并保存资料').click()
    await page.getByText(en?'Describe what you did.':'请说明你的工作内容。',{exact:true}).waitFor()
    assert.equal(requests.filter(request=>request.method==='PUT').length,0)
    await body.fill('Tested the model on 100 synthetic records.')
    await button(page,en?'Confirm and save profile':'确认并保存资料').click()
    await button(page,en?'Return to profile':'返回个人资料').click()
    await reload()
    await experience.getByRole('heading',{name:'Tidal models',exact:true}).waitFor()
    await button(experience,en?'Add experience':'添加经历').waitFor()
    assert.equal(await tab.getAttribute('aria-current'),'page')
    assert.equal(await experience.getByRole('article').count(),1)
    assert.doesNotMatch(await experience.innerText(),/Not added|尚未添加/)
    const files=page.getByRole('region',{name:en?'Documents':'文档',exact:true})
    await files.getByText(report.filename,{exact:true}).waitFor()
    assert.equal(await files.getByRole('listitem').count(),1)
    await button(files,en?'View':'查看').waitFor()
    assert.equal(await files.getByRole('link',{name:report.filename}).getAttribute('href'),`/api/documents/${report.document_id}/download`)
    assert.equal(profile.documents.length,0,'A library file is visible without linking it to the profile')
    assert.doesNotMatch(await experience.innerText(),/IELTS/)
    await fits(page)
    await button(sections,en?'Overview':'概览').click()
    assert.equal(new URL(page.url()).hash,'#profile')
    assert.equal(await experience.getByRole('article').count(),1)
    await page.getByRole('region',{name:en?'Test scores':'考试成绩'}).getByText(score,{exact:true}).waitFor()
    assert.equal(requests.filter(request=>request.method==='PUT').length,1)
  },{language,width:en?1440:320,hash:'profile/experience',intercept:async(route,url)=>{
    if(url.pathname==='/api/documents')return respond(route,[{...report,profile_associated:false}])
    if(url.pathname!=='/api/profile')return false
    if(route.request().method()==='PUT'){
      profile.version++
      const fields=route.request().postDataJSON().fields
      assert.equal(fields.background,score)
      assert.equal(fields.experiences.length,1)
      Object.assign(profile.fields,fields)
    }
    return respond(route,profile)
  }})
})

for(const language of ['en','zh-CN']) test(`Concurrent experience edits show both versions before saving in ${language}`,options,async()=>{
  const en=language==='en'
  const project={id:'project',role:'Tidal models',contribution:'Initial contribution',outcome:'Initial outcome',
    organisation:'Coastal lab',dates:'2025',evidence:'Model report',source_document_id:report.document_id,source_document_version:1}
  const profile={version:1,documents:[report],fields:{
    education,background:'IELTS 7.5',budget:null,degree_goal:null,subject_goal:'',intake_goal:'',destinations:[],
    study_preferences:'',experiences:[project],
  }}
  await withReviewFixture(async(page,{requests,reload})=>{
    const body=textbox(page,en?'Your experience':'个人经历')
    const save=button(page,en?'Confirm and save profile':'确认并保存资料')
    const edit=button(page,en?'Edit Tidal models':'编辑 Tidal models')
    await edit.click()
    await body.fill('My synthetic revision')
    const latest={...project,contribution:'Edited elsewhere',outcome:'New separate outcome',source_document_version:2}
    profile.fields.experiences=[latest]
    profile.version++
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await page.getByText('Edited elsewhere',{exact:true}).waitFor()
    await page.getByText(en?'Your edit · My synthetic revision':'你的修改 · My synthetic revision',{exact:true}).waitFor()
    assert.equal(await save.isDisabled(),true)
    assert.equal(await body.inputValue(),'My synthetic revision')
    const choice=button(page,en?'Use my edits for conflicts':'冲突项采用我的修改')
    for(const width of [320,1440]){
      await page.setViewportSize({width,height:860})
      await choice.waitFor()
      await fits(page)
    }
    await choice.click()
    assert.equal(await body.inputValue(),'My synthetic revision')
    assert.equal(await textbox(page,en?'Outcome (optional)':'成果（选填）').inputValue(),'New separate outcome')
    await save.click()
    await button(page,en?'Return to profile':'返回个人资料').click()
    const writes=requests.filter(request=>request.method==='PUT')
    assert.equal(writes.length,1)
    assert.equal(writes[0].payload.expected_version,2)
    assert.deepEqual(writes[0].payload.fields.experiences,[{...latest,contribution:'My synthetic revision'}])
    await reload()
    await edit.click()
    await body.fill('Restore this draft')
    profile.fields.experiences=[]
    profile.version++
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    const restore=button(page,en?'Restore as a new entry':'恢复为新经历')
    await restore.waitFor()
    assert.equal(await save.isDisabled(),true)
    await restore.click()
    assert.equal(await body.inputValue(),'Restore this draft')
    await save.click()
    await button(page,en?'Return to profile':'返回个人资料').waitFor()
    assert.equal(profile.fields.experiences.length,1)
    const [restored]=profile.fields.experiences
    assert.notEqual(restored.id,project.id)
    assert.equal(restored.contribution,'Restore this draft')
    assert.equal(restored.source_document_id,undefined)
    assert.equal(restored.source_document_version,undefined)
  },{language,width:en?1440:320,hash:'profile/experience',intercept:async(route,url)=>{
    if(url.pathname!=='/api/profile')return false
    if(route.request().method()==='PUT'){
      profile.version++
      Object.assign(profile.fields,route.request().postDataJSON().fields)
    }
    return respond(route,profile)
  }})
})
