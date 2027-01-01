const assert = require('node:assert/strict')
const path = require('node:path')
const {test} = require('node:test')
const {chromium} = require('playwright')
const {institution, degree, checkedAt, workspaceFixture} = require('./navigation-catalogue-fixture.cjs')
const {enrichment, award, detail, listingAward} = require('./catalogue-content-fixture.cjs')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const militaryWarning = 'Military institution: ordinary international admission and scholarship access are unverified. Do not assume an open civilian application route.'
const other = '2a5be909-18bc-4773-8c62-000000000002'
const source = {key: 'courses', label: 'Synthetic programme source', url: 'https://navigation-fixture.example.invalid/courses', checked_on: '2026-12-05', coverage: 'partial', scope: '2026 general listing only; not international admissions evidence.', audience: 'general'}
const programme = {name: 'Restricted Tides', level: 'master', unit: null, languages: [], url: source.url, source_key: source.key,
  admissions_note: '2026 listing; intake suspended in 2027.', applicant_scope: 'not_listed_for_international'}

async function openBackground(page, name) {
  await page.getByRole('button', {name, exact: true}).click()
  await page.locator('summary').filter({hasText: 'About the university, photos and sources'}).press('Enter')
}

async function withContent(run, {width = 1440, brokenPhoto = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  const fixture = workspaceFixture({programmeDirectories: {[institution.university_id]: {sources: [source], programmes: [programme]}},
    scholarshipDirectories: {[institution.university_id]: {checked_on: '2026-12-05', sources: [{url: award.source_url, coverage: 'partial', note: 'Only one award reviewed.'}],
      awards: [listingAward, {...award, title: 'Unreviewed award', url: award.url + '/unreviewed'}], details: [detail], details_status: 'available'}}})
  const state = {unavailable: false, notIndexed: false, fail: false, gate: null, requested: null}
  const errors = [], external = [], details = []
  try {
    const context = await browser.newContext({viewport: {width, height: 1000}, reducedMotion: 'reduce', serviceWorkers: 'block'})
    await context.addInitScript(() => localStorage.setItem('lumio-language', 'en'))
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {external.push(url.href); return route.abort()}
      if (url.pathname === '/api/catalogue/universities') return fixture.handle({
        request: () => route.request(),
        fulfill: result => route.fulfill({...result, json: {...result.json, data: result.json.data.map(university =>
          university.university_id === institution.university_id ? {...university, coverage_status: 'institution_directory', gaps: [militaryWarning]} : university)}}),
      })
      if (url.pathname.startsWith('/universities/gallery/')) {
        if (brokenPhoto) return route.abort('failed')
        const image = '/universities/oxford.jpg'
        return route.fulfill({path: path.join(__dirname, '../public', image), contentType: 'image/jpeg'})
      }
      const id = url.pathname.match(/^\/api\/catalogue\/universities\/([^/]+)$/)?.[1]
      if (id) {
        details.push(id)
        const result = state.notIndexed || state.unavailable ? null : enrichment
        const status = state.unavailable ? 'unavailable' : state.notIndexed ? 'not_indexed' : 'available'
        state.requested?.()
        if (state.gate) await state.gate
        if (state.fail) return route.fulfill({status: 503, json: {ok: false, error: {code: 'optional_unavailable', message: 'Synthetic failure'}}})
        return route.fulfill({json: {ok: true, data: {university_id: id, enrichment: result, enrichment_status: status}}})
      }
      if (url.pathname.startsWith('/api/')) return fixture.handle(route)
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', error => errors.push(error.message))
    const bootstrapped = page.waitForResponse(response => new URL(response.url()).pathname === '/api/bootstrap')
    await page.goto(origin + '/#explore/universities')
    await bootstrapped
    await page.getByRole('button', {name: institution.name, exact: true}).waitFor()
    await run({page, state, details})
    assert.deepEqual(errors, [])
    assert.deepEqual(external, [], 'Remote photo references must never request remote image bytes')
    assert.deepEqual(fixture.unexpected, [])
  } finally {await browser.close()}
}

for (const width of [1440, 390]) test(`sourced campus gallery, award details and programme caveats at ${width}px`, options, async () => {
  await withContent(async ({page, details}) => {
    await openBackground(page, institution.name)
    await page.getByText('原文の学校紹介。', {exact: true}).waitFor()
    assert(details.includes(institution.university_id))
    const profile = page.locator('.university-profile')
    await profile.getByText(militaryWarning, {exact: true}).waitFor()
    await profile.getByRole('img', {name: 'Synthetic campus courtyard 1'}).evaluate(image => image.decode())
    const credits = profile.locator('summary').filter({hasText: 'Photo credit and licence'})
    for (const trigger of await credits.all()) assert.equal(await trigger.evaluate(summary => summary.parentElement.open), false)
    const credit = credits.first()
    await credit.focus(); await credit.press('Enter')
    await profile.getByText('Fixture photographer 1', {exact: false}).waitFor()
    assert.equal(await profile.getByRole('link', {name: 'Photo source', exact: true}).getAttribute('href'), enrichment.photos[0].source_page)
    assert.equal(await profile.getByRole('link', {name: 'CC BY-SA 4.0', exact: true}).first().getAttribute('href'), enrichment.photos[0].license_url)
    assert.equal(await credit.evaluate(summary => {
      const target = summary.getBoundingClientRect(), overlay = summary.parentElement.getBoundingClientRect()
      const photo = summary.closest('figure').querySelector('img').getBoundingClientRect()
      return target.width >= 44 && target.height >= 44 && overlay.left >= photo.left && overlay.right <= photo.right && overlay.top >= photo.top && overlay.bottom <= photo.bottom
    }), true)
    await credit.press('Space')
    assert.equal(await credit.evaluate(summary => summary.parentElement.open), false)
    assert.equal(await profile.getByRole('img', {name: 'Official campus view'}).count(), 0)
    assert.equal(await profile.getByRole('link', {name: /Official photo source/}).getAttribute('href'), enrichment.photos[2].source_page)
    const founding = profile.locator('dl > div').filter({hasText: 'Predecessor school founded'})
    await founding.locator('summary').press('Enter')
    await founding.getByRole('link', {name: /Wikipedia \/ Wikidata reference/}).waitFor()
    const row = page.locator('li[data-programme-row] > details').filter({hasText: programme.name})
    const summary = row.locator(':scope > summary')
    await summary.press('Enter')
    await row.getByText(programme.admissions_note, {exact: true}).waitFor()
    await row.getByText('Not listed by the university as available to international applicants', {exact: true}).waitFor()
    assert.equal(await row.getByRole('link', {name: programme.name, exact: true}).getAttribute('href'), programme.url)
    const sources = page.locator('details[data-directory-sources]')
    assert.equal(await sources.evaluate(el => el.open), false)
    await sources.locator(':scope > summary').press('Enter')
    await sources.getByText(source.scope, {exact: true}).waitFor()
    assert.equal(await sources.getByRole('link', {name: source.label, exact: true}).getAttribute('href'), source.url)
    await profile.getByRole('button', {name: 'Scholarships', exact: true}).click()
    const awards = page.locator('#campus-scholarships')
    const awardRows = awards.locator('li[data-award-row] > details')
    const reviewed = awardRows.filter({hasText: award.title})
    await reviewed.locator(':scope > summary').press('Enter')
    await reviewed.getByText('Historical information · not a current open call', {exact: true}).waitFor()
    await reviewed.locator('summary').filter({hasText: 'Benefits, eligibility and application details'}).press('Enter')
    await reviewed.getByText('GBP', {exact: true}).waitFor()
    await reviewed.getByText('Not a whole-programme award.', {exact: true}).waitFor()
    assert.equal(await awards.getByText(/\[object Object\]/).count(), 0)
    const unreviewed = awardRows.filter({hasText: 'Unreviewed award'})
    await unreviewed.locator(':scope > summary').press('Enter')
    await unreviewed.getByText('Current application round not verified', {exact: true}).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.getByRole('button', {name: 'Back to universities', exact: true}).click()
    await page.getByLabel(/Search universit/).fill(programme.name)
    await page.getByRole('button', {name: institution.name, exact: true}).click()
    await summary.press('Enter')
    assert.equal(await page.locator('#explore-matching-programmes').count(), 0)
    await row.getByText(programme.admissions_note, {exact: true}).waitFor()
    await page.locator('li[data-programme-row] > details > summary').filter({hasText: degree.name}).waitFor()
    await page.getByRole('button', {name: 'Back to universities', exact: true}).click()
    await page.getByRole('navigation', {name: 'Explore sections', exact: true}).getByRole('button', {name: 'Scholarships', exact: true}).click()
    const awardTitle = page.getByRole('button', {name: award.title, exact: true})
    await awardTitle.waitFor()
    if (width === 390) await awardTitle.click()
    else await page.getByRole('button', {name: 'Details for ' + award.title, exact: true}).click()
    const sheet = page.getByRole('dialog', {name: 'Scholarship details', exact: true})
    await sheet.getByText('External study destination: China', {exact: true}).waitFor()
    await sheet.getByText(listingAward.scope_note, {exact: true}).waitFor()
    await sheet.getByText('Listing checked: 2026-12-06', {exact: true}).waitFor()
    await sheet.locator('summary').filter({hasText: 'Benefits, eligibility and application details'}).press('Enter')
    await sheet.getByText('Tuition only; not living costs.', {exact: true}).waitFor()
  }, {width})
})

test('optional background loading, unavailable response, retry, not-indexed and broken images keep core UI', options, async () => {
  await withContent(async ({page, state}) => {
    let release
    state.gate = new Promise(resolve => {release = resolve})
    state.unavailable = true
    state.fail = true
    await openBackground(page, institution.name)
    await page.getByText('Loading university background and photos…', {exact: true}).waitFor()
    await page.getByRole('heading', {name: 'Programmes', exact: true}).waitFor()
    release(); state.gate = null
    await page.getByRole('button', {name: 'Retry university information', exact: true}).waitFor()
    state.fail = false
    await page.getByRole('button', {name: 'Retry university information', exact: true}).click()
    await page.getByRole('button', {name: 'Retry university information', exact: true}).waitFor()
    state.unavailable = false
    await page.getByRole('button', {name: 'Retry university information', exact: true}).click()
    await page.getByText('原文の学校紹介。', {exact: true}).waitFor()
    await page.getByText('Photo unavailable. Open photo credit and licence for source details.', {exact: true}).waitFor()
    await page.getByRole('button', {name: 'Back to universities', exact: true}).click()
    state.notIndexed = true
    await openBackground(page, 'Evergreen College')
    await page.getByText(/University background and photos have not yet been added/).waitFor()
    assert.equal(await page.getByText('原文の学校紹介。', {exact: true}).count(), 0)
    await page.getByRole('heading', {name: 'Programmes', exact: true}).waitFor()
  }, {brokenPhoto: true})
})

test('a delayed previous university response cannot populate the next university', options, async () => {
  await withContent(async ({page, state}) => {
    let release, requested
    const started = new Promise(resolve => {requested = resolve})
    state.requested = requested
    state.gate = new Promise(resolve => {release = resolve})
    await openBackground(page, institution.name)
    await started
    await page.getByRole('button', {name: 'Back to universities', exact: true}).click()
    state.requested = null; state.gate = null; state.notIndexed = true
    await openBackground(page, 'Evergreen College')
    await page.getByText(/University background and photos have not yet been added/).waitFor()
    const oldResponse = page.waitForResponse(response => response.url().endsWith(`/universities/${institution.university_id}`))
    release()
    await oldResponse
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.getByRole('heading', {name: 'Evergreen College', exact: true}).waitFor()
    assert.equal(await page.getByText('原文の学校紹介。', {exact: true}).count(), 0)
    assert.equal(await page.getByRole('img', {name: 'Synthetic campus courtyard 1'}).count(), 0)
  })
})
