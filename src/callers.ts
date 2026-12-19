/**
 * Who has called: the first call of each caller in a session gets a toast
 * in playhound (and the first that changes something, another), and the
 * status counts the callers seen today. A caller is an address and the
 * name it goes by, so two programs on this computer count as two. No ctx.
 */

import type { Caller } from './handler'
import { isLoopback } from './access'

export type Contact = 'following' | 'controlling'

/** "Event bridge: Home Assistant (192.168.1.5) is controlling playhound". */
export function contactText(c: Caller, kind: Contact): string {
  const local = isLoopback(c.address)
  const who = c.name
    ? (local ? `${c.name} on this computer` : `${c.name} (${c.address})`)
    : (local ? 'a program on this computer' : c.address)
  return `Event bridge: ${who} is ${kind === 'controlling' ? 'controlling' : 'following'} playhound`
}

const dayOf = (t: number) => new Date(t).toDateString()

export function createCallers(now: () => number = () => Date.now()) {
  const told = new Map<string, Set<Contact>>()
  let day = dayOf(now())
  const today = new Map<string, { label: string, lastAt: number, calls: number }>()
  return {
    /** Count a call that got past the token; which toast to show, if any. */
    seen(c: Caller, controlling: boolean): Contact | null {
      const t = now()
      if (dayOf(t) !== day) {
        day = dayOf(t)
        today.clear()
      }
      const key = `${c.address}\n${c.name ?? ''}`
      const e = today.get(key) ?? { label: c.label, lastAt: t, calls: 0 }
      e.lastAt = t
      e.calls++
      e.label = c.label
      today.set(key, e)
      const kinds = told.get(key) ?? new Set<Contact>()
      told.set(key, kinds)
      const kind: Contact = controlling ? 'controlling' : 'following'
      if (kinds.has(kind) || (kind === 'following' && kinds.has('controlling')))
        return null
      kinds.add(kind)
      return kind
    },
    /** Callers seen today, the latest first. */
    today() {
      if (dayOf(now()) !== day)
        return []
      return [...today.values()].sort((a, b) => b.lastAt - a.lastAt)
    },
  }
}
