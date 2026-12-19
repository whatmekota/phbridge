/**
 * Who may call: the token, where a request comes from, and what to call the
 * caller in the activity list and the toast. No ctx here.
 */

import type { Params } from './params'

// ─── Where it comes from ─────────────────────────────────────────────────────

/** The address as written for IPv4: no brackets, no zone, `::ffff:` taken off. */
export function plainAddress(remote: string): string {
  let a = String(remote ?? '').trim()
  if (a.startsWith('[') && a.endsWith(']'))
    a = a.slice(1, -1)
  a = a.replace(/%.*$/, '')
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a)
  return mapped ? mapped[1] : a
}

function v4(a: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a)
  if (!m)
    return null
  const p = m.slice(1).map(Number)
  return p.every(n => n <= 255) ? p : null
}

/** This computer: 127.x.x.x, ::1, or either written as IPv6. */
export function isLoopback(remote: string): boolean {
  const a = plainAddress(remote)
  const p = v4(a)
  if (p)
    return p[0] === 127
  return a === '::1' || a === '0:0:0:0:0:0:0:1'
}

/** This computer or the local network: loopback, 10/8, 172.16/12, 192.168/16, link-local, and the IPv6 ones (fc00::/7, fe80::/10). */
export function isPrivate(remote: string): boolean {
  const a = plainAddress(remote)
  const p = v4(a)
  if (p) {
    const [x, y] = p
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254)
  }
  if (!a.includes(':'))
    return false
  const lower = a.toLowerCase()
  if (lower === '::1')
    return true
  const first = Number.parseInt(lower.split(':')[0] || '0', 16)
  return (first & 0xFFC0) === 0xFE80 || (first & 0xFE00) === 0xFC00
}

export const WHERE_TO_SWITCH = 'Settings → Plugins → Event bridge'

/**
 * Null when a request from `remote` may go on; otherwise the 403 sentence.
 * With "Only this computer" on, only loopback. Off, the local network too,
 * never the internet (the app's server listens on every adapter).
 */
export function refuseFrom(remote: string, localOnly: boolean): string | null {
  if (isLoopback(remote))
    return null
  if (localOnly)
    return `Only this computer may call the event bridge. To let devices on your network call it, switch off Only this computer in ${WHERE_TO_SWITCH}.`
  if (!isPrivate(remote))
    return 'The event bridge answers this computer and your local network only.'
  return null
}

// ─── The token ───────────────────────────────────────────────────────────────

/** 24 URL-safe characters (144 random bits) from `random`, which fills a byte array. */
export function newToken(random: (bytes: Uint8Array) => Uint8Array = b => crypto.getRandomValues(b)): string {
  const b = random(new Uint8Array(18))
  let s = ''
  for (const x of b)
    s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** What the caller sent as the token: `Authorization: Bearer …`, `X-Token`, or `token` in the query or body. */
export function tokenOf(headers: Record<string, string>, params: Params): string | null {
  const auth = /^\s*bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? '')
  if (auth)
    return auth[1]
  const x = headers['x-token']?.trim()
  if (x)
    return x
  const t = params.token
  return typeof t === 'string' && t.trim() ? t.trim() : null
}

/** Whether two tokens are the same, taking as long whichever character differs. */
export function sameToken(given: string | null, real: string | null): boolean {
  if (!given || !real)
    return false
  let diff = given.length ^ real.length
  for (let i = 0; i < real.length; i++)
    diff |= real.charCodeAt(i) ^ given.charCodeAt(i % Math.max(1, given.length))
  return diff === 0
}

/** The token with all but its last four characters hidden. */
export function maskToken(t: string | null): string {
  if (!t)
    return '—'
  return `${'•'.repeat(Math.max(4, t.length - 4))}${t.slice(-4)}`
}

// ─── Who it is ───────────────────────────────────────────────────────────────

/** Known callers by their User-Agent, first match wins. */
const AGENTS: [RegExp, string][] = [
  [/home ?assistant/i, 'Home Assistant'],
  [/node-?red/i, 'Node-RED'],
  [/streamer\.?bot/i, 'Streamer.bot'],
  [/\bobs\b|obs-browser|obs-studio/i, 'OBS'],
  [/companion/i, 'Companion'],
  [/^curl\//i, 'curl'],
  [/^wget/i, 'Wget'],
  [/powershell/i, 'PowerShell'],
  [/unity/i, 'a Unity game'],
  [/python|aiohttp|httpx/i, 'a Python script'],
  [/^node|undici|axios|\bgot\b/i, 'a Node script'],
  [/okhttp|^java/i, 'a Java app'],
  [/mozilla\/|chrome\/|safari\/|firefox\//i, 'a web page'],
]

/** A name typed by a caller, made safe to show: printable, short. */
function cleanName(s: string): string | null {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001F\u007F<>]+/g, ' ').replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, 40) : null
}

/**
 * What to call the caller: the name it gives itself (`X-Caller` header, or
 * `from` in the query or body), else one read off its User-Agent when that
 * says something ("Home Assistant", "curl", "MyMod"), else null.
 */
export function callerName(headers: Record<string, string>, params: Params): string | null {
  const own = headers['x-caller'] ?? (typeof params.from === 'string' ? params.from : undefined)
  if (own) {
    const n = cleanName(own)
    if (n)
      return n
  }
  const ua = (headers['user-agent'] ?? '').trim()
  if (!ua)
    return null
  for (const [re, name] of AGENTS) {
    if (re.test(ua))
      return name
  }
  // "MyMod/1.2 (…)" → "MyMod": a product name says who it is.
  const m = /^([A-Z][\w.-]{1,30})(?:\/[\w.]+)?/i.exec(ua)
  return m ? cleanName(m[1]) : null
}

/** "Home Assistant (192.168.1.5)", "curl on this computer", or the address alone. */
export function callerLabel(name: string | null, remote: string): string {
  const a = plainAddress(remote) || 'somewhere unknown'
  if (isLoopback(remote))
    return name ? `${name} on this computer` : 'this computer'
  return name ? `${name} (${a})` : a
}
