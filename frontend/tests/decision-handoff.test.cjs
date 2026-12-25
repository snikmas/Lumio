const assert = require('node:assert/strict')
const test = require('node:test')
require('./component-loader.cjs')
const {ChatMessageSchema} = require('../lib/response-schemas/chat.ts')
const {assistantCatalogueView} = require('../lib/catalogue-view-state.ts')

const search = {tab:'universities', country:'China', language:'english', query:'Harbin',
  degree:'bachelor', subject:'Computer Science', award_levels:[], award_international:false}
const answer = {role:'ai', id:'sample', text:'Explore', explore_filters:search}

test('Wren programme filters clear earlier venue, year and selection without copying unrelated fields', () => {
  const result = ChatMessageSchema.parse({...answer, explore_filters:{...search, budget:30000, selected:'other'}})
  const next = assistantCatalogueView(result.explore_filters)
  assert.equal(next.subject, 'Computer Science')
  assert.equal(next.query, 'Harbin')
  assert.equal('language' in next, false)
  assert.equal(next.assistantLanguage, 'english')
  assert.equal(next.degree, 'bachelor')
  assert.equal(next.country, 'China')
  assert.equal(next.scholarshipQuery, '')
  assert.equal(next.intake, '')
  assert.equal(next.selected, null)
  assert.equal(next.offset, 0)
  assert(!('budget' in next))
})

test('Wren award search stays separate from the programme query', () => {
  const filters = {...search, tab:'scholarships', language:'', subject:'', award_levels:['bachelor'], query:'NPU'}
  const view = assistantCatalogueView(ChatMessageSchema.parse({...answer, explore_filters:filters}).explore_filters)
  assert.equal(view.tab, 'scholarships')
  assert.equal(view.query, '')
  assert.equal(view.scholarshipQuery, 'NPU')
})

test('Old messages have no actionable filters and malformed filters cannot navigate', () => {
  assert.equal(ChatMessageSchema.parse({role:'ai',id:'sample',text:'Hi'}).explore_filters, undefined)
  for (const patch of [{degree:'invalid'}, {language:'email@invalid'}, {tab:'profile'},
    {award_international:'false'}, {award_levels:['all']}, {query:'q'.repeat(201)}]) {
    assert.equal(ChatMessageSchema.safeParse({...answer, explore_filters:{...search,...patch}}).success, false)
  }
})

test('Reloading a Wren award search keeps its own level and international filter even without a programme degree', () => {
  const {createCatalogueViewStore} = require('../lib/catalogue-view-state.ts')
  let value
  const storage = {getItem:() => value ?? null, setItem:(_, saved) => { value = saved }}
  const store = () => createCatalogueViewStore('explore', () => storage)
  const filters = {...search, tab:'scholarships', degree:'', subject:'', language:'',
    award_levels:['bachelor'], award_international:true}
  store().update(assistantCatalogueView(filters))
  assert.deepEqual(store().getSnapshot().awardSearch, {levels:['bachelor'], international:true, knownLevel:false})
  store().update({degree:'master'})
  assert.equal(store().getSnapshot().awardSearch, null)
  value = JSON.stringify({awardSearch:{levels:['invalid'], international:true, knownLevel:false}})
  assert.equal(store().getSnapshot().awardSearch, null)
})
