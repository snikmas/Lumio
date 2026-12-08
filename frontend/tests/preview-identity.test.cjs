const assert = require('node:assert/strict')
const {test} = require('node:test')
const {previewIdentity,assertSamePreview} = require('./preview-identity.cjs')

test('development timestamps do not invalidate identical assets; a changed build or stale attestation does',async()=>{
  let timestamp=1,code='reviewed source'
  const requests=[]
  const request=async url=>{
    requests.push(url)
    return new Response(url.endsWith('/')?`<script src="/_next/static/chunks/app/page.js?v=${timestamp++}"></script><link href="/_next/static/css/app.css?v=${timestamp}"/>`:code)
  }
  const before=await previewIdentity('http://127.0.0.1:13788',request)
  assertSamePreview(before,await previewIdentity('http://127.0.0.1:13788',request),before)
  code='another build'
  assert.throws(()=>assertSamePreview(before,before,'0'.repeat(64)),/attestation/)
  const after=await previewIdentity('http://127.0.0.1:13788',request)
  assert.throws(()=>assertSamePreview(before,after),/changed/)
  assert.equal(requests.some(url=>url.includes('/api/')),false)
})


test('an error page or missing asset fails instead of producing false acceptance',async()=>{
  await assert.rejects(previewIdentity('http://127.0.0.1:13788',async()=>new Response('Unavailable',{status:503})),/HTML/)
  await assert.rejects(previewIdentity('http://127.0.0.1:13788',async()=>new Response('<html>No app</html>')),/assets/)
  await assert.rejects(previewIdentity('http://127.0.0.1:13788',async url=>url.endsWith('/')?new Response('<script src="/_next/static/page.js"></script>'):new Response('',{status:404})),/asset/)
})
