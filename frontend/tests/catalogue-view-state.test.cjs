const assert = require('node:assert/strict')
const {test} = require('node:test')
const {createCatalogueViewStore, startUniversityBrowse, openSavedSection} = require('../lib/catalogue-view-state.ts')

function sessionStorage(entries = []) {
  const data = new Map(entries)
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  }
}

test('Explore and Saved retain independent filters, selections and return positions', () => {
  const storage = sessionStorage()
  const explore = createCatalogueViewStore('explore', () => storage)
  const saved = createCatalogueViewStore('saved', () => storage)
  const changes = []
  const unsubscribe = explore.subscribe(() => changes.push(explore.getSnapshot()))

  explore.update({query: 'unmatched synthetic query', country: 'United Kingdom', scrollY: 410})
  explore.update({selectedUniversityId: 'synthetic-campus', selected: 'synthetic-programme', preparing: 'synthetic-programme'})
  saved.update({funding: 'partial_tuition', savedKind: 'scholarship', selected: 'synthetic-award', scrollY: 120})
  unsubscribe()
  explore.update({selected: null, preparing: null})

  assert.equal(changes.length, 2)
  assert.equal(changes[0].selected, null)
  assert.equal(changes[1].selected, 'synthetic-programme')
  assert.equal(explore.getSnapshot().query, 'unmatched synthetic query')
  assert.equal(explore.getSnapshot().scrollY, 410)
  assert.equal(explore.getSnapshot().selectedUniversityId, 'synthetic-campus')
  assert.equal(explore.getSnapshot().funding, '')
  assert.equal(saved.getSnapshot().query, '')
  assert.equal(saved.getSnapshot().group, false)
  assert.equal(saved.getSnapshot().savedKind, 'scholarship')
  assert.equal(saved.getSnapshot().selected, 'synthetic-award')
  assert.equal(saved.getSnapshot().scrollY, 120)
  assert.deepEqual(createCatalogueViewStore('explore', () => storage).getSnapshot(), explore.getSnapshot())
  assert.deepEqual(createCatalogueViewStore('saved', () => storage).getSnapshot(), saved.getSnapshot())
})

test('legacy shared filters restore to Explore while Saved starts independently', () => {
  const storage = sessionStorage([['jingdong-discovery-filters', JSON.stringify({query: 'old query', group: false, language: 'chinese'})]])
  const explore = createCatalogueViewStore('explore', () => storage)
  const saved = createCatalogueViewStore('saved', () => storage)
  assert.equal(explore.getServerSnapshot().query, '')
  assert.equal(explore.getSnapshot().query, 'old query')
  assert.equal(explore.getSnapshot().group, false)
  assert.equal('language' in explore.getSnapshot(), false)
  assert.equal(saved.getSnapshot().query, '')
})

test('stored teaching-language selections are discarded while other Explore filters survive', () => {
  const storage = sessionStorage([['lumio-catalogue-view:explore', JSON.stringify({
    language: 'english,chinese', query: 'Engineering', country: 'Canada', degree: 'master', subject: 'Computing', intake: '2027',
  })]])
  const explore = createCatalogueViewStore('explore', () => storage)
  assert.deepEqual(explore.getSnapshot(), {...explore.getServerSnapshot(),
    query: 'Engineering', country: 'Canada', degree: 'master', subject: 'Computing', intake: '2027'})
  explore.update({query: 'Design'})
  assert.equal('language' in JSON.parse(storage.getItem('lumio-catalogue-view:explore')), false)
})

test('explicit Wren language constraints restore under their own field', () => {
  const storage = sessionStorage([['lumio-catalogue-view:explore', JSON.stringify({
    language: 'chinese', assistantLanguage: 'english', subject: 'Computing',
  })]])
  const explore = createCatalogueViewStore('explore', () => storage)
  assert.equal(explore.getSnapshot().assistantLanguage, 'english')
  assert.equal('language' in explore.getSnapshot(), false)
  explore.update({assistantLanguage: ''})
  assert.equal(createCatalogueViewStore('explore', () => storage).getSnapshot().assistantLanguage, '')
})

test('Home opens a fresh university list and preserves the award query and Saved details', t => {
  const storage = sessionStorage()
  const open = name => createCatalogueViewStore(name, () => storage)
  open('explore').update({query: 'old filter', tab: 'scholarships', scholarshipQuery: 'award query', degree: 'masters', offset: 25, group: false, selected: 'synthetic-programme', scrollY: 300})
  open('saved').update({query: 'retained shortlist filter', selected: 'synthetic-award'})
  globalThis.window = {sessionStorage: storage}
  t.after(() => { delete globalThis.window })

  startUniversityBrowse()
  const explore = open('explore')
  assert.deepEqual(explore.getSnapshot(), {...explore.getServerSnapshot(), scholarshipQuery: 'award query'})
  assert.equal(open('saved').getSnapshot().query, 'retained shortlist filter')
  assert.equal(open('saved').getSnapshot().selected, 'synthetic-award')

})

test('invalid stored fields or blocked storage leave the view usable', () => {
  const malformed = sessionStorage([['lumio-catalogue-view:explore', '{broken']])
  const explore = createCatalogueViewStore('explore', () => malformed)
  assert.strictEqual(explore.getSnapshot(), explore.getServerSnapshot())

  const invalidFields = sessionStorage([['lumio-catalogue-view:saved', JSON.stringify({query: 12, country: 'Canada', selected: {}, group: 'true', scrollY: -1})]])
  const saved = createCatalogueViewStore('saved', () => invalidFields)
  assert.deepEqual(saved.getSnapshot(), {...saved.getServerSnapshot(), country: 'Canada'})

  const blocked = createCatalogueViewStore('saved', () => { throw new Error('storage blocked') })
  blocked.update({query: 'works until the page reloads'})
  assert.equal(blocked.getSnapshot().query, 'works until the page reloads')
  assert.strictEqual(blocked.getSnapshot(), blocked.getSnapshot())
})

test('targeted Saved section clears stale detail and hiding filters without changing Explore', t => {
  const storage = sessionStorage()
  const open = name => createCatalogueViewStore(name, () => storage)
  open('explore').update({query:'retained explore',selectedUniversityId:'school',scrollY:470})
  open('saved').update({query:'hiding filter',country:'Canada',selected:'old-course',preparing:'old-course',scrollY:900})
  globalThis.window={sessionStorage:storage}
  t.after(()=>{delete globalThis.window})
  openSavedSection('scholarship','exact-award')
  assert.deepEqual(open('saved').getSnapshot(),{...open('saved').getServerSnapshot(),savedKind:'scholarship',selected:'exact-award'})
  assert.equal(open('explore').getSnapshot().query,'retained explore')
  assert.equal(open('explore').getSnapshot().selectedUniversityId,'school')
  assert.equal(open('explore').getSnapshot().scrollY,470)
})
