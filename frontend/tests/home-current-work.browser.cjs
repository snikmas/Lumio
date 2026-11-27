const assert = require('node:assert/strict')
const {test} = require('node:test')
const {chromium} = require('playwright')
const F = require('./navigation-catalogue-fixture.cjs')

const origin = process.env.JINGDONG_QA_URL
const options = {skip: !origin, timeout: 60_000}
const button = (page, name) => page.getByRole('button', {name, exact: true})

async function visit(fixture, run, {returning = false} = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({headless: true})
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 950}, serviceWorkers: 'block'})
    await context.addInitScript(chat => {
      localStorage.setItem('lumio-language', 'en')
      if (chat) sessionStorage.setItem('jingdong-chat-id', chat)
    }, returning ? F.chatId : null)
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      return url.pathname.startsWith('/api/') ? fixture.handle(route) : route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(9_000)
    await page.goto(origin, {waitUntil: 'domcontentloaded'})
    await run(page)
    assert.deepEqual(fixture.unexpected, [])
  } finally {await browser.close()}
}

function linApplications() {
  const [north, east] = structuredClone([F.firstApplication, F.secondApplication])
  Object.assign(north.application.draft.target, {institution: 'Northbridge', programme: 'MSc Data Science'})
  north.journey = {...F.journeyRecord(north), stage: 'waiting',
    submission: {state: 'institution_acknowledged', receipt: 'Northbridge receipt NB-41', recorded_at: F.checkedAt}}
  Object.assign(east.application.draft.target, {institution: 'Eastport', programme: 'MSc Computing'})
  east.application.draft.requirements = ['Degree certificate', 'English test result', 'Transcript'].map((text, index) =>
    ({requirement_id: '2a5be909-18bc-4773-8c62-00000000060' + index, text, evidence_ids: [], evidence_state: 'supported'}))
  east.journey = F.journeyRecord(east)
  east.journey.requirements.slice(0, 2).forEach(item => {item.complete = true})
  east.journey.tasks = east.journey.tasks.slice(2)
  return [north, east]
}

test('Home follows each count to its work and keeps inspection separate from actual stage', options, async () => {
  const [north, east] = linApplications()
  const fixture = F.workspaceFixture({bookmarks: [F.degree, F.second, F.award], applications: [north, east]})
  await visit(fixture, async page => {
    const home = () => page.getByRole('navigation').getByRole('button', {name: 'Home', exact: true}).click()
    const area = page.getByRole('region', {name:'Your journey'})
    await button(area, /2\s*Ongoing applications/i).click()
    await page.getByRole('main').getByRole('button', {name: /Eastport/}).waitFor()
    await page.getByRole('main').getByRole('button', {name: /Northbridge/}).waitFor()
    await home()
    await button(area, /1\s*Needs your action/i).click()
    const req = east.journey.requirements[2].requirement_id
    await page.waitForFunction(id => document.activeElement?.getAttribute('data-requirement-id') === id, req)
    assert(page.url().endsWith('/requirement/' + req))
    await home()
    await button(area, /3\s*Saved/i).click()
    await page.getByRole('main').getByRole('heading', {name: /saved/i}).first().waitFor()
    await home()
    await area.getByRole('button', {name:/Eastport/}).click()
    await area.getByText('2 of 3 complete').waitFor()
    await area.getByRole('button', {name:/Open requirement.*Transcript/i}).waitFor()
    await area.getByRole('button', {name:/Northbridge/}).click()
    await area.getByText('Northbridge receipt NB-41').waitFor()
    await area.getByRole('button', {name:'Prepare', exact:true}).click()
    assert.equal(await area.getByRole('button', {name:'Waiting', exact:true}).getAttribute('aria-current'), 'step')
    await area.getByRole('button', {name:'Waiting', exact:true}).click()
    await button(area, 'View acknowledgement').click()
    await page.waitForFunction(() => location.hash.endsWith('/acknowledgement') && document.activeElement?.textContent.includes('Northbridge receipt NB-41'))
    await home()
    assert.equal(await area.getByRole('button', {name:/Northbridge/}).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.home-hero').count(), 0)
  })
})

test('the action count counts programmes once and lets the applicant choose a specific task', options, async () => {
  const [north, east] = linApplications()
  east.journey.requirements[1].complete = false
  east.journey.tasks.push({kind:'requirement', requirement_id:east.journey.requirements[1].requirement_id, text:'English test result'})
  await visit(F.workspaceFixture({applications: [north, east]}), async page => {
    const area = page.getByRole('region', {name:'Your journey'})
    await button(area, /1\s*Needs your action/i).click()
    await button(area, 'English test result').click()
    assert(page.url().endsWith('/requirement/' + east.journey.requirements[1].requirement_id))
  })
})

test('retained research still opens its exact result from Home', options, async () => {
  await visit(F.workspaceFixture({applications:[F.firstApplication], activeJob:F.previewJob}), async page => {
    await page.getByRole('button', {name:'Resume research'}).click()
    await page.locator('[data-job-id="' + F.previewJob.job_id + '"]').waitFor()
  }, {returning:true})
})

test('read failures show unavailable counts and recover on retry', options, async () => {
  const fixture = F.workspaceFixture({applications: linApplications(), bookmarks:[F.award]})
  for (const path of ['/home/journey', '/saved']) fixture.failing.add(path)
  await visit(fixture, async page => {
    const area = page.getByRole('region', {name:'Your journey'})
    const unavailable = area.getByRole('button', {name:/unavailable.*ongoing applications/i})
    await unavailable.waitFor()
    assert(await unavailable.isDisabled())
    assert(await area.getByRole('button', {name:/unavailable.*saved/i}).isDisabled())
    assert.equal(await page.locator('.home-hero').count(), 0)
    fixture.failing.clear()
    await button(area, 'Reload journey').click()
    await area.getByRole('button', {name:/reload.*saved/i}).click()
    await button(area, /2\s*Ongoing applications/i).waitFor()
    await button(area, /1\s*Saved/i).waitFor()
    assert.equal(fixture.requests.some(({path}) => path === '/catalogue/universities'), false)
  })
})

test('saving a scholarship and a university keeps the welcome until the applicant dismisses it', options, async () => {
  const fixture = F.workspaceFixture({bookmarks:[F.award]})
  fixture.savedUniversities.set(F.institution.university_id, {university_id:F.institution.university_id, saved_at:F.checkedAt})
  await visit(fixture, async page => {
    const hero = page.locator('.home-hero')
    await hero.getByRole('button', {name: 'Explore universities', exact: true}).waitFor()
    assert.equal(await hero.getByText('Find a programme that fits your goals.').count(), 0)
    await button(hero, 'Dismiss').press('Enter')
    const next = await page.context().newPage()
    await next.goto(origin)
    await next.getByRole('button', {name:/2\s*Saved/i}).waitFor()
    assert.equal(await next.locator('.home-hero').count(), 0)
    await next.getByRole('navigation').getByRole('button', {name:'Explore', exact:true}).click()
    await next.getByRole('main', {name:'Explore', exact:true}).waitFor()
  })
})

test('a saved programme retires onboarding across removal and a return visit', options, async () => {
  const fixture = F.workspaceFixture({bookmarks:[F.degree]})
  await visit(fixture, async page => {
    await page.getByRole('button', {name:/1\s*Saved/i}).waitFor()
    assert.equal(await page.locator('.home-hero').count(), 0)
    fixture.saved.clear()
    await page.reload()
    await page.getByRole('button', {name:/0\s*Saved/i}).waitFor()
    assert.equal(await page.locator('.home-hero').count(), 0)
  })
})

test('an application started directly retires onboarding with no saved items', options, async () => {
  await visit(F.workspaceFixture({applications:[F.firstApplication]}), async page => {
    await page.getByRole('button', {name:/1\s*Ongoing applications/i}).waitFor()
    await page.getByRole('button', {name:/0\s*Saved/i}).waitFor()
    assert.equal(await page.locator('.home-hero').count(), 0)
  })
})

test('a due follow-up appears on an open Home without an application revision change', options, async () => {
  const [north] = linApplications()
  await visit(F.workspaceFixture({applications:[north]}), async page => {
    const journey = page.getByRole('region', {name:'Your journey'})
    await button(journey, /0\s*Needs your action/i).waitFor()
    await page.clock.install()
    north.journey.tasks = [{kind:'follow_up', requirement_id:null, text:'Follow up with the institution'}]
    await page.clock.fastForward(5 * 60 * 1000 + 1)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await button(journey, /1\s*Needs your action/i).waitFor()
    await button(journey, /1\s*Needs your action/i).click()
    await page.getByRole('button', {name:'Record application progress', exact:true}).waitFor()
  })
})

test('Home Explore CTA opens the destination map in Explore', options, async () => {
  await visit(F.workspaceFixture(), async page => {
    const hero = page.locator('.home-hero')
    const browse = button(hero, 'Explore universities')
    await browse.waitFor()
    assert.equal(await page.getByRole('region', {name: 'Study destinations map'}).count(), 0)
    await browse.press('Enter')
    await page.getByRole('main', {name: 'Explore', exact: true}).waitFor()
    await button(page, 'Map').click()
    const map = page.getByRole('dialog', {name: 'Study destinations map'})
    await button(map, 'Canada').press('Enter')
    await map.waitFor({state: 'hidden'})
    assert.equal(await page.getByRole('combobox', {name: 'Country', exact: true}).inputValue(), 'Canada')
  })
})
