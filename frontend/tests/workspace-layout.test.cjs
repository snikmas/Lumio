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
    assert.equal(restored.assistant,336)
    assert.equal(restored.motion,false)
  }
})

test('malformed storage remains an error for the owning hook to disclose, not a guessed preference',()=>{
  assert.throws(()=>restoreWorkspaceLayoutPreferences('{broken'),SyntaxError)
})

test('Wren docks without a modal across desktop widths and preserves usable main space',()=>{
  const {workspaceLayoutForViewport}=require('../components/workspace-layout.ts')
  for(const width of [701,768,1024,1140,1280,1600]) {
    const layout=workspaceLayoutForViewport(width,620)
    assert.equal(layout.mobile,false)
    assert.equal(layout.compact,false)
    assert.ok(width-layout.sidebarWidth-layout.width>=305)
    assert.ok(layout.width<=620)
  }
})

test('only the mobile Wren sheet is modal and takes the full viewport width',()=>{
  const {workspaceLayoutForViewport}=require('../components/workspace-layout.ts')
  for(const width of [320,390,700]) {
    const layout=workspaceLayoutForViewport(width,500)
    assert.equal(layout.mobile,true)
    assert.equal(layout.compact,true)
    assert.equal(layout.width,width)
    assert.equal(layout.sidebarWidth,0)
  }
})
