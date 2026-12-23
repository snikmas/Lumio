const assert = require('node:assert/strict')

const universitySearch = page => page.getByRole('textbox', {name: '搜索大学、项目或城市', exact: true})
const scholarshipSearch = page => page.getByRole('searchbox', {name: '搜索奖学金', exact: true})
const catalogueTab = (page, name = '大学') => page.getByRole('navigation', {name: '探索分区'}).getByRole('button', {name, exact: true})
const exactButton = (page, name) => page.getByRole('button', {name, exact: true})

const programmesTab = page => page.locator('.university-profile').getByRole('button', {name: /^(项目|Programmes)$/}).click()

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
  await programmesTab(page)
  const title = page.locator(`#title-${item.opportunity_id}`)
  const browseAll = page.getByRole('button', {name: /^(浏览所有项目|Browse all programmes)$/})
  await title.or(browseAll).filter({visible: true}).first().waitFor()
  if (!(await title.isVisible())) await browseAll.click()
  const row = page.locator('.opportunity-row, [data-programme-row]').filter({has: page.locator(`[id="title-${item.opportunity_id}"]`)})
  await row.waitFor()
  return row
}

async function returnFromCampus(page) {
  await exactButton(page, '返回大学列表').press('Enter')
  await universitySearch(page).waitFor()
}

module.exports = {programmesTab, campusProgrammeRow, returnFromCampus, catalogueTab, universitySearch, scholarshipSearch}
