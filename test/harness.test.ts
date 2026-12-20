/**
 * The whole plugin, end to end, on a fake ctx: activate() as playhound
 * calls it, then requests as the LAN server hands them over. Runs against
 * the source, and against the build (dist/index.js) when there is one.
 */

import type { Activate } from '../src/types.ts'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { fakeCtx } from './fakectx.ts'

const VERSION = (JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')) as { version: string }).version

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const modules: [string, string][] = [['source', '../src/index.ts']]
if (existsSync(new URL('../dist/index.js', import.meta.url)))
  modules.push(['build', '../dist/index.js'])

for (const [name, path] of modules) {
  describe(`the bridge (${name})`, () => {
    let f: ReturnType<typeof fakeCtx>
    let stop: () => void
    let token = ''
    const auth = () => ({ headers: { authorization: `Bearer ${token}` } })

    before(async () => {
      const activate = (await import(path)).default as Activate
      f = fakeCtx()
      const out = await activate(f.ctx)
      stop = typeof out === 'function' ? out : () => {}
      for (let i = 0; i < 50 && !f.serving(); i++)
        await sleep(5)
      token = f.store.get('token') as string
    })
    after(() => stop())

    it('serves, with a token made at first start, and says so in the status', async () => {
      assert.equal(f.serving(), true)
      assert.match(token, /^[\w-]{24}$/)
      assert.deepEqual(f.status(), { text: 'Serving', tone: 'ok', detail: 'http://127.0.0.1:6969/plugins/phbridge/, this computer only' })
      assert.ok(f.did.includes('panel function'))
      const root = await f.call('/')
      assert.deepEqual(root.json, { ok: true, app: 'playhound event bridge', version: VERSION, token: 'required' })
      const list = await f.call('/', auth())
      assert.ok(list.json.endpoints.some((e: { path: string }) => e.path === '/pulse'))
    })

    it('reads the state, and toasts the first caller', async () => {
      const s = await f.call('/state', { query: { token } })
      assert.equal(s.status, 200)
      assert.equal(s.json.player.id, 'Clip one.mp4')
      assert.equal(s.json.player.title, 'Clip one')
      assert.deepEqual(s.json.intensity, { level: 1, effective: 1, limit: 0.8 })
      assert.equal(s.json.heart.bpm, 92)
      assert.equal(s.json.panic, false)
      assert.ok(f.toasts.includes('Event bridge: curl on this computer is following playhound'))
      assert.match((f.status() as { text: string }).text, /Serving · 1 caller today/)
    })

    it('keeps the network out until Only this computer is off, and the internet always', async () => {
      assert.equal((await f.call('/state', { ...auth(), remote: '192.168.1.5' })).status, 403)
      f.setSetting('localOnly', false)
      assert.equal((await f.call('/state', { ...auth(), remote: '::ffff:192.168.1.5' })).status, 200)
      assert.equal((await f.call('/state', { ...auth(), remote: '8.8.8.8' })).status, 403)
      f.setSetting('localOnly', true)
      assert.equal((await f.call('/state', { ...auth(), remote: '192.168.1.5' })).status, 403)
    })

    it('calls an edge, and the event says the bridge did, for whom', async () => {
      const since = (await f.call('/events', auth())).json.seq
      const r = await f.call('/edge', { ...auth(), headers: { ...auth().headers, 'x-caller': 'Twitch chat' } })
      assert.equal(r.status, 200)
      assert.ok(f.toasts.includes('Event bridge: Twitch chat on this computer is controlling playhound'))
      const ev = await f.call('/events', { ...auth(), query: { since: String(since), wait: '2' } })
      const edge = ev.json.events.find((e: { event: string }) => e.event === 'edge')
      assert.equal(edge.data.by, 'bridge')
      assert.equal(edge.data.caller, 'Twitch chat on this computer')
    })

    it('moves the knob up to the plugin limit and says it was capped', async () => {
      const r = await f.call('/intensity', { ...auth(), query: { percent: '150' } })
      assert.equal(r.status, 200)
      assert.equal(r.json.level, 0.8)
      assert.equal(r.json.capped, true)
      assert.match(r.json.note, /Settings → Plugins/)
      assert.equal((await f.call('/intensity', { ...auth(), query: { level: '7' } })).status, 400)
      assert.equal((await f.call('/intensity', auth())).status, 400)
    })

    it('strokes, keeps the one control, and pulses back to the stroke', async () => {
      f.did.length = 0
      assert.equal((await f.call('/stroke', { ...auth(), query: { spm: '80', depth: '0.6' } })).status, 200)
      assert.equal((await f.call('/stroke', { ...auth(), method: 'POST', headers: { ...auth().headers, 'content-type': 'application/json' }, body: '{"spm":100}' })).status, 200)
      assert.deepEqual(f.did.filter(d => d === 'take'), ['take'])
      assert.equal(f.did.at(-1), 'set {"spm":100,"depth":0.6}')
      const p = await f.call('/pulse', { ...auth(), query: { ms: '100', spm: '200' } })
      assert.equal(p.json.then, 'stroke')
      assert.equal(f.did.at(-1), 'set {"spm":200,"depth":1}')
      await sleep(160)
      assert.equal(f.did.at(-1), 'set {"depth":0.6,"shape":"sine","spm":100}')
      assert.equal((await f.call('/state', auth())).json.motion.bridge, 'stroke')
    })

    it('answers 409 after the user\'s Stop, and tells listeners it lost the stroke', async () => {
      const since = (await f.call('/events', auth())).json.seq
      f.userStop()
      const lost = await f.call('/events', { ...auth(), query: { since: String(since), wait: '3', only: 'motion-stopped' } })
      assert.deepEqual(lost.json.events.map((e: { data: unknown }) => e.data), [{ reason: 'stopped' }])
      const r = await f.call('/stroke', { ...auth(), query: { spm: '80' } })
      assert.equal(r.status, 409)
      assert.match(r.json.error, /Press Start .*Allow next to Event bridge/)
      assert.equal((await f.call('/pulse', auth())).status, 409)
      f.userStart()
      assert.equal((await f.call('/position', { ...auth(), query: { pos: '0.3', ms: '200' } })).status, 200)
      assert.ok(f.did.includes('move 0.3 200'))
      assert.equal((await f.call('/pattern', { ...auth(), query: { actions: '0:10,400:90,800:10', loop: '1' } })).json.points, 3)
      assert.equal((await f.call('/release', auth())).status, 200)
    })

    it('does nothing during panic but read', async () => {
      f.panic(true)
      assert.equal((await f.call('/stroke', { ...auth(), query: { spm: '80' } })).status, 423)
      assert.equal((await f.call('/edge', auth())).status, 423)
      assert.equal((await f.call('/play', { ...auth(), query: { id: 'Other.mp4' } })).status, 423)
      assert.equal((await f.call('/state', auth())).json.panic, true)
      f.panic(false)
      const ev = (await f.call('/events', { ...auth(), query: { since: '0', only: 'panic,panic-lifted' } })).json.events
      assert.deepEqual(ev.map((e: { event: string }) => e.event), ['panic', 'panic-lifted'])
    })

    it('long-polls: waits for the next event and answers with it', async () => {
      const since = (await f.call('/events', auth())).json.seq
      const waiting = f.call('/events', { ...auth(), query: { since: String(since), wait: '10' } })
      await sleep(20)
      f.pause()
      const r = await waiting
      assert.equal(r.json.ok, true)
      assert.deepEqual(r.json.events.map((e: { event: string }) => e.event), ['pause'])
      assert.equal(r.json.seq, since + 1)
      assert.equal((await f.call('/events', { ...auth(), query: { only: 'nope' } })).status, 400)
    })

    it('plays from the library by id or title, and seeks', async () => {
      assert.equal((await f.call('/library', { ...auth(), query: { q: 'pmv' } })).json.videos[0].id, 'Other.mp4')
      assert.equal((await f.call('/play', { ...auth(), query: { title: 'other' } })).json.id, 'Other.mp4')
      assert.equal((await f.call('/play', { ...auth(), query: { id: 'Missing.mp4' } })).status, 404)
      assert.equal((await f.call('/play', { ...auth(), query: { title: 'o' } })).status, 400)
      const s = await f.call('/seek', { ...auth(), query: { t: '500' } })
      assert.equal(s.json.time, 120)
      const ev = (await f.call('/events', { ...auth(), query: { since: '0', only: 'seek' } })).json.events
      assert.equal(ev.at(-1).data.by, 'curl on this computer')
      assert.equal((await f.call('/next', auth())).status, 409)
    })

    it('sends events to webhooks with the secret, and a test on demand', async () => {
      f.setSetting('webhooks', 'http://hook.test/playhound\nnot a url')
      f.setSetting('secret', 's3cret')
      f.resume()
      await sleep(20)
      const sent = f.fetched.find(x => JSON.parse(String(x.init.body)).event === 'resume')
      assert.ok(sent)
      assert.equal(sent.url, 'http://hook.test/playhound')
      assert.equal((sent.init.headers as Record<string, string>)['X-Playhound-Secret'], 's3cret')
      const body = JSON.parse(String(sent.init.body))
      assert.deepEqual(Object.keys(body), ['event', 'at', 'seq', 'data'])
      assert.equal(body.data.id, 'Clip one.mp4')
      f.setSetting('hookPlayback', false)
      const before = f.fetched.length
      f.pause()
      await sleep(20)
      assert.equal(f.fetched.length, before)
    })

    it('obeys the switches, answers preflights, and slows a flood', async () => {
      f.setSetting('allowMotion', false)
      const r = await f.call('/pulse', auth())
      assert.equal(r.status, 403)
      assert.match(r.json.error, /Motion is switched off/)
      f.setSetting('allowMotion', true)
      assert.equal((await f.call('/pulse', { method: 'OPTIONS' })).status, 204)
      assert.equal((await f.call('/notify', { ...auth(), query: { text: 'Hello' } })).status, 200)
      assert.ok(f.toasts.includes('Hello'))
      let limited = 0
      for (let i = 0; i < 60; i++) {
        if ((await f.call('/state', { ...auth(), remote: '127.0.0.2' })).status === 429)
          limited++
      }
      assert.ok(limited > 0)
    })
  })
}
