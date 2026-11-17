// Run after `pnpm build`: node --test tests/runtime-proxy.integration.cjs
// Own synthetic HTTP backends only; no applicant workspace or model calls.
const assert=require('node:assert/strict')
const {test}=require('node:test')
const {createServer,request:rawRequest}=require('node:http')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const {setTimeout:delay}=require('node:timers/promises')
const path=require('node:path')
const fs=require('node:fs')
const root=path.resolve(__dirname,'..')

async function listening(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port}
async function close(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
async function freePort(){const server=createServer();const port=await listening(server);await close(server);return port}
async function start(port,backendPort){
 const child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(port)],{cwd:root,env:{...process.env,NEXT_TELEMETRY_DISABLED:'1',JINGDONG_NEXT_DIST_DIR:'.next',JINGDONG_BACKEND_PORT:String(backendPort)},stdio:['ignore','pipe','pipe']})
 let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output=(output+chunk).slice(-4000))
 try{
  for(let i=0;i<100;i++){
   if(child.exitCode!==null)throw Error(`Production frontend exited: ${output}`)
   try{const response=await fetch(`http://127.0.0.1:${port}/api/probe`,{signal:AbortSignal.timeout(500)});if(response.ok)return child}catch{}
   await delay(100)
  }
  throw Error(`Production frontend did not become ready: ${output}`)
 }catch(error){await stop(child);throw error}
}
async function stop(child){
 if(child.exitCode!==null||child.signalCode!==null)return
 const exited=once(child,'exit');child.kill('SIGTERM')
 const timer=setTimeout(()=>{if(child.exitCode===null)child.kill('SIGKILL')},3000)
 try{await exited}finally{clearTimeout(timer)}
}

test('one production build uses each runtime backend port and preserves the browser boundary',{timeout:45000},async()=>{
 assert(fs.existsSync(path.join(root,'.next/BUILD_ID')),'Build the frontend before this integration test')
 const servers=[],children=[],visits={A:0,B:0}
 try{
  for(const label of ['A','B']){
   const server=createServer(async(req,res)=>{
    visits[label]++
    const chunks=[];for await(const chunk of req)chunks.push(chunk)
    const body=Buffer.concat(chunks)
    if(req.url==='/api/redirect'){res.writeHead(307,{location:'https://example.invalid/never-follow'});res.end();return}
    if(req.url==='/api/documents'){res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment; filename="synthetic.bin"'});res.end(body);return}
    res.writeHead(200,{'content-type':'application/json','set-cookie':`synthetic_${label}=fixture; HttpOnly; SameSite=Strict; Path=/`})
    res.end(JSON.stringify({label,url:req.url,origin:req.headers.origin,csrf:req.headers['x-csrf-token'],forwardedHost:req.headers['x-forwarded-host']}))
   })
   const backendPort=await listening(server);servers.push(server)
   const port=await freePort(),base=`http://127.0.0.1:${port}`
   const child=await start(port,backendPort);children.push(child)
   const response=await fetch(`${base}/api/probe?scope=synthetic`,{headers:{Origin:base,'X-CSRF-Token':'synthetic-test-value','X-Forwarded-Host':'attacker.invalid'}})
   assert.equal(response.status,200)
   assert.deepEqual(await response.json(),{label,url:'/api/probe?scope=synthetic',origin:base,csrf:'synthetic-test-value',forwardedHost:`127.0.0.1:${port}`})
   assert(response.headers.get('set-cookie').startsWith(`synthetic_${label}=`))
   const binary=Buffer.from([0,255,17,32,128,10])
   const upload=await fetch(`${base}/api/documents`,{method:'POST',headers:{Origin:base,'Content-Type':'application/octet-stream'},body:binary})
   assert.deepEqual(Buffer.from(await upload.arrayBuffer()),binary)
   assert(upload.headers.get('content-disposition').includes('synthetic.bin'))
   assert.equal((await fetch(`${base}/api/redirect`)).status,502)
   const badHostStatus=await new Promise((resolve,reject)=>{const req=rawRequest(`${base}/api/probe`,{headers:{Host:'attacker.invalid'}},res=>{res.resume();resolve(res.statusCode)});req.on('error',reject);req.end()})
   assert.equal(badHostStatus,403)
   await stop(child)
  }
  assert(visits.A>0&&visits.B>0)
 }finally{
  for(const child of children)await stop(child)
  for(const server of servers)await close(server)
 }
})
