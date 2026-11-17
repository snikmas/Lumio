// Read the private backend port at request time; production rewrites freeze it at build time.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const forwardedHeaders = ['accept','content-type','cookie','origin','sec-fetch-site','x-csrf-token','x-action-id','x-document-name','x-document-kind','range','if-range']

async function proxy(request: Request, context: {params:Promise<{path:string[]}>}) {
  const port=process.env.JINGDONG_BACKEND_PORT||'8769'
  if(!/^\d+$/.test(port)||Number(port)<1024||Number(port)>65535) {
    return Response.json({ok:false,error:{code:'connection_failed',message:'本地服务端口配置无效。'}},{status:503})
  }
  const {path}=await context.params
  // Re-encode each segment: user-controlled paths can never select another host.
  if(path.some(segment=>segment==='.'||segment==='..'||segment.includes('/')||segment.includes('\\'))) {
    return Response.json({ok:false,error:{code:'invalid_request',message:'无效的本地 API 路径。'}},{status:400})
  }
  const url=new URL(`/api/${path.map(encodeURIComponent).join('/')}`,`http://127.0.0.1:${port}`)
  url.search=new URL(request.url).search
  const headers=new Headers()
  for(const name of forwardedHeaders){const value=request.headers.get(name);if(value!==null)headers.set(name,value)}
  headers.set('x-forwarded-host',request.headers.get('host')||'')
  headers.set('accept-encoding','identity')
  const init:RequestInit & {duplex?:'half'}={method:request.method,headers,redirect:'manual',cache:'no-store',signal:AbortSignal.any([request.signal,AbortSignal.timeout(300_000)])}
  if(request.method!=='GET'&&request.method!=='HEAD'){init.body=request.body;init.duplex='half'}
  try {
    const response=await fetch(url,init)
    if(response.status>=300&&response.status<400) {
      await response.body?.cancel()
      return Response.json({ok:false,error:{code:'invalid_request',message:'本地 API 不接受重定向。'}},{status:502})
    }
    const responseHeaders=new Headers(response.headers)
    // fetch may decode a body; never forward a stale transport length/encoding.
    for(const name of ['connection','keep-alive','transfer-encoding','content-length','content-encoding'])responseHeaders.delete(name)
    responseHeaders.set('cache-control','no-store')
    return new Response(response.body,{status:response.status,headers:responseHeaders})
  }catch {
    return Response.json({ok:false,error:{code:'outcome_unknown',message:'本地连接中断。先检查已保存记录，再重试同一请求。'}},{status:502})
  }
}

export {proxy as GET,proxy as HEAD,proxy as POST,proxy as PUT,proxy as PATCH,proxy as DELETE,proxy as OPTIONS}
