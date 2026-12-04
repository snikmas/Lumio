const assert = require('node:assert/strict')
const {test} = require('node:test')
const {randomUUID} = require('node:crypto')
const {mkdir} = require('node:fs/promises')
const {join} = require('node:path')
const F = require('./navigation-catalogue-fixture.cjs')
const {withReviewFixture, button} = require('./review-preview.cjs')

const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60000}
const draftId = '2a5be909-18bc-4773-8c62-000000009001'
const exactPrompt = '  Explain your motivation.\nUse confirmed evidence.  '
const originalText = 'I built a tidal sensor.\n\nMy goal is engineering research.'
const revisedPassage = 'I designed and tested a tidal sensor.'
const brief = {opportunity_id: F.degree.opportunity_id, target_label: F.degree.name, kind: 'programme', prompt: exactPrompt, word_limit: 650, source_url: 'https://synthetic.example.invalid/prompt'}
const rich = text => ({schema_version: 1, blocks: text.split('\n').map(text => ({type: 'paragraph', runs: text ? [{text}] : []}))})
const revision = (text, version = 1) => ({text, rich_text: rich(text), version, kind: version === 1 ? 'original' : 'manual', created_at: F.checkedAt, proposal_id: null})
const draft = () => ({draft_id: draftId, title: 'Synthetic saved statement', version: 1, text: originalText, rich_text: rich(originalText), original: revision(originalText), versions: [revision(originalText)], proposal: null, brief: structuredClone(brief), brief_version: 1, created_at: F.checkedAt, updated_at: F.checkedAt})
const emptyResult = () => ({summary: 'Synthetic assessment completed', evidence: [{text: 'A confirmed synthetic project.', source_refs: ['profile:background']}], concerns: [], actions: ['Check the official prompt.'], readers: [], matches: [], outline: [], suggestions: [], rubric: []})
const record = (kind = 'profile_review', changes = {}) => ({assessment_id: randomUUID(), kind, status: 'preview', route: 'synthetic-fixture-only', fingerprint: 'synthetic-reviewed-fingerprint', fixture: true, stale: false, created_at: F.checkedAt, inputs: {profile_version: 3, draft_id: kind.startsWith('writing') ? draftId : null, draft_version: kind.startsWith('writing') ? 1 : null, brief_version: kind.startsWith('writing') ? 1 : null, opportunities: [], data: {profile: {background: 'Synthetic confirmed project'}}}, result: null, error: null, ...changes})

function workflowFixture({records = [], saved = draft(), runStatus = 'succeeded'} = {}) {
  const state = {saved, records: new Map(records.map(item => [item.assessment_id, item])), mutations: [], modelRuns: 0, historyReads: 0}
  state.intercept = async (route, url) => {
    const path = url.pathname.slice(4), method = route.request().method()
    if (!path.startsWith('/assessments') && !path.startsWith('/writing')) return false
    const payload = route.request().postDataJSON()
    const ok = async data => {await route.fulfill({json: {ok: true, data}}); return true}
    const fail = async (code = 'writing_conflict') => {await route.fulfill({status: 409, json: {ok: false, error: {code, message: 'Synthetic version conflict. Reload the saved version.'}}}); return true}
    if (method !== 'GET') state.mutations.push({path, method, payload})
    if (path === '/writing' && method === 'GET') return ok({entries: state.saved ? [state.saved] : [], total_count: state.saved ? 1 : 0, next_offset: null})
    if (path === '/writing' && method === 'POST') {
      state.saved = {...draft(), title: payload.title, text: payload.text, rich_text: payload.rich_text, original: revision(payload.text), versions: [revision(payload.text)], brief: payload.brief, brief_version: 1}
      return ok(state.saved)
    }
    if (path === `/writing/${draftId}` && method === 'GET') return ok(state.saved)
    if (path === `/writing/${draftId}/brief` && method === 'PUT') {
      if (payload.expected_brief_version !== state.saved.brief_version) return fail()
      state.saved = {...state.saved, brief: payload.brief, brief_version: state.saved.brief_version + 1}
      return ok(state.saved)
    }
    if (path === `/writing/${draftId}` && method === 'PUT') {
      if (payload.expected_version !== state.saved.version) return fail()
      const next = revision(payload.text, state.saved.version + 1)
      state.saved = {...state.saved, ...next, rich_text: payload.rich_text, versions: [next, ...state.saved.versions]}
      return ok(state.saved)
    }
    if (path === '/assessments' && method === 'GET') {
      state.historyReads++
      const entries = [...state.records.values()].filter(item => item.kind === url.searchParams.get('kind') && (!url.searchParams.has('draft_id') || item.inputs.draft_id === url.searchParams.get('draft_id')))
      return ok({entries, total_count: entries.length, next_offset: null})
    }
    if (path === '/assessments/preview') {
      const writing = payload.kind.startsWith('writing')
      const preview = record(payload.kind)
      preview.inputs.opportunities = writing ? [{id: F.degree.opportunity_id, label: F.degree.name}] : (payload.opportunity_ids || []).map(id => ({id, label: id === F.award.opportunity_id ? F.award.name : F.degree.name}))
      if (writing) {
        preview.inputs.draft_version = state.saved.version
        preview.inputs.brief_version = state.saved.brief_version
        preview.inputs.data = {draft: {text: state.saved.text, brief: state.saved.brief}}
      }
      state.records.set(preview.assessment_id, preview)
      return ok(preview)
    }
    const selected = state.records.get(path.split('/')[2])
    if (selected && path.endsWith('/run')) {
      assert.equal(payload.consent, true)
      assert.equal(payload.expected_fingerprint, selected.fingerprint)
      state.modelRuns++
      selected.status = runStatus
      selected.result = runStatus === 'succeeded' ? emptyResult() : null
      if (selected.kind === 'matches' && selected.result) selected.result.matches = selected.inputs.opportunities.map(item => ({opportunity_id: item.id, status: 'needs_review', rationale: 'Synthetic requirements need confirmation.', requirements: [{text: 'Confirm relevant project evidence.', status: 'unknown', source_refs: [item.id]}]}))
      if (selected.kind === 'writing_review' && selected.result) selected.result.suggestions = [{before: 'I built a tidal sensor.', after: revisedPassage, reason: 'Synthetic suggestion; verify it describes your actual work.'}]
      if (selected.kind === 'writing_outline' && selected.result) selected.result.outline = [{heading: 'Motivation', points: ['Explain the confirmed project.']}, {heading: 'Programme fit', points: ['Connect your goals to the course.']}]
      return ok(selected)
    }
    if (selected && method === 'GET') return ok(selected)
    throw new Error(`Unhandled synthetic workflow request: ${method} ${path}`)
  }
  return state
}
const panel = page => page.getByRole('region', {name: 'Saved AI assessment', exact: true})
const history = page => page.getByRole('region', {name: 'AI assessment history', exact: true})
const editor = page => page.getByRole('textbox', {name: 'Draft content', exact: true})
const editorText = page => editor(page).evaluate(node => node.children.length ? [...node.children].map(block => block.textContent).join('\n') : node.textContent)
async function runPreview(page, state) {
  await button(page, 'Preview review inputs').click()
  await panel(page).getByText('Ready for your consent', {exact: true}).waitFor()
  assert.equal(state.modelRuns, 0, 'Preview is local and must not run a model')
  const run = button(panel(page), 'Run AI review')
  assert.equal(await run.isDisabled(), true)
  await panel(page).getByRole('checkbox').check()
  await run.click()
  await panel(page).getByRole('heading', {name: 'Synthetic assessment completed', exact: true}).waitFor()
  assert.equal(state.modelRuns, 1)
}
async function noOverflow(page) {
  const metrics = await page.evaluate(() => ({viewport: innerWidth, body: document.body.scrollWidth, root: document.documentElement.scrollWidth}))
  assert.ok(metrics.body <= metrics.viewport + 1 && metrics.root <= metrics.viewport + 1, JSON.stringify(metrics))
}

for (const width of [1440, 390]) test(`matching previews exact selected IDs and requires explicit consent (${width}px)`, options, async () => {
  const state = workflowFixture()
  await withReviewFixture(async (page, {requests}) => {
    await button(page.getByRole('navigation', {name: 'Explore sections'}), 'Matches').click()
    const choices = page.getByRole('group', {name: 'Programme or scholarship context Choose up to 4'})
    await choices.getByRole('checkbox', {name: new RegExp(F.degree.name)}).check()
    await choices.getByRole('checkbox', {name: new RegExp(F.award.name)}).check()
    await choices.getByRole('checkbox', {name: new RegExp(F.second.name)}).check()
    await choices.getByRole('checkbox', {name: new RegExp(F.third.name)}).check()
    assert.equal(await choices.getByRole('checkbox', {name: new RegExp(F.fourth.name)}).isDisabled(), true)
    await choices.getByRole('checkbox', {name: new RegExp(F.second.name)}).uncheck()
    await choices.getByRole('checkbox', {name: new RegExp(F.third.name)}).uncheck()
    await runPreview(page, state)
    const preview = state.mutations.find(item => item.path === '/assessments/preview').payload
    assert.deepEqual(preview.opportunity_ids, [F.degree.opportunity_id, F.award.opportunity_id])
    assert.equal(preview.kind, 'matches')
    assert.equal('profile' in preview || 'draft_id' in preview, false)
    assert.match(await panel(page).innerText(), /Synthetic fixture result/)
    assert.match(await panel(page).innerText(), /not an admission decision or probability/)
    await noOverflow(page)
    if (process.env.JINGDONG_QA_SCREENSHOT_DIR) {
      await mkdir(process.env.JINGDONG_QA_SCREENSHOT_DIR, {recursive: true})
      await panel(page).scrollIntoViewIfNeeded()
      await page.screenshot({path: join(process.env.JINGDONG_QA_SCREENSHOT_DIR, `assessment-matches-${width}.png`), fullPage: true})
      await panel(page).evaluate(node => node.scrollIntoView({block: 'start'}))
      await page.evaluate(() => window.scrollBy(0, -85))
      await page.screenshot({path: join(process.env.JINGDONG_QA_SCREENSHOT_DIR, `assessment-matches-${width}-viewport.png`)})
    }
    assert.equal(requests.filter(item => item.method !== 'GET').length, 2)
  }, {hash: 'explore', width, intercept: state.intercept})
})

test('history survives reload and distinguishes stale, running, failed and interrupted records', options, async () => {
  const rows = [record('profile_review', {status: 'running'}), record('profile_review', {status: 'failed', error: {code: 'provider_failed', message: 'Synthetic provider failure.'}}), record('profile_review', {status: 'interrupted', error: {code: 'interrupted', message: 'Synthetic interrupted run.'}}), record('profile_review', {status: 'succeeded', stale: true, result: emptyResult()})]
  const state = workflowFixture({records: rows})
  await withReviewFixture(async page => {
    await button(page.getByRole('navigation', {name: 'Review sections'}), 'History').click()
    await history(page).getByRole('button', {name: /Review in progress/}).click()
    await panel(page).getByText(/This review is still running/).waitFor()
    await button(panel(page), 'Refresh saved result').click()
    assert.equal(state.modelRuns, 0)
    await history(page).getByRole('button', {name: /Could not complete/}).click()
    await panel(page).getByRole('alert').filter({hasText: 'Synthetic provider failure.'}).waitFor()
    await history(page).getByRole('button', {name: /Interrupted/}).click()
    await panel(page).getByRole('alert').filter({hasText: 'Synthetic interrupted run.'}).waitFor()
    await page.reload({waitUntil: 'domcontentloaded'})
    await button(page.getByRole('navigation', {name: 'Review sections'}), 'History').click()
    await history(page).getByRole('button', {name: /Completed · Inputs changed/}).click()
    await panel(page).getByText(/Your inputs have changed/).waitFor()
    assert.equal(await button(panel(page), 'Run AI review').count(), 0)
    assert.ok(state.historyReads >= 2)
    assert.equal(state.mutations.length, 0)
  }, {hash: 'review', intercept: state.intercept})
})

for (const width of [1440, 390]) test(`new prompt-only draft saves exact brief and edits prompt independently (${width}px)`, options, async () => {
  const state = workflowFixture({saved: null})
  await withReviewFixture(async page => {
    await button(page.getByRole('navigation', {name: 'Writing sections'}), 'New draft').click()
    await page.getByRole('textbox', {name: 'Draft title', exact: true}).fill('Synthetic prompt-only statement')
    await page.getByRole('combobox', {name: 'Course or award', exact: true}).selectOption(F.degree.opportunity_id)
    await page.getByRole('textbox', {name: 'Official prompt', exact: true}).fill(exactPrompt)
    await page.getByRole('textbox', {name: 'Word limit (optional)', exact: true}).fill('650')
    await page.getByRole('textbox', {name: 'Prompt source (optional)', exact: true}).fill(brief.source_url)
    await button(page, 'Save original draft').click()
    await page.getByRole('heading', {name: 'Synthetic prompt-only statement · v1', exact: true}).waitFor()
    assert.equal(state.saved.text, '')
    assert.deepEqual(state.saved.brief, brief)
    await page.getByRole('tab', {name: 'Prompt', exact: true}).click()
    await button(page, 'Edit prompt').click()
    await page.getByRole('textbox', {name: 'Official prompt', exact: true}).fill('Updated exact prompt')
    await button(page, 'Save prompt').click()
    await button(page, 'Edit prompt').waitFor()
    assert.equal(state.saved.brief_version, 2)
    assert.equal(state.saved.version, 1)
    assert.equal(state.saved.original.text, '')
    assert.equal(state.saved.versions.length, 1)
    await noOverflow(page)
    assert.equal(state.modelRuns, 0)
  }, {hash: 'writing', width, intercept: state.intercept})
})

test('writing revision requires explicit apply and remains unsaved with original untouched', options, async () => {
  const state = workflowFixture()
  await withReviewFixture(async page => {
    await editor(page).waitFor()
    await runPreview(page, state)
    assert.equal(await editorText(page), originalText)
    assert.equal(state.mutations.filter(item => item.path.startsWith('/writing')).length, 0)
    const preview = state.mutations.find(item => item.path === '/assessments/preview').payload
    assert.equal(preview.draft_id, draftId)
    assert.equal('text' in preview || 'brief' in preview, false)
    await button(panel(page), 'Use this revision in editor').click()
    assert.match(await editorText(page), /I designed and tested a tidal sensor/)
    assert.equal(state.saved.text, originalText)
    assert.equal(state.saved.original.text, originalText)
    assert.equal(await button(panel(page), 'Use this revision in editor').isDisabled(), true)
    await button(page, 'Save new revision').click()
    await page.getByRole('heading', {name: 'Synthetic saved statement · v2', exact: true}).waitFor()
    assert.match(state.saved.text, /I designed and tested/)
    assert.equal(state.saved.original.text, originalText)
  }, {hash: `writing/${draftId}`, intercept: state.intercept})
})

for (const field of ['draft_version', 'brief_version']) test(`writing refuses a saved result with an older ${field}`, options, async () => {
  const old = record('writing_review', {status: 'succeeded', result: {...emptyResult(), suggestions: [{before: 'I built a tidal sensor.', after: revisedPassage, reason: 'Synthetic stale suggestion'}]}})
  old.inputs[field] = 0
  const state = workflowFixture({records: [old]})
  await withReviewFixture(async page => {
    await history(page).getByRole('button', {name: /Completed/}).click()
    await button(panel(page), 'Use this revision in editor').click()
    await page.getByText('Save or resolve your edits, then review the current draft and prompt before applying a suggestion.', {exact: true}).waitFor()
    assert.equal(await editorText(page), originalText)
    assert.equal(state.mutations.length, 0)
  }, {hash: `writing/${draftId}`, intercept: state.intercept})
})

test('outline replacement asks first, changes only editor and respects dirty lock', options, async () => {
  const state = workflowFixture()
  await withReviewFixture(async page => {
    await page.getByRole('tab', {name: 'Outline', exact: true}).click()
    await runPreview(page, state)
    page.once('dialog', dialog => dialog.dismiss())
    await button(panel(page), 'Use outline in editor').click()
    assert.equal(await editorText(page), originalText)
    page.once('dialog', dialog => dialog.accept())
    await button(panel(page), 'Use outline in editor').click()
    assert.match(await editorText(page), /Motivation\n• Explain the confirmed project/)
    assert.equal(state.saved.text, originalText)
    assert.equal(state.saved.original.text, originalText)
    assert.equal(await button(panel(page), 'Use outline in editor').isDisabled(), true)
    assert.equal(state.mutations.filter(item => item.path.startsWith('/writing')).length, 0)
    await noOverflow(page)
  }, {hash: `writing/${draftId}`, width: 390, intercept: state.intercept})
})

for (const dirtyOtherChannel of [false, true]) test(`saving prompt handles a concurrent document update (${dirtyOtherChannel ? 'dirty' : 'clean'} editor)`, options, async () => {
  const state = workflowFixture()
  await withReviewFixture(async page => {
    await editor(page).waitFor()
    if (dirtyOtherChannel) await editor(page).fill('My unsaved local paragraph.')
    await page.getByRole('tab', {name: 'Prompt', exact: true}).click()
    await button(page, 'Edit prompt').click()
    await page.getByRole('textbox', {name: 'Official prompt', exact: true}).fill('My updated official prompt.')
    const remote = revision('A newer saved document from another tab.', 2)
    state.saved = {...state.saved, ...remote, versions: [remote, ...state.saved.versions]}
    await button(page, 'Save prompt').click()
    await button(page, 'Edit prompt').waitFor()
    if (dirtyOtherChannel) {
      await button(page, 'Use loaded draft').waitFor()
      assert.equal(await editorText(page), 'My unsaved local paragraph.')
      assert.equal(await button(page, 'Save new revision').isDisabled(), true)
    } else {
      await page.waitForFunction(() => document.querySelector('[contenteditable]')?.textContent === 'A newer saved document from another tab.')
      assert.equal(await button(page, 'Save new revision').isDisabled(), true)
    }
    assert.equal(state.saved.text, remote.text)
    assert.equal(state.saved.original.text, originalText)
    assert.equal(state.mutations.filter(item => item.path === `/writing/${draftId}`).length, 0)
  }, {hash: `writing/${draftId}`, intercept: state.intercept})
})

for (const dirtyOtherChannel of [false, true]) test(`saving document handles a concurrent prompt update (${dirtyOtherChannel ? 'dirty' : 'clean'} brief)`, options, async () => {
  const state = workflowFixture()
  await withReviewFixture(async page => {
    await editor(page).waitFor()
    await page.getByRole('tab', {name: 'Prompt', exact: true}).click()
    if (dirtyOtherChannel) {
      await button(page, 'Edit prompt').click()
      await page.getByRole('textbox', {name: 'Official prompt', exact: true}).fill('My unsaved local prompt.')
    }
    await editor(page).fill('My new document revision.')
    state.saved = {...state.saved, brief: {...state.saved.brief, prompt: 'A newer saved prompt from another tab.'}, brief_version: 2}
    await button(page, 'Save new revision').click()
    await page.getByRole('heading', {name: 'Synthetic saved statement · v2', exact: true}).waitFor()
    if (dirtyOtherChannel) {
      await button(page, 'Use loaded draft').waitFor()
      assert.equal(await page.getByRole('textbox', {name: 'Official prompt', exact: true}).inputValue(), 'My unsaved local prompt.')
      assert.equal(await button(page, 'Save prompt').isDisabled(), true)
    } else {
      await page.getByText('A newer saved prompt from another tab.', {exact: true}).waitFor()
      await button(page, 'Edit prompt').click()
      assert.equal(await page.getByRole('textbox', {name: 'Official prompt', exact: true}).inputValue(), 'A newer saved prompt from another tab.')
    }
    assert.equal(state.saved.brief.prompt, 'A newer saved prompt from another tab.')
    assert.equal(state.saved.original.text, originalText)
    assert.equal(state.mutations.filter(item => item.path.endsWith('/brief')).length, 0)
  }, {hash: `writing/${draftId}`, intercept: state.intercept})
})
