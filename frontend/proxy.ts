import {NextResponse, type NextRequest} from 'next/server'

export function proxy(request: NextRequest) {
  // Validate the browser-facing host before the runtime API proxy connects locally.
  // A rebinding origin must not bootstrap or read the local applicant workspace.
  const host = request.headers.get('host') || ''
  if (!/^(127\.0\.0\.1|localhost):\d{1,5}$/.test(host)) {
    return NextResponse.json({ok: false, error: {code: 'browser_access_denied', message: 'Use the loopback workspace address.'}}, {status: 403})
  }
  const headers = new Headers(request.headers)
  // Never trust a browser-supplied forwarded host, even on otherwise valid requests.
  headers.set('x-forwarded-host', host)
  return NextResponse.next({request: {headers}})
}

export const config = {matcher: '/api/:path*'}
