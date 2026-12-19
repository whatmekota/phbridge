/**
 * The form under Event bridge in Settings → Plugins, and what it means.
 * No ctx: the buttons' actions are given.
 */

import type { Area } from './handler'
import type { HookGroup } from './webhooks'
import type { SettingField } from './types'
import { parseUrls } from './webhooks'

export interface Config {
  localOnly: boolean
  areas: Record<Area, boolean>
  urls: string[]
  urlProblems: string[]
  secret: string
  hooks: Record<HookGroup, boolean>
  /** Seconds between heart-rate events; 0 sends none. */
  heartEvery: number
}

const on = (v: unknown, dflt: boolean) => (typeof v === 'boolean' ? v : dflt)

export function readConfig(v: Record<string, unknown>): Config {
  const { urls, problems } = parseUrls(typeof v.webhooks === 'string' ? v.webhooks : '')
  const heart = Number(v.heartEvery)
  return {
    localOnly: on(v.localOnly, true),
    areas: {
      session: on(v.allowSession, true),
      playback: on(v.allowPlayback, true),
      motion: on(v.allowMotion, true),
    },
    urls,
    urlProblems: problems,
    secret: typeof v.secret === 'string' ? v.secret.trim() : '',
    hooks: {
      hookPlayback: on(v.hookPlayback, true),
      hookSession: on(v.hookSession, true),
      hookIntensity: on(v.hookIntensity, true),
      hookSafety: on(v.hookSafety, true),
    },
    heartEvery: Number.isFinite(heart) ? Math.max(0, Math.min(300, Math.round(heart))) : 0,
  }
}

export function fields(o: { test: () => Promise<string>, newToken: () => Promise<string> }): SettingField[] {
  const hooked = (v: Record<string, unknown>) => parseUrls(String(v.webhooks ?? '')).urls.length > 0
  return [
    { type: 'heading', label: 'Who may call', hint: 'Every call needs the token from the Event bridge panel.' },
    {
      key: 'localOnly',
      type: 'switch',
      label: 'Only this computer',
      hint: 'Off: devices on your local network may call too (Home Assistant, a phone), still with the token. Never the internet.',
      default: true,
    },
    {
      key: 'newToken',
      type: 'button',
      label: 'Token',
      text: 'Make a new token',
      tone: 'danger',
      hint: 'The old one stops working at once: every caller needs the new one.',
      run: () => o.newToken(),
    },
    { type: 'heading', label: 'What callers may do' },
    { key: 'allowSession', type: 'switch', label: 'Edges and intensity', hint: 'Call an edge, end one, move the intensity knob (never past your limit for plugins).', default: true },
    { key: 'allowPlayback', type: 'switch', label: 'Playback', hint: 'Play a video from your library, pause, seek, change the speed, list your videos.', default: true },
    { key: 'allowMotion', type: 'switch', label: 'Motion', hint: 'Move your device: strokes, positions, patterns and pulses, within your speed ceiling, range and knob.', default: true },
    { type: 'heading', label: 'Webhooks', hint: 'Send what happens in playhound to other apps, as a POST of JSON.' },
    {
      key: 'webhooks',
      type: 'textarea',
      label: 'Webhook URLs',
      placeholder: 'http://homeassistant.local:8123/api/webhook/playhound',
      hint: 'One a line, up to 10.',
      rows: 3,
      default: '',
    },
    { key: 'secret', type: 'password', label: 'Secret', hint: 'Sent as the X-Playhound-Secret header, so the other end can tell it\'s you. Optional.', default: '', when: hooked },
    { key: 'hookPlayback', type: 'switch', label: 'Playback', hint: 'play, pause, resume, seek, ended, stop', default: true, when: hooked },
    { key: 'hookSession', type: 'switch', label: 'Edges and finishes', hint: 'edge, edge-end, finish', default: true, when: hooked },
    { key: 'hookIntensity', type: 'switch', label: 'Intensity', hint: 'At most one a second', default: true, when: hooked },
    { key: 'hookSafety', type: 'switch', label: 'Panic', hint: 'panic, panic-lifted, motion-stopped', default: true, when: hooked },
    { key: 'heartEvery', type: 'slider', label: 'Heart rate every', min: 0, max: 60, step: 1, unit: ' s', hint: '0: off. Also how often heart events reach /events.', default: 0 },
    { key: 'test', type: 'button', label: 'Try them', text: 'Send a test event', run: () => o.test(), when: hooked },
  ]
}
