/** The panel's look, on playhound's theme variables. Every class starts with phbridge- (plugin styles are global). */
export const CSS = `
.phbridge { display: flex; flex-direction: column; gap: 10px; padding: 12px; flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; box-sizing: border-box; color: var(--text); font-size: 13px; line-height: 1.45; }
.phbridge h3 { margin: 0 0 8px; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--text-muted, color-mix(in srgb, var(--text) 60%, transparent)); }
.phbridge p { margin: 6px 0; }
.phbridge [hidden] { display: none !important; }
.phbridge-card { container-type: inline-size; background: var(--bg-850, rgba(255,255,255,.03)); border: 1px solid var(--border); border-radius: var(--radius-md, 10px); padding: 12px; }
.phbridge-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.phbridge-grow { flex: 1 1 auto; min-width: 0; }
.phbridge-btn { height: 28px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg-800, rgba(255,255,255,.06)); color: var(--text); font: inherit; font-weight: 500; cursor: pointer; flex: none; }
.phbridge-btn:hover:not(:disabled) { background: var(--bg-700, rgba(255,255,255,.1)); border-color: var(--border-strong, var(--border)); }
.phbridge-btn:active:not(:disabled) { background: var(--bg-800, rgba(255,255,255,.06)); }
.phbridge :is(button, summary):focus-visible { outline: none; box-shadow: 0 0 0 3px var(--accent-soft, color-mix(in srgb, var(--accent) 30%, transparent)); border-radius: 7px; }
.phbridge-btn:focus-visible { border-color: var(--accent); }
.phbridge-btn:disabled { opacity: .5; cursor: default; }
.phbridge-danger:hover:not(:disabled) { border-color: var(--danger, #e5484d); color: var(--danger, #e5484d); }
.phbridge-link { border: 0; background: none; padding: 0; color: var(--accent); font: inherit; cursor: pointer; }
.phbridge-link:hover { text-decoration: underline; }
.phbridge-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; margin-right: 6px; transform: translateY(-1px); }
.phbridge-on { background: var(--ok, #3ecf8e); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok, #3ecf8e) 25%, transparent); }
.phbridge-wait { background: var(--warn, #e8b339); }
.phbridge-bad { background: var(--danger, #e5484d); }
.phbridge-off { background: color-mix(in srgb, var(--text) 35%, transparent); }
.phbridge-head { font-weight: 600; }
.phbridge-muted { color: var(--text-muted, color-mix(in srgb, var(--text) 62%, transparent)); }
.phbridge-small { font-size: 12px; }
.phbridge-warn { color: var(--warn, #e8b339); }
.phbridge-err { color: var(--danger, #e5484d); }
.phbridge-mono { font: 12px ui-monospace, SFMono-Regular, Consolas, monospace; }
.phbridge-url { font: 12px ui-monospace, SFMono-Regular, Consolas, monospace; padding: 4px 7px; border-radius: 6px; background: var(--bg-900, rgba(0,0,0,.2)); border: 1px solid var(--border); overflow-wrap: anywhere; user-select: all; }
.phbridge-urls { display: flex; flex-direction: column; gap: 6px; }
.phbridge-label { font-size: 12px; margin-bottom: 2px; }
.phbridge-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 2px 0 8px; }
.phbridge-chip { padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); font-size: 12px; }
.phbridge-chip-on { border-color: color-mix(in srgb, var(--ok, #3ecf8e) 60%, var(--border)); }
.phbridge-chip-off { opacity: .55; text-decoration: line-through; }
.phbridge-details { border-top: 1px solid var(--border); padding: 6px 0 0; margin-top: 6px; }
.phbridge-details:first-of-type { border-top: 0; margin-top: 0; padding-top: 0; }
.phbridge-details > summary { cursor: pointer; padding: 3px 0; font-weight: 500; }
.phbridge-details > summary::marker { color: var(--text-muted, inherit); }
.phbridge-code { margin: 6px 0 4px; padding: 8px; border-radius: 6px; background: var(--bg-900, rgba(0,0,0,.25)); border: 1px solid var(--border); font: 11.5px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; white-space: pre; overflow-x: auto; max-height: 260px; }
.phbridge-api { display: grid; grid-template-columns: minmax(0, max-content) minmax(45%, 1fr); gap: 2px 10px; margin: 6px 0; }
.phbridge-api dt { font: 12px ui-monospace, SFMono-Regular, Consolas, monospace; min-width: 0; overflow-wrap: anywhere; }
@container (max-width: 400px) {
  .phbridge-api { grid-template-columns: minmax(0, 1fr); }
  .phbridge-api dd { margin-bottom: 6px; }
}
.phbridge-api dd { margin: 0; font-size: 12px; }
.phbridge-api dd .phbridge-mono { display: block; color: var(--text-muted, inherit); }
.phbridge-area { margin: 8px 0 2px; font-size: 11px; font-weight: 600; color: var(--text-muted, inherit); grid-column: 1 / -1; }
.phbridge-list { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; max-height: 280px; overflow-y: auto; }
.phbridge-item { position: relative; display: grid; grid-template-columns: auto 1fr; gap: 0 8px; padding: 5px 0; border-bottom: 1px solid var(--border); font-size: 12px; }
.phbridge-item:last-child { border-bottom: 0; }
.phbridge-new::before { content: ''; position: absolute; inset: 0; border-radius: 4px; background: var(--accent-soft, color-mix(in srgb, var(--accent) 22%, transparent)); opacity: 0; pointer-events: none; animation: phbridge-new 700ms var(--ease-out, ease-out); }
@keyframes phbridge-new { from { opacity: 1; } }
.phbridge-time { color: var(--text-muted, inherit); font-variant-numeric: tabular-nums; }
.phbridge-what { font: 12px ui-monospace, SFMono-Regular, Consolas, monospace; overflow-wrap: anywhere; }
.phbridge-result { grid-column: 2; overflow-wrap: anywhere; }
.phbridge-empty { color: var(--text-muted, inherit); font-size: 12px; margin: 4px 0; }
`
