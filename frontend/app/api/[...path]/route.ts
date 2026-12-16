import {request as httpRequest} from 'node:http'
import {Readable, pipeline} from 'node:stream'

// Read the private backend port at request time; production rewrites freeze it at build time.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const forwardedHeaders = ['accept','content-type','cookie','origin','sec-fetch-site','x-csrf-token','x-action-id','x-document-name','x-document-kind','range','if-range']

// Reviews and writing outlines run through assessments; writing CRUD is local-only.
function waitsForModel(method: string, path: string[]) {
  return method === 'POST' && path.length === 3 && (
    (path[0] === 'chats' && (path[2] === 'actions' || path[2] === 'file-review')) ||
    (path[0] === 'assessments' && path[2] === 'run')
  )
}

function modelResponse(url: URL, request: Request, headers: Headers): Promise<Response> {
  // Native fetch also has transport-level header/body deadlines. Use Node HTTP
  // for model waits, without changing global fetch or retrying a mutation.
  return new Promise((resolve, reject) => {
    const upstream = httpRequest(url, {
      method: request.method, headers: Object.fromEntries(headers),
      signal: request.signal, agent: false, timeout: 0,
    }, incoming => {
      const responseHeaders = new Headers()
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1])
      }
      const status = incoming.statusCode!
      const body = [204, 205, 304].includes(status) ? null :
        Readable.toWeb(incoming) as ReadableStream<Uint8Array>
      if (body === null) incoming.resume()
      resolve(new Response(body, {status, headers: responseHeaders}))
    })
    upstream.on('error', reject)
    if (request.body) {
      pipeline(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream<Uint8Array>),
        upstream, error => {if (error) reject(error)})
    } else upstream.end()
  })
}

function gmailRoute(method:string, path:string[]) {
  if(path[0]==='gmail') {
    if(path.length===1) return method==='GET'
    if(path.length===2) return path[1]==='notifications' ? method==='GET' :
      ['connect','cancel','disconnect','check'].includes(path[1]) && method==='POST'
    return path.length===4 && path[1]==='notifications' && /^[a-f0-9]{64}$/.test(path[2]) &&
      path[3]==='read' && method==='POST'
  }
  if(path[0]!=='applications'||path[2]!=='gmail') return true
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
  if(!uuid.test(path[1])) return false
  if(path.length===3) return method==='GET'
  if(path.length===4) return ['drafts','threads'].includes(path[3]) && method==='POST'
  if(path[3]==='threads') return path.length===5 && (
    (path[4]==='correct' && method==='POST') ||
    (/^[a-zA-Z0-9_-]{1,128}$/.test(path[4]) && method==='DELETE'))
  if(path[3]!=='drafts'||!uuid.test(path[4]||'')) return false
  return path.length===5 ? method==='PUT' : path.length===6 &&
    ['review','approve','revoke','send','reconcile'].includes(path[5]) && method==='POST'
}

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
  // OAuth returns directly to the existing API port, never through Next.
  if(!gmailRoute(request.method,path)) {
    return Response.json({ok:false,error:{code:'invalid_request',message:'Use the direct API OAuth callback.'}},{status:400,headers:{'cache-control':'no-store','referrer-policy':'no-referrer'}})
  }
  const url=new URL(`/api/${path.map(encodeURIComponent).join('/')}`,`http://127.0.0.1:${port}`)
  url.search=new URL(request.url).search
  const headers=new Headers()
  for(const name of forwardedHeaders){const value=request.headers.get(name);if(value!==null)headers.set(name,value)}
  headers.set('x-forwarded-host',request.headers.get('host')||'')
  headers.set('accept-encoding','identity')
  const modelWait = waitsForModel(request.method, path)
  const init:RequestInit & {duplex?:'half'}={method:request.method,headers,redirect:'manual',cache:'no-store',signal:modelWait?request.signal:AbortSignal.any([request.signal,AbortSignal.timeout(300_000)])}
  if(request.method!=='GET'&&request.method!=='HEAD'){init.body=request.body;init.duplex='half'}
  try {
    const response=modelWait ? await modelResponse(url,request,headers) : await fetch(url,init)
    if(response.status>=300&&response.status<400) {
      await response.body?.cancel()
      return Response.json({ok:false,error:{code:'invalid_request',message:'本地 API 不接受重定向。'}},{status:502})
    }
    const responseHeaders=new Headers(response.headers)
    // fetch may decode a body; Node HTTP preserves the backend's content encoding.
    for(const name of ['connection','keep-alive','transfer-encoding','content-length'])responseHeaders.delete(name)
    if(!modelWait)responseHeaders.delete('content-encoding')
    responseHeaders.set('cache-control','no-store')
    return new Response(response.body,{status:response.status,headers:responseHeaders})
  }catch {
    return Response.json({ok:false,error:{code:'outcome_unknown',message:'本地连接中断。先检查已保存记录，再重试同一请求。'}},{status:502})
  }
}

export {proxy as GET,proxy as HEAD,proxy as POST,proxy as PUT,proxy as PATCH,proxy as DELETE,proxy as OPTIONS}
