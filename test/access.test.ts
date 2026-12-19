import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { callerLabel, callerName, isLoopback, isPrivate, maskToken, newToken, refuseFrom, sameToken, tokenOf } from '../src/access.ts'
import { createHandler } from '../src/handler.ts'
import { createRateLimiter } from '../src/ratelimit.ts'

describe('who may call', () => {
  it('knows this computer and the local network, however the address is written', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '[::1]', '127.0.0.53'])
      assert.equal(isLoopback(a), true, a)
    for (const a of ['192.168.1.5', '::ffff:192.168.1.5', '10.0.0.1', '', 'localhost'])
      assert.equal(isLoopback(a), false, a)
    for (const a of ['192.168.1.5', '10.1.2.3', '172.20.0.1', '169.254.1.1', 'fe80::1%eth0', 'fd00::5', '::ffff:10.0.0.2'])
      assert.equal(isPrivate(a), true, a)
    for (const a of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '::ffff:1.2.3.4', ''])
      assert.equal(isPrivate(a), false, a)
  })

  it('takes only this computer by default, the network when that is off, never the internet', () => {
    assert.equal(refuseFrom('127.0.0.1', true), null)
    assert.match(refuseFrom('192.168.1.5', true)!, /Only this computer.*switch off/)
    assert.equal(refuseFrom('192.168.1.5', false), null)
    assert.match(refuseFrom('8.8.8.8', false)!, /local network only/)
  })

  it('makes url-safe tokens, finds them in a header or the query, and compares them', () => {
    const t = newToken()
    assert.match(t, /^[\w-]{24}$/)
    assert.notEqual(newToken(), t)
    assert.equal(tokenOf({ authorization: `Bearer ${t}` }, {}), t)
    assert.equal(tokenOf({ 'x-token': t }, {}), t)
    assert.equal(tokenOf({}, { token: t }), t)
    assert.equal(tokenOf({ authorization: 'Basic abc' }, {}), null)
    assert.equal(sameToken(t, t), true)
    assert.equal(sameToken(`${t}x`, t), false)
    assert.equal(sameToken('', t), false)
    assert.equal(sameToken(t, null), false)
    assert.equal(maskToken('abcdefghijklmnopqrstuvwx').endsWith('uvwx'), true)
    assert.equal(maskToken('abcdefghijklmnopqrstuvwx').includes('abcd'), false)
  })

  it('names callers by what they say, or their User-Agent', () => {
    assert.equal(callerName({ 'user-agent': 'HomeAssistant/2026.1 aiohttp/3.9 Python/3.13' }, {}), 'Home Assistant')
    assert.equal(callerName({ 'user-agent': 'curl/8.4.0' }, {}), 'curl')
    assert.equal(callerName({ 'user-agent': 'MyMod/1.2 (BepInEx)' }, {}), 'MyMod')
    assert.equal(callerName({ 'x-caller': ' Twitch <b>bot</b> ' }, {}), 'Twitch b bot /b')
    assert.equal(callerName({}, { from: 'Streamer.bot' }), 'Streamer.bot')
    assert.equal(callerName({}, {}), null)
    assert.equal(callerLabel('Home Assistant', '::ffff:192.168.1.5'), 'Home Assistant (192.168.1.5)')
    assert.equal(callerLabel('curl', '127.0.0.1'), 'curl on this computer')
  })
})

describe('the request pipeline', () => {
  const routes = [
    { path: '/state', doc: '', run: () => ({ body: { here: true } }) },
    { path: '/edge', area: 'session' as const, changes: true, doc: '', run: () => ({ body: { called: true } }) },
    { path: '/notify', changes: true, duringPanic: true, doc: '', run: () => ({ body: {} }) },
  ]
  const setup = (o: { localOnly?: boolean, session?: boolean, panic?: boolean } = {}) => {
    const calls: { status: number, authed: boolean }[] = []
    const handle = createHandler({
      routes,
      info: () => ({ app: 'playhound event bridge' }),
      localOnly: () => o.localOnly ?? true,
      areas: () => ({ session: o.session ?? true, playback: true, motion: true }),
      token: () => 'the-right-token-1234',
      panicked: () => !!o.panic,
      limiter: createRateLimiter(),
      onCall: r => calls.push({ status: r.status, authed: r.authed }),
    })
    const req = (path: string, extra: { remote?: string, headers?: Record<string, string>, query?: Record<string, string>, method?: string, body?: string } = {}) => handle({
      method: extra.method ?? 'GET',
      path,
      query: extra.query ?? {},
      headers: extra.headers ?? {},
      body: null,
      remote: extra.remote ?? '127.0.0.1',
      text: () => extra.body ?? '',
      json: () => null,
    })
    return { req, calls }
  }
  const good = { query: { token: 'the-right-token-1234' } }

  it('answers / without the token with nothing but what it is, and needs the token for the rest', async () => {
    const { req } = setup()
    const root = await req('/')
    assert.deepEqual(root.json, { ok: true, app: 'playhound event bridge' })
    const no = await req('/state')
    assert.equal(no.status, 401)
    assert.match((no.json as { error: string }).error, /needs the token/)
    const wrong = await req('/state', { headers: { authorization: 'Bearer nope' } })
    assert.match((wrong.json as { error: string }).error, /token is wrong/)
    const yes = await req('/state', { headers: { authorization: 'Bearer the-right-token-1234' } })
    assert.deepEqual(yes.json, { ok: true, here: true })
    assert.equal(yes.headers?.['Access-Control-Allow-Origin'], '*')
  })

  it('refuses the network, switched-off areas and changes during panic, with fitting statuses', async () => {
    assert.equal((await setup().req('/state', { ...good, remote: '192.168.1.5' })).status, 403)
    assert.equal((await setup({ localOnly: false }).req('/state', { ...good, remote: '192.168.1.5' })).status, 200)
    assert.equal((await setup({ session: false }).req('/edge', good)).status, 403)
    assert.equal((await setup({ panic: true }).req('/edge', good)).status, 423)
    assert.equal((await setup({ panic: true }).req('/state', good)).status, 200)
    assert.equal((await setup({ panic: true }).req('/notify', good)).status, 200)
    assert.equal((await setup().req('/nothing', good)).status, 404)
    assert.equal((await setup().req('/state', { ...good, method: 'PUT' })).status, 405)
  })

  it('answers a browser\'s preflight without the token, and takes the token from a POST body', async () => {
    const pre = await setup().req('/edge', { method: 'OPTIONS', headers: { 'access-control-request-private-network': 'true' } })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers?.['Access-Control-Allow-Private-Network'], 'true')
    assert.match(pre.headers?.['Access-Control-Allow-Headers'] ?? '', /Authorization/)
    const post = await setup().req('/edge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"token":"the-right-token-1234"}' })
    assert.equal(post.status, 200)
  })

  it('says which calls had the token', async () => {
    const { req, calls } = setup()
    await req('/state')
    await req('/state', good)
    assert.deepEqual(calls.map(c => c.authed), [false, true])
  })
})
