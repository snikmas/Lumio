// Synthetic indexed awards exercise navigation, not university-source acceptance.
const assert = require('node:assert/strict')
const F = require('./navigation-catalogue-fixture.cjs')
const {detail: template} = require('./catalogue-content-fixture.cjs')
const school = F.institution
const otherSchool = {...school, university_id: '2a5be909-18bc-4773-8c62-000000000602', name: 'Other Handoff University', country: 'Canada'}
const indexed = F.award
const plain = {...indexed, opportunity_id: '2a5be909-18bc-4773-8c62-000000000601', name: 'Unreviewed Indexed Award',
  target: {...indexed.target, candidate_url: 'https://navigation-fixture.example.invalid/plain-award'}}
const proof = 'https://navigation-fixture.example.invalid/reviewed-handoff-proof'
const marker = 'Reviewed handoff benefit: tuition only, never a whole-programme promise.'
const listing = {id: 'reviewed-handoff', title: indexed.name, university_id: school.university_id, university_name: school.name,
  opportunity_id: indexed.opportunity_id, url: indexed.target.candidate_url, source_url: 'https://navigation-fixture.example.invalid/handoff-list',
  checked_on: '2026-12-06', scope_note: 'Only the historical 2025 cohort; not a currently open call.', call_status: 'historical_closed_call',
  destination_is_external: true, destination_country: 'China', listing_country: school.country, country: 'China',
  applicant_scope: null, closes_on: null, not_expected_for_new_entrants_in: null, details_status: 'available'}
const details = {...template, university_id: school.university_id, title: listing.title, url: listing.url, source_url: listing.source_url,
  reviewed_facts: {benefit: marker}, provenance: [{url: proof, source_url: listing.source_url, checked_on: '2026-12-05'}]}
listing.details = details
const plainListing = {...listing, id: 'plain-handoff', title: plain.name, opportunity_id: plain.opportunity_id, url: plain.target.candidate_url,
  scope_note: 'Unreviewed second award; check its own official call.', call_status: null, destination_is_external: false,
  destination_country: null, country: school.country, details: null, details_status: 'not_indexed'}
const viewStorage = JSON.stringify({tab: 'scholarships', country: '', scholarshipQuery: '', query: '', selected: null, selectedUniversityId: null})
const button = (scope, name) => scope.getByRole('button', {name, exact: true})

function createFixture() {
  const fixture = F.workspaceFixture()
  const catalogue = {entries: [F.degree, indexed, plain], coverage: 'Synthetic handoff catalogue', next_offset: null,
    preparation_by_id: {[F.degree.opportunity_id]: {available: true, intake: 'September 2027'}}}
  const ok = (route, data) => route.fulfill({json: {ok: true, data}})
  async function intercept(route, url) {
    if (route.request().method() !== 'GET') return false
    const path = url.pathname.slice(4)
    if (path === '/catalogue') {await ok(route, catalogue); return true}
    if (path === '/catalogue/universities') {await ok(route, [school, otherSchool]); return true}
    if (path === '/catalogue/explore') {
      const items = url.searchParams.get('tab') === 'scholarships' ? [listing, plainListing]
        : [school, otherSchool].map(university => ({university, programme_contributed_match: false, matching_programmes: [], matching_programme_count: 0}))
      await ok(route, {items, total: items.length, offset: 0, limit: 25, facets: {degrees: [], subjects: [], countries: ['China', school.country]}})
      return true
    }
    if (path.endsWith('/scholarship-directory')) {
      await ok(route, {awards: path.includes(school.university_id) ? [listing, plainListing] : [],
        sources: [], checked_on: '2026-12-06', details: [details], details_status: 'available'})
      return true
    }
    if (path.endsWith('/programme-directory')) {await ok(route, {sources: [], programmes: []}); return true}
    if (path.startsWith('/catalogue/universities/')) {
      await ok(route, {university_id: path.split('/').at(-1), enrichment: null, enrichment_status: 'not_indexed'}); return true
    }
    return false
  }
  return {fixture, intercept, catalogue}
}

async function tab(page, name) {
  const tabs = page.getByRole('navigation', {name: 'Explore sections', exact: true})
  await tabs.or(page.getByRole('tab', {name, exact: true})).first().waitFor({state: 'visible'})
  if (await tabs.count()) await button(tabs, name).click()
  else await page.getByRole('tab', {name, exact: true}).click()
}

async function openExplore(page, item, action = 'panel') {
  await button(page, item.title).waitFor()
  const row = page.locator('article').filter({has: button(page, item.title)})
  const open = button(row, `Details for ${item.title}`)
  if (await open.count()) {
    if (action === 'row') await open.click()
    else {
      await button(row, item.title).click()
      await button(page.getByRole('complementary', {name: 'Selected award', exact: true}), 'View award details').click()
    }
  } else await button(page, item.title).click()
}

async function openDirectoryAward(page, item) {
  const row = page.locator('li[data-award-row] > details').filter({hasText: item.name})
  const summary = row.locator(':scope > summary')
  await summary.getByText(item.name, {exact: true}).waitFor()
  assert.equal(await row.evaluate(el => el.open), false)
  await summary.press('Enter')
  await row.locator(`[id^="award-directory-"][id$="${item.opportunity_id}"]`).click()
}

async function assertRichSheet(page) {
  const sheet = page.getByRole('dialog', {name: 'Scholarship details', exact: true})
  await sheet.getByRole('heading', {name: indexed.name, exact: true}).waitFor()
  await sheet.locator('summary').filter({hasText: 'Benefits, eligibility and application details'}).click()
  await sheet.getByText(marker, {exact: true}).waitFor()
  for (const text of [listing.scope_note, 'Historical information', 'External study destination', school.name, 'China', '2026-12-06']) {
    assert((await sheet.textContent()).includes(text), text)
  }
  await sheet.locator('summary').filter({hasText: 'Award sources and checked dates'}).click()
  assert.equal(await sheet.locator(`a[href="${proof}"]`).count(), 1)
  assert.equal(await sheet.getByRole('heading', {level: 1}).count(), 1)
  await button(sheet, 'Save this item').waitFor()
  await sheet.getByText('Saving an award doesn’t confirm eligibility or start an application.', {exact: true}).waitFor()
  return sheet
}

async function exercise(page, {entry = 'explore', action = 'panel', notes = false, fixture} = {}) {
  if (entry === 'institution') {
    await tab(page, 'Universities')
    await button(page, school.name).click()
    await button(page.locator('.university-profile'), 'Scholarships').click()
    await page.locator('#scholarships-title').waitFor()
    await openDirectoryAward(page, indexed)
  } else await openExplore(page, listing, action)
  const sheet = await assertRichSheet(page)
  if (notes) {
    await button(sheet, 'Save this item').click()
    await button(sheet, 'Remove from Saved').waitFor()
    await sheet.locator('summary').filter({hasText: 'Personal note'}).click()
    await sheet.getByRole('textbox', {name: 'Personal note', exact: true}).fill('Retained handoff note')
    await button(sheet, 'Save note').press('Enter')
    await sheet.getByText('Note saved', {exact: true}).waitFor()
    assert.equal(fixture.saved.get(indexed.opportunity_id).note, 'Retained handoff note')
  }
  await button(sheet, 'Close scholarship details').click()
  await sheet.waitFor({state: 'detached'})
  if (entry === 'institution') {
    await openDirectoryAward(page, plain)
  } else await openExplore(page, plainListing, action)
  await sheet.getByRole('heading', {name: plain.name, exact: true}).waitFor()
  assert(!(await sheet.textContent()).includes(marker), 'switching awards must not reuse reviewed facts')
  assert.equal(await sheet.locator(`a[href="${proof}"]`).count(), 0)
  await sheet.getByText(plainListing.scope_note, {exact: true}).waitFor()
  await button(sheet, 'Close scholarship details').click()
  await sheet.waitFor({state: 'detached'})
  if (entry === 'institution') {
    // Open the old indexed card, without the directory context, after Back.
    await page.locator(`#title-${indexed.opportunity_id}`).click()
    await sheet.getByRole('heading', {name: indexed.name, exact: true}).waitFor()
    assert(!(await sheet.textContent()).includes(marker), 'Back must clear context even when reopening the same indexed ID')
    await button(sheet, 'Close scholarship details').click()
    await button(page, 'Back to universities').click()
  }
  await tab(page, 'Universities')
  await button(page, otherSchool.name).click()
  await button(page.locator('.university-profile'), 'Scholarships').click()
  assert(!(await page.locator('#campus-scholarships').textContent()).includes(marker), 'switching universities must not reuse facts')
  if (notes) assert.equal(fixture.saved.get(indexed.opportunity_id).note, 'Retained handoff note')
}

module.exports = {createFixture, exercise, viewStorage, school, otherSchool, indexed, plain, listing, plainListing, marker, proof}
