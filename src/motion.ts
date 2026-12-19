/**
 * The stroke, as the bridge holds it for its callers: the generator
 * (motion.take) for /stroke and /pulse, or point by point (motion.direct)
 * for /position and /pattern. One control at a time, kept while it lasts:
 * asking playhound again would hand the stroke back and take it anew.
 *
 * playhound's own safety applies to all of it (speed ceiling, range, knob,
 * edges). When the user stops the motion, take() and direct() give null
 * until they press Start (or Allow for the plugin), and a network request
 * can't bring up the Allow prompt: then this says so, with a 409. During a
 * panic, 423 and nothing happens. Once a control is lost the bridge never
 * takes it back by itself, not even when a pulse ends.
 *
 * Works on a small interface rather than ctx, so it can be tested alone.
 */

import type { DirectControl, MotionControl, MotionReadout, MotionTarget } from './types'
import { BridgeError } from './params'

export interface MotionApi {
  take: () => MotionControl | null
  direct: () => DirectControl | null
  readout: () => MotionReadout
  panicked: () => boolean
}

export const PANIC_TEXT = 'playhound is in panic: nothing moves until the user lifts it (Esc again).'
export const HELD_TEXT = 'playhound\'s motion is stopped for plugins. Press Start in playhound\'s Motion panel (or Allow next to Event bridge there), then call again.'

export type Shape = NonNullable<MotionTarget['shape']>
export const SHAPES: readonly Shape[] = ['sine', 'ease', 'pulse', 'saw', 'sharp']

/** What the bridge does with the stroke now. */
export type MotionMode = 'stroke' | 'held' | 'position' | 'pattern' | 'pulse' | null

/** What to go back to after a pulse. */
type Base
  = | { kind: 'stroke', target: MotionTarget }
    | { kind: 'pattern', actions: { at: number, pos: number }[] }
    | { kind: 'position', pos: number }
    | null

type Timer = ReturnType<typeof setTimeout>

export interface Pulse { ms: number, spm: number, depth?: number, shape?: Shape }

export function createMotion(api: MotionApi, o: {
  setTimer?: (fn: () => void, ms: number) => Timer
  clearTimer?: (t: Timer) => void
  /** The bridge lost the stroke without letting go: a Stop, another source, panic. */
  onLost?: (reason: 'panic' | 'stopped') => void
} = {}) {
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = o.clearTimer ?? (t => clearTimeout(t))
  let gen: MotionControl | null = null
  let path: DirectControl | null = null
  let mode: MotionMode = null
  /** What the bridge set last, besides pulses. */
  let base: Base = null
  /** The bridge's stroke target as it stands (fields merged across calls). */
  let target: MotionTarget = {}
  let pulse: { timer: Timer, base: Base, before: { depth: number, shape: Shape } } | null = null

  const live = () => (gen?.active ? gen : path?.active ? path : null)

  function refuse(): never {
    throw new BridgeError(api.panicked() ? 423 : 409, api.panicked() ? PANIC_TEXT : HELD_TEXT)
  }

  /** The generator: the one held, or a new one from playhound. */
  function needGen(): MotionControl {
    if (api.panicked())
      refuse()
    if (gen?.active)
      return gen
    const c = api.take()
    if (!c)
      refuse()
    gen = c
    path = null
    return c
  }

  function needPath(): DirectControl {
    if (api.panicked())
      refuse()
    if (path?.active)
      return path
    const d = api.direct()
    if (!d)
      refuse()
    path = d
    gen = null
    return d
  }

  function endPulse() {
    if (pulse)
      clearTimer(pulse.timer)
    pulse = null
  }

  /** Back to what the bridge had before a pulse, on the control it still holds. Never takes anew. */
  function afterPulse() {
    const p = pulse
    pulse = null
    if (!p || !gen?.active || api.panicked())
      return
    const b = p.base
    if (b?.kind === 'stroke') {
      gen.set({ depth: p.before.depth, shape: p.before.shape, ...b.target })
      mode = b.target.spm ? 'stroke' : 'held'
      return
    }
    if (b?.kind === 'pattern' || b?.kind === 'position') {
      // Still the bridge's: hand the generator over to the point-by-point path.
      const d = api.direct()
      if (d) {
        path = d
        gen = null
        if (b.kind === 'pattern')
          void d.play(b.actions, { loop: true }).catch(() => {})
        else
          void d.move(b.pos, 400).catch(() => {})
        mode = b.kind
        return
      }
    }
    gen.set({ spm: 0, depth: p.before.depth, shape: p.before.shape })
    gen.hold()
    mode = 'held'
  }

  return {
    mode: () => (live() ? mode : null),
    /** The generator: speed, depth, centre, shape. What isn't given stays as the bridge last set it. */
    stroke(t: MotionTarget) {
      const c = needGen()
      endPulse()
      target = { ...target, ...t }
      c.set(target)
      base = { kind: 'stroke', target: { ...target } }
      mode = target.spm ? 'stroke' : 'held'
      const r = api.readout()
      return { spm: Math.min(target.spm ?? r.spm, r.maxSpm), maxSpm: r.maxSpm, scriptDriving: r.scriptDriving }
    },
    /** Stop moving, keep control. Nothing to do when the bridge holds nothing. */
    stop(): boolean {
      endPulse()
      const c = live()
      if (!c)
        return false
      if (c === gen)
        gen.hold()
      else
        path!.stop()
      target = { ...target, spm: 0 }
      base = null
      mode = 'held'
      return true
    },
    /** Hand the stroke back to playhound: the user's settings as they were, and stopped. */
    release(): boolean {
      endPulse()
      const c = live()
      base = null
      target = {}
      mode = null
      gen = null
      path = null
      if (!c)
        return false
      c.release()
      return true
    },
    position(pos: number, ms: number) {
      const d = needPath()
      endPulse()
      void d.move(pos, ms).catch(() => {})
      base = { kind: 'position', pos }
      mode = 'position'
    },
    pattern(actions: { at: number, pos: number }[], loop: boolean) {
      const d = needPath()
      endPulse()
      void d.play(actions, { loop }).catch(() => {})
      base = loop ? { kind: 'pattern', actions } : null
      mode = 'pattern'
      return { points: actions.length, ms: actions[actions.length - 1].at }
    },
    /** A burst for `ms`, then back to what the bridge had (or held). A pulse during a pulse starts over, going back to the same. */
    pulse(p: Pulse) {
      const r = api.readout()
      const keep = pulse ? pulse.base : base
      const before = pulse ? pulse.before : { depth: r.depth, shape: r.shape }
      const c = needGen()
      endPulse()
      c.set({ spm: p.spm, depth: p.depth ?? 1, ...(p.shape ? { shape: p.shape } : {}) })
      mode = 'pulse'
      pulse = { timer: setTimer(afterPulse, p.ms), base: keep, before }
      const after = keep?.kind ?? 'held'
      return { spm: Math.min(p.spm, r.maxSpm), maxSpm: r.maxSpm, then: after, scriptDriving: r.scriptDriving }
    },
    /** Look whether the stroke was taken away; say so once. */
    check() {
      if ((gen || path) && !live()) {
        gen = null
        path = null
        endPulse()
        base = null
        target = {}
        mode = null
        o.onLost?.(api.panicked() ? 'panic' : 'stopped')
      }
    },
    /** The plugin stops: let go of everything. */
    close() {
      endPulse()
      live()?.release()
      gen = null
      path = null
    },
  }
}

export type Motion = ReturnType<typeof createMotion>
