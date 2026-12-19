# phbridge

**18+ only.** An event bridge for [playhound](https://github.com/whatmekota/playhound): other programs drive playhound and hear what happens in it, over plain HTTP. One plugin for Streamer.bot and Twitch chat, Home Assistant, Node-RED, a game mod, your own script or curl, instead of a plugin for each.

- **In**: call an address to call an edge, set the intensity, play or pause a video, stroke, send a pulse when something happens in a game.
- **Out**: playhound tells webhooks (Home Assistant, Node-RED, your server) when a video plays or pauses, an edge starts, you finish, the intensity moves, your heart rate, a panic. A program can also ask and wait for the same events.

Needs playhound **2.4.0** or newer (plugin API 12). Taking calls needs the **desktop app**; webhooks go out from a browser too.

## Install

It isn't in the plugin store yet. Build it (`npm install`, `npm run build`), then in playhound **Settings → Plugins → Load from folder…** and pick this folder: `manifest.json` points at `dist/index.js`, and a rebuild reloads it. Or install `phbridge.zip` from the same page.

It asks for these permissions:

- **Share your library with devices on your network**: to answer calls on playhound's network server. It shares no files.
- **See what is playing, where**: what plays, the edge, the knob, for `/state` and the events.
- **Play, pause, seek and change the speed of videos**: the playback calls.
- **Read your library**: so a caller can find a video's id (`/library`), or play one by title.
- **Call edges, change the intensity and know when you finish**: the edge and intensity calls, and the `finish` event.
- **Move your device**: strokes, positions, patterns and pulses.
- **Connect to servers through playhound**: the webhooks.
- **Read your heart rate**: the `heart` event and the heart rate in `/state`.

Each kind of call can be switched off in the settings (below), whatever the permissions.

## Calling it

The Event bridge panel (its button on the right-hand rail) shows the address to call and the token. On this computer:

    http://127.0.0.1:6969/plugins/phbridge/

(6969 in the app; 6970 when playhound runs from source.) Other devices use the computer's network address, once **Only this computer** is off.

- **The token** goes with every call but `/`: `?token=…` in the address, or a header, `Authorization: Bearer …` or `X-Token: …`. A header keeps it out of logs and history; the address is for tools that can only fetch a URL.
- **GET or POST**, any endpoint. GET takes query parameters. POST takes a JSON body (`{"level": 0.8}`) or form fields; the body wins over the query.
- **Every answer is JSON**: `{ "ok": true, … }`, or `{ "ok": false, "error": "a plain sentence" }` with one of these statuses:

| Status | When |
| --- | --- |
| 400 | Something in the call is wrong: the error says what |
| 401 | No token, or the wrong one |
| 403 | Not from this computer (with **Only this computer** on), or that kind of call is switched off |
| 404 | No such endpoint, or no such video |
| 405 | Not GET, POST or OPTIONS |
| 409 | playhound holds it: the motion is stopped, edges are off, nothing is loaded, nothing is next |
| 423 | Panic: nothing changes until the user lifts it |
| 429 | Too many calls: more than 20 a second from one address (40 at once are fine); `Retry-After` says when |

- **Say who you are** with `from=…` or an `X-Caller` header ("Twitch chat", "MyMod"); otherwise the User-Agent is used when it says something (Home Assistant, curl, Node-RED…). It's what the activity list and playhound's notice show.
- **CORS** headers are sent, and `OPTIONS` is answered, so a web page or an OBS browser source can call it.

`GET /` without a token says only what it is: `{ "ok": true, "app": "playhound event bridge", "version": "0.1.0", "token": "required" }`. With the token it lists every endpoint.

## Endpoints

The examples use `$B` for the address and `$T` for the token:

    B=http://127.0.0.1:6969/plugins/phbridge
    T=your-token

### Any caller with the token

| Endpoint | What it does |
| --- | --- |
| `/state` | What plays (id, title, time, length, playing, speed), the intensity (the knob, what comes through, your limit for plugins), the edge, your heart rate, the motion (device, speed, depth, position, your speed ceiling, whether a script drives it, what the bridge is doing), panic, what callers may do |
| `/events?since=&wait=&only=` | What happened (see [Events](#events)) |
| `/notify?text=…&tone=` | A notice in playhound, saying who sent it. `tone` is `info`, `success` or `error`. Handy to check a setup |

    curl "$B/state" -H "Authorization: Bearer $T"
    curl "$B/notify?text=Hello%20from%20Home%20Assistant&token=$T"

### Edges and intensity

| Endpoint | What it does |
| --- | --- |
| `/edge` | Calls an edge, as E does. playhound says the bridge called it. 409 when edges are off in playhound |
| `/edge/end` | Ends the hold early ("I'm OK") |
| `/intensity?level=0.8` | Moves the knob there, a little at a time: `level` 0.1–2 (1 is 100%), or `percent=80` |
| `/intensity/nudge?by=0.1` | Up or down by that much (`by=-0.1`, or `percent=10`) |
| `/intensity/restore` | Back where it was before the bridge first moved it |

The knob never goes past your limit for plugins (**Settings → Plugins**, "Plugins may set intensity up to", 80% unless you change it). The answer says where it will stop: `{ "asked": 1.5, "level": 0.8, "limit": 0.8, "capped": true, "note": "Capped at 80%…" }`. Turning the knob yourself stops a move.

    curl "$B/edge?token=$T"
    curl "$B/intensity?percent=60&token=$T"
    curl -X POST "$B/intensity" -H "Authorization: Bearer $T" -H "Content-Type: application/json" -d "{\"level\": 1.2}"

### Playback

| Endpoint | What it does |
| --- | --- |
| `/library?q=&limit=100&offset=0` | Your videos, by title: `id`, `title`, `duration`, `hasScript`, `starred`. `q` looks in titles and tags |
| `/play?id=…` | Plays a library video. Or `fingerprint=…`, or `title=…` (a word or two of it; when several match, the answer lists them) |
| `/pause`, `/resume`, `/toggle` | What they say; 409 with nothing loaded |
| `/next`, `/previous` | What the Next and Previous keys do; 409 when there's nothing |
| `/seek?t=90` | Jumps to 90 s; or `by=-10`, back 10 s |
| `/rate?r=1.25` | The playback speed, 0.1–10 |

    curl "$B/library?q=pmv&token=$T"
    curl "$B/play?title=my%20favourite&token=$T"

### Motion

| Endpoint | What it does |
| --- | --- |
| `/stroke?spm=80&depth=0.8&center=0.5&shape=sine` | Strokes steadily: strokes a minute (0–600), depth 0–1, centre 0 (bottom) – 1 (top), shape `sine`, `ease`, `pulse`, `saw` or `sharp`. What you leave out stays as you set it last |
| `/stroke/stop` | Stops moving, keeps control |
| `/release` | Hands the stroke back to playhound: your own settings, stopped |
| `/position?pos=0.3&ms=200` | Goes to a place in the stroke, 0 (bottom) – 1 (top), in that many ms |
| `/pattern` | Plays points as in a .funscript: `at` ms from now, `pos` 0–100. POST `{ "actions": [{ "at": 0, "pos": 10 }, …], "loop": true }`, or GET `?actions=0:10,400:90,800:10&loop=1` |
| `/pulse?ms=1500&spm=140&depth=1` | A burst for game events, "took damage": `ms` 100–30,000 (1000 if left out), `spm` (120), `depth` (1), `shape`. Then back to what the bridge was doing before (a stroke, a looped pattern, a position), or still. A pulse during a pulse starts it over |

All of it goes through playhound's own safety: your speed ceiling (a faster `spm` is capped, and the answer says so), your range and invert, the intensity knob and edges. A script playing with a video wins over all of it; the answer says when one is ("this takes over when it stops").

**When you press Stop** in playhound's Motion panel (or a gamepad, the phone, a rule's cool-down…), plugins stay stopped: motion calls answer **409** ("press Start, or Allow next to Event bridge, in playhound's Motion panel") until you press Start there or Allow for Event bridge. A call over the network can't ask you, so it never starts anything again by itself. The bridge also lets listeners know with a `motion-stopped` event. **During a panic** (Esc), every call that changes something answers **423** and does nothing; reading still works.

    curl "$B/pulse?ms=2000&spm=160&token=$T"
    curl "$B/pattern?actions=0:10,400:90,800:10&loop=1&token=$T"
    curl "$B/release?token=$T"

## Events

What happens in playhound, the same for webhooks and for `/events`:

| Event | `data` |
| --- | --- |
| `play` | A video started: `id`, `title`, `duration` (s), `playing`, `hasScript` |
| `pause`, `resume` | `id`, `time` (s) |
| `seek` | `id`, `from`, `to` (s); `by` when a caller of the bridge did it |
| `ended` | The video reached its end: `id` |
| `stop` | Nothing is loaded any more: `id`, what was |
| `edge` | An edge started: `by` (`you`, `plugin` or `bridge`), `caller` when the bridge called it, `id`, `videoTime` |
| `edge-end` | The edge is over |
| `finish` | You marked "I came": `id`, `videoTime` |
| `intensity` | The knob moved: `level`, `effective` (what comes through, during an edge too). At most one a second |
| `heart` | Your heart rate: `bpm`, `baseline`, `arousal` (0–1), `rise`, `source`. Only when **Heart rate every** is set |
| `panic`, `panic-lifted` | Esc, and when it was lifted |
| `motion-stopped` | The bridge lost the stroke it was driving: `reason`, `stopped` (a Stop, another source) or `panic` |
| `test` | **Send a test event** |

Each is `{ "event", "at" (ISO time), "seq", "data" }`. `seq` counts up from 1 since the bridge started.

### Listening: `/events`

`/events` gives what came after `since`: `{ "ok": true, "seq": 42, "events": [ … ] }`. With `wait` (seconds, up to 15) it waits for the next one when there's nothing yet, so a program can listen by calling it again and again with the `seq` it got:

- no `since`: only what happens from now on (the first call of a listener)
- `since=0`: everything still kept (the last 200)
- `only=edge,finish`: those events only
- `missed`: how many after `since` were no longer kept; `reset: true`: the bridge restarted since your `since`, and you get everything kept

```js
const base = 'http://127.0.0.1:6969/plugins/phbridge/'
const token = 'YOUR-TOKEN'
let since
for (;;) {
  try {
    const q = new URLSearchParams({ wait: '15', token })
    if (since !== undefined)
      q.set('since', String(since))
    const page = await (await fetch(`${base}events?${q}`)).json()
    if (!page.ok)
      throw new Error(page.error)
    since = page.seq
    for (const e of page.events)
      console.log(e.event, e.data)
  }
  catch (err) {
    console.warn(err)
    await new Promise(r => setTimeout(r, 3000))
  }
}
```

```python
import requests
base = 'http://127.0.0.1:6969/plugins/phbridge/'
headers = {'Authorization': 'Bearer YOUR-TOKEN'}
since = None
while True:
    q = {'wait': 15} if since is None else {'wait': 15, 'since': since}
    page = requests.get(base + 'events', params=q, headers=headers, timeout=25).json()
    since = page['seq']
    for e in page['events']:
        print(e['event'], e['data'])
```

## Webhooks

In **Settings → Plugins → Event bridge → Webhooks**:

- **Webhook URLs**, one a line (up to 10). Each gets every event that's switched on, as a `POST` with a JSON body, `{ "event", "at", "seq", "data" }`, and the headers `Content-Type: application/json` and `X-Playhound-Event: <event>`.
- **Secret** (optional): sent as `X-Playhound-Secret`, so the other end can tell it's you.
- Which events: **Playback** (play, pause, resume, seek, ended, stop), **Edges and finishes**, **Intensity**, **Panic** (panic, panic-lifted, motion-stopped). All on.
- **Heart rate every** N seconds: off (0) unless you set it.
- **Send a test event** sends a `test` to each and says how it answered.

Each URL gets its events in order. One that doesn't answer in 5 s, or answers 5xx, is tried once more, never again; one that fails three events in a row rests for a minute, and the events meanwhile are left out (the panel counts them). The panel shows each URL's last answer.

From the desktop app the webhooks go out from the app itself, so a server on your network needs nothing special. From a browser they're ordinary web requests: the other end has to allow them (CORS), which Home Assistant, for one, doesn't unless you set it up to.

## Safety and who may call

It moves a sex toy from the network, so:

- **A token** for everything but `/`: 24 random characters, made when the plugin first starts and kept in playhound (in a backup too, like any plugin data). The panel shows it hidden, with **Copy**. **Make a new token** (the panel, or the settings) stops the old one at once.
- **Only this computer**, on by default: calls from anywhere else get 403, saying where to switch it. Off, devices on your local network may call too (192.168.x.x, 10.x.x.x, 172.16–31.x.x and the like), still with the token, and never the internet, even if the port is forwarded.
- **What callers may do**: **Edges and intensity**, **Playback** and **Motion** each have a switch. On by default, behind the token and this computer.
- **20 calls a second** from one address at most (40 at once are fine), before the token is even looked at.
- **You see who calls.** The first call of each program in a session shows a notice in playhound ("Event bridge: Home Assistant (192.168.1.5) is controlling playhound"), and every call that changes something, or that's turned away, is in the panel's **Recent calls**: when, from where, what, and what came of it.
- **playhound's safety holds**: speed ceiling, range, the intensity limit for plugins, edges, and panic, which no call can lift. After a Stop, the bridge doesn't take the stroke again by itself, not even when a pulse ends.
- **Plain HTTP.** Calls aren't encrypted: on your network, someone listening could read the token. Leave **Only this computer** on unless you trust the network, and make a new token if it may have leaked. Any web page can send a call (that's what CORS allows) but can't do anything without the token.

## Recipes

### Twitch channel points with Streamer.bot

1. In Streamer.bot, make an action, triggered by **Twitch → Channel Reward → Reward Redemption** for your reward (or a chat command).
2. Add a sub-action **Core → Network → Fetch URL** with:

       http://127.0.0.1:6969/plugins/phbridge/pulse?ms=3000&spm=160&depth=1&from=Streamer.bot&token=YOUR-TOKEN

3. Others: `edge` for an "edge me" reward, `intensity/nudge?by=0.1` for "harder", `notify?text=…` to see it work.

Streamer.bot runs on the same computer, so **Only this computer** can stay on. The panel's **Examples** have the line with your token in it.

### Home Assistant: lights that follow

Home Assistant calls playhound with `rest_command`, and hears it through a webhook. Unless it runs on this computer, switch off **Only this computer**, and use the computer's network address (the panel lists it).

```yaml
# configuration.yaml
rest_command:
  playhound_edge:
    url: "http://192.168.1.10:6969/plugins/phbridge/edge"
    method: post
    headers:
      authorization: "Bearer YOUR-TOKEN"
  playhound_intensity:
    url: "http://192.168.1.10:6969/plugins/phbridge/intensity"
    method: post
    headers:
      authorization: "Bearer YOUR-TOKEN"
    content_type: "application/json"
    payload: '{"level": {{ level }}}'
```

For the lights, add `http://homeassistant.local:8123/api/webhook/playhound` under **Webhook URLs**, and an automation:

```yaml
alias: playhound lights
triggers:
  - trigger: webhook
    webhook_id: playhound
    allowed_methods: [POST]
    local_only: true
actions:
  - choose:
      - conditions: "{{ trigger.json.event in ['play', 'resume'] }}"
        sequence:
          - action: light.turn_on
            target: { entity_id: light.bedroom }
            data: { brightness_pct: 15, color_name: purple }
      - conditions: "{{ trigger.json.event == 'edge' }}"
        sequence:
          - action: light.turn_on
            target: { entity_id: light.bedroom }
            data: { brightness_pct: 40, color_name: red }
      - conditions: "{{ trigger.json.event in ['pause', 'ended', 'stop', 'panic'] }}"
        sequence:
          - action: light.turn_on
            target: { entity_id: light.bedroom }
            data: { brightness_pct: 80, color_temp_kelvin: 3000 }
```

`trigger.json.data` has the rest: the title, your heart rate (`trigger.json.data.bpm`, with **Heart rate every** set), the intensity.

### A game mod: a pulse when you take damage

Any game whose mods can make a web request (BepInEx, MelonLoader, a Lua `http` call, a script reading the game's log) can call `/pulse`. Fire and forget; a hit during a pulse starts it over. For Unity with BepInEx, in C#:

```csharp
static readonly HttpClient Http = new HttpClient();
const string Bridge = "http://127.0.0.1:6969/plugins/phbridge/";
const string Token = "YOUR-TOKEN";

void OnDamaged(float amount)
{
    var ms = (int)Math.Clamp(amount * 40, 300, 3000);
    _ = Http.GetAsync($"{Bridge}pulse?ms={ms}&spm=170&depth=1&from=MyMod&token={Token}");
}
```

Keep it under 20 calls a second, and `release` when the level ends so playhound's own settings come back.

### Node-RED

- **Hear playhound**: an **http in** node (POST, `/playhound`) followed by an **http response** node, and its URL, `http://<node-red>:1880/playhound`, under **Webhook URLs**. `msg.payload.event` and `msg.payload.data` are the event. A **switch** node on `msg.payload.event` sends each kind its own way.
- **Drive playhound**: an **http request** node (GET or POST) to `http://<this computer>:6969/plugins/phbridge/…`, with `msg.headers = { authorization: 'Bearer YOUR-TOKEN' }` set in a **change** or **function** node before it.

### An overlay in OBS

A browser source (a local HTML file) can long-poll `/events` with the JavaScript above and show the title, the intensity, a flash on an edge, or your heart rate. OBS runs on the same computer, so **Only this computer** can stay on.

## What needs the desktop app

Taking calls: playhound's network server is the desktop app's. In a browser the panel and the status say so ("Desktop app only"), and nothing answers. The events and webhooks still work there (with CORS, above).

## Privacy

It sends nothing anywhere you didn't add under **Webhook URLs**. What it answers to callers is what `/state`, `/events` and `/library` describe: what plays, your library's titles, the session, your heart rate. It keeps the token and its settings in playhound; the recent calls stay in memory until playhound closes.

## Build

    npm install
    npm run build          # dist/index.js and phbridge.zip
    npm run build:public   # release/phbridge-<version>.zip, release/manifest.json, release/icon.svg
    npm test
    npm run typecheck

`src/types.ts` is a copy of playhound's plugin contract (`src/plugins/types.ts`); keep it in step. The pure parts (reading calls, the token and who may call, the rate limit, the events and long-poll, the webhooks) have tests; `test/harness.test.ts` runs the whole plugin on a fake playhound, against the source and the build.

## License

MIT.
