const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const {enrichment, detail, award, listingAward, exploreAward} = require('./catalogue-content-fixture.cjs')
const {universityPhotoCredits} = require('../lib/university-media.ts')
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const {UniversityContent} = require('../components/university-content.tsx')
  const {UniversityScholarshipDirectory} = require('../components/university-scholarship-directory.tsx')
  const {UniversityProgrammeDirectory} = require('../components/university-programme-directory.tsx')
  const {DirectoryAwardDetail} = require('../components/directory-award-detail.tsx')
  const PhotoCredits = require('../components/photo-credits.tsx').default
  const root = createRoot(document.getElementById('root'))
  window.showUniversity = (id, directoryGaps = []) => root.render(React.createElement(React.Fragment, null,
    React.createElement(UniversityContent, {universityId: id, directoryGaps, fallbackHero: React.createElement('p', null, 'Original campus fallback')},
      ({hero, overview, directoryGaps}) => React.createElement('section', null, hero, React.createElement('h1', null, id), directoryGaps, overview)),
    React.createElement(UniversityProgrammeDirectory, {universityId: id, opportunities: [], onOpen() {}}),
    React.createElement(UniversityScholarshipDirectory, {universityId: id, opportunities: [], onOpen() {}})))
  window.showUniversity('first')
  window.showAward = item => root.render(React.createElement(DirectoryAwardDetail, {item}))
  window.showCredits = () => root.render(React.createElement(PhotoCredits))
`, path.join(__dirname, 'catalogue-content-component-entry.cjs'))

async function inBrowser(run) {
  const browser = await chromium.launch({headless: true})
  const state = {status: 'available', fail: false, gate: null, requested: null, broken: false, detailsUnavailable: false, enrichment}
  const requests = [], errors = []
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}})
    page.setDefaultTimeout(4000)
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      requests.push(url.pathname)
      const ok = data => route.fulfill({json: {ok: true, data}})
      if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><html lang="en"><head></head><body><div id="root"></div></body></html>'})
      if (url.pathname === '/api/bootstrap') return ok({csrf: 'fixture-only', mode: 'fixture'})
      if (url.pathname.endsWith('/scholarship-directory')) return ok({sources: [], checked_on: '2026-12-01', awards: [listingAward], details: state.detailsUnavailable ? [] : [detail], details_status: state.detailsUnavailable ? 'unavailable' : 'available'})
      if (url.pathname.endsWith('/programme-directory')) return ok({sources: [{key: 'source', label: 'Official programme list', url: 'https://example.edu/courses', checked_on: '2026-12-05', coverage: 'partial', scope: '2026 list only', audience: 'general'}],
        programmes: [{name: 'Restricted course', level: 'master', unit: null, languages: [], url: 'https://example.edu/course', source_key: 'source', applicant_scope: 'not_listed_for_international', admissions_note: 'Intake suspended in 2027.'}]})
      if (url.pathname.startsWith('/api/catalogue/universities/')) {
        const status = state.status, fail = state.fail, gate = state.gate
        state.requested?.()
        if (gate) await gate
        if (fail) return route.fulfill({status: 503, json: {ok: false, error: {code: 'unavailable', message: 'Synthetic failure'}}})
        return ok({university_id: url.pathname.split('/').at(-1), enrichment: status === 'available' ? state.enrichment : null, enrichment_status: status})
      }
      if (url.pathname.startsWith('/universities/gallery/')) {
        if (state.broken) return route.abort('failed')
        return route.fulfill({path: path.join(__dirname, '../public/universities/oxford.jpg'), contentType: 'image/jpeg'})
      }
      throw new Error('Unexpected fixture request: ' + url.href)
    })
    await page.goto('https://catalogue-content.example.invalid/')
    await page.addStyleTag({content: ':root {--border:#ddd;--foreground:#22372f;--card:#fffefa;--ring:#356653;--muted-foreground:#555;--muted:#eee} body {max-width:800px;margin:16px;font:16px sans-serif} ' + bundle.css})
    await run({page, state, requests, mount: () => page.addScriptTag({content: bundle.script})})
    assert.deepEqual(errors, [])
  } finally {await browser.close()}
}

test('real components render gallery, attribution, scholarship disclosures and restricted programme notes responsively', {timeout: 30000}, async () => {
  await inBrowser(async ({page, state, requests, mount}) => {
    const longEdits = 'Long unbroken local edit note: ' + 'credit'.repeat(500)
    state.enrichment = {...enrichment, photos: enrichment.photos.map((photo, index) => index === 1 ? {...photo, author: photo.author + ' / contributing photographer'.repeat(20), local_edits: longEdits} : photo)}
    await mount()
    await page.getByText('原文の学校紹介。', {exact: true}).waitFor()
    assert.deepEqual(await page.getByRole('region', {name: 'University overview', exact: true}).locator('dl > div > dt').allTextContents(), [
      'Overview', 'Institution type', 'Founding year', 'Address', 'Campus', 'Student life',
      'University website', 'Admissions', 'About the university', 'Campus information', 'Contact', 'Student life information',
    ])
    await page.getByRole('img', {name: 'Synthetic campus courtyard 1'}).evaluate(image => image.decode())
    const credits = page.locator('summary').filter({hasText: 'Photo credit and licence'})
    assert.equal(await credits.count(), 2)
    assert.equal(await page.getByText('Fixture photographer 1', {exact: false}).isVisible(), false)
    for (const trigger of await credits.all()) assert.equal(await trigger.evaluate(summary => summary.parentElement.open), false)
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({width, height: 900})
      if (process.env.JINGDONG_CONTENT_SCREENSHOTS) await credits.first().locator('xpath=ancestor::figure').screenshot({path: path.join(process.env.JINGDONG_CONTENT_SCREENSHOTS, `credit-closed-${width}.png`)})
      for (const [index, trigger] of (await credits.all()).entries()) {
        const disclosure = trigger.locator('..')
        await trigger.focus()
        await trigger.press('Enter')
        assert.equal(await disclosure.evaluate(details => details.open), true)
        assert.equal(await trigger.evaluate(summary => getComputedStyle(summary).outlineStyle), 'solid')
        const source = disclosure.getByRole('link', {name: 'Photo source', exact: true})
        assert.equal(await source.getAttribute('href'), enrichment.photos[index].source_page)
        assert.equal(await disclosure.getByRole('link', {name: 'CC BY-SA 4.0', exact: true}).getAttribute('href'), enrichment.photos[index].license_url)
        await disclosure.getByText('Checked 2026-12-05', {exact: true}).waitFor()
        await disclosure.getByText(index ? longEdits : enrichment.photos[index].local_edits, {exact: true}).waitFor()
        await trigger.press('Tab')
        assert.equal(await source.evaluate(link => link === document.activeElement), true)
        assert.equal(await trigger.evaluate(summary => {
          const target = summary.getBoundingClientRect(), overlay = summary.parentElement.getBoundingClientRect()
          const photo = summary.closest('figure').getBoundingClientRect(), image = summary.closest('figure').querySelector('img').getBoundingClientRect()
          const inside = box => box.left >= image.left && box.right <= image.right && box.top >= image.top && box.bottom <= image.bottom
          return target.width >= 44 && target.height >= 44 && inside(target) && inside(overlay) && photo.height === image.height
        }), true, 'credit target and open panel stay inside the photo without a caption row')
        if (index) {
          assert.equal(await disclosure.locator('div').evaluate(body => body.scrollHeight > body.clientHeight && body.scrollWidth <= body.clientWidth), true)
          await disclosure.locator('small').scrollIntoViewIfNeeded()
          if (process.env.JINGDONG_CONTENT_SCREENSHOTS) await trigger.locator('xpath=ancestor::figure').screenshot({path: path.join(process.env.JINGDONG_CONTENT_SCREENSHOTS, `credit-open-${width}.png`)})
        }
        await trigger.focus()
        await trigger.press('Space')
        assert.equal(await disclosure.evaluate(details => details.open), false)
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    }
    await credits.first().press('Enter')
    await page.getByText('Fixture photographer 1', {exact: false}).waitFor()
    await page.locator('[data-programme-row] > details > summary').filter({hasText:'Restricted course'}).press('Enter')
    await page.getByText('Intake suspended in 2027.', {exact: true}).waitFor()
    await page.locator('[data-award-row] > details > summary').press('Enter')
    await page.getByText('Historical information · not a current open call', {exact: true}).waitFor()
    await page.locator('summary').filter({hasText: 'Benefits, eligibility and application details'}).press('Enter')
    await page.getByText('GBP', {exact: true}).waitFor()
    await page.getByText('Not a whole-programme award.', {exact: true}).waitFor()
    await page.getByRole('link', {name: /Official photo source/}).waitFor()
    assert(!requests.some(request => request.includes('never-hotlink')))
    for (const width of [390, 1440]) {
      await page.setViewportSize({width, height: 900})
      if (process.env.JINGDONG_CONTENT_SCREENSHOTS) await page.screenshot({path: path.join(process.env.JINGDONG_CONTENT_SCREENSHOTS, `component-${width}.png`), fullPage: true})
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    }
  })
})

test('real optional reads keep core UI through loading, failure, retry, unavailable, not-indexed, broken photos and late navigation', {timeout: 30000}, async () => {
  await inBrowser(async ({page, state, mount}) => {
    let release
    state.fail = true
    state.detailsUnavailable = true
    state.gate = new Promise(resolve => {release = resolve})
    await mount()
    await page.getByText('Loading university background and photos…', {exact: true}).waitFor()
    await page.locator('[data-programme-row] > details > summary').filter({hasText:'Restricted course'}).press('Enter')
    await page.getByText('Intake suspended in 2027.', {exact: true}).waitFor()
    await page.locator('[data-award-row] > details > summary').press('Enter')
    release(); state.gate = null
    const retry = page.getByRole('button', {name: 'Retry university information', exact: true})
    await retry.waitFor()
    state.fail = false; state.status = 'unavailable'
    await retry.click()
    await page.getByText(/University background and photos could not be refreshed/).waitFor()
    state.status = 'available'; state.broken = true
    await retry.click()
    await page.getByText('原文の学校紹介。', {exact: true}).waitFor()
    await page.getByText('Original campus fallback', {exact: true}).waitFor()
    await page.getByText('Photo unavailable. Open photo credit and licence for source details.', {exact: true}).waitFor()
    const credit = page.locator('summary').filter({hasText: 'Photo credit and licence'})
    await credit.press('Enter')
    await page.getByRole('link', {name: 'Photo source', exact: true}).waitFor()
    await page.getByText('Historical information · not a current open call', {exact: true}).waitFor()
    await page.getByText(listingAward.scope_note, {exact: true}).waitFor()
    await page.getByText('Listing checked: 2026-12-06', {exact: true}).waitFor()
    await page.getByText('External study destination: China', {exact: true}).waitFor()
    assert.equal(await page.getByText('Directory checked 2026-12-01', {exact: false}).count(), 0)
    state.detailsUnavailable = false
    await page.locator('[aria-labelledby="scholarships-title"]').getByRole('button', {name: 'Retry', exact: true}).click()
    await page.getByText('Historical information · not a current open call', {exact: true}).waitFor()
    state.gate = new Promise(resolve => {release = resolve})
    const delayedRequest = new Promise(resolve => {state.requested = resolve})
    await page.evaluate(() => window.showUniversity('delayed'))
    await page.getByText('Loading university background and photos…', {exact: true}).waitFor()
    await delayedRequest
    state.requested = null; state.gate = null; state.status = 'not_indexed'
    await page.evaluate(() => window.showUniversity('next'))
    await page.getByText(/University background and photos have not yet been added/).waitFor()
    const delayedResponse = page.waitForResponse(response => response.url().endsWith('/delayed'))
    release()
    await delayedResponse
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.getByRole('heading', {name: 'next', exact: true}).waitFor()
    assert.equal(await page.getByText('原文の学校紹介。', {exact: true}).count(), 0)
    assert.equal(await page.getByRole('img', {name: 'Synthetic campus courtyard 1'}).count(), 0)
  })
})

test('only a displayed website supported by a retrieved institution source resolves its exact baseline gap; admission warnings remain', {timeout: 30000}, async () => {
  await inBrowser(async ({page, state, mount}) => {
    await mount()
    await page.getByText('原文の学校紹介。', {exact: true}).waitFor()
    // Exact gap emitted by china_catalogue.universities() when the core homepage is unverified.
    const websiteGap = 'Homepage verification was unavailable; identity is sourced from the Ministry list. No verified university website link is supplied.'
    const legacyWebsiteGap = 'Homepage verification was unavailable; identity is sourced from the Ministry list. No verified official website link is supplied.'
    const militaryWarning = 'Military institution: ordinary international admission and scholarship access are unverified. Do not assume an open civilian application route.'
    const routeWarning = 'International admission routes and scholarship access have not been checked.'
    const otherWebsiteGap = 'No verified admissions website link is supplied.'
    const website = enrichment.facts.find(fact => fact.field === 'official_website')
    const cases = [
      {name: 'official', fact: website, resolved: true},
      {name: 'legacy-official', fact: website, resolved: true, gap: legacyWebsiteGap},
      {name: 'legacy-missing', gap: legacyWebsiteGap},
      {name: 'additional-official', fact: {...website, source_key: 'reference', additional_source_keys: ['official']}, resolved: true},
      {name: 'reference-only', fact: {...website, source_key: 'reference'}},
      {name: 'blocked-official', fact: website, sources: enrichment.sources.map(source => source.key === 'official' ? {...source, status: 'blocked'} : source)},
      {name: 'unrelated-official', fact: {...website, source_key: 'unrelated'}},
      {name: 'invalid-website', fact: {...website, value: 'http://navigation-fixture.example.invalid/'}},
      {name: 'missing-website'},
      {name: 'not-indexed', status: 'not_indexed'},
      {name: 'unavailable', status: 'unavailable'},
    ]
    for (const item of cases) {
      state.status = item.status || 'available'
      state.enrichment = {...enrichment, sources: item.sources || enrichment.sources,
        facts: [...enrichment.facts.filter(fact => fact.field !== 'official_website'), ...(item.fact ? [item.fact] : [])]}
      const id = `website-${item.name}`
      const testedGap = item.gap || websiteGap
      await page.evaluate(({id, gaps}) => window.showUniversity(id, gaps), {id, gaps: [testedGap, militaryWarning, routeWarning, otherWebsiteGap]})
      await page.getByRole('heading', {name: id, exact: true}).waitFor()
      if (item.status === 'not_indexed') await page.getByText(/University background and photos have not yet been added/).waitFor()
      else if (item.status === 'unavailable') await page.getByRole('button', {name: 'Retry university information', exact: true}).waitFor()
      else await page.getByText('原文の学校紹介。', {exact: true}).waitFor()
      for (const warning of [militaryWarning, routeWarning, otherWebsiteGap]) assert.equal(await page.getByText(warning, {exact: true}).isVisible(), true, item.name)
      assert.equal(await page.getByText(testedGap, {exact: true}).count(), item.resolved ? 0 : 1, item.name)
      assert.equal(await page.getByText('Identity is sourced from the Ministry list.', {exact: true}).count(), item.resolved ? 1 : 0, item.name)
      if (item.resolved) assert.equal(await page.getByRole('link', {name: 'University website', exact: true}).getAttribute('href'), website.value)
    }
  })
})

test('shared discovery details expose rich facts and survive unavailable sidecars without inventing a destination', {timeout: 30000}, async () => {
  await inBrowser(async ({page, mount}) => {
    await mount()
    await page.evaluate(item => window.showAward(item), exploreAward)
    await page.getByText('External study destination: China', {exact: true}).waitFor()
    await page.getByText('Listed by: Synthetic Listing University · New Zealand', {exact: true}).waitFor()
    await page.getByText(listingAward.scope_note, {exact: true}).waitFor()
    await page.locator('summary').filter({hasText: 'Benefits, eligibility and application details'}).press('Enter')
    await page.getByText('Tuition only; not living costs.', {exact: true}).waitFor()
    for (const details_status of ['not_indexed', 'unavailable']) {
      await page.evaluate(item => window.showAward(item), {...exploreAward, details: null, details_status, country: null})
      await page.getByText('External study destination: Not verified', {exact: true}).waitFor()
      await page.getByText('Listed by: Synthetic Listing University · New Zealand', {exact: true}).waitFor()
      await page.getByText(listingAward.scope_note, {exact: true}).waitFor()
      await page.getByText('Listing checked: 2026-12-06', {exact: true}).waitFor()
      await page.getByText('Source status: Historical closed call', {exact: true}).waitFor()
      assert.equal(await page.getByText('5000', {exact: true}).count(), 0)
    }
  })
})

test('cover attribution dialog is keyboard-accessible including expanded institutions and closes to its trigger', {timeout: 30000}, async () => {
  await inBrowser(async ({page, mount}) => {
    await mount()
    await page.evaluate(() => window.showCredits())
    const trigger = page.getByRole('button', {name: 'Photo credits', exact: true})
    await trigger.focus()
    await trigger.press('Enter')
    const dialog = page.getByRole('dialog', {name: 'Photo credits', exact: true})
    await dialog.waitFor()
    assert.equal(await dialog.locator('li').count(), universityPhotoCredits.length)
    const expanded = universityPhotoCredits.find(credit => credit.image.startsWith('/universities/gallery/'))
    const row = dialog.locator('li').filter({has: page.getByText(expanded.university, {exact: true})})
    assert.equal(await row.getByRole('link', {name: expanded.license, exact: true}).getAttribute('href'), expanded.licenseUrl)
    await row.getByText(expanded.localEdits, {exact: true}).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({state: 'hidden'})
    assert.equal(await trigger.evaluate(button => button === document.activeElement), true)
  })
})
