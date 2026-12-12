const assert = require('node:assert/strict')
const {test} = require('node:test')
const {withReviewFixture, button} = require('./review-preview.cjs')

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
      await button(page, 'Edit Education').press('Enter')
      await heading(page, 'Edit profile facts').waitFor()
      assert.ok(await heading(page, 'Edit profile facts').evaluate(node => node === document.activeElement))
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
      await page.getByRole('region', {name: 'Goals'}).getByText(goals, {exact: true}).waitFor()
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
      await button(page, 'Edit Goals').press('Enter')
      assert.equal(await textbox(page, 'Education').inputValue(), education)
      assert.equal(await textbox(page, 'Experience and grades').inputValue(), background)
      assert.equal(await textbox(page, 'Study preferences and personal goals').inputValue(), goals)
    }, {width, hash: 'profile', intercept: async (route, url) => {
      if (url.pathname !== '/api/profile' || !['GET', 'PUT'].includes(route.request().method())) return false
      if (route.request().method() === 'PUT') {
        profile.version++
        Object.assign(profile.fields, route.request().postDataJSON().fields)
      }
      return respond(route, profile)
    }})
  })
}

const draftId = '0c1472a8-b854-49b4-b74b-d4ba18908cc4'
const title = 'Synthetic motivation statement'
const original = 'I studied mathematics.'
const revision = 'I studied mathematics and modelled river flows.'
const brief = {
  kind: 'custom', opportunity_id: null, target_label: 'Synthetic MSc',
  prompt: 'Describe one project.\nWhat did you learn?', word_limit: 120,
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
      if (method === 'POST') draft.title = body.title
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
      await button(page, 'New draft').press('Enter')
      await textbox(page, 'Draft title').fill(title)
      await content.fill(original)
      await meta.filter({hasText: 'Version 1'}).waitFor()
      assert.equal(new URL(page.url()).hash, '#writing/' + draftId)
      await openPrompt(page)
      await textbox(page, 'Target label (required)').fill(brief.target_label)
      await textbox(page, 'Exact official prompt').fill(brief.prompt)
      await page.getByRole('spinbutton', {name: 'Word limit (optional)'}).fill(String(brief.word_limit))
      await textbox(page, 'Official source URL (optional)').fill(brief.source_url)
      await fits(page)
      await page.keyboard.press('Tab')
      assert.ok(await button(page, 'Save writing brief').evaluate(node => node === document.activeElement))
      await page.keyboard.press('Enter')
      await heading(page, 'Official prompt · brief v1').waitFor()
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
      await heading(page, 'Official prompt · brief v1').waitFor()
      assert.equal(await textbox(page, 'Target label (required)').inputValue(), brief.target_label)
      assert.equal(await textbox(page, 'Exact official prompt').inputValue(), brief.prompt)
      assert.equal(await textbox(page, 'Official source URL (optional)').inputValue(), brief.source_url)
      assert.equal(await page.getByRole('spinbutton', {name: 'Word limit (optional)'}).inputValue(), String(brief.word_limit))
      await fits(page)
      await button(page, /^v1/).press('Enter')
      const history = page.getByTestId('writing-history')
      await history.getByText(original, {exact: true}).waitFor()
      await page.keyboard.press('Escape')
      await history.waitFor({state: 'hidden'})
      assert.ok(await button(page, /^v1/).evaluate(node => node === document.activeElement))
      assert.equal(await content.textContent(), revision)
      assert.equal(requests.filter(item => item.method !== 'GET').length, 3)
    }, {width, hash: 'writing', intercept: writingRoutes()})
  })
}
