import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createRateLimiter } from '../src/ratelimit.ts'

describe('rate limit', () => {
  it('lets a burst through, then the steady rate, per address', () => {
    let t = 0
    const lim = createRateLimiter({ perSecond: 20, burst: 5, now: () => t })
    for (let i = 0; i < 5; i++)
      assert.equal(lim.take('a').ok, true)
    const no = lim.take('a')
    assert.equal(no.ok, false)
    assert.equal(!no.ok && no.retryAfterS, 1)
    // Another address has its own bucket.
    assert.equal(lim.take('b').ok, true)
    // 50 ms later one more has come in (20 a second).
    t += 50
    assert.equal(lim.take('a').ok, true)
    assert.equal(lim.take('a').ok, false)
    // A quiet second fills the burst again, no more.
    t += 1000
    for (let i = 0; i < 5; i++)
      assert.equal(lim.take('a').ok, true)
    assert.equal(lim.take('a').ok, false)
  })

  it('forgets the quietest address when there are too many', () => {
    let t = 0
    const lim = createRateLimiter({ burst: 1, maxKeys: 2, now: () => t })
    lim.take('a')
    t = 1
    lim.take('b')
    t = 2
    lim.take('c') // 'a' goes
    assert.equal(lim.take('a').ok, true)
  })
})
