/**
 * Telling what happened in the player from what it looks like now and a
 * moment ago: a new video, a pause, a seek. playhound says when what plays
 * or whether it plays changes, but not when it seeks, so the bridge also
 * looks twice a second and a jump in time that playing can't explain is a
 * seek. No ctx.
 */

import type { EventName } from './events'

export interface PlayerView {
  /** The library id (the file name), or null with nothing loaded. */
  id: string | null
  playing: boolean
  /** Seconds. */
  time: number
  /** Seconds; 0 until known. */
  duration: number
  rate: number
  hasScript: boolean
}

export interface Happened { event: EventName, data: Record<string, unknown> }

/** A new video is told once its length is known, or after this long without it. */
export const PLAY_WAIT_MS = 1500

const round = (n: number) => Math.round(n * 100) / 100

/** The name without its extension, for `title`. */
export function titleOf(id: string): string {
  const name = id.includes(':') && !/^[a-z]:[\\/]/i.test(id) ? id.slice(id.indexOf(':') + 1) : id
  return name.replace(/\.[a-z0-9]{2,5}$/i, '')
}

export function createPlayerWatch(o: { now?: () => number, title?: (id: string) => string | undefined } = {}) {
  const now = o.now ?? (() => Date.now())
  let prev: PlayerView | null = null
  let prevAt = 0
  /** A new video whose `play` waits for its length. */
  let pending: { id: string, since: number } | null = null
  /** A seek the bridge made itself (it says so with its own event). */
  let ownSeekUntil = 0

  function playEvent(v: PlayerView): Happened {
    return { event: 'play', data: { id: v.id, title: o.title?.(v.id!) ?? titleOf(v.id!), duration: round(v.duration), playing: v.playing, hasScript: v.hasScript } }
  }

  return {
    /** The bridge seeks: don't report it again as a jump. */
    ownSeek(ms = 1500) {
      ownSeekUntil = now() + ms
    },
    /** What changed since the last look. The first look only sets the start. */
    update(v: PlayerView): Happened[] {
      const t = now()
      const out: Happened[] = []
      const p = prev
      const elapsed = t - prevAt
      prev = { ...v }
      prevAt = t
      if (!p) {
        if (v.id)
          pending = null
        return out
      }
      if (v.id !== p.id) {
        if (pending && pending.id !== v.id)
          pending = null
        if (v.id)
          pending = { id: v.id, since: t }
        else
          out.push({ event: 'stop', data: { id: p.id } })
      }
      else if (v.id) {
        if (v.playing !== p.playing && !(pending && pending.id === v.id))
          out.push({ event: v.playing ? 'resume' : 'pause', data: { id: v.id, time: round(v.time) } })
        // Where playing would have taken it; a jump past that is a seek.
        const expected = p.time + (p.playing ? (elapsed / 1000) * p.rate : 0)
        const slack = 1.5 + (p.playing || v.playing ? (elapsed / 1000) * Math.max(1, p.rate) * 0.5 : 0)
        if (Math.abs(v.time - expected) > slack && t > ownSeekUntil && !(pending && pending.id === v.id))
          out.push({ event: 'seek', data: { id: v.id, from: round(expected), to: round(v.time) } })
      }
      if (pending && pending.id === v.id && (v.duration > 0 || t - pending.since >= PLAY_WAIT_MS)) {
        pending = null
        out.push(playEvent(v))
      }
      return out
    },
  }
}

type EdgePhase = 'idle' | 'falling' | 'holding' | 'rebuilding'

/** `edge-end` when an edge is over: back to idle from any other phase. */
export function edgeEnded(prev: EdgePhase | null, next: EdgePhase): boolean {
  return prev !== null && prev !== 'idle' && next === 'idle'
}
