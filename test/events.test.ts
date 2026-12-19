import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createCoalescer, createEventLog, heartDue, namesOf } from '../src/events.ts'
import { createPlayerWatch, edgeEnded } from '../src/watch.ts'

describe('the event buffer', () => {
  it('numbers events, keeps the last ones, and says what was missed or reset', () => {
    const log = createEventLog({ size: 3, now: () => 0 })
    for (let i = 0; i < 5; i++)
      log.push('pause', { i })
    assert.equal(log.seq(), 5)
    assert.deepEqual(log.read(undefined), { seq: 5, events: [] })
    const page = log.read(0)
    assert.deepEqual(page.events.map(e => e.seq), [3, 4, 5])
    assert.equal(page.missed, 2)
    assert.equal(log.read(4).missed, undefined)
    assert.deepEqual(log.read(4).events.map(e => e.seq), [5])
    // Ahead of the newest: the bridge restarted since.
    const reset = log.read(99)
    assert.equal(reset.reset, true)
    assert.equal(reset.events.length, 3)
    assert.equal(log.read(0, new Set(['edge'])).events.length, 0)
    assert.equal(page.events[0].at, '1970-01-01T00:00:00.000Z')
  })

  it('long-polls: answers at once with news, waits for the next otherwise, gives up after wait', async () => {
    const log = createEventLog()
    log.push('play')
    const now = await log.wait(0, 5000)
    assert.ok(now)
    assert.equal(now.events.length, 1)

    // Nothing newer: waits, and the next event answers it.
    const waiting = log.wait(1, 5000)
    assert.ok(waiting)
    assert.equal(log.waiting(), 1)
    log.push('edge', { by: 'you' })
    const got = await waiting
    assert.deepEqual(got.events.map(e => e.event), ['edge'])
    assert.equal(log.waiting(), 0)

    // Without since: only what comes after it started waiting.
    const fresh = log.wait(undefined, 5000)
    assert.ok(fresh)
    log.push('finish')
    assert.deepEqual((await fresh).events.map(e => e.event), ['finish'])

    // Only the names asked for wake it.
    const picky = log.wait(log.seq(), 5000, new Set(['panic']))
    assert.ok(picky)
    log.push('pause')
    assert.equal(log.waiting(), 1)
    log.push('panic')
    assert.deepEqual((await picky).events.map(e => e.event), ['panic'])

    // Times out empty.
    const t0 = Date.now()
    const quiet = await log.wait(log.seq(), 40)
    assert.ok(quiet)
    assert.equal(quiet.events.length, 0)
    assert.ok(Date.now() - t0 >= 30)
  })

  it('limits how many wait at once, and answers them all on close', async () => {
    const log = createEventLog({ maxWaiters: 3, maxWaitersEach: 2 })
    const a = log.wait(0, 60_000, undefined, 'x')
    const b = log.wait(0, 60_000, undefined, 'x')
    assert.equal(log.wait(0, 60_000, undefined, 'x'), false)
    const c = log.wait(0, 60_000, undefined, 'y')
    assert.equal(log.wait(0, 60_000, undefined, 'z'), false)
    log.close()
    for (const p of [a, b, c])
      assert.deepEqual(await p, { seq: 0, events: [] })
  })

  it('checks the names in only=', () => {
    assert.equal(namesOf(undefined), undefined)
    assert.deepEqual([...(namesOf('edge, finish') as Set<string>)], ['edge', 'finish'])
    assert.match(namesOf('edge,boom') as string, /no event called "boom"/)
  })
})

describe('throttling', () => {
  it('passes intensity on at once, then at most once a second with the latest value', () => {
    let t = 0
    const timers: { fn: () => void, at: number }[] = []
    const out: number[] = []
    const c = createCoalescer<number>(1000, v => out.push(v), {
      now: () => t,
      setTimer: (fn, ms) => {
        timers.push({ fn, at: t + ms })
        return timers.length as unknown as ReturnType<typeof setTimeout>
      },
      clearTimer: () => {},
    })
    c.push(0.5)
    assert.deepEqual(out, [0.5])
    t = 100
    c.push(0.55)
    t = 200
    c.push(0.6)
    assert.deepEqual(out, [0.5])
    assert.equal(timers.length, 1)
    assert.equal(timers[0].at, 1000)
    t = 1000
    timers[0].fn()
    assert.deepEqual(out, [0.5, 0.6])
    // Quiet for over a second: the next goes at once.
    t = 2500
    c.push(0.7)
    assert.deepEqual(out, [0.5, 0.6, 0.7])
  })

  it('sends heart rate every N seconds, never with 0', () => {
    assert.equal(heartDue(null, 0, 0), false)
    assert.equal(heartDue(null, 0, 5), true)
    assert.equal(heartDue(0, 3000, 5), false)
    assert.equal(heartDue(0, 5000, 5), true)
  })
})

describe('what happens in the player', () => {
  it('tells a new video once its length is known, then pauses, resumes, seeks and stops', () => {
    let t = 0
    const w = createPlayerWatch({ now: () => t })
    const v = { id: null as string | null, playing: false, time: 0, duration: 0, rate: 1, hasScript: true }
    assert.deepEqual(w.update(v), [])
    t = 500
    assert.deepEqual(w.update({ ...v, id: 'Clip one.mp4', playing: true }), [])
    t = 1000
    const play = w.update({ ...v, id: 'Clip one.mp4', playing: true, time: 0.5, duration: 120 })
    assert.equal(play.length, 1)
    assert.equal(play[0].event, 'play')
    assert.deepEqual(play[0].data, { id: 'Clip one.mp4', title: 'Clip one', duration: 120, playing: true, hasScript: true })
    t = 1500
    assert.deepEqual(w.update({ ...v, id: 'Clip one.mp4', playing: true, time: 1, duration: 120 }), [])
    t = 2000
    assert.deepEqual(w.update({ ...v, id: 'Clip one.mp4', playing: false, time: 1.5, duration: 120 }).map(h => h.event), ['pause'])
    t = 2500
    const seek = w.update({ ...v, id: 'Clip one.mp4', playing: false, time: 60, duration: 120 })
    assert.deepEqual(seek.map(h => h.event), ['seek'])
    assert.deepEqual(seek[0].data, { id: 'Clip one.mp4', from: 1.5, to: 60 })
    t = 3000
    w.ownSeek()
    assert.deepEqual(w.update({ ...v, id: 'Clip one.mp4', playing: true, time: 10, duration: 120 }).map(h => h.event), ['resume'])
    t = 5000
    assert.deepEqual(w.update({ ...v }).map(h => h.event), ['stop'])
  })

  it('ends an edge when it is back to idle', () => {
    assert.equal(edgeEnded('holding', 'idle'), true)
    assert.equal(edgeEnded('rebuilding', 'idle'), true)
    assert.equal(edgeEnded('idle', 'idle'), false)
    assert.equal(edgeEnded(null, 'idle'), false)
  })
})
