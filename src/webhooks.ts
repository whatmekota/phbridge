/**
 * Events out to webhook URLs: a POST of JSON to each, in order, with a
 * short timeout. A failure is tried once more, never again; a URL that
 * keeps failing rests for a minute so a dead one doesn't pile up a queue.
 * No ctx: the sender is given `fetch`.
 */

import type { BridgeEvent, EventName } from './events'

/** The switches in the settings, and the events each lets out. Heart rate has its own setting; `test` always goes. */
export const HOOK_GROUPS = {
  hookPlayback: ['play', 'pause', 'resume', 'seek', 'ended', 'stop'],
  hookSession: ['edge', 'edge-end', 'finish'],
  hookIntensity: ['intensity'],
  hookSafety: ['panic', 'panic-lifted', 'motion-stopped'],
} as const satisfies Record<string, readonly EventName[]>

export type HookGroup = keyof typeof HOOK_GROUPS

/** The events that go out with these switches on (and heart rate when it's sent at all). */
export function hookedEvents(on: Partial<Record<HookGroup, boolean>>, heart: boolean): Set<EventName> {
  const out = new Set<EventName>(['test'])
  for (const [g, names] of Object.entries(HOOK_GROUPS) as [HookGroup, readonly EventName[]][]) {
    if (on[g])
      names.forEach(n => out.add(n))
  }
  if (heart)
    out.add('heart')
  return out
}

export const MAX_HOOKS = 10

/** The URLs in the settings' text, one a line; blank lines and `#` comments are skipped. What's wrong is said line by line. */
export function parseUrls(text: string): { urls: string[], problems: string[] } {
  const urls: string[] = []
  const problems: string[] = []
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#'))
      return
    let u: URL
    try {
      u = new URL(line)
    }
    catch {
      problems.push(`Line ${i + 1} isn't an address.`)
      return
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      problems.push(`Line ${i + 1}: only http and https addresses.`)
      return
    }
    if (urls.includes(u.href))
      return
    if (urls.length >= MAX_HOOKS) {
      problems.push(`Line ${i + 1}: ${MAX_HOOKS} addresses at most.`)
      return
    }
    urls.push(u.href)
  })
  return { urls, problems }
}

/** What each webhook gets: `{ event, at, seq, data }`. */
export function payloadOf(e: BridgeEvent): string {
  return JSON.stringify({ event: e.event, at: e.at, seq: e.seq, data: e.data })
}

export const SECRET_HEADER = 'X-Playhound-Secret'

/** The request for one event. */
export function requestOf(e: BridgeEvent, secret: string): RequestInit & { headers: Record<string, string> } {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Playhound-Event': e.event }
  if (secret)
    headers[SECRET_HEADER] = secret
  return { method: 'POST', headers, body: payloadOf(e) }
}

/** A URL's last answer, for the panel. */
export interface HookResult {
  url: string
  at: number
  event: string
  ok: boolean
  status?: number
  error?: string
  ms: number
  /** Events left out since the last one that went: a full queue, or resting after failures. */
  dropped: number
  /** Resting until then (ms) after failing again and again. */
  restingUntil?: number
}

type Timer = ReturnType<typeof setTimeout>

/** Statuses worth one more try: the server was busy or broken, not refusing what was sent. */
const retryable = (status: number) => status === 408 || status === 429 || status >= 500

export interface Webhooks {
  /** The URLs and secret to use from now on. A URL no longer listed loses its queue. */
  configure: (urls: string[], secret: string) => void
  /** Queue an event for every URL. */
  send: (e: BridgeEvent) => void
  /** Send one event to every URL now, past any rest, and say how each answered. */
  test: (e: BridgeEvent) => Promise<HookResult[]>
  results: () => HookResult[]
  close: () => void
}

export function createWebhooks(o: {
  fetch: (url: string, init: RequestInit) => Promise<{ ok: boolean, status: number }>
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => Timer
  clearTimer?: (t: Timer) => void
  timeoutMs?: number
  retryMs?: number
  /** A URL rests after this many events failed in a row. */
  failLimit?: number
  restMs?: number
  maxQueue?: number
  onResult?: (r: HookResult) => void
}): Webhooks {
  const now = o.now ?? (() => Date.now())
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = o.clearTimer ?? (t => clearTimeout(t))
  const timeoutMs = o.timeoutMs ?? 5000
  const retryMs = o.retryMs ?? 2000
  const failLimit = o.failLimit ?? 3
  const restMs = o.restMs ?? 60_000
  const maxQueue = o.maxQueue ?? 50

  interface Target {
    url: string
    queue: BridgeEvent[]
    busy: boolean
    fails: number
    restingUntil: number
    dropped: number
    last: HookResult | null
  }
  const targets = new Map<string, Target>()
  let secret = ''
  let closed = false

  const sleep = (ms: number) => new Promise<void>(resolve => setTimer(resolve, ms))

  /** One POST with the timeout: the status, or why it failed. */
  async function post(url: string, e: BridgeEvent): Promise<{ ok: boolean, status?: number, error?: string }> {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    let timedOut = false
    let timer: Timer | undefined
    // Aborts the request, and stops waiting even if the abort isn't heard.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimer(() => {
        timedOut = true
        ctl?.abort()
        reject(new Error('timeout'))
      }, timeoutMs)
    })
    try {
      const r = await Promise.race([o.fetch(url, { ...requestOf(e, secret), signal: ctl?.signal }), timeout])
      return r.ok ? { ok: true, status: r.status } : { ok: false, status: r.status, error: `It answered ${r.status}` }
    }
    catch (err) {
      return { ok: false, error: timedOut ? `No answer in ${Math.round(timeoutMs / 1000)} s` : `Couldn't reach it (${err instanceof Error ? err.message : String(err)})` }
    }
    finally {
      if (timer !== undefined)
        clearTimer(timer)
    }
  }

  /** Send one event to one target: once, and once more if that failed in a way worth retrying. */
  async function deliver(t: Target, e: BridgeEvent): Promise<HookResult> {
    const started = now()
    let r = await post(t.url, e)
    if (!r.ok && (r.status === undefined || retryable(r.status)) && !closed) {
      await sleep(retryMs)
      if (!closed)
        r = await post(t.url, e)
    }
    t.fails = r.ok ? 0 : t.fails + 1
    if (t.fails >= failLimit)
      t.restingUntil = now() + restMs
    const result: HookResult = { url: t.url, at: now(), event: e.event, ok: r.ok, status: r.status, error: r.error, ms: now() - started, dropped: t.dropped }
    if (t.restingUntil > now())
      result.restingUntil = t.restingUntil
    t.dropped = 0
    t.last = result
    o.onResult?.(result)
    return result
  }

  async function pump(t: Target) {
    if (t.busy)
      return
    t.busy = true
    try {
      while (!closed && targets.get(t.url) === t && t.queue.length) {
        const e = t.queue.shift()!
        if (t.restingUntil > now()) {
          t.dropped++
          continue
        }
        if (t.restingUntil) {
          // The rest is over: a fresh start.
          t.restingUntil = 0
          t.fails = 0
        }
        await deliver(t, e)
      }
    }
    finally {
      t.busy = false
    }
  }

  return {
    configure(urls, s) {
      secret = s
      for (const u of [...targets.keys()]) {
        if (!urls.includes(u))
          targets.delete(u)
      }
      for (const u of urls) {
        if (!targets.has(u))
          targets.set(u, { url: u, queue: [], busy: false, fails: 0, restingUntil: 0, dropped: 0, last: null })
      }
    },
    send(e) {
      if (closed)
        return
      for (const t of targets.values()) {
        t.queue.push(e)
        if (t.queue.length > maxQueue) {
          t.dropped += t.queue.length - maxQueue
          t.queue.splice(0, t.queue.length - maxQueue)
        }
        void pump(t)
      }
    },
    async test(e) {
      const list = [...targets.values()]
      return Promise.all(list.map((t) => {
        t.restingUntil = 0
        t.fails = 0
        return deliver(t, e)
      }))
    },
    results: () => [...targets.values()].map(t => t.last ?? { url: t.url, at: 0, event: '', ok: true, ms: 0, dropped: t.dropped }),
    close() {
      closed = true
      targets.clear()
    },
  }
}
