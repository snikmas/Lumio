const assert = require('node:assert/strict')

const universitySearch = page => page.getByRole('textbox', {name: '搜索大学、项目或城市', exact: true})
const scholarshipSearch = page => page.getByRole('searchbox', {name: '搜索奖学金', exact: true})
const catalogueTab = (page, name = '大学') => page.getByRole('navigation', {name: '探索分区'}).getByRole('button', {name, exact: true})
const exactButton = (page, name) => page.getByRole('button', {name, exact: true})
const programmesTab = page => page.locator('.university-profile').getByRole('button', {name: /^(项目|Programmes)$/}).click()

function directoryRow(page, name, kind = 'programme') {
  return page.locator(`li[data-${kind}-row]`).filter({
    has: page.locator('details > summary').getByText(name, {exact: true}),
  })
}

async function expandRow(row) {
  const details = row.locator(':scope > details')
  const summary = details.locator(':scope > summary')
  await summary.waitFor()
  if (await details.getAttribute('open') === null) await summary.press('Enter')
  await row.locator(':scope > details[open]').waitFor()
  return row
}

async function campusProgrammeRow(page, name, {query = name, item} = {}) {
  if (!item) {
    const catalogue = await page.request.get(new URL('/api/catalogue?limit=100', page.url()).href)
    assert.equal(catalogue.ok(), true)
    item = (await catalogue.json()).data.entries.find(entry => entry.kind === 'programme' && entry.name === name)
  }
  assert(item?.university_id, `Expected a campus programme for ${name}`)
  await catalogueTab(page).click()
  await universitySearch(page).fill(query)
  await page.locator(`[id="university-${item.university_id}"]`).click()
  const row = page.locator(`li[data-programme-row]:has(#title-${item.opportunity_id})`)
  await expandRow(row)
  await row.locator(`#title-${item.opportunity_id}`).waitFor()
  return row
}

async function returnFromCampus(page) {
  await exactButton(page, '返回大学列表').press('Enter')
  await universitySearch(page).waitFor()
}

async function checkFullWidth(directory, row) {
  const summary = row.locator(':scope > details > summary')
  await summary.waitFor()
  assert.ok(Math.abs((await summary.boundingBox()).width - (await directory.boundingBox()).width) <= 2)
  assert.ok(await directory.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
}

module.exports = {checkFullWidth, directoryRow, expandRow, programmesTab, campusProgrammeRow, returnFromCampus, catalogueTab, universitySearch, scholarshipSearch}
