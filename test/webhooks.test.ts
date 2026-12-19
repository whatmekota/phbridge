import type { BridgeEvent } from '../src/events.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createWebhooks, hookedEvents, parseUrls, payloadOf, requestOf } from '../src/webhooks.ts'

const ev = (seq: number, event: BridgeEvent['event'] = 'pause'): BridgeEvent => ({ seq, event, at: '2026-12-20T10:00:00.000Z', data: { id: 'a.mp4' } })
const tick = () => new Promise(r => setImmediate(r))
/** Let queued sends run (each waits a few microtasks). */
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const settle = async (n = 20) => {
  for (let i = 0; i < n; i++)
    await tick()
}

describe('webhooks', () => {
  it('reads URLs one a line, and says what is wrong with each', () => {
    const r = parseUrls('http://ha.local:8123/api/webhook/x\n\n# a note\nftp://nope\nnot a url\nhttp://ha.local:8123/api/webhook/x\nhttps://example.com/hook')
    assert.deepEqual(r.urls, ['http://ha.local:8123/api/webhook/x', 'https://example.com/hook'])
    assert.deepEqual(r.problems, ['Line 4: only http and https addresses.', 'Line 5 isn\'t an address.'])
  })

  it('sends { event, at, seq, data } with the secret as a header', () => {
    assert.deepEqual(JSON.parse(payloadOf(ev(7, 'edge'))), { event: 'edge', at: '2026-12-20T10:00:00.000Z', seq: 7, data: { id: 'a.mp4' } })
    const req = requestOf(ev(1), 'shh')
    assert.equal(req.method, 'POST')
    assert.equal(req.headers['X-Playhound-Secret'], 'shh')
    assert.equal(req.headers['Content-Type'], 'application/json')
    assert.equal(requestOf(ev(1), '').headers['X-Playhound-Secret'], undefined)
  })

  it('lets out the events whose switches are on', () => {
    const on = hookedEvents({ hookPlayback: true, hookSession: false, hookIntensity: false, hookSafety: true }, false)
    assert.ok(on.has('play') && on.has('panic') && on.has('test'))
    assert.ok(!on.has('edge') && !on.has('intensity') && !on.has('heart'))
    assert.ok(hookedEvents({}, true).has('heart'))
  })

  it('sends in order, tries a failure once more, then gives up on that event', async () => {
    const seen: string[] = []
    let fail = 1
    const results: boolean[] = []
    const hooks = createWebhooks({
      fetch: async (url, init) => {
        seen.push(`${url} ${JSON.parse(String(init.body)).seq}`)
        if (fail-- > 0)
          throw new Error('refused')
        return { ok: true, status: 200 }
      },
      retryMs: 1,
      onResult: r => results.push(r.ok),
    })
    hooks.configure(['http://a/'], '')
    hooks.send(ev(1))
    hooks.send(ev(2))
    await new Promise(r => setTimeout(r, 30))
    assert.deepEqual(seen, ['http://a/ 1', 'http://a/ 1', 'http://a/ 2'])
    assert.deepEqual(results, [true, true])

    // A 404 is the URL's fault: no second try.
    seen.length = 0
    const h2 = createWebhooks({ fetch: async (url) => {
      seen.push(url)
      return { ok: false, status: 404 }
    }, retryMs: 1 })
    h2.configure(['http://b/'], '')
    h2.send(ev(3))
    await settle()
    assert.deepEqual(seen, ['http://b/'])
    assert.equal(h2.results()[0].error, 'It answered 404')
  })

  it('rests a URL that keeps failing, counting what it leaves out, and a test wakes it', async () => {
    let t = 0
    let calls = 0
    const hooks = createWebhooks({
      fetch: async () => {
        calls++
        return { ok: false, status: 500 }
      },
      now: () => t,
      retryMs: 0,
      failLimit: 2,
      restMs: 60_000,
    })
    hooks.configure(['http://dead/'], '')
    hooks.send(ev(1))
    hooks.send(ev(2))
    await sleep(80)
    assert.equal(calls, 4) // two events, each tried twice
    const r = hooks.results()[0]
    assert.equal(r.ok, false)
    assert.equal(r.restingUntil, 60_000)
    hooks.send(ev(3))
    hooks.send(ev(4))
    await settle()
    assert.equal(calls, 4)
    // After the rest, a fresh start, and the left-out count goes with the next result.
    t = 61_000
    hooks.send(ev(5))
    await sleep(80)
    assert.equal(calls, 6)
    assert.equal(hooks.results()[0].dropped, 2)
    const tested = await hooks.test(ev(6, 'test'))
    assert.equal(tested.length, 1)
    assert.equal(calls, 8)
  })

  it('times out a URL that never answers', async () => {
    const hooks = createWebhooks({ fetch: () => new Promise(() => {}), timeoutMs: 20, retryMs: 1 })
    hooks.configure(['http://slow/'], '')
    const [r] = await hooks.test(ev(1, 'test'))
    assert.equal(r.ok, false)
    assert.match(r.error ?? '', /No answer in/)
  })

  it('keeps the queue short when a URL is slow', async () => {
    let release: () => void = () => {}
    let calls = 0
    const dropped: number[] = []
    const hooks = createWebhooks({
      fetch: () => {
        calls++
        return new Promise(resolve => (release = () => resolve({ ok: true, status: 200 })))
      },
      maxQueue: 3,
      timeoutMs: 10_000,
      onResult: r => dropped.push(r.dropped),
    })
    hooks.configure(['http://slow/'], '')
    for (let i = 1; i <= 10; i++)
      hooks.send(ev(i))
    await settle()
    // One in flight, three queued, six left out.
    for (let i = 0; i < 4; i++) {
      release()
      await settle()
    }
    assert.equal(calls, 4)
    assert.deepEqual(dropped, [6, 0, 0, 0])
    hooks.close()
  })
})
