# Share live stats with my devices (Tailscale only)

Built by Hari - MIT License

An opt-in, read-only endpoint so your own devices (for example the Mac hub's iPad page) can show this PC's live stats next to your Mac's. **Off by default.**

## Turn it on

1. Install Tailscale on this PC and sign in (the same account as your other devices).
2. In PC Manager open Settings, Appearance, and tick **Share live stats with my devices (Tailscale only)**.
3. From another of your devices open `http://<pc-tailscale-ip>:47870/stats`. Find the IP with `tailscale ip -4` on this PC.

Untick it and the endpoint stops at once. It also stops when PC Manager quits: it only runs while the app is open.

## What is shared

One JSON snapshot (the PeerStats `stats` message of the HariAI stats feed, spec 1): CPU load and temperature, GPU load, temperature and VRAM, RAM used and total, fan RPMs, whether Game Mode is on, whether a game or fullscreen app is running. Unknown values are `null`, never `0`.

Never shared: secrets, process names, window titles, game names, file names, drive names, anything else.

## How it is locked down

- Binds only to this PC's Tailscale IPv4 (`tailscale ip -4`, 100.64.0.0/10). Never `0.0.0.0`, never the LAN. If Tailscale is down, it does not start.
- One route: `GET /stats`. Other paths get 404, other methods 405. Responses carry `Cache-Control: no-store`.
- Every request's source IP is checked with `tailscale whois --json <ip>` (cached 60 seconds). Only devices owned by the same Tailscale user as this PC are served; anyone else gets 403. Tagged devices and nodes shared into your tailnet from another tailnet are refused.
- Optional allowlist (setting `ui.shareStatsAllow`) to let specific other devices in. Entries match on something a peer cannot choose: the stable node id from `tailscale whois` (`Node.StableID`), the full MagicDNS name (`ipad.tail1234.ts.net`), or `user:<login>`. Short device names such as `ipad` are no longer matched (a shared-in node can pick any hostname) and are ignored.
- Rate limit: 2 requests per second per source (429 above that).
- Logs nothing but counters (served, forbidden, not found, bad method, rate limited), kept in memory.

## Settings

| Key (in `ui`) | Default | Meaning |
| --- | --- | --- |
| `ui.shareStats` | `false` | The switch |
| `ui.shareStatsPort` | `47870` | Port, 1024-65535 |
| `ui.shareStatsAllow` | none | Extra devices allowed: node ids, full MagicDNS names or `user:<login>` |
