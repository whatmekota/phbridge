/**
 * The intensity knob as callers see it. playhound moves the knob toward a
 * plugin's level a little at a time and never past the user's limit for
 * plugins, so the answer says where it will stop and whether it was capped.
 * No ctx.
 */

export const KNOB_MIN = 0.1
export const KNOB_MAX = 2

const round = (n: number) => Math.round(n * 100) / 100

/**
 * Where a nudge starts: the level the bridge is ramping to while the knob
 * is still on its way there, else where the knob is (the user may have
 * turned it since).
 */
export function nudgeBase(current: number, ramp: { from: number, to: number } | null): number {
  if (!ramp)
    return current
  const lo = Math.min(ramp.from, ramp.to) - 0.005
  const hi = Math.max(ramp.from, ramp.to) + 0.005
  return current >= lo && current <= hi ? ramp.to : current
}

export function clampKnob(level: number): number {
  return Math.min(KNOB_MAX, Math.max(KNOB_MIN, round(level)))
}

/** The answer to a knob change: what was asked, where it will stop, and why it stops short. */
export function knobAnswer(asked: number, willStop: number, limit: number) {
  const capped = willStop < asked - 0.004
  const out: Record<string, unknown> = { asked: round(asked), level: round(willStop), limit: round(limit), capped }
  if (capped)
    out.note = `Capped at ${Math.round(limit * 100)}%, the most playhound lets plugins set. The user can raise it in Settings → Plugins ("Plugins may set intensity up to").`
  return out
}
