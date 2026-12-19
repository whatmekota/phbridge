/**
 * One request, from the LAN server to an answer: CORS, the method, the rate
 * limit, where it comes from, the token, the user's switches, panic, then
 * the endpoint. Every answer is JSON, `{ ok: true, … }` or
 * `{ ok: false, error }` with a fitting status. The endpoints themselves
 * are given (src/routes.ts builds them on ctx), so this stays testable.
 */

import type { RateLimiter } from './ratelimit'
import type { HttpRequest, HttpResponse } from './types'
import { callerLabel, callerName, plainAddress, refuseFrom, sameToken, tokenOf, WHERE_TO_SWITCH } from './access'
import { BridgeError, describeCall, readParams, routeOf } from './params'

export type Params = Record<string, unknown>

/** What callers may do, each behind a switch in the settings. */
export type Area = 'session' | 'playback' | 'motion'
export const AREA_NAMES: Record<Area, string> = { session: 'Edges and intensity', playback: 'Playback', motion: 'Motion' }

export interface Caller {
  /** IPv4 as plain digits. */
  address: string
  /** What it calls itself, or what its User-Agent says. */
  name: string | null
  /** For people: "Home Assistant (192.168.1.5)". */
  label: string
}

/** An endpoint's answer: `ok` is added (true below 400). */
export interface Answer {
  status?: number
  body?: Record<string, unknown>
}

export interface Route {
  /** Lower case, no trailing slash: "/intensity/nudge". */
  path: string
  area?: Area
  /** It changes something: listed in the activity, refused during panic. */
  changes?: boolean
  /** Goes on during a panic anyway (a toast). */
  duringPanic?: boolean
  /** Parameters, for the list in the panel: "level=0.8 or percent=80". */
  args?: string
  /** What it does, a few words. */
  doc: string
  run: (params: Params, caller: Caller) => Answer | Promise<Answer>
}

/** One call, for the activity list and the first-contact toast. */
export interface CallRecord {
  at: number
  caller: Caller
  route: string
  /** "/pulse ms=1500 spm=140" */
  what: string
  status: number
  ok: boolean
  /** The error, the note, or "OK". */
  result: string
  changes: boolean
  /** Turned away before reaching the endpoint: no token, not allowed, too many. */
  refused: boolean
  /** It had the right token. */
  authed: boolean
}

export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, X-Token, X-Caller, Content-Type',
  'Access-Control-Max-Age': '600',
}

export const NEEDS_TOKEN = 'This needs the token: add ?token=…, or send it as Authorization: Bearer … or X-Token. It\'s in playhound\'s Event bridge panel.'
export const WRONG_TOKEN = 'That token is wrong. Copy it again from playhound\'s Event bridge panel (making a new one there stops the old one working).'

function answer(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): HttpResponse {
  return {
    status,
    headers: { ...CORS, 'Cache-Control': 'no-store', ...extra },
    json: status < 400 ? { ok: true, ...body } : { ok: false, ...body },
  }
}

export function createHandler(o: {
  routes: Route[]
  /** What `/` says to anyone, without the token. */
  info: () => Record<string, unknown>
  localOnly: () => boolean
  areas: () => Record<Area, boolean>
  token: () => string | null
  panicked: () => boolean
  limiter: RateLimiter
  now?: () => number
  onCall?: (r: CallRecord) => void
}) {
  const now = o.now ?? (() => Date.now())
  const routes = new Map(o.routes.map(r => [r.path, r]))

  return async function handle(req: HttpRequest): Promise<HttpResponse> {
    const method = (req.method || 'GET').toUpperCase()
    const route = routeOf(req.path || '/')
    const address = plainAddress(req.remote)
    const headers = req.headers ?? {}

    // A browser asks before sending a token in a header: say yes to the asking.
    if (method === 'OPTIONS') {
      const pna: Record<string, string> = headers['access-control-request-private-network'] ? { 'Access-Control-Allow-Private-Network': 'true' } : {}
      return { status: 204, headers: { ...CORS, ...pna }, body: '' }
    }

    let params: Params = { ...req.query }
    let caller: Caller = { address, name: callerName(headers, params), label: callerLabel(callerName(headers, params), req.remote) }
    const r = routes.get(route)
    let authed = false
    const record = (res: HttpResponse, refused: boolean) => {
      const status = res.status ?? 200
      const j = res.json as { error?: string, note?: string } | undefined
      o.onCall?.({
        at: now(),
        caller,
        route,
        what: describeCall(route, params),
        status,
        ok: status < 400,
        result: j?.error ?? j?.note ?? 'OK',
        changes: !!r?.changes,
        refused,
        authed,
      })
      return res
    }

    if (method !== 'GET' && method !== 'POST')
      return record(answer(405, { error: `Use GET or POST, not ${method}.` }, { Allow: 'GET, POST, OPTIONS' }), true)

    const limited = o.limiter.take(address || '?')
    if (!limited.ok)
      return record(answer(429, { error: `Too many requests from ${address || 'this caller'}: slow down and try again in ${limited.retryAfterS} s.` }, { 'Retry-After': String(limited.retryAfterS) }), true)

    const away = refuseFrom(req.remote, o.localOnly())
    if (away)
      return record(answer(403, { error: away }), true)

    // The body may carry the token too; a body that can't be read waits until the token is known.
    let parseError: BridgeError | null = null
    try {
      params = readParams(req.query ?? {}, headers, typeof req.text === 'function' ? req.text() : '')
    }
    catch (err) {
      parseError = err instanceof BridgeError ? err : new BridgeError(400, 'The body couldn\'t be read.')
    }
    const name = callerName(headers, params)
    caller = { address, name, label: callerLabel(name, req.remote) }

    const given = tokenOf(headers, params)
    if (route === '/' && !given)
      return answer(200, o.info())
    if (!sameToken(given, o.token()))
      return record(answer(401, { error: given ? WRONG_TOKEN : NEEDS_TOKEN }, { 'WWW-Authenticate': 'Bearer realm="playhound event bridge"' }), true)
    authed = true

    if (!r)
      return record(answer(404, { error: `There's no ${route} here. GET / with the token lists what there is.` }), true)
    if (r.area && !o.areas()[r.area])
      return record(answer(403, { error: `${AREA_NAMES[r.area]} is switched off for callers. The user can switch it on in ${WHERE_TO_SWITCH}.` }), true)
    if (r.changes && !r.duringPanic && o.panicked())
      return record(answer(423, { error: 'playhound is in panic: nothing changes until the user lifts it (Esc again).' }), true)
    if (parseError)
      return record(answer(parseError.status, { error: parseError.message }), false)

    try {
      const a = await r.run(params, caller)
      return record(answer(a.status ?? 200, a.body ?? {}), false)
    }
    catch (err) {
      if (err instanceof BridgeError)
        return record(answer(err.status, { error: err.message }), false)
      return record(answer(500, { error: `Something went wrong in the event bridge: ${err instanceof Error ? err.message : String(err)}` }), false)
    }
  }
}
