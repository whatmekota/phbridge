/**
 * A stand-in for playhound's ctx, for the harness: it keeps what the plugin
 * asked of it (toasts, knob moves, strokes) and lets a test play the user
 * (Stop, panic, an edge, a pause). Only what the bridge uses.
 */

import type { DirectControl, HttpHandler, HttpResponse, MotionControl, MotionReadout, PlayerSnapshot, PluginContext, PluginManifest } from '../src/types.ts'
import { readFileSync } from 'node:fs'

type Fn = (...a: any[]) => void

export function fakeCtx(o: { desktop?: boolean } = {}) {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')) as PluginManifest
  const did: string[] = []
  const toasts: string[] = []
  const fetched: { url: string, init: RequestInit }[] = []
  const settings: Record<string, unknown> = {}
  const onSettings = new Set<Fn>()
  const store = new Map<string, unknown>()
  const on: Record<string, Set<Fn>> = {}
  const sub = (name: string) => (fn: Fn) => {
    (on[name] ??= new Set()).add(fn)
    return () => on[name].delete(fn)
  }
  const fire = (name: string, ...a: unknown[]) => on[name]?.forEach(fn => fn(...a))
  let handler: HttpHandler | null = null
  let status: unknown = null
  let panicked = false
  /** The user pressed Stop: plugins get null until Start. */
  let held = false
  let knob = 1
  let edgePhase: 'idle' | 'holding' = 'idle'
  let player: PlayerSnapshot = { playing: true, title: 'Clip one.mp4', time: 10, duration: 120, hasScript: true, rate: 1, width: 1920, height: 1080, muted: false, volume: 1, external: false, audible: true }
  let control: { active: boolean } | null = null
  const readout: MotionReadout = { spm: 0, depth: 0.5, pos: 0.5, maxSpm: 300, device: true, phase: null, nextStrokeInMs: null, shape: 'sine', latencyMs: 0, scriptDriving: false }

  const letGo = () => {
    if (control)
      control.active = false
    control = null
  }
  function take(): MotionControl | null {
    if (panicked || held)
      return null
    letGo()
    did.push('take')
    const c = {
      active: true,
      set: (t: object) => void did.push(`set ${JSON.stringify(t)}`),
      hold: () => void did.push('hold'),
      release: () => {
        did.push('release')
        c.active = false
      },
    }
    control = c
    return c
  }
  function direct(): DirectControl | null {
    if (panicked || held)
      return null
    letGo()
    did.push('direct')
    const c = {
      active: true,
      move: async (pos: number, ms?: number) => {
        did.push(`move ${pos} ${ms}`)
        return 'done' as const
      },
      play: async (a: { at: number, pos: number }[], opts?: { loop?: boolean }) => {
        did.push(`play ${a.length}${opts?.loop ? ' loop' : ''}`)
        return 'done' as const
      },
      stop: () => void did.push('stop'),
      position: () => 0.5,
      release: () => {
        did.push('release')
        c.active = false
      },
    }
    control = c
    return c
  }

  const ctx = {
    manifest,
    settings: {
      get: (k: string) => settings[k],
      all: () => ({ ...settings }),
      set: (k: string, v: unknown) => {
        settings[k] = v
        onSettings.forEach(fn => fn({ ...settings }))
      },
      onChange: (fn: Fn) => {
        onSettings.add(fn)
        return () => onSettings.delete(fn)
      },
    },
    storage: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => void store.set(k, v),
      del: async (k: string) => void store.delete(k),
    },
    ui: {
      settings: () => {},
      panel: (def: { mount: unknown }) => void did.push(`panel ${typeof def.mount}`),
      style: () => {},
      toast: (t: string) => void toasts.push(t),
      status: (s: unknown) => void (status = s),
      openSettings: () => {},
      openPanel: () => {},
    },
    player: {
      state: () => ({ ...player }),
      clock: () => player.time,
      onChange: sub('player'),
      seek: (t: number) => {
        did.push(`seek ${t}`)
        player = { ...player, time: t }
        return true
      },
      setRate: (r: number) => {
        player = { ...player, rate: r }
      },
    },
    playback: {
      play: async (id: string) => id === 'Clip one.mp4' || id === 'Other.mp4',
      playFingerprint: async () => false,
      pause: () => void did.push('pause'),
      resume: () => void did.push('resume'),
      next: async () => false,
      previous: async () => false,
      onEnded: sub('ended'),
    },
    library: {
      list: async () => [
        { id: 'Clip one.mp4', title: 'Clip one', durationS: 120, hasScript: true, starred: false, tags: [] },
        { id: 'Other.mp4', title: 'Other', durationS: 60, hasScript: false, starred: true, tags: ['pmv'] },
      ],
      onChange: sub('library'),
    },
    session: {
      edge: () => {
        did.push('edge')
        edgePhase = 'holding'
        // playhound tells listeners a moment later, as a Vue watch does.
        setTimeout(() => fire('edge', { at: Date.now(), videoTime: player.time, byPlugin: true }), 0)
      },
      endEdge: () => {
        edgePhase = 'idle'
      },
      edgeState: () => ({ phase: edgePhase, remainingSec: edgePhase === 'idle' ? 0 : 20, holdBack: 0, effective: knob, enabled: true }),
      onEdge: sub('edge'),
      onFinish: sub('finish'),
      intensity: {
        get: () => knob,
        max: () => 0.8,
        set: (level: number) => {
          did.push(`knob ${level}`)
          knob = Math.min(level, 0.8)
          fire('knob', knob)
          return knob
        },
        restore: () => null,
        onChange: sub('knob'),
      },
    },
    motion: { take, direct, readout: () => ({ ...readout }) },
    heart: { reading: () => ({ bpm: 92, baseline: 70, arousal: 0.4, rise: 3, source: 'Polar' }), onReading: sub('heart') },
    safety: { panicked: () => panicked, onPanic: sub('panic'), onResume: sub('resume') },
    net: {
      fetch: async (url: string, init: RequestInit) => {
        fetched.push({ url, init })
        return new Response('{}', { status: 200 })
      },
    },
    http: {
      available: o.desktop ?? true,
      serve: async (h: HttpHandler) => {
        handler = h
        return 'http://192.168.1.10:6969/plugins/phbridge/'
      },
      url: () => (handler ? 'http://192.168.1.10:6969/plugins/phbridge/' : null),
      urls: () => (handler ? ['http://192.168.1.10:6969/plugins/phbridge/'] : []),
      stop: () => {},
    },
    log: () => {},
  }

  return {
    ctx: ctx as unknown as PluginContext,
    did,
    toasts,
    fetched,
    store,
    status: () => status,
    serving: () => !!handler,
    /** A request as the LAN server hands it over. */
    async call(path: string, r: { query?: Record<string, string>, headers?: Record<string, string>, remote?: string, method?: string, body?: string } = {}): Promise<HttpResponse & { json: any }> {
      if (!handler)
        throw new Error('not serving')
      const body = r.body ?? ''
      const res = await handler({
        method: r.method ?? 'GET',
        path,
        query: r.query ?? {},
        headers: { 'user-agent': 'curl/8.4.0', 'host': '127.0.0.1:6969', ...r.headers },
        body: body ? new TextEncoder().encode(body) : null,
        remote: r.remote ?? '127.0.0.1',
        text: () => body,
        json: () => JSON.parse(body),
      })
      return res as HttpResponse & { json: any }
    },
    setSetting: (k: string, v: unknown) => ctx.settings.set(k, v),
    /** The user presses Stop in the Motion panel. */
    userStop() {
      held = true
      letGo()
    },
    userStart() {
      held = false
    },
    panic(on: boolean) {
      panicked = on
      if (on) {
        letGo()
        fire('panic')
      }
      else {
        fire('resume')
      }
    },
    pause() {
      player = { ...player, playing: false }
      fire('player', { ...player })
    },
    resume() {
      player = { ...player, playing: true }
      fire('player', { ...player })
    },
  }
}
