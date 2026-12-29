const assert=require('node:assert/strict')
const {test}=require('node:test')
const {restoreWorkspaceLayoutPreferences,workspaceLayoutGeometry}=require('../components/workspace-layout.ts')

test('Ember defaults expand 178px navigation and dock a 298px assistant',()=>{
  const preferences=restoreWorkspaceLayoutPreferences(null)
  assert.deepEqual(preferences,{assistant:298,navigation:178,motion:false,compactNavigation:false,assistantOpen:true})
  assert.deepEqual(workspaceLayoutGeometry(1366,preferences),{drawer:false,sidebarWidth:178,maxAssistant:620,assistantWidth:298})
})

test('both supported side widths and explicit dismissals are retained',()=>{
  const preferences={assistant:500,navigation:246,motion:true,compactNavigation:true,assistantOpen:false}
  assert.deepEqual(restoreWorkspaceLayoutPreferences(JSON.stringify(preferences)),preferences)
  const geometry=workspaceLayoutGeometry(1366,preferences)
  assert.equal(geometry.sidebarWidth,0)
  assert.equal(geometry.assistantWidth,500)
  const reopened=workspaceLayoutGeometry(1366,{...preferences,compactNavigation:false})
  assert.equal(reopened.sidebarWidth,246)
})

test('stored widths clamp at accessible limits without changing motion',()=>{
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":200,"motion":true}').assistant,260)
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":1200,"motion":true}').assistant,620)
  assert.equal(restoreWorkspaceLayoutPreferences('{"navigation":10}').navigation,152)
  assert.equal(restoreWorkspaceLayoutPreferences('{"navigation":1200}').navigation,300)
  assert.equal(restoreWorkspaceLayoutPreferences('{"assistant":1200,"motion":true}').motion,true)
})

test('unsupported saved values use safe Ember defaults',()=>{
  for(const raw of [null,'null','[]','true','42','"string"','{}','{"assistant":"500","motion":"true"}','{"assistant":1e999}']) {
    const restored=restoreWorkspaceLayoutPreferences(raw)
    assert.equal(restored.assistant,298)
    assert.equal(restored.navigation,178)
    assert.equal(restored.motion,false)
    assert.equal(restored.compactNavigation,false)
    assert.equal(restored.assistantOpen,true)
  }
})

test('malformed storage remains an observable error for the owning hook',()=>{
  assert.throws(()=>restoreWorkspaceLayoutPreferences('{broken'),SyntaxError)
})

test('drawer breakpoint reserves destination space beside tablet chat and full mobile chat width',()=>{
  const preferences=restoreWorkspaceLayoutPreferences('{"assistant":620,"navigation":300}')
  assert.deepEqual(workspaceLayoutGeometry(961,preferences),{drawer:false,sidebarWidth:300,maxAssistant:260,assistantWidth:260})
  assert.deepEqual(workspaceLayoutGeometry(960,preferences),{drawer:true,sidebarWidth:0,maxAssistant:540,assistantWidth:540})
  assert.deepEqual(workspaceLayoutGeometry(390,preferences),{drawer:true,sidebarWidth:0,maxAssistant:260,assistantWidth:390})
})

test('tablet chat always leaves at least 420px for the destination',()=>{
  const preferences=restoreWorkspaceLayoutPreferences('{"assistant":620}')
  for(const width of [701,768,870,960]){
    const geometry=workspaceLayoutGeometry(width,preferences)
    assert.ok(width-geometry.assistantWidth>=420)
    assert.equal(geometry.sidebarWidth,0)
  }
})
