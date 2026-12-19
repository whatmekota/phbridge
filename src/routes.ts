/**
 * The endpoints, on ctx. Each reads its parameters (src/params.ts), does
 * one thing through playhound's API, and says what came of it. The checks
 * before them (token, switches, panic) are src/handler.ts's.
 */

import type { EventLog } from './events'
import type { Area, Caller, Params, Route } from './handler'
import type { Motion, Shape } from './motion'
import type { LibraryVideo, MotionReadout, PluginContext } from './types'
import { namesOf } from './events'
import { clampKnob, knobAnswer, KNOB_MAX, KNOB_MIN, nudgeBase } from './knob'
import { SHAPES } from './motion'
import { actions, bool, BridgeError, has, num, oneOf, str } from './params'
import { titleOf } from './watch'

export interface RouteDeps {
  ctx: PluginContext
  motion: Motion
  events: EventLog
  areas: () => Record<Area, boolean>
  localOnly: () => boolean
  /** The library, kept until it changes. */
  library: () => Promise<LibraryVideo[]>
  /** The bridge's last knob move, for nudges while the knob is on its way. */
  ramp: { get: () => { from: number, to: number } | null, set: (r: { from: number, to: number } | null) => void }
  /** The bridge is about to call an edge for this caller. */
  edgeBy: (label: string) => void
  /** The bridge seeks: tell listeners itself, and don't report the jump again. */
  seeked: (from: number, to: number, label: string) => void
  /** Whether the manifest asked for heart rate. */
  heart: boolean
}

/** The longest a long-poll waits, under the host's 20 s for an answer. */
export const MAX_WAIT_S = 15

const round = (n: number) => Math.round(n * 100) / 100

/** Sentences about the motion that the caller should know: a ceiling, a script, no device. */
function motionNotes(r: MotionReadout, spm?: number): string | undefined {
  const notes: string[] = []
  if (spm !== undefined && spm > r.maxSpm)
    notes.push(`Capped at your speed ceiling, ${Math.round(r.maxSpm)} strokes a minute.`)
  if (r.scriptDriving)
    notes.push('A script is playing and drives the stroke: this takes over when it stops.')
  if (!r.device)
    notes.push('No device is connected in playhound, so nothing moves yet.')
  return notes.length ? notes.join(' ') : undefined
}

const nothingLoaded = () => new BridgeError(409, 'Nothing is loaded in playhound\'s player.')

export function buildRoutes(d: RouteDeps): Route[] {
  const { ctx, motion } = d

  function playing() {
    const s = ctx.player.state()
    if (!s.title)
      return null
    return {
      id: s.title,
      title: titleOf(s.title),
      playing: s.playing,
      time: round(ctx.player.clock()),
      duration: round(s.duration),
      rate: s.rate,
      hasScript: s.hasScript,
    }
  }

  function knob() {
    const e = ctx.session.edgeState()
    return { level: round(ctx.session.intensity.get()), effective: round(e.effective), limit: round(ctx.session.intensity.max()) }
  }

  /** Move the knob and remember it, for nudges. */
  function setKnob(want: number) {
    const from = ctx.session.intensity.get()
    const to = ctx.session.intensity.set(want)
    d.ramp.set({ from, to })
    return knobAnswer(want, to, ctx.session.intensity.max())
  }

  async function findVideo(p: Params): Promise<{ id?: string, fingerprint?: string }> {
    const id = str(p, 'id', 1000)
    const fingerprint = str(p, 'fingerprint', 200)
    const title = str(p, 'title', 300)
    if (id || fingerprint)
      return { id, fingerprint }
    if (!title)
      throw new BridgeError(400, 'Give id (from /library), fingerprint, or title.')
    const want = title.toLowerCase()
    const all = await d.library()
    const exact = all.filter(v => v.title.toLowerCase() === want || v.id.toLowerCase() === want)
    const some = exact.length ? exact : all.filter(v => v.title.toLowerCase().includes(want))
    if (!some.length)
      throw new BridgeError(404, `No video in the library has "${title}" in its title.`)
    if (some.length > 1)
      throw new BridgeError(400, `${some.length} videos have "${title}" in their title (${some.slice(0, 5).map(v => v.title).join('; ')}${some.length > 5 ? '; …' : ''}). Give more of it, or the id from /library.`)
    return { id: some[0].id }
  }

  const list: Route[] = [
    {
      path: '/state',
      doc: 'What plays, the knob, the edge, heart rate, the motion, panic',
      run: () => {
        const r = ctx.motion.readout()
        const e = ctx.session.edgeState()
        const h = d.heart ? ctx.heart.reading() : null
        return {
          body: {
            player: playing(),
            intensity: knob(),
            edge: { enabled: e.enabled !== false, phase: e.phase, remainingSec: round(e.remainingSec) },
            heart: h ? { bpm: Math.round(h.bpm), baseline: h.baseline, arousal: round(h.arousal), source: h.source } : null,
            motion: { device: r.device, spm: Math.round(r.spm), depth: round(r.depth), pos: round(r.pos), maxSpm: Math.round(r.maxSpm), scriptDriving: r.scriptDriving, bridge: motion.mode() },
            panic: ctx.safety.panicked(),
            allowed: d.areas(),
            onlyThisComputer: d.localOnly(),
          },
        }
      },
    },
    {
      path: '/events',
      args: 'since=<seq> wait=<s, up to 15> only=<names>',
      doc: 'What happened: at once, or waits for the next',
      run: async (p, caller) => {
        const since = num(p, 'since', { min: 0, max: 1e15, int: true })
        const wait = Math.min(MAX_WAIT_S, num(p, 'wait', { min: 0, max: 3600 }) ?? 0)
        const only = namesOf(p.only)
        if (typeof only === 'string')
          throw new BridgeError(400, only)
        const page = await (d.events.wait(since, wait * 1000, only, caller.address) || Promise.resolve({ ...d.events.read(since, only), note: 'Too many are waiting at once: this answered at once.' }))
        return { body: { ...page } }
      },
    },
    {
      path: '/notify',
      args: 'text=… tone=info|success|error',
      doc: 'A toast in playhound',
      changes: true,
      duringPanic: true,
      run: (p, caller: Caller) => {
        const text = str(p, 'text', 200) ?? str(p, 'message', 200)
        if (!text)
          throw new BridgeError(400, 'Give text, the words to show.')
        const tone = oneOf(p, 'tone', ['info', 'success', 'error'] as const)
        ctx.ui.toast(text, { tone, detail: `From ${caller.label}, through Event bridge` })
        return { body: {} }
      },
    },

    // ─── Edges and intensity ───────────────────────────────────────────
    {
      path: '/edge',
      area: 'session',
      changes: true,
      doc: 'Call an edge',
      run: (_p, caller) => {
        if (ctx.session.edgeState().enabled === false)
          throw new BridgeError(409, 'Edges are off in playhound (Settings → Edges), so there is no edge to call.')
        d.edgeBy(caller.label)
        ctx.session.edge()
        const e = ctx.session.edgeState()
        return { body: { phase: e.phase, remainingSec: round(e.remainingSec) } }
      },
    },
    {
      path: '/edge/end',
      area: 'session',
      changes: true,
      doc: 'End the edge\'s hold early',
      run: () => {
        if (ctx.session.edgeState().phase === 'idle')
          return { body: { ended: false, note: 'No edge is on.' } }
        ctx.session.endEdge()
        return { body: { ended: true, phase: ctx.session.edgeState().phase } }
      },
    },
    {
      path: '/intensity',
      area: 'session',
      changes: true,
      args: 'level=0.1–2 or percent=10–200',
      doc: 'Move the knob there (a little at a time)',
      run: (p) => {
        const level = has(p, 'level')
          ? num(p, 'level', { min: KNOB_MIN, max: KNOB_MAX, what: '1 is 100%' })!
          : has(p, 'percent')
            ? num(p, 'percent', { min: KNOB_MIN * 100, max: KNOB_MAX * 100 })! / 100
            : undefined
        if (level === undefined)
          throw new BridgeError(400, 'Give level (0.1 to 2, 1 is 100%) or percent (10 to 200).')
        return { body: setKnob(clampKnob(level)) }
      },
    },
    {
      path: '/intensity/nudge',
      area: 'session',
      changes: true,
      args: 'by=-1.9–1.9 or percent=…',
      doc: 'Move the knob up or down by that much',
      run: (p) => {
        const by = has(p, 'by')
          ? num(p, 'by', { min: -1.9, max: 1.9, what: '0.1 is 10 points' })!
          : has(p, 'percent')
            ? num(p, 'percent', { min: -190, max: 190 })! / 100
            : undefined
        if (by === undefined)
          throw new BridgeError(400, 'Give by (like 0.1 or -0.1) or percent (like 10 or -10).')
        const from = nudgeBase(ctx.session.intensity.get(), d.ramp.get())
        return { body: setKnob(clampKnob(from + by)) }
      },
    },
    {
      path: '/intensity/restore',
      area: 'session',
      changes: true,
      doc: 'Put the knob back where it was before the bridge moved it',
      run: () => {
        const to = ctx.session.intensity.restore()
        d.ramp.set(null)
        if (to === null)
          return { body: { restored: false, level: round(ctx.session.intensity.get()), note: 'Nothing to put back: the bridge hasn\'t moved the knob, or the user has turned it since.' } }
        return { body: { restored: true, level: round(to) } }
      },
    },

    // ─── Playback ──────────────────────────────────────────────────────
    {
      path: '/play',
      area: 'playback',
      changes: true,
      args: 'id=… or fingerprint=… or title=…',
      doc: 'Play a library video',
      run: async (p) => {
        const v = await findVideo(p)
        const ok = v.id !== undefined ? await ctx.playback.play(v.id) : await ctx.playback.playFingerprint(v.fingerprint!)
        if (!ok)
          throw new BridgeError(404, v.id !== undefined ? `No video in the library has the id "${v.id}". /library lists them.` : 'No video in the library has that fingerprint.')
        return { body: { id: v.id ?? null } }
      },
    },
    {
      path: '/pause',
      area: 'playback',
      changes: true,
      doc: 'Pause',
      run: () => {
        if (!ctx.player.state().title)
          throw nothingLoaded()
        ctx.playback.pause()
        return { body: {} }
      },
    },
    {
      path: '/resume',
      area: 'playback',
      changes: true,
      doc: 'Play on',
      run: () => {
        if (!ctx.player.state().title)
          throw nothingLoaded()
        ctx.playback.resume()
        return { body: {} }
      },
    },
    {
      path: '/toggle',
      area: 'playback',
      changes: true,
      doc: 'Pause or play on',
      run: () => {
        const s = ctx.player.state()
        if (!s.title)
          throw nothingLoaded()
        if (s.playing)
          ctx.playback.pause()
        else
          ctx.playback.resume()
        return { body: { playing: !s.playing } }
      },
    },
    {
      path: '/next',
      area: 'playback',
      changes: true,
      doc: 'What the Next key does',
      run: async () => {
        if (!await ctx.playback.next())
          throw new BridgeError(409, 'There is nothing next in the queue.')
        return { body: {} }
      },
    },
    {
      path: '/previous',
      area: 'playback',
      changes: true,
      doc: 'What the Previous key does',
      run: async () => {
        if (!await ctx.playback.previous())
          throw new BridgeError(409, 'There is nothing before this.')
        return { body: {} }
      },
    },
    {
      path: '/seek',
      area: 'playback',
      changes: true,
      args: 't=<seconds> or by=<seconds>',
      doc: 'Jump to a time, or by some seconds',
      run: (p, caller) => {
        const s = ctx.player.state()
        if (!s.title)
          throw nothingLoaded()
        const top = s.duration > 0 ? s.duration : 1e7
        const t = has(p, 't')
          ? num(p, 't', { min: 0, max: 1e7, what: 'seconds' })!
          : has(p, 'by')
            ? ctx.player.clock() + num(p, 'by', { min: -1e7, max: 1e7, what: 'seconds' })!
            : undefined
        if (t === undefined)
          throw new BridgeError(400, 'Give t (seconds from the start) or by (seconds forward, or back with a minus).')
        const to = Math.max(0, Math.min(top, t))
        const from = ctx.player.clock()
        if (!ctx.player.seek(to))
          throw nothingLoaded()
        d.seeked(from, to, caller.label)
        return { body: { time: round(to) } }
      },
    },
    {
      path: '/rate',
      area: 'playback',
      changes: true,
      args: 'r=0.1–10',
      doc: 'Playback speed, 1 is normal',
      run: (p) => {
        const r = num(p, 'r', { min: 0.1, max: 10, what: '1 is normal speed' }) ?? num(p, 'rate', { min: 0.1, max: 10, what: '1 is normal speed', required: true })!
        ctx.player.setRate(r)
        return { body: { rate: ctx.player.state().rate } }
      },
    },
    {
      path: '/library',
      area: 'playback',
      args: 'q=<words> limit=100 offset=0',
      doc: 'Your videos: id, title, length',
      run: async (p) => {
        const q = str(p, 'q', 200)?.toLowerCase()
        const limit = num(p, 'limit', { min: 1, max: 1000, int: true }) ?? 100
        const offset = num(p, 'offset', { min: 0, max: 1e7, int: true }) ?? 0
        const all = (await d.library()).filter(v => !q || v.title.toLowerCase().includes(q) || v.tags.some(t => t.includes(q)))
        const sorted = [...all].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }))
        return {
          body: {
            total: sorted.length,
            videos: sorted.slice(offset, offset + limit).map(v => ({ id: v.id, title: v.title, duration: v.durationS === null ? null : round(v.durationS), hasScript: v.hasScript, starred: v.starred })),
          },
        }
      },
    },

    // ─── Motion ────────────────────────────────────────────────────────
    {
      path: '/stroke',
      area: 'motion',
      changes: true,
      args: 'spm=0–600 depth=0–1 center=0–1 shape=sine|ease|pulse|saw|sharp',
      doc: 'Stroke steadily (what isn\'t given stays)',
      run: (p) => {
        const spm = num(p, 'spm', { min: 0, max: 600, what: 'strokes a minute' })
        const depth = num(p, 'depth', { min: 0, max: 1, what: '1 is the whole range' })
        const center = num(p, 'center', { min: 0, max: 1, what: '0 bottom, 1 top' })
        const shape = oneOf(p, 'shape', SHAPES)
        if (spm === undefined && depth === undefined && center === undefined && shape === undefined)
          throw new BridgeError(400, 'Give spm (strokes a minute), and depth, center or shape if you like.')
        const t = { ...(spm !== undefined ? { spm } : {}), ...(depth !== undefined ? { depth } : {}), ...(center !== undefined ? { center } : {}), ...(shape ? { shape } : {}) }
        const r = motion.stroke(t)
        return { body: { spm: Math.round(r.spm), maxSpm: Math.round(r.maxSpm), note: motionNotes(ctx.motion.readout(), spm) } }
      },
    },
    {
      path: '/stroke/stop',
      area: 'motion',
      changes: true,
      doc: 'Stop moving, keep control',
      run: () => motion.stop() ? { body: {} } : { body: { note: 'The bridge isn\'t moving anything.' } },
    },
    {
      path: '/release',
      area: 'motion',
      changes: true,
      doc: 'Hand the stroke back to playhound',
      run: () => motion.release() ? { body: {} } : { body: { note: 'The bridge isn\'t holding the stroke.' } },
    },
    {
      path: '/position',
      area: 'motion',
      changes: true,
      args: 'pos=0–1 ms=0–60000',
      doc: 'Go to a place in the stroke',
      run: (p) => {
        const pos = num(p, 'pos', { min: 0, max: 1, what: '0 bottom, 1 top', required: true })!
        const ms = num(p, 'ms', { min: 0, max: 60_000, what: 'how long to get there' }) ?? 0
        motion.position(pos, ms)
        return { body: { pos, ms, note: motionNotes(ctx.motion.readout()) } }
      },
    },
    {
      path: '/pattern',
      area: 'motion',
      changes: true,
      args: 'actions=[{at,pos}] or "0:10,500:90" loop=true',
      doc: 'Play points, as in a .funscript (at ms from now, pos 0–100)',
      run: (p) => {
        const list = actions(p)
        const loop = bool(p, 'loop') ?? false
        if (loop && list.length < 2)
          throw new BridgeError(400, 'A looped pattern needs two points at least.')
        if (loop && list[list.length - 1].at < 100)
          throw new BridgeError(400, 'A looped pattern must last 100 ms at least.')
        const r = motion.pattern(list, loop)
        return { body: { points: r.points, ms: r.ms, loop, note: motionNotes(ctx.motion.readout()) } }
      },
    },
    {
      path: '/pulse',
      area: 'motion',
      changes: true,
      args: 'ms=100–30000 spm=1–600 depth=0–1 shape=…',
      doc: 'A burst, then back to what the bridge had (or still)',
      run: (p) => {
        const ms = num(p, 'ms', { min: 100, max: 30_000, what: 'how long' }) ?? 1000
        const spm = num(p, 'spm', { min: 1, max: 600, what: 'strokes a minute' }) ?? 120
        const depth = num(p, 'depth', { min: 0, max: 1, what: '1 is the whole range' })
        const shape = oneOf(p, 'shape', SHAPES) as Shape | undefined
        const r = motion.pulse({ ms, spm, depth, shape })
        return { body: { ms, spm: Math.round(r.spm), then: r.then, note: motionNotes(ctx.motion.readout(), spm) } }
      },
    },
  ]

  const root: Route = {
    path: '/',
    doc: 'What there is',
    run: () => ({
      body: {
        app: 'playhound event bridge',
        version: ctx.manifest.version,
        allowed: d.areas(),
        endpoints: list.map(r => ({ path: r.path, args: r.args ?? '', does: r.doc, area: r.area ?? null })),
      },
    }),
  }
  return [root, ...list]
}
