# Changelog

## 0.1.2

- **Keyboard focus shows** on buttons, links and the fold-out headings, and a button answers the pointer the way playhound's own do.
- **Recent calls keeps its place.** A new call goes in at the top and the rest stay put, where the whole list was redrawn (and scrolled back) on every call. A call that lands while you look is marked for a moment.
- **The endpoint list stacks** in the narrow drawer: the path, then what it does under it.
- **Buttons are playhound's own.** They use the app's plugin kit, so they match the app's size, corners and focus ring and follow its theme; on a playhound older than the kit the plugin brings its own copy and looks the same.

## 0.1.1

- **The panel scrolls.** It was cut off at the bottom of the drawer, so the examples, endpoints and recent calls below the fold couldn't be reached.

## 0.1.0

First version, for playhound 2.4.0 and newer (plugin API 12).

- **Calls in, over HTTP**, on the desktop app's network server (`/plugins/phbridge/`): the state, edges and intensity, playback and the library, and motion: strokes, positions, patterns, and pulses that go back to what was there before. GET with query parameters or POST with JSON or form fields; JSON answers with plain sentences for errors.
- **Events out**: play, pause, resume, seek, ended, stop, edge, edge-end, finish, intensity (one a second at most), heart rate (every N seconds, off by default), panic and motion-stopped. To webhook URLs, with an optional secret header, one retry and a rest for a URL that keeps failing; and to `/events`, which a program long-polls.
- **Safety**: a token for every call, this computer only by default, a switch for each kind of call, 20 calls a second per address, a notice for each new caller and a list of recent calls. playhound's speed ceiling, range, intensity limit, edges and panic hold; after a Stop it answers 409 until you press Start or Allow, and never takes the stroke back by itself.
- **The panel**: whether it's serving, the addresses, the token (hidden, Copy, Make a new token), examples for curl, Streamer.bot, Home Assistant and JavaScript with your token in them, the endpoints, recent calls and each webhook's last answer.
