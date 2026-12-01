# Hub PC feed (what the Mac hub's Gaming PC page reads)

Built by Hari - MIT License

When you turn on **Share live stats with my devices (Tailscale only)** (off by default, see `share-stats.md`), PC Manager serves a read-only snapshot of this PC. The Mac hub proxies it as `../api/pc` and the Gaming PC page stops saying "PC offline". Same shape as the Mac's `../api/mac`.

Two routes, both `GET`, both only on this PC's Tailscale address and only for your own devices (or ones on your allow-list):

- `GET /stats` the full snapshot.
- `GET /stats/game` a light poll: just `{ ok, ts, game }`.

## What is shared, in plain words

When sharing is on, these leave this PC over Tailscale to your own devices: the load, temperature, power, fan, memory, disk and network numbers, **the names of the 3 busiest programs, and the name of the game you are playing**. That includes program and game names, so if you do not want them shared, turn off **Include program names and the game name** next to the share switch in Settings (`ui.shareStatsApps`, on by default when sharing is on). With it off, `topApps` is an empty list and the game shows only as `Game` (its start time stays).

## Rules

- Unknown is `null`, never a fake `0`. A sensor that reads 0 or less for a temperature or power means "no sensor" and is `null`.
- Read-only. Nothing is injected into, or hooked onto, any game or other program.
- Units: temperatures in C, RAM and drives in GB, VRAM in MB, rates in bytes per second, power in W.

## Fields

| Field | Meaning |
| --- | --- |
| `ok` | `true` |
| `host` | this PC's name |
| `ts` | time of the snapshot, milliseconds since 1970 |
| `cpu` | `load` (%), `temp` |
| `gpu` | `name`, `load` (%), `temp`, `vramUsed`, `vramTotal` (MB) |
| `ram` | `used`, `total` (GB) |
| `drives` | one entry per drive: `name` (letters, for example `C:`), `used`, `total` (GB) |
| `fans` | `name`, `rpm`, `pct`; headers with nothing connected are left out |
| `network` | `rxBps` (download), `txBps` (upload) in bytes per second. `down` and `up` repeat them in MB/s, which the hub page also reads |
| `power` | `watts`: CPU package plus GPU board power (what the sensors report, not the wall draw) |
| `temps` | `cpu`, `gpu`, `gpuHotspot`, `gpuMemory`, `system`, `vrm`, `chipset` |
| `topApps` | the 3 busiest programs: `name`, `cpu` (% of the whole CPU), `ramMB`. `cpu` is `null` on the very first read (it needs two reads to measure) |
| `game` | `null` when no game is running, else `{ game, since, fps }` (`name` repeats `game`, and `gpuTemp` is added, for the hub page) |

`game.game` is the title from your games list when the game is in it, otherwise the program name of the fullscreen app. `since` is when it was first seen running (ISO time). The detector is the one Game Mode already uses.

### FPS

`game.fps` is **always `null` for now**. Measuring FPS safely needs a tool such as PresentMon, which is not installed or bundled, and PC Manager never injects into games. When a safe source is added, `fps` fills in with no change to the shape.

### When values are null

Without the sensor collector running, only CPU load, RAM, basic GPU (if `nvidia-smi` exists) and drives are known; `network`, `power`, `temps`, `fans` and CPU temperature stay `null` or empty.

## Sample

```json
{
  "ok": true,
  "host": "gaming-pc",
  "ts": 1790000000000,
  "cpu": { "load": 18, "temp": 52 },
  "gpu": { "name": "Example GPU", "load": 40, "temp": 61, "vramUsed": 3000, "vramTotal": 12000 },
  "ram": { "used": 12.3, "total": 31.6 },
  "drives": [{ "name": "C:", "used": 212.1, "total": 930.4 }],
  "fans": [{ "name": "GPU Fan 1", "rpm": 1500, "pct": 45 }],
  "network": { "rxBps": 4194304, "txBps": 2000000, "down": 4, "up": 1.9 },
  "power": { "watts": 157 },
  "temps": { "cpu": 52, "gpu": 61, "gpuHotspot": 70, "gpuMemory": 64, "system": 33, "vrm": null, "chipset": null },
  "topApps": [{ "name": "game", "cpu": 22.5, "ramMB": 4100 }, { "name": "chrome", "cpu": 3.1, "ramMB": 900 }],
  "game": { "game": "Example Game", "since": "2026-01-01T10:00:00.000Z", "fps": null, "name": "Example Game", "gpuTemp": 61 }
}
```

`GET /stats/game` while a game runs: `{ "ok": true, "ts": 1790000000000, "game": { "game": "Example Game", "since": "2026-01-01T10:00:00.000Z", "fps": null } }`. With no game, `game` is `null`.
