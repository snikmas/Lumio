// Exercise the actual Next proxy for the new paths without a bound port or app server.
const assert = require('node:assert/strict')
const {test} = require('node:test')
require('./component-loader.cjs')
const route = require('../app/api/[...path]/route.ts')

for(const [method,path] of [
  ['GET','portal-pilot/route'], ['POST','portal-pilot/applications'],
  ['GET','applications/synthetic/portal-preparation'], ['POST','applications/synthetic/portal-preparation'],
])test(`${method} ${path} preserves fixed loopback routing, CSRF and exact request without retries`,async t=>{
  const calls=[]
  t.mock.method(global,'fetch',async(url,init)=>{
    calls.push({url,init})
    assert.equal(url.hostname,'127.0.0.1')
    assert.equal(url.pathname,`/api/${path}`)
    assert.equal(init.redirect,'manual')
    assert.equal(init.headers.get('origin'),'http://localhost')
    assert.equal(init.headers.get('x-csrf-token'),'synthetic-proof')
    assert.equal(init.headers.get('x-forwarded-host'),'localhost')
    if(method==='POST')assert.equal(await new Response(init.body).text(),'{"action_id":"synthetic-exact-operation"}')
    return Response.json({ok:true,data:{institution_confirmed:false}})
  })
  const request=new Request(`http://localhost/api/${path}`,{method,
    headers:{host:'localhost',origin:'http://localhost','x-csrf-token':'synthetic-proof','x-forwarded-host':'attacker.invalid'},
    ...(method==='POST'?{body:'{"action_id":"synthetic-exact-operation"}'}:{})})
  const response=await route[method](request,{params:Promise.resolve({path:path.split('/')})})
  assert.equal(response.status,200)
  assert.equal((await response.json()).data.institution_confirmed,false)
  assert.equal(calls.length,1)
})

test('new route connection loss remains outcome_unknown without replay',async t=>{
  let calls=0
  t.mock.method(global,'fetch',async()=>{calls++;throw Error('synthetic-sensitive-detail')})
  const response=await route.POST(new Request('http://localhost/api/portal-pilot/applications',{method:'POST',body:'{}'}),{params:Promise.resolve({path:['portal-pilot','applications']})})
  assert.equal(response.status,502)
  const text=await response.text()
  assert(text.includes('outcome_unknown'))
  assert(!text.includes('synthetic-sensitive-detail'))
  assert.equal(calls,1)
})
