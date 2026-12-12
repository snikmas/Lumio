const assert = require('node:assert/strict')
const {test} = require('node:test')
require('./component-loader.cjs')
const {profileCompleteness, profileFactValues} = require('../lib/profile-editor.ts')
const {createCatalogueViewStore} = require('../lib/catalogue-view-state.ts')

test('empty profile collections do not count as facts; structured facts count once', () => {
  assert.equal(profileCompleteness({destinations: [], destination_choices: [], budget: null}), 0)
  const fields = {education:' School ', background:'Experience', degree_goal:'master',
    intended_subject:{kind:'custom',label:'Computing'}, subject_goal:'Computing',
    destination_choices:[{code:'FI',label:'Finland'}], destinations:['Finland'],
    intake_choice:{kind:'year',year:2027}, study_preferences:'On campus',
    budget:{amount:'20000',currency:'EUR',period:'year'}}
  assert.equal(Object.values(profileFactValues(fields)).filter(Boolean).length, 8)
  assert.equal(profileCompleteness(fields), 100)
  assert.equal(profileCompleteness({...fields, education:'  ', budget:{amount:' '}}), 75)
})

test('catalogue fragments restore details without storage, and follow history changes', t => {
  const events = new Map()
  global.window = {location:{hash:'#explore/universities/university/school%2Fone',pathname:'/',search:''},
    history:{state:{lumioIndex:3},replaceState(state,unused,url){this.state=state;window.location.hash=url.slice(url.indexOf('#'))}},
    addEventListener:(name,fn)=>events.set(name,fn), removeEventListener:name=>events.delete(name)}
  t.after(()=>{delete global.window})
  const store = createCatalogueViewStore('explore',()=>{throw Error('storage blocked')})
  assert.equal(store.getSnapshot().selectedUniversityId, 'school/one')
  const unsubscribe = store.subscribe(()=>{})
  store.update({selected:'programme two'})
  assert.match(window.location.hash, /opportunity\/programme%20two$/)
  assert.equal(window.history.state.lumioIndex,3)
  window.location.hash='#explore/scholarships'
  events.get('popstate')()
  assert.equal(store.getSnapshot().tab,'scholarships')
  assert.equal(store.getSnapshot().selectedUniversityId,null)
  assert.equal(store.getSnapshot().selected,null)
  window.location.hash='#explore/universities/university/school%2Fone'
  events.get('hashchange')()
  assert.equal(store.getSnapshot().selectedUniversityId,'school/one')
  unsubscribe()
  assert.equal(events.size,0)
})
