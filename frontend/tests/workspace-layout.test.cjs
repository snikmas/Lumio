const assert=require('node:assert/strict')
const {test}=require('node:test')
const {restoreWorkspaceLayoutPreferences}=require('../components/workspace-layout.ts')

test('legacy sidebar values do not erase the retained Wren width or motion choice',()=>{
  const restored=restoreWorkspaceLayoutPreferences(JSON.stringify({sidebar:300,collapsed:false,assistant:500,motion:true}))
  assert.equal(restored.assistant,500)
  assert.equal(restored.motion,true)
  const differentRail=restoreWorkspaceLayoutPreferences(JSON.stringify({sidebar:-10000,collapsed:true,assistant:500,motion:true}))
  assert.equal(differentRail.assistant,restored.assistant)
  assert.equal(differentRail.motion,restored.motion)
})

test('legacy Wren preferences retain supported size limits without changing motion',()=>{
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":200,"motion":true}').assistant,320)
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":1200,"motion":true}').assistant,620)
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":1200,"motion":true}').motion,true)
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":540,"motion":false}').assistant,540)
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":540,"motion":false}').motion,false)
})

test('unsupported stored Wren values use safe existing defaults',()=>{
  for(const raw of [null,'null','[]','true','42','"string"','{}','{"assistant":"500","motion":"true"}','{"assistant":1e999}']) {
    const restored=restoreWorkspaceLayoutPreferences(raw)
    assert.equal(restored.assistant,360)
    assert.equal(restored.motion,false)
  }
})

test('malformed storage remains an error for the owning hook to disclose, not a guessed preference',()=>{
  assert.throws(()=>restoreWorkspaceLayoutPreferences('{broken'),SyntaxError)
})

test('only a boolean navigation preference overrides the compact desktop default',()=>{
  for(const raw of [null,'{"collapsed":false,"sidebar":236}','{"compactNavigation":"false"}','{"compactNavigation":0}']){
    assert.equal(restoreWorkspaceLayoutPreferences(raw).compactNavigation,true)
  }
  for(const compactNavigation of [false,true]){
    const preferences={assistant:440,motion:true,compactNavigation}
    assert.deepEqual(restoreWorkspaceLayoutPreferences(JSON.stringify(preferences)),preferences)
  }
})
