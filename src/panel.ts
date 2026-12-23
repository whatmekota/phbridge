/**
 * The Event bridge panel: whether it's serving, the addresses and the token
 * to call it with, ready examples, what callers may do, the endpoints, the
 * latest calls and how the webhooks answered. Built with textContent only:
 * names and paths in the activity come from the network.
 */

import type { Area } from './handler'
import type { HookResult } from './webhooks'
import { maskToken } from './access'
import { examples, TOKEN_PLACEHOLDER } from './examples'
import { AREA_NAMES } from './handler'

export interface Activity {
  at: number
  from: string
  what: string
  status: number
  ok: boolean
  result: string
  /** The same refusal again and again counts up rather than filling the list. */
  count: number
}

export interface PanelState {
  serve: { kind: 'starting' | 'on' | 'browser' | 'error', message?: string }
  local: string | null
  lan: string[]
  /** The port wasn't known: 6969 is the packaged app's. */
  portGuessed: boolean
  localOnly: boolean
  token: string | null
  areas: Record<Area, boolean>
  activity: Activity[]
  hooks: HookResult[]
  urlProblems: string[]
  callersToday: number
  routes: { path: string, args: string, doc: string, area: Area | null }[]
}

export interface PanelModel {
  state: () => PanelState
  onChange: (fn: () => void) => () => void
  copy: (text: string, what: string) => void
  newToken: () => Promise<void>
  openSettings: () => void
  test: () => Promise<string>
}

type Kids = (Node | string | null | undefined | false)[]

function h(tag: string, cls?: string | null, ...kids: Kids): HTMLElement {
  const e = document.createElement(tag)
  if (cls)
    e.className = cls
  for (const k of kids) {
    if (k === null || k === undefined || k === false)
      continue
    e.append(typeof k === 'string' ? document.createTextNode(k) : k)
  }
  return e
}

function button(text: string, onClick: () => void, cls = 'phbridge-btn'): HTMLButtonElement {
  const b = h('button', cls, text) as HTMLButtonElement
  b.type = 'button'
  b.addEventListener('click', onClick)
  return b
}

const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function mountPanel(root: HTMLElement, m: PanelModel): () => void {
  const wrap = h('div', 'phbridge')
  root.append(wrap)
  let showToken = false
  let sure = false
  let sureTimer = 0
  /** The test button's last answer, kept across redraws. */
  let testing = false
  let tested: { text: string, error: boolean } | null = null
  /** Which <details> are open, by id, kept across redraws. */
  const open = new Set<string>()

  function details(id: string, summary: string, ...kids: Kids): HTMLElement {
    const d = h('details', 'phbridge-details', h('summary', null, summary), ...kids) as HTMLDetailsElement
    d.open = open.has(id)
    d.addEventListener('toggle', () => (d.open ? open.add(id) : open.delete(id)))
    return d
  }

  function statusCard(s: PanelState): HTMLElement {
    const card = h('div', 'phbridge-card')
    const [dot, head, more] = s.serve.kind === 'on'
      ? ['phbridge-on', 'Serving', s.localOnly ? 'This computer only, with the token.' : 'This computer and your local network, with the token.']
      : s.serve.kind === 'browser'
        ? ['phbridge-wait', 'Needs the playhound desktop app', 'A browser can\'t take calls from other programs. Webhooks still go out from here, if the other end allows it (CORS).']
        : s.serve.kind === 'error'
          ? ['phbridge-bad', 'Not serving', s.serve.message ?? 'playhound\'s network server isn\'t running.']
          : ['phbridge-off', 'Starting…', '']
    card.append(h('div', 'phbridge-row', h('span', `phbridge-dot ${dot}`), h('span', 'phbridge-head', head), s.serve.kind === 'on' && s.callersToday ? h('span', 'phbridge-muted', `· ${s.callersToday} ${s.callersToday === 1 ? 'caller' : 'callers'} today`) : null))
    if (more)
      card.append(h('p', 'phbridge-muted phbridge-small', more))
    return card
  }

  function addressCard(s: PanelState): HTMLElement | null {
    if (s.serve.kind !== 'on' || !s.local)
      return null
    const urls = h('div', 'phbridge-urls')
    const row = (label: string, url: string, note?: string) => h('div', null,
      h('div', 'phbridge-label phbridge-muted', label),
      h('div', 'phbridge-row', h('div', 'phbridge-url phbridge-grow', url), button('Copy', () => m.copy(url, 'Address'))),
      note ? h('div', 'phbridge-small phbridge-warn', note) : null)
    urls.append(row('This computer', s.local, s.portGuessed ? 'The port is a guess (6969, the app\'s): if it doesn\'t answer, look for the one playhound\'s phone remote uses.' : undefined))
    s.lan.forEach((u, i) => urls.append(row(i === 0 ? 'Your network' : 'Also', u, i === 0 && s.localOnly ? 'Only answers once Only this computer is off in the settings.' : undefined)))
    return h('div', 'phbridge-card', h('h3', null, 'Call it at'), urls)
  }

  function tokenCard(s: PanelState): HTMLElement | null {
    if (!s.token)
      return null
    const shown = showToken ? s.token : maskToken(s.token)
    // Two clicks: the old token stops working at once.
    const renew = button(sure ? 'Sure? Click again' : 'Make a new token', () => {
      if (!sure) {
        sure = true
        clearTimeout(sureTimer)
        sureTimer = window.setTimeout(() => {
          sure = false
          draw()
        }, 4000)
        draw()
        return
      }
      sure = false
      clearTimeout(sureTimer)
      renew.disabled = true
      void m.newToken().finally(draw)
    }, 'phbridge-btn phbridge-danger')
    return h('div', 'phbridge-card',
      h('h3', null, 'Token'),
      h('div', 'phbridge-row', h('div', 'phbridge-url phbridge-grow', shown), button(showToken ? 'Hide' : 'Show', () => {
        showToken = !showToken
        draw()
      }), button('Copy', () => m.copy(s.token!, 'Token'))),
      h('p', 'phbridge-muted phbridge-small', 'Every call needs it: ?token=…, or the header Authorization: Bearer … (or X-Token). Keep it to yourself: it moves your device.'),
      h('div', 'phbridge-row', renew))
  }

  function allowedCard(s: PanelState): HTMLElement {
    const chips = h('div', 'phbridge-chips')
    for (const a of Object.keys(AREA_NAMES) as Area[])
      chips.append(h('span', `phbridge-chip ${s.areas[a] ? 'phbridge-chip-on' : 'phbridge-chip-off'}`, AREA_NAMES[a]))
    return h('div', 'phbridge-card',
      h('h3', null, 'Callers may'),
      chips,
      h('div', 'phbridge-small phbridge-muted', 'Within your speed ceiling, range, intensity limit for plugins and edges. Esc (panic) stops it all. ', button('Change', () => m.openSettings(), 'phbridge-link')))
  }

  function examplesCard(s: PanelState): HTMLElement | null {
    if (s.serve.kind !== 'on' || !s.local || !s.token)
      return null
    const shown = examples({ local: s.local, lan: s.lan[0] ?? null, token: TOKEN_PLACEHOLDER })
    const real = examples({ local: s.local, lan: s.lan[0] ?? null, token: s.token })
    return h('div', 'phbridge-card', h('h3', null, 'Examples'),
      ...shown.map((e, i) => details(`ex-${e.id}`, e.title,
        h('div', 'phbridge-small phbridge-muted', e.hint),
        h('pre', 'phbridge-code', e.text),
        h('div', 'phbridge-row', button('Copy with your token', () => m.copy(real[i].text, `${e.title} example`))))))
  }

  function apiCard(s: PanelState): HTMLElement {
    const list = h('dl', 'phbridge-api')
    let area: string | null | undefined
    for (const r of s.routes) {
      if (r.area !== area) {
        area = r.area
        list.append(h('div', 'phbridge-area', r.area ? `${AREA_NAMES[r.area]}${s.areas[r.area] ? '' : ' (switched off)'}` : 'Any caller with the token'))
      }
      list.append(h('dt', null, r.path), h('dd', null, r.doc, r.args ? h('span', 'phbridge-mono', r.args) : null))
    }
    return h('div', 'phbridge-card', h('h3', null, 'Endpoints'),
      details('api', 'What you can call',
        h('p', 'phbridge-small phbridge-muted', 'GET with query parameters, or POST with JSON or form fields. Every answer is JSON: { ok: true, … } or { ok: false, error }.'),
        list))
  }

  // The recent calls keep their card and their list: a new call goes in at
  // the top and the rest stay where they are, so the list keeps its scroll
  // and a row being read doesn't jump.
  const actEmpty = h('p', 'phbridge-empty', 'None yet. Calls that change something, and any turned away, show here.')
  const actList = h('ul', 'phbridge-list')
  const actCard = h('div', 'phbridge-card', h('h3', null, 'Recent calls'), actEmpty, actList)
  const actRows = new Map<Activity, { el: HTMLElement, sig: string, time: HTMLElement, result: HTMLElement }>()
  let actDrawn = false

  function syncActivity(s: PanelState) {
    const want = s.activity.slice(0, 40)
    actEmpty.hidden = want.length > 0
    actList.hidden = !want.length
    const keep = new Set(want)
    for (const [a, row] of actRows) {
      if (!keep.has(a)) {
        row.el.remove()
        actRows.delete(a)
      }
    }
    want.forEach((a, i) => {
      let row = actRows.get(a)
      if (!row) {
        const t = h('span', 'phbridge-time')
        const result = h('span', 'phbridge-result')
        // What and who don't change for a row; the time and the count do.
        const el = h('li', 'phbridge-item', t, h('span', null, h('span', 'phbridge-what', a.what), h('span', 'phbridge-muted', ` · ${a.from}`)), result)
        // A call that lands while the panel is open is marked for a moment; the ones there on opening aren't.
        if (actDrawn)
          el.classList.add('phbridge-new')
        row = { el, sig: '', time: t, result }
        actRows.set(a, row)
      }
      const sig = `${a.at}|${a.status}|${a.ok}|${a.count}|${a.result}`
      if (sig !== row.sig) {
        row.sig = sig
        row.time.textContent = time(a.at)
        row.result.className = `phbridge-result ${a.ok ? 'phbridge-muted' : 'phbridge-err'}`
        row.result.textContent = `${a.ok ? '' : `${a.status}: `}${a.result}${a.count > 1 ? ` (×${a.count})` : ''}`
      }
      const at = actList.children[i] ?? null
      if (at !== row.el)
        actList.insertBefore(row.el, at)
    })
    actDrawn = true
  }

  function hooksCard(s: PanelState): HTMLElement {
    const card = h('div', 'phbridge-card', h('h3', null, 'Webhooks'))
    for (const p of s.urlProblems)
      card.append(h('p', 'phbridge-small phbridge-warn', p))
    if (!s.hooks.length) {
      card.append(h('p', 'phbridge-empty', 'None set. Add URLs in the settings to send what happens in playhound to Home Assistant, Node-RED or your own server.'), h('div', 'phbridge-row', button('Settings', () => m.openSettings())))
      return card
    }
    const list = h('ul', 'phbridge-list')
    for (const r of s.hooks) {
      const result = !r.at
        ? h('span', 'phbridge-result phbridge-muted', 'Nothing sent yet')
        : h('span', `phbridge-result ${r.ok ? 'phbridge-muted' : 'phbridge-err'}`,
            `${time(r.at)} ${r.event}: ${r.ok ? `answered ${r.status ?? 'OK'} in ${r.ms} ms` : r.error ?? 'failed'}`,
            r.dropped ? ` · ${r.dropped} left out` : '',
            r.restingUntil && r.restingUntil > Date.now() ? ` · resting until ${time(r.restingUntil)}` : '')
      list.append(h('li', 'phbridge-item', h('span', `phbridge-dot ${!r.at ? 'phbridge-off' : r.ok ? 'phbridge-on' : 'phbridge-bad'}`), h('span', 'phbridge-what', r.url), result))
    }
    const test = button(testing ? 'Sending…' : 'Send a test event', () => {
      testing = true
      tested = null
      draw()
      m.test().then((text) => {
        tested = { text, error: false }
      }, (err) => {
        tested = { text: err instanceof Error ? err.message : String(err), error: true }
      }).finally(() => {
        testing = false
        draw()
      })
    })
    test.disabled = testing
    card.append(list, h('div', 'phbridge-row', test))
    if (tested)
      card.append(h('p', `phbridge-small ${tested.error ? 'phbridge-err' : 'phbridge-muted'}`, tested.text))
    return card
  }

  /** Each card as last built, with what it was built from. */
  const built = new Map<string, { key: string, el: HTMLElement | null }>()

  /**
   * Build again only the cards whose inputs changed, and leave the rest in
   * the page untouched, so a selection or a scroll in them survives the
   * calls coming in.
   */
  function draw() {
    const s = m.state()
    syncActivity(s)
    const parts: [string, unknown, () => HTMLElement | null][] = [
      ['status', [s.serve, s.localOnly, s.callersToday], () => statusCard(s)],
      ['address', [s.serve.kind, s.local, s.lan, s.localOnly, s.portGuessed], () => addressCard(s)],
      ['token', [s.token, showToken, sure], () => tokenCard(s)],
      ['allowed', s.areas, () => allowedCard(s)],
      ['examples', [s.serve.kind, s.local, s.lan[0], s.token], () => examplesCard(s)],
      ['api', s.areas, () => apiCard(s)],
      ['activity', 0, () => actCard],
      ['hooks', [s.hooks, s.urlProblems, testing, tested], () => hooksCard(s)],
    ]
    const els: HTMLElement[] = []
    for (const [id, inputs, build] of parts) {
      const key = JSON.stringify(inputs)
      let b = built.get(id)
      if (!b || b.key !== key) {
        b = { key, el: build() }
        built.set(id, b)
      }
      if (b.el)
        els.push(b.el)
    }
    els.forEach((el, i) => {
      const at = wrap.children[i] ?? null
      if (at !== el)
        wrap.insertBefore(el, at)
    })
    while (wrap.children.length > els.length)
      wrap.lastElementChild!.remove()
  }

  let queued = 0
  const later = () => {
    if (queued)
      return
    queued = window.setTimeout(() => {
      queued = 0
      draw()
    }, 250)
  }
  draw()
  const off = m.onChange(later)
  return () => {
    off()
    clearTimeout(queued)
    clearTimeout(sureTimer)
    wrap.remove()
  }
}
