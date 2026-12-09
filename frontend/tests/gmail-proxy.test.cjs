const assert=require('node:assert/strict')
const {test}=require('node:test')
require('./component-loader.cjs')
const route=require('../app/api/[...path]/route.ts')
const id='11111111-1111-4111-8111-111111111111'
const draft='22222222-2222-4222-8222-222222222222'

for(const [method,path] of [
  ['GET','gmail'],['POST','gmail/connect'],['POST','gmail/disconnect'],['POST','gmail/check'],
  ['POST','gmail/cancel'],
  ['GET','gmail/notifications'],['POST',`gmail/notifications/${'a'.repeat(64)}/read`],
  ['GET',`applications/${id}/gmail`],['POST',`applications/${id}/gmail/drafts`],
  ['PUT',`applications/${id}/gmail/drafts/${draft}`],
  ...['review','approve','revoke','send','reconcile'].map(action=>['POST',`applications/${id}/gmail/drafts/${draft}/${action}`]),
  ['POST',`applications/${id}/gmail/threads`],['DELETE',`applications/${id}/gmail/threads/authorized`],
  ['POST',`applications/${id}/gmail/threads/correct`],
])test(`Gmail proxy allows exactly ${method} ${path}`,async t=>{
  let count=0
  t.mock.method(global,'fetch',async (url,init)=>{
    count++
    assert.equal(url.hostname,'127.0.0.1')
    assert.equal(url.pathname,`/api/${path}`)
    assert.equal(init.headers.get('x-csrf-token'),'synthetic-csrf')
    assert.equal(init.headers.get('x-forwarded-host'),'127.0.0.1:3000')
    assert.equal(init.headers.get('cookie'),'study_abroad_browser=synthetic')
    return Response.json({ok:true,data:{state:'synthetic'}})
  })
  const request=new Request(`http://127.0.0.1:3000/api/${path}`,{method,headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000','x-csrf-token':'synthetic-csrf',cookie:'study_abroad_browser=synthetic'}})
  const response=await route[method](request,{params:Promise.resolve({path:path.split('/')})})
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'no-store')
  assert.equal(count,1)
})

for(const [method,path] of [
  ['GET','gmail/oauth/callback'],['POST','gmail/oauth/callback'],['GET','gmail/inbox'],
  ['DELETE','gmail'],['GET','gmail/connect'],['POST','gmail/notifications'],
  ['POST',`applications/${id}/gmail/drafts/${draft}/delete`],
  ['POST',`applications/${id}/gmail/threads/authorized`],
  ['GET',`applications/${id}/gmail/threads/correct`],
  ['GET','applications/not-an-app/gmail'],
])test(`Gmail proxy rejects ${method} ${path} without forwarding query secrets`,async t=>{
  t.mock.method(global,'fetch',()=>{throw Error('Must not forward this request')})
  const response=await route[method](new Request(`http://127.0.0.1:3000/api/${path}?code=synthetic-code&state=synthetic-state`,{method}),{params:Promise.resolve({path:path.split('/')})})
  assert.equal(response.status,400)
  const text=await response.text()
  assert(!text.includes('synthetic-code')&&!text.includes('synthetic-state'))
})
