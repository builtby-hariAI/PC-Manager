<!-- Built by Hari - MIT License -->
# HTTP endpoints of the legacy PowerShell server

Source: `installer/payload/StartHere/app/server.ps1` (core), `server-ext.ps1` (extensions) and the add-on modules in
`installer/payload/Tools/gift-modules/*-server-snippet.ps1`. All routes live under `/api/` on `127.0.0.1:48777`, need the
`X-HG-Token` header, and the page's origin. The page itself (`GET /`) is the only non-API route.

**Admin:** the PowerShell server never runs elevated, so no endpoint needs admin by itself. The only elevated part is the
sensors collector (`PCManager-Sensors` task, on demand: started by the app while its window is open, never at sign-in), whose output (`live.json`) `/api/sensors` and `/api/status` read. Actions
marked `UAC?` start a script that may ask for elevation (not verified here).

**Page calls** = the string appears in `index.html` (page or inlined modules). **Node** = served by the Electron main
process in this PR (`electron/api/router.js`); **child** = Node runs the existing PowerShell child (`run-child.ps1`);
**todo** = still only in PowerShell, the shell answers `501 { notPorted: true }`.

## Core (server.ps1)

| Method | Path | What it does | Page calls | Status |
|---|---|---|---|---|
| GET | `/api/ping` | liveness | no | Node |
| GET | `/api/status` | CPU/RAM/GPU/drives/services/uptime for the dashboard | yes | Node |
| GET | `/api/sensors` | collector `live.json` (temps, fans, power) | yes | Node (falls back to basic CPU/RAM) |
| GET | `/api/apps` | launch-pad list (fixed allow-list, availability) | yes | Node (generic apps only) |
| GET | `/api/actions` | which one-click actions are available | yes | Node |
| GET | `/api/health` | health check (many checks, PowerShell) | yes | child |
| GET | `/api/netlog` | outbound-connection log | yes | Node (always 0: the shell makes none) |
| POST | `/api/heartbeat` | keeps the old server alive | yes | Node (no-op) |
| POST | `/api/launch` `{id}` | start an allow-listed app/folder/settings page | yes | Node |
| POST | `/api/action` `{id}` | one-click action by id (see below) | yes | Node (subset) |
| POST | `/api/report` | build the "report a problem" bundle | yes | Node (zip on the Desktop; the health part uses the child) |

### Actions (`POST /api/action`)

Ported: `open-reliability`, `open-eventviewer`, `open-devmgr`, `open-diskcleanup`, `open-storage`, `open-update`,
`open-display`, `open-sound`, `open-background`, `flush-dns`, `test-internet`, `game-mode` (opens Game Mode window),
`game-mode-engage` (runs `GameMode.ps1 -Engage`), `launch-game`. Todo (reported `available:false`): `stop-ai`, `start-ai-chat`,
`start-ai-studio`, `start-voice-studio`, `recenter-gift`, `fit-wallpaper`, `restart-explorer`, `benchmark`, `widget-on`,
`widget-off`, `repair` (UAC?), `rename-app`, `rename-shortcut`, `set-icon`, `fan-profile` (UAC?),
`open-clip`, `reveal-clip`, `pair-phone`, `forget-phones`.

## Extensions (server-ext.ps1)

| Method | Path | What it does | Page calls | Status |
|---|---|---|---|---|
| GET | `/api/settings` | read settings | yes | Node |
| POST | `/api/settings` | validated partial update | yes | Node |
| GET | `/api/sessions` | gaming sessions from the collector | yes | Node |
| GET | `/api/records` | all-time records | yes | Node |
| GET | `/api/crashes[?id=]` | black-box crash index / one report (+ event log) | yes | Node (index, report and the 7-day Windows event-log summary) |
| GET | `/api/components` | installed components | yes | child |
| GET | `/api/history?range=&series=` | sensor history charts from CSV | yes | Node |
| GET | `/api/journal` | auto timeline from event logs | yes | Node (event logs via one short read-only PowerShell call) |
| GET | `/api/projects`, POST `/api/launch-project` | dev project launcher | yes | Node |
| GET | `/api/updates` | Windows/driver updates | yes | Node (registry + local update history; offline) |
| GET | `/api/cleanup` | cleanup candidates | yes | Node (sizes only; Recycle Bin emptying asks first in a native dialog: `POST /api/cleanup/empty-recycle`) |
| GET | `/api/icons` | app icon choices | yes | Node (bundled icons) |
| GET | `/api/bench/status` | benchmark state | yes | Node (saved results; running a benchmark is not ported) |
| GET | `/api/storage[?refresh=1]` | disk usage scan (child + cache) | yes | Node (own walker, cached 30 min) |
| GET | `/api/codestats` | code statistics (child + cache) | yes | Node (git, cached 5 min) |
| GET | `/api/energy` | power/cost estimate | yes | Node |
| GET | `/api/games` | detected games | yes | Node (list from the existing scanner child; `launch-game` strict allow-list) |
| GET | `/api/game-art/<file>` | game artwork image | no (via games) | Node (binary) |

## Add-on modules (gift-modules, appended to the server when present)

These belong to the AI / life / notes add-ons and moved to HariAI (a separate app). The shell answers `501 { notPorted:true, hariAI:true, card:{title:'Get HariAI', url} }` so the page can show a card. `/api/clips`, `/api/netstats` and `/api/ready` (the readiness card and the Home pill) are now Node (`clips.js`, `netstats.js`, `ready.js`).

| Method | Paths | What |
|---|---|---|
| GET/POST | `/api/ai/chat`, `ai/chat/poll`, `ai/warm`, `ai/start`, `ai/status`, `ai/open-note`, `ai/memory/{today,answer,keep,edit,forget,forget-all}` | local AI chat and memory |
| POST | `/api/askai`, `/api/vision/ask`, `/api/voice/start`, GET `/api/voice/status` | ask-AI, vision, voice (voice talks to `127.0.0.1:48779` directly) |
| GET/POST | `/api/brain/{version,tree,recent,search,note,open}` | notes browser |
| GET/POST | `/api/inbox/{list,folder,begin,upload,cancel,open,reveal,remove}` | file inbox (uploads) |
| GET/POST | `/api/life/{today,version,range,log,car,money,weekly/latest,imports,imports/plan,imports/run,imports/apply}` | life log |
| GET/POST | `/api/ready`, `/api/ready/fix` | "is everything ready" card |
| GET | `/api/netstats`, `/api/clips` | network stats, clips |
| (module) | alerts (`heat-alerts` toast), specs card | no HTTP route used by the page |

## Not HTTP

- Voice service on `127.0.0.1:48779` (separate process; CSP `connect-src` allows it).
- Phone companion on port 48778 (`app/phone/phone-server.ps1`, separate program, started on demand only).

## Beta features (Node, `electron/api/`)

| Method | Path | What |
|---|---|---|
| GET | `/api/home` | live stats for the compact home (CPU, GPU, RAM, temps, fans, drives) + Game Mode state |
| GET | `/api/sensors/setup` | state of the "Turn on detailed sensors" home card: `mode` offer / progress / result / installed / null, `state`, `message`, `taskInstalled`, `cpuTempC` |
| POST | `/api/sensors/setup` `{action}` | `install` / `remove` start the flow (ONE UAC prompt: sensors-run.ps1 from the admin-owned trusted folder, or the one-time setup carrying it when the anchor is stale; rate limited), `dismiss` clears a result. `network.rxBps/txBps` in `/api/home` and `/v1/system_stats` come from `netstat -e` deltas and need no admin |
| GET/POST | `/api/gamemode` `{active, browsers?, remember?, dryRun?}` | Game Mode on/off. Also the actions `game-mode-engage` / `game-mode-restore` |
| POST | `/api/ready/fix` `{id}` | whitelist: `start-ollama`, `start-sensors` |
| GET | `/api/help` | Report-a-problem issue URL (prefilled), Ask HariAI availability / Get HariAI card, Discord link |
| POST | `/api/help/ask` `{question}` | forwards to HariAI `POST /v1/ask` with a small stats + health summary |
| GET | `/api/setupbyhari`, POST `/api/setupbyhari/unlock` `{unlocked?}` | "Set up by Hari" note + before/after + changelog (hidden until 5 taps on the title; content: `<userData>/set-up-by-hari.json`) |
| GET | `/home`, `/home/*` | the compact home page (not an API route) |

### Kit local API (127.0.0.1, bearer token, discovery file `pcmanager.json`)

`GET /v1/system_stats`, `GET /v1/game_mode`, `POST /v1/game_mode {active}`, `GET /v1/game_detect` (fullscreen app or a known game from games.json).
A remote caller never closes browsers unless the user already chose "close". HariAI side (assumed routes, tolerate 404): `POST /v1/voice {active}` and `POST /v1/ask`.
Settings keys (ui): `ui.gm.browsers` ask|close|keep, `ui.gm.elevate` (allow the UAC prompt for pausing Windows Update), `ui.gm.pauseUpdates`, `ui.gm.reloadAI`, `ui.gm.reopenBrowsers`, `ui.muted`, `ui.notify.temps|problems|update`, `ui.discordUrl`, `ui.startView` (compact|full), `ui.localApi`, `ui.setByHari`.
