/**
 * Reading what a caller sent: the query string and the body together, and
 * each value checked, with a plain sentence when it's wrong.
 *
 * Every endpoint takes GET (query parameters, for tools that can only fetch
 * a URL) and POST (a JSON body, or form fields). The body's fields win over
 * the query's. No ctx here.
 */

export type Params = Record<string, unknown>

/** Something the caller got wrong or can't have: becomes `{ ok: false, error }` with this status. */
export class BridgeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const bad = (message: string) => new BridgeError(400, message)

/** The query and the body as one set of parameters, the body's winning. */
export function readParams(query: Record<string, string>, headers: Record<string, string>, body: string): Params {
  const out: Params = { ...query }
  const text = body.trim()
  if (!text)
    return out
  const type = (headers['content-type'] ?? '').toLowerCase()
  if (type.includes('json') || text.startsWith('{') || text.startsWith('[')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    }
    catch (err) {
      throw bad(`The body isn't valid JSON (${err instanceof Error ? err.message : String(err)}).`)
    }
    // A bare list is a pattern's points.
    if (Array.isArray(parsed))
      return { ...out, actions: parsed }
    if (!parsed || typeof parsed !== 'object')
      throw bad('The body must be a JSON object, like {"level": 0.8}.')
    return { ...out, ...(parsed as Params) }
  }
  // Form fields; `curl -d "hello"` sends a form type too, but has no `=`.
  if (/^[\w.-]+=/.test(text) || (type.includes('x-www-form-urlencoded') && text.includes('='))) {
    for (const [k, v] of new URLSearchParams(text))
      out[k] = v
    return out
  }
  // Plain text: the toast's text, for `curl -d "hello" …/notify`.
  if (out.text === undefined)
    out.text = text
  return out
}

/** A value that was given: not absent, not an empty string. */
function given(v: unknown): boolean {
  return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '')
}

/** The first of these names that was given, so `level` and `percent` can stand for each other. */
export function has(p: Params, ...names: string[]): boolean {
  return names.some(n => given(p[n]))
}

/**
 * A number between `min` and `max`, or undefined when it wasn't given.
 * `what` says what it is in the error ("strokes a minute").
 */
export function num(p: Params, name: string, o: { min: number, max: number, what?: string, int?: boolean, required?: boolean }): number | undefined {
  const v = p[name]
  if (!given(v)) {
    if (o.required)
      throw bad(`Give ${name}${o.what ? ` (${o.what})` : ''}, from ${o.min} to ${o.max}.`)
    return undefined
  }
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : Number.NaN
  if (!Number.isFinite(n))
    throw bad(`${name} must be a number, not ${JSON.stringify(typeof v === 'string' ? v.slice(0, 40) : v)}.`)
  if (n < o.min || n > o.max)
    throw bad(`${name} must be from ${o.min} to ${o.max}${o.what ? ` (${o.what})` : ''}, not ${n}.`)
  return o.int ? Math.round(n) : n
}

const TRUE = new Set(['1', 'true', 'yes', 'on'])
const FALSE = new Set(['0', 'false', 'no', 'off'])

/** On or off: true/false, 1/0, yes/no, on/off; a name given with no value (`?loop`) is on. */
export function bool(p: Params, name: string): boolean | undefined {
  const v = p[name]
  if (v === undefined || v === null)
    return undefined
  if (typeof v === 'boolean')
    return v
  if (typeof v === 'number')
    return v !== 0
  const s = String(v).trim().toLowerCase()
  if (s === '' || TRUE.has(s))
    return true
  if (FALSE.has(s))
    return false
  throw bad(`${name} must be true or false, not ${JSON.stringify(String(v).slice(0, 40))}.`)
}

/** Text, trimmed, with control characters taken out; undefined when not given. */
export function str(p: Params, name: string, max: number): string | undefined {
  const v = p[name]
  if (!given(v))
    return undefined
  if (typeof v !== 'string' && typeof v !== 'number')
    throw bad(`${name} must be text.`)
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim()
  if (s.length > max)
    throw bad(`${name} is too long: ${max} characters at most.`)
  return s
}

/** One of a few words. */
export function oneOf<T extends string>(p: Params, name: string, list: readonly T[]): T | undefined {
  const s = str(p, name, 40)
  if (s === undefined)
    return undefined
  const v = s.toLowerCase() as T
  if (!list.includes(v))
    throw bad(`${name} must be one of ${list.join(', ')}, not ${JSON.stringify(s)}.`)
  return v
}

/** A pattern's points, at most this many. */
export const MAX_POINTS = 20_000
/** A pattern lasts an hour at most. */
export const MAX_PATTERN_MS = 3_600_000

/**
 * A pattern's points: `[{ at, pos }]` (as in a .funscript: `at` ms from now,
 * `pos` 0–100), `[[at, pos]]`, a JSON string of either, or `"0:10,500:90"`
 * for a tool that can only fetch a URL. Sorted by `at`.
 */
export function actions(p: Params, name = 'actions'): { at: number, pos: number }[] {
  let v = p[name]
  if (!given(v))
    throw bad(`Give ${name}: points as [{"at": 0, "pos": 10}, {"at": 500, "pos": 90}] (at in ms, pos 0–100), or "0:10,500:90".`)
  if (typeof v === 'string') {
    const s = v.trim()
    if (s.startsWith('[')) {
      try {
        v = JSON.parse(s)
      }
      catch {
        throw bad(`${name} isn't valid JSON.`)
      }
    }
    else {
      v = s.split(/[,;\s]+/).filter(Boolean).map((pair) => {
        const m = /^(-?[\d.]+):(-?[\d.]+)$/.exec(pair)
        if (!m)
          throw bad(`${name}: "${pair.slice(0, 20)}" isn't at:pos (like 500:90).`)
        return { at: Number(m[1]), pos: Number(m[2]) }
      })
    }
  }
  if (!Array.isArray(v))
    throw bad(`${name} must be a list of points.`)
  if (!v.length)
    throw bad(`${name} has no points.`)
  if (v.length > MAX_POINTS)
    throw bad(`${name} has ${v.length} points: ${MAX_POINTS} at most.`)
  const out = v.map((a: unknown, i: number) => {
    const at = Array.isArray(a) ? a[0] : (a as { at?: unknown })?.at
    const pos = Array.isArray(a) ? a[1] : (a as { pos?: unknown })?.pos
    const atN = typeof at === 'string' ? Number(at) : at
    const posN = typeof pos === 'string' ? Number(pos) : pos
    if (typeof atN !== 'number' || !Number.isFinite(atN) || atN < 0 || atN > MAX_PATTERN_MS)
      throw bad(`Point ${i + 1}: at must be ms from now, 0 to ${MAX_PATTERN_MS}.`)
    if (typeof posN !== 'number' || !Number.isFinite(posN) || posN < 0 || posN > 100)
      throw bad(`Point ${i + 1}: pos must be from 0 (bottom) to 100 (top).`)
    return { at: Math.round(atN), pos: posN }
  })
  return out.sort((a, b) => a.at - b.at)
}

/** The path as a route name: decoded, lower case, no trailing slash ("/" for the root). */
export function routeOf(path: string): string {
  const parts = path.split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s)
    }
    catch {
      return s
    }
  })
  return `/${parts.join('/').toLowerCase()}`
}

/** What was asked, for the activity list: "/pulse ms=1500 spm=140", without the token. */
export function describeCall(route: string, p: Params): string {
  const bits: string[] = []
  for (const [k, v] of Object.entries(p)) {
    if (k === 'token' || k === 'from' || v === undefined || v === null)
      continue
    let s: string
    if (k === 'actions' && Array.isArray(v))
      s = `${v.length} points`
    else if (typeof v === 'object')
      s = '…'
    else
      s = String(v)
    bits.push(`${k}=${s.length > 30 ? `${s.slice(0, 29)}…` : s}`)
    if (bits.length >= 5)
      break
  }
  return [route, ...bits].join(' ')
}
