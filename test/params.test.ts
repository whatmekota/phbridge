import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { actions, bool, BridgeError, describeCall, num, oneOf, readParams, routeOf } from '../src/params.ts'

const status = (fn: () => unknown) => {
  try {
    fn()
  }
  catch (err) {
    return err instanceof BridgeError ? err.status : -1
  }
  return 0
}

describe('reading a request', () => {
  it('merges the query with a JSON, form or plain-text body, the body winning', () => {
    assert.deepEqual(readParams({ level: '0.5', token: 't' }, { 'content-type': 'application/json' }, '{"level":0.8}'), { level: 0.8, token: 't' })
    assert.deepEqual(readParams({}, { 'content-type': 'application/x-www-form-urlencoded' }, 'spm=80&depth=0.5'), { spm: '80', depth: '0.5' })
    // curl -d "hello" sends a form type with no '=': the toast's text.
    assert.deepEqual(readParams({}, { 'content-type': 'application/x-www-form-urlencoded' }, 'hello there'), { text: 'hello there' })
    // A bare list is a pattern.
    assert.deepEqual(readParams({}, {}, '[{"at":0,"pos":10}]'), { actions: [{ at: 0, pos: 10 }] })
    assert.equal(status(() => readParams({}, { 'content-type': 'application/json' }, '{nope')), 400)
    assert.equal(status(() => readParams({}, { 'content-type': 'application/json' }, '"just a string"')), 400)
  })

  it('checks numbers, ranges, switches and words, saying what is wrong', () => {
    assert.equal(num({ spm: ' 80 ' }, 'spm', { min: 0, max: 600 }), 80)
    assert.equal(num({ spm: '' }, 'spm', { min: 0, max: 600 }), undefined)
    assert.throws(() => num({ spm: 'fast' }, 'spm', { min: 0, max: 600 }), /spm must be a number/)
    assert.throws(() => num({ level: '3' }, 'level', { min: 0.1, max: 2 }), /from 0.1 to 2/)
    assert.throws(() => num({}, 'pos', { min: 0, max: 1, required: true }), /Give pos/)
    assert.equal(bool({ loop: '' }, 'loop'), true)
    assert.equal(bool({ loop: 'off' }, 'loop'), false)
    assert.equal(bool({}, 'loop'), undefined)
    assert.throws(() => bool({ loop: 'maybe' }, 'loop'), /true or false/)
    assert.equal(oneOf({ shape: 'SAW' }, 'shape', ['sine', 'saw'] as const), 'saw')
    assert.throws(() => oneOf({ shape: 'zigzag' }, 'shape', ['sine', 'saw'] as const), /one of sine, saw/)
  })

  it('reads a pattern as objects, pairs, JSON text or at:pos, sorted, within bounds', () => {
    const want = [{ at: 0, pos: 10 }, { at: 500, pos: 90 }]
    assert.deepEqual(actions({ actions: [{ at: 500, pos: 90 }, { at: 0, pos: 10 }] }), want)
    assert.deepEqual(actions({ actions: [[0, 10], [500, 90]] }), want)
    assert.deepEqual(actions({ actions: '[{"at":0,"pos":10},{"at":500,"pos":90}]' }), want)
    assert.deepEqual(actions({ actions: '0:10, 500:90' }), want)
    assert.throws(() => actions({ actions: '0:10,500:190' }), /pos must be from 0/)
    assert.throws(() => actions({ actions: '0-10' }), /isn't at:pos/)
    assert.throws(() => actions({ actions: [] }), /no points/)
    assert.throws(() => actions({}), /Give actions/)
  })

  it('turns a path into a route, and a call into a line without the token', () => {
    assert.equal(routeOf('/'), '/')
    assert.equal(routeOf(''), '/')
    assert.equal(routeOf('/Intensity/Nudge/'), '/intensity/nudge')
    assert.equal(routeOf('//edge%2Fend'), '/edge/end')
    assert.equal(describeCall('/pulse', { ms: '1500', token: 'secret', from: 'x', spm: 140 }), '/pulse ms=1500 spm=140')
    assert.equal(describeCall('/pattern', { actions: [1, 2, 3] }), '/pattern actions=3 points')
  })
})
