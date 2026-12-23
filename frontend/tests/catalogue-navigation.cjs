const assert = require('node:assert/strict')
const {programmesTab, catalogueTab, universitySearch, scholarshipSearch, returnFromCampus} = require('./explore-navigation.cjs')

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

  if (record.kind === 'scholarship') {
    await catalogueTab(page, '奖学金').click()
    await scholarshipSearch(page).fill(query ?? record.name)
    const response = await page.request.get(new URL(
      '/api/catalogue/explore?' + new URLSearchParams({tab: 'scholarships', query: query ?? record.name}),
      page.url(),
    ).href)
    assert.ok(response.ok())
    const award = (await response.json()).data.items.find(item => item.opportunity_id === record.opportunity_id)
    assert.ok(award, 'Expected indexed scholarship in Explore: ' + record.name)
    const details = page.locator('#open-award-' + award.id)
    await details.or(page.locator('#pick-award-' + award.id)).filter({visible: true}).first().waitFor()
    if (await details.isVisible()) await details.click()
    else await page.locator('#pick-award-' + award.id).click()
  } else {
    await catalogueTab(page).click()
    await universitySearch(page).fill(query ?? record.name)
    const match = page.locator('#explore-programme-' + record.opportunity_id)
    if (record.university_id) {
      await page.locator('#university-' + record.university_id).click()
      await programmesTab(page)
      const indexed = page.locator('#title-' + record.opportunity_id)
      const browseAll = page.getByRole('button', {name: /^(浏览所有项目|Browse all programmes)$/})
      await match.or(indexed).or(browseAll).filter({visible: true}).first().waitFor()
      if (await match.isVisible()) await match.click()
      else {
        if (await browseAll.isVisible()) await browseAll.click()
        await indexed.click()
      }
    } else await match.click()
  }
  await page.locator('.opportunity-detail').waitFor()
}

async function backToResults(page) {
  const sheet = page.getByRole('dialog', {name: '奖学金详情', exact: true})
  if (await sheet.isVisible()) {
    await sheet.getByRole('button', {name: '关闭奖学金详情', exact: true}).click()
    return
  }
  const school = page.getByRole('button', {name: '返回大学', exact: true})
  if (await school.isVisible()) {
    await school.click()
    await returnFromCampus(page)
  } else {
    await page.getByRole('button', {name: '返回列表', exact: true}).click()
  }
}

const scholarships = page => page.locator('.university-profile').getByRole('button', {name: /^(费用与资助|Costs & funding)$/}).click()

module.exports = {openRecord, backToResults, scholarships, programmesTab}
