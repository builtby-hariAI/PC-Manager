# PC Manager telemetry: data schema (v1)

The DATA lives in `%USERPROFILE%\Developer\Start Here\app\telemetry\` (second SSD). The CODE that runs elevated is installed in `C:\Program Files\PCManager\telemetry\`, where only Administrators and SYSTEM can write and Users can read and execute. The `.ps1` copies in the data folder are only the source for `setup-elevated.ps1`. The scheduled task **PCManager-Sensors** writes all of them. It runs at logon with highest privileges, hidden, through `wscript.exe //B run-collector.vbs` (no window) -> `run-collector.cmd` -> `pwsh collector.ps1 -StopWithLauncher`; the collector exits by itself when the task is ended.

General rules:
- Every temperature is in **°C** (the UI converts to °F).
- Power is in W, clocks in MHz, voltages in V and rates in bytes/s.
- Times are local ISO-8601 with offset, for example `2026-11-30T02:10:54-06:00`.
- **Any value can be `null`** (temperatures and power ≤ 0 are reported as null), which means the sensor is not available right now. The UI must show "-".
- JSON files are written atomically (write `*.tmp`, then rename). Readers should retry once on a parse or IO error.

## live.json (rewritten every 2 s)
```jsonc
{
  "schema": 1,
  "timestamp": "2026-11-30T02:10:54-06:00", "epochMs": 1796112654000, "uptimeSec": 6800,
  "collector": {
    "version": "1.0.0", "pid": 17200, "startedAt": "...", "elevated": true, "lhmVersion": "0.9.6.0",
    "gpuSource": "nvml" | "lhm" | "nvidia-smi", "intervalSec": 2, "tick": 123,
    "historyDays": 90, "alertsEnabled": true, "folderMB": 3.2,
    "crashDumps": { "crashDumpEnabled": 3, "mode": "small (minidump)", "minidumpDir": "C:\\Windows\\Minidump",
                    "dumpFile": "C:\\Windows\\MEMORY.DMP", "pageFile": "?:\\pagefile.sys", "pageFileExists": true, "ok": true },
    "self": { "privateMB": 60.1, "workingSetMB": 25.3, "gcHeapMB": 9.8, "gcCommittedMB": 20.1, "cpuSec": 12.3 }  // refreshed every 2 min
  },
  "storageWarning": null | { "folderGB": 5.2, "limitGB": 5, "message": "..." },
  "cpu": {
    "name": "<CPU name>", "packageTemp": 52.0, "ccdTemp": 41.6, "ccdTemps": [41.6],
    "load": 18.0, "packagePower": 37.0, "clockAvgMHz": 3784,
    "cores": [ { "core": 1, "load": 26.4, "clockMHz": 4541, "effectiveClockMHz": null, "vid": null } ],
    "voltages": { "<LHM CPU voltage name>": 1.1 }          // may be {}
  },
  "gpu": {
    "name": "<GPU name>", "temp": 27.0, "hotspot": null, "memJunction": 34.0,
    "coreClockMHz": 2587, "memClockMHz": 14001, "load": 0.0, "vramUsedMB": 1307, "vramTotalMB": 12227,
    "power": 36.6, "powerLimit": 250.0, "fanRpm": 1928, "fanPct": 50,
    "fans": [ { "name": "GPU Fan 1", "rpm": 1928, "pct": 50 } ], "source": "nvml"
  },
  "motherboard": {
    "name": "<board name>", "chip": "ITE IT8696E",
    "fans": [ { "name": "Fan #1", "rpm": 1199, "pct": 50 } ],    // every header; 0 rpm = nothing connected
    "systemTemp": null, "vrmTemp": null, "chipsetTemp": null,     // filled only when LHM names them
    "temps": { "Temperature #1": 25.0 },                          // all Super-I/O temps, raw names
    "v12": null, "v5": null, "v3_3": null, "vcore": null,         // filled only when LHM names them
    "voltages": { "Voltage #1": 1.104, "+3V Standby": 3.312, "CMOS Battery": 3.096 }
  },
  "ram": { "usedGB": 11.66, "availableGB": 19.95, "totalGB": 31.6, "loadPct": 36,
           "dimms": [ { "name": "RAM module (#1)", "temp": 27.8 } ] },
  "drives": [ { "name": "<drive model>", "letters": ["C:"], "temp": 26.0,
                "totalGB": 930.4, "usedGB": 212.1, "freeGB": 718.3,
                "lifePct": 100, "availableSparePct": 100, "tbw": 0.31, "dataReadTB": 0.36,
                "readBps": 0, "writeBps": 366986 } ],       // drive sensors refresh every 30 s; rates are 30 s averages
  "network": { "upBps": 25996, "downBps": 19523 },          // all physical NICs (virtual adapters excluded)
  "session": null | { "active": true, "start": "...", "minutes": 12.5, "game": "cs2", "gameTitle": "Counter-Strike 2" }
}
```
`session.active` is false during the first 3 minutes above 60 % GPU load. At that point the session is only a candidate.

## history/YYYY-MM-DD.csv (one row every 10 s, 10 s averages)
The header is `timestamp,cpu_temp,cpu_load,cpu_power,gpu_temp,gpu_load,gpu_power,gpu_vram_used_mb,ram_used_gb,net_up_kbps,net_down_kbps,` followed by one column per fan and per drive:
- `fan_<name>` holds RPM for each motherboard header, for example `fan_fan_1`.
- `gpu_<fan>_rpm` holds RPM for each GPU fan.
- `drive_<letter>_temp` holds the temperature of each drive, for example `drive_c_temp`.

`timestamp` is local `yyyy-MM-ddTHH:mm:ss`. A field is empty when no value was available. Read the header to find the columns, because their order is fixed per install and stored in `state.json`. Network columns are kilobits/s.

`history/daily-summary.csv` gets one row per finished day: `date,samples,<col>_min,<col>_avg,<col>_max,...` for every CSV column. It is **kept forever**.

**Retention** is set by `settings.json` `historyDays` (default 90; the choices are 30, 90, 180, 365, or 0 = forever):
1. Day CSVs older than 30 days are zipped into `history/archive/YYYY-MM.zip`. The CSV is deleted only after the zip entry has been reopened and its rows counted.
2. Raw rows (CSVs and zip entries) older than `historyDays` are deleted. `daily-summary.csv`, `sessions.json`, `records.json` and `crashes/` are never deleted.

There is no size cap. If the folder grows past 5 GB, `live.json.storageWarning` is set.

## sessions.json (array, oldest first, max 5000)
A gaming session starts when GPU load stays above 60 % for 3 minutes or more. It ends after 30 s below 60 %, or when the PC sleeps.
```jsonc
[ { "start": "...", "end": "...", "durationMin": 42.5, "game": "cs2", "gameTitle": "Counter-Strike 2",
    "cpuTempAvg": 61.2, "cpuTempMax": 70.1, "gpuTempAvg": 63.0, "gpuTempMax": 68.0,
    "gpuPowerAvg": 180.4, "gpuLoadAvg": 92.1 } ]
```
- `game` is the foreground process seen most often during the session. It is `unknown` if none was seen.
- `gameTitle` is the exe's ProductName, or null.

## records.json
```jsonc
{ "since": "...", "updated": "...",
  "maxCpuTemp": { "value": 85.1, "date": "..." }, "maxGpuTemp": { "value": 70.0, "date": "..." },
  "maxGpuPower": { "value": 248.0, "date": "..." },
  "totalUptimeHours": { "value": 12.34, "date": "<as of>" }, "totalGamingHours": { "value": 3.2, "date": "<as of>" },
  "longestSession": { "value": 95.0 /*minutes*/, "date": "<start>", "game": "cs2", "gameTitle": "..." },
  "mostPlayedGame": { "value": "cs2", "hours": 3.2, "date": "<last played>", "gameTitle": "..." },
  "games": { "cs2": { "hours": 3.2, "sessions": 4, "lastPlayed": "...", "title": "..." } } }
```
`totalUptimeHours` counts the time the collector was running and leaves out sleep. The file is saved at most once a minute.

## blackbox/current.csv (crash black box)
This file holds the last 10 minutes (300 rows × 2 s) and is rewritten atomically every 30 s. At start-up the previous run's file is copied to `blackbox/previous.csv`, so after a hard reset the pre-crash data survives. The columns are:

`time,cpu_temp,cpu_load,cpu_power,gpu_temp,gpu_hotspot,gpu_mem_junction,gpu_power,gpu_power_limit,gpu_core_clock,gpu_mem_clock,gpu_load,vram_used_mb,v12,vcore,ram_used_gb,<fan_*...>,<gpu_*_rpm>,<drive_*_temp>,foreground`

## crashes/
The collector reads Windows events in two situations: at every start, which happens after every boot, and every 10 minutes after that. Reads use XPath filters on the System and Application logs and take about 10 ms. These events are read:

| Group | Events |
|---|---|
| Unexpected shutdown | Kernel-Power 41, EventLog 6008 |
| Blue screen | WER-SystemErrorReporting 1001 (bugcheck) |
| Hardware error | WHEA-Logger 17/18/19/47 |
| GPU driver crash | Display 4101, nvlddmkm errors |
| Storage | disk, stornvme, storahci and Ntfs errors and warnings |
| App crash or hang | Application Error 1000, Application Hang 1002, WER 1001 APPCRASH/AppHang |

Events closer together than 10 minutes form one incident, and each incident becomes one file. On the first run the collector looks back 14 days and skips app crashes.

**crashes/index.json** is an array, newest first:
```jsonc
[ { "id": "2026-11-30_021500", "file": "crashes/2026-11-30_021500.json", "time": "...",
    "type": "BSOD" | "hard reset/power loss" | "WHEA hardware error" | "GPU driver crash" | "app crash",   // older builds also wrote "disk error": the app shows those as disk warnings, not crashes
    "simulated": false, "likelyCause": "...", "confidence": "high|medium|low",
    "bugcheck": "0x124 WHEA_UNCORRECTABLE_ERROR" | null, "app": "game.exe" | null,
    "hasBlackbox": true, "hasMinidump": false } ]
```
**crashes/<id>.json** contains:
```jsonc
{ "schema": 1, "id": "...", "simulated": false, "type": "...",
  "time": "<estimated crash time>", "timeSource": "event 6008 | last black-box flush | first event | simulated",
  "detectedAt": "...", "lastAlive": "<last 30 s flush before the crash>", "bootTime": "...",
  "likelyCause": { "cause": "...", "confidence": "high|medium|low", "alternatives": ["..."], "evidence": ["..."] },
  "nextSteps": ["..."],
  "bugcheck": null | { "code": "0x00000124", "codeShort": "0x124", "name": "WHEA_UNCORRECTABLE_ERROR",
                       "meaning": "<plain English>", "params": ["0x0", "..."] },
  "apps": [ { "time": "...", "kind": "crash|hang", "exe": "x.exe", "faultingModule": "y.dll", "exceptionCode": "c0000005" } ],
  "counts": { "unexpectedShutdown": 1, "bugcheck": 0, "whea": 1, "gpuTdr": 0, "disk": 0, "app": 0 },
  "events": [ { "time": "...", "log": "System", "provider": "...", "id": 41, "level": "Critical", "message": "<=700 chars", "data": { "BugcheckCode": "292" } } ],
  "minidump": null | { "file": "113026-1234-01.dmp", "path": "C:\\Windows\\Minidump\\...", "time": "...", "sizeBytes": 123,
                       "copiedTo": "crashes/113026-1234-01.dmp", "matchesThisCrash": true },
  "dumpSettings": { /* same as live.json collector.crashDumps */ },
  "blackbox": null | { "file": "crashes/<id>_blackbox.csv", "rows": 300, "from": "...", "to": "...",
                       "summary": { "cpuTempMax": 0, "gpuTempMax": 0, "gpuHotspotMax": null, "gpuMemJunctionMax": 0, "gpuPowerMax": 0,
                                    "gpuPowerLimit": 250, "cpuPowerMax": 0, "v12Min": null, "v12Max": null, "vcoreMax": null,
                                    "ramUsedMaxGB": 0, "lastForeground": "..." },
                       "columns": ["time", "cpu_temp", "..."], "data": [["2026-11-30T02:00:00", "52", "..."]] } }
```
- A copy of the newest minidump is made only for a BSOD. At most 5 `.dmp` files are kept.
- The bugcheck meaning table covers 0x0A, 0x19, 0x1A, 0x1E, 0x24, 0x3B, 0x50, 0x7A, 0x7E, 0x7F, 0x9F, 0xC2, 0xD1, 0xEF, 0xF4, 0x101, 0x116, 0x117, 0x119, 0x124, 0x133, 0x139, 0x13A and 0x154.

Likely-cause heuristics, from highest to lowest score:
1. WHEA or 0x124 points to unstable RAM/EXPO or the CPU.
2. TDR, 0x116 or 0x117 points to the GPU driver.
3. CPU ≥ 86 °C, GPU ≥ 84 °C, hotspot ≥ 100 °C or memory junction ≥ 105 °C in the last 60 s points to overheating.
4. A drop on the +12V rail, or the GPU at ≥ 92 % of its power limit at a hard reset, points to the PSU.
5. Memory or driver or storage bugcheck families point to those components.
6. The same app crashing 3 or more times in 30 days points to that app.
7. A hard reset with no events and normal temperatures points to the PSU, the wall outlet or the power button.

## alerts.json (newest first, max 200)
```jsonc
[ { "id": "20261130021500-cpu-hot", "time": "...", "key": "cpu-hot", "severity": "critical|warning|info",
    "title": "CPU is overheating", "message": "...", "toastShown": false } ]
```
Alerts are rate-limited to one per key per hour. The collector only RECORDS them (toastShown is always false): the PC Manager app is the one place that shows Windows notifications. These conditions record an alert:

| Condition | Rule |
|---|---|
| CPU hot | CPU > 80 °C for 30 s or more = warning; > 86 °C = critical (typical CPU Tjmax is 89 to 100 °C) |
| GPU hot | GPU core > 78 °C for 30 s or more = warning; > 84 °C = critical; hotspot > 100 °C = critical, on cards that expose a hotspot sensor |
| Drive nearly full | A drive with less than 10 % free space |
| Crash at boot | A blue screen or hard reset (Kernel-Power 41 / EventLog 6008 / BugCheck 1001) found after the first scan. Disk / NTFS / USB storage events alone are never a crash and are not recorded as one |
| Fan stopped | A motherboard fan that was spinning reads 0 RPM while the CPU is ≥ 80 °C, or the GPU fan reads 0 while the GPU is ≥ 80 °C |

## settings.json (the app may edit it; re-read every 60 s)
```json
{ "historyDays": 90, "alerts": { "enabled": true } }
```
`historyDays` takes 0 (forever) or a number of days, with a minimum of 30.

## Other files
- `state.json` is internal.
- `collector.log` holds events and errors and is rotated at 1 MB into `collector.log.1`.
- `probe.txt` is the full sensor dump written at setup.
- `setup.log` is the log of the elevated setup.
