const assert = require('node:assert/strict')

// These journeys start from an Explore results list in a synthetic workspace.
async function openRecord(page, record, query) {
  if (typeof record === 'string') {
    const name = record
    record = await page.evaluate(async title => {
      const response = await fetch('/api/catalogue?limit=100')
      const {data} = await response.json()
      return data.entries.find(item => item.name === title)
    }, name)
    assert.ok(record, 'Expected fixture opportunity: ' + name)
  }

  const search = page.getByRole('textbox', {name: '搜索大学、项目、学科或资助', exact: true})
  await search.fill(query ?? record.name)
  const title = page.locator('#title-' + record.opportunity_id)
  if (record.university_id) {
    await page.locator('#university-' + record.university_id).click()
    if (record.kind === 'scholarship') await scholarships(page)
  }
  await title.click()
  await page.locator('.opportunity-detail').waitFor()
}

async function backToResults(page) {
  const school = page.getByRole('button', {name: '返回大学', exact: true})
  if (await school.isVisible()) {
    await school.click()
    await page.getByRole('button', {name: '返回大学列表', exact: true}).click()
  } else {
    await page.getByRole('button', {name: '返回列表', exact: true}).click()
  }
}

const scholarships = page => page.getByRole('button', {name: /^(奖学金|Scholarships)$/}).click()
const programmesTab = page => page.getByRole('button', {name: /^(项目|Programmes)$/}).click()

module.exports = {openRecord, backToResults, scholarships, programmesTab}
