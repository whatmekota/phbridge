import type { Contact } from './callers'
import type { EventName } from './events'
import type { CallRecord } from './handler'
import type { Activity, PanelModel, PanelState } from './panel'
import type { Config } from './settings'
import type { HttpRequest, LibraryVideo, PluginContext, PluginStatus } from './types'
import type { PlayerView } from './watch'
import { newToken } from './access'
import { contactText, createCallers } from './callers'
import { createCoalescer, createEventLog, heartDue } from './events'
import { createHandler } from './handler'
import { createMotion } from './motion'
import { mountPanel } from './panel'
import { createRateLimiter } from './ratelimit'
import { buildRoutes } from './routes'
import { fields, readConfig } from './settings'
import { withKit } from './kit'
import { CSS } from './style'
import { createPlayerWatch, edgeEnded } from './watch'
import { createWebhooks, hookedEvents } from './webhooks'

/**
 * phbridge: an event bridge for playhound. Other programs drive playhound
 * and hear what happens in it, over plain HTTP: Streamer.bot and Twitch
 * chat, Home Assistant, Node-RED, game mods, scripts, curl.
 *
 * In: endpoints on the desktop app's LAN server (ctx.http.serve), behind a
 * token, this computer only unless the user opens it to the network, each
 * area behind a switch, and everything through playhound's own safety.
 * Out: the same events to webhook URLs (ctx.net.fetch), and to /events for
 * listeners that long-poll.
 *
 * The pure parts live in their own files: params, access, ratelimit,
 * events, webhooks, watch, knob, motion, handler. This wires them to ctx.
 */

const ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.5h10M10 3l2.5 2.5L10 8"/><path d="M13.5 10.5h-10M6 8l-2.5 2.5L6 13"/></svg>'

/** How often the bridge looks at the player, the edge and its hold on the stroke. */
const LOOK_MS = 500

const round = (n: number) => Math.round(n * 100) / 100

export default function activate(ctx: PluginContext) {
  const pluginId = ctx.manifest.id
  const version = ctx.manifest.version
  const hasHeart = (ctx.manifest.permissions ?? []).includes('heart')
  ctx.ui.style(withKit(CSS))

  let cfg: Config = readConfig(ctx.settings.all())
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const fn of listeners) {
      try {
        fn()
      }
      catch (err) {
        ctx.log('panel update failed', err)
      }
    }
  }

  // ─── Events, out to /events and the webhooks ───────────────────────────
  const events = createEventLog()
  const webhooks = createWebhooks({
    fetch: (url, init) => ctx.net.fetch(url, init),
    onResult: () => changed(),
  })
  let hooked = hookedEvents(cfg.hooks, cfg.heartEvery > 0)
  webhooks.configure(cfg.urls, cfg.secret)
  function emit(name: EventName, data: Record<string, unknown> = {}) {
    const e = events.push(name, data)
    if (hooked.has(name))
      webhooks.send(e)
    return e
  }

  // ─── The activity list ─────────────────────────────────────────────────
  const activity: Activity[] = []
  function addActivity(a: Omit<Activity, 'count'>) {
    const top = activity[0]
    // The same refusal again and again counts up instead of filling the list.
    if (top && !a.ok && !top.ok && top.what === a.what && top.from === a.from && top.status === a.status && a.at - top.at < 30_000) {
      top.count++
      top.at = a.at
    }
    else {
      activity.unshift({ ...a, count: 1 })
      if (activity.length > 100)
        activity.length = 100
    }
    changed()
  }

  // ─── The token ─────────────────────────────────────────────────────────
  let token: string | null = null
  async function loadToken() {
    const kept = await ctx.storage.get<string>('token').catch(() => undefined)
    if (typeof kept === 'string' && kept.length >= 16) {
      token = kept
      return
    }
    token = newToken()
    await ctx.storage.set('token', token).catch(err => ctx.log('the token could not be kept:', err))
  }
  async function renewToken() {
    token = newToken()
    await ctx.storage.set('token', token)
    addActivity({ at: Date.now(), from: 'you', what: 'A new token', status: 200, ok: true, result: 'The old one no longer works.' })
    ctx.ui.toast('Event bridge: a new token. The old one no longer works.', { tone: 'success' })
  }

  // ─── The library, kept until it changes ────────────────────────────────
  let videos: Promise<LibraryVideo[]> | null = null
  /** Library titles by id, once the library has been read (for `play` events). */
  let titles = new Map<string, string>()
  const library = () => {
    videos ??= ctx.library.list().catch(() => []).then((list) => {
      titles = new Map(list.map(v => [v.id, v.title]))
      return list
    })
    return videos
  }
  ctx.library.onChange(() => {
    videos = null
  })

  // ─── The stroke ────────────────────────────────────────────────────────
  const motion = createMotion({
    take: () => ctx.motion.take(),
    direct: () => ctx.motion.direct(),
    readout: () => ctx.motion.readout(),
    panicked: () => ctx.safety.panicked(),
  }, {
    onLost(reason) {
      emit('motion-stopped', { reason })
      addActivity({
        at: Date.now(),
        from: 'playhound',
        what: 'The stroke',
        status: 0,
        ok: true,
        result: reason === 'panic' ? 'Panic: the bridge let go of it.' : 'Taken back (a Stop, or another motion source).',
      })
    },
  })

  // ─── What happens in playhound ─────────────────────────────────────────
  const watch = createPlayerWatch({ title: id => titles.get(id) })
  const view = (): PlayerView => {
    const s = ctx.player.state()
    return { id: s.title, playing: s.playing, time: s.time, duration: s.duration, rate: s.rate, hasScript: s.hasScript }
  }
  const look = () => {
    for (const h of watch.update(view()))
      emit(h.event, h.data)
  }
  look()
  ctx.player.onChange(look)
  ctx.playback.onEnded(id => emit('ended', { id }))

  /** An edge the bridge called, so its event can say who for. */
  let bridgeEdge: { at: number, label: string } | null = null
  ctx.session.onEdge((e) => {
    const mine = e.byPlugin && bridgeEdge && Date.now() - bridgeEdge.at < 2000 ? bridgeEdge : null
    if (mine)
      bridgeEdge = null
    emit('edge', {
      by: mine ? 'bridge' : e.byPlugin ? 'plugin' : 'you',
      ...(mine ? { caller: mine.label } : {}),
      id: ctx.player.state().title,
      videoTime: e.videoTime === null ? null : round(e.videoTime),
    })
  })
  let phase = ctx.session.edgeState().phase
  ctx.session.onFinish(e => emit('finish', { id: ctx.player.state().title, videoTime: e.videoTime === null ? null : round(e.videoTime) }))

  const knobOut = createCoalescer<number>(1000, level => emit('intensity', { level: round(level), effective: round(ctx.session.edgeState().effective) }))
  ctx.session.intensity.onChange(level => knobOut.push(level))

  let heartAt: number | null = null
  if (hasHeart) {
    ctx.heart.onReading((r) => {
      const now = Date.now()
      if (!heartDue(heartAt, now, cfg.heartEvery))
        return
      heartAt = now
      emit('heart', { bpm: Math.round(r.bpm), baseline: r.baseline, arousal: round(r.arousal), rise: round(r.rise), source: r.source })
    })
  }

  ctx.safety.onPanic(() => {
    emit('panic')
    motion.check()
  })
  ctx.safety.onResume(() => emit('panic-lifted'))

  const poll = setInterval(() => {
    for (const step of [look, () => {
      const p = ctx.session.edgeState().phase
      if (edgeEnded(phase, p))
        emit('edge-end')
      phase = p
    }, () => motion.check()]) {
      try {
        step()
      }
      catch (err) {
        ctx.log('looking at playhound failed', err)
      }
    }
  }, LOOK_MS)

  // ─── Callers ───────────────────────────────────────────────────────────
  const callers = createCallers()
  function onCall(r: CallRecord) {
    if (r.refused || r.changes)
      addActivity({ at: r.at, from: r.caller.label, what: r.what, status: r.status, ok: r.ok, result: r.result })
    if (!r.authed)
      return
    const before = callers.today().length
    const kind: Contact | null = callers.seen(r.caller, r.changes && r.ok)
    if (kind)
      ctx.ui.toast(contactText(r.caller, kind))
    // A listener polling /state shouldn't redraw the panel each time: only a new caller does.
    if (callers.today().length !== before) {
      refreshStatus()
      changed()
    }
  }

  // ─── Serving ───────────────────────────────────────────────────────────
  let serve: PanelState['serve'] = { kind: 'starting' }
  let port: number | null = null
  const portOf = (url: string | null | undefined) => {
    const m = /^https?:\/\/[^/]*:(\d+)(?:\/|$)/.exec(url ?? '')
    return m ? Number(m[1]) : null
  }
  const localUrl = () => `http://127.0.0.1:${port ?? 6969}/plugins/${pluginId}/`

  let ramp: { from: number, to: number } | null = null
  const routes = buildRoutes({
    ctx,
    motion,
    events,
    areas: () => cfg.areas,
    localOnly: () => cfg.localOnly,
    library,
    ramp: {
      get: () => ramp,
      set: (r) => {
        ramp = r
      },
    },
    edgeBy: (label) => {
      bridgeEdge = { at: Date.now(), label }
    },
    seeked: (from, to, label) => {
      watch.ownSeek()
      emit('seek', { id: ctx.player.state().title, from: round(from), to: round(to), by: label })
    },
    heart: hasHeart,
  })
  /** The endpoints, for the panel's list. */
  const routeList = routes.filter(r => r.path !== '/').map(r => ({ path: r.path, args: r.args ?? '', doc: r.doc, area: r.area ?? null }))

  const handle = createHandler({
    routes,
    info: () => ({ app: 'playhound event bridge', version, token: 'required' }),
    localOnly: () => cfg.localOnly,
    areas: () => cfg.areas,
    token: () => token,
    panicked: () => ctx.safety.panicked(),
    limiter: createRateLimiter({ perSecond: 20, burst: 40 }),
    onCall,
  })

  const answer = (req: HttpRequest) => {
    // Without a LAN address playhound can't say the port; the request's Host can.
    if (port === null) {
      port = portOf(`http://${req.headers.host ?? ''}/`)
      if (port !== null)
        changed()
    }
    return handle(req)
  }

  let lastStatus = ''
  function refreshStatus() {
    let s: PluginStatus
    if (serve.kind === 'browser')
      s = { text: 'Desktop app only', tone: 'warn', detail: 'Other programs can call the event bridge in the playhound desktop app. Webhooks still go out.' }
    else if (serve.kind === 'error')
      s = { text: 'Not serving', tone: 'error', detail: serve.message }
    else if (serve.kind === 'starting')
      s = { text: 'Starting', tone: 'busy' }
    else {
      const n = callers.today().length
      s = { text: n ? `Serving · ${n} ${n === 1 ? 'caller' : 'callers'} today` : 'Serving', tone: 'ok', detail: `${localUrl()}${cfg.localOnly ? ', this computer only' : ', and on your network'}` }
    }
    const key = JSON.stringify(s)
    if (key !== lastStatus) {
      lastStatus = key
      ctx.ui.status(s)
    }
  }
  refreshStatus()

  let stopped = false
  async function start() {
    await loadToken()
    if (stopped)
      return
    if (!ctx.http.available) {
      serve = { kind: 'browser' }
    }
    else {
      try {
        const base = await ctx.http.serve(answer)
        port = portOf(base) ?? portOf(ctx.http.urls()[0]) ?? port
        serve = { kind: 'on' }
      }
      catch (err) {
        serve = { kind: 'error', message: err instanceof Error ? err.message : String(err) }
      }
    }
    refreshStatus()
    changed()
  }
  void start()

  // ─── Webhooks: the test ────────────────────────────────────────────────
  async function testHooks(): Promise<string> {
    if (!cfg.urls.length)
      throw new Error('Add a webhook URL first.')
    const e = events.push('test', { message: 'A test from playhound\'s Event bridge' })
    const results = await webhooks.test(e)
    changed()
    const good = results.filter(r => r.ok).length
    const bad = results.find(r => !r.ok)
    if (!bad)
      return results.length === 1 ? `It answered ${results[0].status}.` : `All ${results.length} answered.`
    return `${good} of ${results.length} answered. ${bad.url}: ${bad.error ?? 'failed'}.`
  }

  // ─── Settings ──────────────────────────────────────────────────────────
  ctx.ui.settings(fields({
    test: testHooks,
    newToken: async () => {
      await renewToken()
      return 'Done: the old token no longer works. Copy the new one from the Event bridge panel.'
    },
  }))
  ctx.settings.onChange((v) => {
    const was = cfg
    cfg = readConfig(v)
    webhooks.configure(cfg.urls, cfg.secret)
    hooked = hookedEvents(cfg.hooks, cfg.heartEvery > 0)
    if (was.localOnly !== cfg.localOnly)
      addActivity({ at: Date.now(), from: 'you', what: 'Only this computer', status: 200, ok: true, result: cfg.localOnly ? 'On: only programs on this computer may call.' : 'Off: devices on your local network may call too, with the token.' })
    refreshStatus()
    changed()
  })

  // ─── The panel ─────────────────────────────────────────────────────────
  const model: PanelModel = {
    state: () => ({
      serve,
      local: serve.kind === 'on' ? localUrl() : null,
      lan: serve.kind === 'on' ? ctx.http.urls() : [],
      portGuessed: port === null,
      localOnly: cfg.localOnly,
      token,
      areas: cfg.areas,
      activity,
      hooks: webhooks.results(),
      urlProblems: cfg.urlProblems,
      callersToday: callers.today().length,
      routes: routeList,
    }),
    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    copy(text, what) {
      navigator.clipboard.writeText(text).then(
        () => ctx.ui.toast(`${what} copied`),
        () => ctx.ui.toast('Couldn\'t copy it', { tone: 'error' }),
      )
    },
    newToken: renewToken,
    openSettings: () => ctx.ui.openSettings(),
    test: testHooks,
  }
  ctx.ui.panel({ title: 'Event bridge', icon: ICON, mount: el => mountPanel(el, model) })

  return () => {
    stopped = true
    clearInterval(poll)
    knobOut.cancel()
    events.close()
    webhooks.close()
    motion.close()
    listeners.clear()
  }
}
