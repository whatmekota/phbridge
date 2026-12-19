/**
 * What happens in playhound, for listeners: a numbered ring buffer of the
 * last events, read at once or by long-poll (the host gives a handler 20 s
 * to answer and can't stream, so a listener asks again after each answer).
 * Also the coalescer that keeps intensity to one event a second. No ctx.
 */

export type EventName
  = | 'play' | 'pause' | 'resume' | 'seek' | 'ended' | 'stop'
    | 'edge' | 'edge-end' | 'finish' | 'intensity' | 'heart'
    | 'panic' | 'panic-lifted' | 'motion-stopped' | 'test'

export const EVENT_NAMES: readonly EventName[] = ['play', 'pause', 'resume', 'seek', 'ended', 'stop', 'edge', 'edge-end', 'finish', 'intensity', 'heart', 'panic', 'panic-lifted', 'motion-stopped', 'test']

export interface BridgeEvent {
  /** Counts up from 1 since the bridge started. */
  seq: number
  event: EventName
  /** When, ISO 8601. */
  at: string
  data: Record<string, unknown>
}

/** What a read gives: the events after `since`, the newest seq, and what couldn't be given. */
export interface EventPage {
  seq: number
  events: BridgeEvent[]
  /** Events after `since` that have already left the buffer. */
  missed?: number
  /** `since` was ahead of the newest: playhound or the bridge restarted. The events are everything kept. */
  reset?: true
}

type Timer = ReturnType<typeof setTimeout>

export interface EventLog {
  push: (event: EventName, data?: Record<string, unknown>) => BridgeEvent
  /** The newest seq (0 before any). */
  seq: () => number
  /** At once: what came after `since` (absent: nothing, only the seq), only the names in `only` if given. */
  read: (since: number | undefined, only?: ReadonlySet<string>) => EventPage
  /**
   * The same, but with nothing to give yet waits up to `ms` for it. False
   * when too many are waiting already (`key` limits each address).
   */
  wait: (since: number | undefined, ms: number, only?: ReadonlySet<string>, key?: string) => Promise<EventPage> | false
  /** Answer everyone waiting, now (the plugin is stopping). */
  close: () => void
  waiting: () => number
}

export function createEventLog(o: {
  size?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => Timer
  clearTimer?: (t: Timer) => void
  maxWaiters?: number
  maxWaitersEach?: number
} = {}): EventLog {
  const size = o.size ?? 200
  const now = o.now ?? (() => Date.now())
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = o.clearTimer ?? (t => clearTimeout(t))
  const maxWaiters = o.maxWaiters ?? 32
  const maxEach = o.maxWaitersEach ?? 8
  const ring: BridgeEvent[] = []
  let last = 0
  interface Waiter { since: number | undefined, base: number, only?: ReadonlySet<string>, key: string, timer: Timer, done: (p: EventPage) => void }
  const waiters = new Set<Waiter>()

  function read(since: number | undefined, only?: ReadonlySet<string>): EventPage {
    if (since === undefined)
      return { seq: last, events: [] }
    if (since > last)
      return { seq: last, events: ring.filter(e => !only || only.has(e.event)), reset: true }
    const oldest = ring[0]?.seq ?? last + 1
    const events = ring.filter(e => e.seq > since && (!only || only.has(e.event)))
    const page: EventPage = { seq: last, events }
    // Gone from the buffer: seqs after `since` and before the oldest kept.
    const gone = Math.max(0, oldest - since - 1)
    if (gone > 0)
      page.missed = gone
    return page
  }

  return {
    push(event, data = {}) {
      const e: BridgeEvent = { seq: ++last, event, at: new Date(now()).toISOString(), data }
      ring.push(e)
      if (ring.length > size)
        ring.splice(0, ring.length - size)
      for (const w of [...waiters]) {
        if (w.only && !w.only.has(event))
          continue
        waiters.delete(w)
        clearTimer(w.timer)
        // A listener that came without `since` hears what came after it started waiting.
        w.done(read(w.since ?? w.base, w.only))
      }
      return e
    },
    seq: () => last,
    read,
    wait(since, ms, only, key = '') {
      const first = read(since, only)
      if (first.events.length || first.reset || ms <= 0)
        return Promise.resolve(first)
      if (waiters.size >= maxWaiters || [...waiters].filter(w => w.key === key).length >= maxEach)
        return false
      return new Promise<EventPage>((resolve) => {
        const w: Waiter = {
          since,
          base: last,
          only,
          key,
          timer: setTimer(() => {
            waiters.delete(w)
            resolve(read(w.since ?? w.base, only))
          }, ms),
          done: resolve,
        }
        waiters.add(w)
      })
    },
    close() {
      for (const w of [...waiters]) {
        waiters.delete(w)
        clearTimer(w.timer)
        w.done(read(w.since ?? w.base, w.only))
      }
    },
    waiting: () => waiters.size,
  }
}

/**
 * Pass on at most one value every `ms`: the first at once, then the latest
 * of a burst once `ms` has passed since the last one went. Intensity ramps
 * change many times a second; listeners want where it is, once a second.
 */
export function createCoalescer<T>(ms: number, emit: (v: T) => void, o: {
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => Timer
  clearTimer?: (t: Timer) => void
} = {}) {
  const now = o.now ?? (() => Date.now())
  const setTimer = o.setTimer ?? ((fn, t) => setTimeout(fn, t))
  const clearTimer = o.clearTimer ?? (t => clearTimeout(t))
  let lastAt = Number.NEGATIVE_INFINITY
  let pending: { v: T } | null = null
  let timer: Timer | null = null
  const flush = () => {
    timer = null
    if (!pending)
      return
    const { v } = pending
    pending = null
    lastAt = now()
    emit(v)
  }
  return {
    push(v: T) {
      pending = { v }
      if (timer)
        return
      const wait = lastAt + ms - now()
      if (wait <= 0)
        flush()
      else
        timer = setTimer(flush, wait)
    },
    cancel() {
      if (timer)
        clearTimer(timer)
      timer = null
      pending = null
    },
  }
}

/** Whether a heart reading should go out now: never with `everyS` 0, else once `everyS` has passed since the last one. */
export function heartDue(lastAt: number | null, now: number, everyS: number): boolean {
  if (!(everyS > 0))
    return false
  return lastAt === null || now - lastAt >= everyS * 1000 - 50
}

/** The names a caller asked for (`only=edge,finish`), or undefined for all; unknown names are an error. */
export function namesOf(v: unknown): ReadonlySet<string> | undefined | string {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim()))
    return undefined
  const list = (Array.isArray(v) ? v.map(String) : String(v).split(/[,\s]+/)).map(s => s.trim().toLowerCase()).filter(Boolean)
  const unknown = list.filter(n => !(EVENT_NAMES as readonly string[]).includes(n))
  if (unknown.length)
    return `There's no event called ${unknown.map(u => JSON.stringify(u.slice(0, 20))).join(', ')}. They are: ${EVENT_NAMES.join(', ')}.`
  return new Set(list)
}
