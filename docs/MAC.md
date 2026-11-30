# PC Manager on macOS: plan for v1 (research, no app code)

Status: proposal for owner review. Sources: DESIGN.md "Platforms", `installer/payload/StartHere/app/telemetry/SCHEMA.md`,
and the `exelban/stats` repo (v3.1.2 at time of reading, default branch `master`).

## 1. Stats license verdict

- `gh api repos/exelban/stats/license` reports **MIT** (SPDX `MIT`). The LICENSE file starts "MIT License" with "Copyright (c) 2019 Serhiy Mytrovtsiy".
- MIT requires only: keep the copyright notice and the permission notice in all copies or substantial portions. It does **not**
  require the same license for our code, source disclosure, or attribution in the UI. Commercial and closed use is allowed.
- Our obligations: ship `THIRD-PARTY-MAC.md` / a licenses screen containing Stats' full MIT text and copyright line, and keep the
  per-file header in any file we copy or adapt. DESIGN.md already plans a credit in About + licenses.
- Not covered by MIT: the **Stats name and icon** (do not reuse them) and the Apple **private APIs** the code calls (section 2). That is
  an App Store risk, not a license risk; we ship unsigned, outside the App Store.
- Some Stats code credits other projects (the IOReport class in `CPU/readers.swift` is "inspired by" shank03/StatsBar). Before copying
  those pieces, check that project's license too.
- Verdict: **reuse is allowed.**

## 2. What in Stats is reusable, and what needs root

Stats is an AppKit/SwiftUI menu bar app. Its readers are mostly self-contained Swift classes on top of a small `Kit` layer
(`Reader<T>`, `Store`, `Repeater`, logging). We should **not** vendor the app; we port the read functions into a CLI target.

| Need | Stats file | Mechanism | Root? | Apple Silicon | Intel |
|---|---|---|---|---|---|
| CPU load, per core | `Modules/CPU/readers.swift` | `host_statistics`, `host_processor_info` | no | yes | yes |
| CPU/GPU/ANE/DRAM power, cluster frequency | `CPU/readers.swift` (IOReport class), `GPU/reader.swift` | private `IOReport*` (Energy Model, CPU/GPU Stats residency) plus DVFS table from IORegistry `AppleARMPE` | no | yes | no (Intel uses SMC power keys instead) |
| GPU load, memory | `GPU/reader.swift` | IOKit `IOAccelerator` `PerformanceStatistics` | no | yes (unified memory) | yes |
| RAM used/app/wired/compressed/swap/pressure | `RAM/readers.swift` | `host_statistics64`, sysctl `vm.swapusage`, `kern.memorystatus_*` | no | yes | yes |
| Temperatures | `Sensors/reader.m`, `readers.swift`, `values.swift` | AS: private `IOHIDEventSystemClient` (Apple vendor temperature page); Intel: AppleSMC keys (`TC0P`, `TCAD`, ...) | no | yes | yes |
| Fans (read) | `Sensors/readers.swift`, `SMC/smc.swift` | SMC `FNum` and per-fan RPM/min/max keys | no | yes (fanless Airs return none) | yes |
| Battery health, cycles, temp, power | `Battery/readers.swift` | IOKit `AppleSmartBattery` plus `IOPS*` APIs | no | yes | yes |
| Disk space and I/O rates | `Disk/readers.swift` | volume resource values, IOKit block storage statistics | no | yes | yes |
| Fan **control** | `SMC/Helper`, `Kit/helpers.swift` `SMCHelper` | SMJobBless privileged helper + XPC, SMC writes | **yes** | excluded | excluded |

Root is needed only for fan control (excluded by design) and for `powermetrics` (exact package power, per-process energy). Stats
**avoids powermetrics** by using IOReport, so we should too. Nothing on the v1 list needs root or a privileged helper; the helper runs
as the logged-in user.

Caveats: IOReport and the HID event-system calls are **private APIs**. They work on current macOS releases but can break in a major
release. Sensor key tables must be updated for new chips (key names differ per generation); `Sensors/values.swift` is the valuable part
and can be diffed against each new Stats release. Intel sensor discovery (`#KEY` enumeration) is already in `smc.swift`.

Port plan: take `SMC/smc.swift`, `Sensors/values.swift`, `Sensors/reader.m` + `bridge.h` (so the helper is a mixed Swift/Objective-C
target built with `-import-objc-header`), the IOReport class from `CPU/readers.swift`, the GPU `PerformanceStatistics` reader, and the
RAM/Battery/Disk readers. Drop `Reader<T>` and notifications; each reader becomes a plain `read() -> [String: Any]`.

## 3. Helper: `pcm-mac-helper`

### CLI
- `pcm-mac-helper snapshot`: one JSON object on stdout, then exit. IOReport needs two samples, so use a short (about 250 ms) window.
- `pcm-mac-helper stream --interval 2`: newline-delimited JSON, one object per tick. Keeps IOReport subscriptions between ticks so
  deltas are exact. Exits when stdin closes (Electron died) or on SIGTERM.
- `pcm-mac-helper static`: slow-changing facts once at startup (model, chip, core counts, RAM size, battery design capacity, disks).

### JSON schema (mapped to Windows `live.json`)
Same rules as Windows: **degrees C**, W, MHz, V, bytes/s; any value may be `null` (UI shows "-"); `schema: 1`. Electron main
normalizes both platforms to one object so the renderer has one code path. Windows-only blocks are simply absent on Mac.

```jsonc
{
  "schema": 1, "platform": "darwin", "arch": "arm64" | "x86_64",
  "timestamp": "...", "epochMs": 0, "uptimeSec": 0,
  "collector": { "version": "1.0.0", "pid": 0, "elevated": false, "source": "iokit+ioreport+hid" | "iokit+smc", "intervalSec": 2, "tick": 0 },
  "cpu": {                                   // Windows: cpu
    "name": "Apple M2 Pro", "load": 14.0, "packageTemp": 48.0, "packagePower": 6.1, "clockAvgMHz": 1800,
    "cores": [ { "core": 1, "load": 22.0, "clockMHz": 3200, "kind": "P" | "E" | null } ],   // kind: new, optional
    "clusters": [ { "name": "E", "load": 10.0, "clockMHz": 1100 } ]                         // new, Apple Silicon only
  },
  "gpu": {                                   // Windows: gpu
    "name": "Apple M2 Pro GPU", "temp": 42.0, "load": 8.0, "coreClockMHz": 444, "power": 0.4,
    "vramUsedMB": null, "vramTotalMB": null  // unified memory: null (see ram)
  },
  "ane": { "power": 0.0 },                   // new, Apple Silicon only
  "fans": [ { "name": "Left fan", "rpm": 1200, "pct": 20, "minRpm": 1200, "maxRpm": 5800 } ],   // Windows: motherboard.fans; read-only
  "temps": { "SSD": 33.0, "Battery": 30.5, "Ambient": 28.0 },  // raw names, like motherboard.temps
  "ram": { "usedGB": 9.1, "availableGB": 6.9, "totalGB": 16.0, "loadPct": 57,          // same as Windows
           "app": 4.2, "wired": 2.0, "compressed": 1.9, "swapUsedGB": 0.3, "pressure": "normal" | "warn" | "critical" },
  "drives": [ { "name": "Macintosh HD", "letters": ["/"], "temp": null, "totalGB": 494, "usedGB": 300, "freeGB": 194,
                "lifePct": null, "readBps": 0, "writeBps": 0 } ],                      // same fields as Windows
  "network": { "upBps": 0, "downBps": 0 },
  "battery": { "present": true, "percent": 81, "charging": false, "onAC": true, "cycles": 212,
               "healthPct": 91, "designMAh": 6075, "maxMAh": 5530, "tempC": 30.5,
               "watts": -7.2, "voltage": 12.9, "adapterWatts": 67, "timeToEmptyMin": 410 },   // new block
  "power": { "systemW": 9.8, "cpuW": 6.1, "gpuW": 0.4, "aneW": 0.0, "dramW": 0.6 },           // new; Intel: systemW only
  "session": null                             // Game Mode is not in Mac v1
}
```
Mapping notes: `cpu.ccdTemp(s)`, `cpu.voltages`, `motherboard.*` (chip, vrm, v12, ...), and `gpu.hotspot/memJunction/powerLimit` have no
Mac source and stay absent. History CSVs, crash black box and alerts are **not** part of the helper; if wanted later, Electron main
writes history itself in the same CSV layout (it already has the stream).

### Build
- `swiftc` in GitHub Actions `macos-latest`. Build twice with `-target arm64-apple-macos12.0` and `-target x86_64-apple-macos12.0`
  (`-O`, `-import-objc-header bridge.h`, `reader.m` compiled with `clang -c -target ...`), then `lipo -create -output pcm-mac-helper`.
  Assert with `lipo -info`. Link IOKit, CoreFoundation, Foundation, and the private IOReport library (Stats declares the symbols in a bridging header).
- Ad-hoc sign: `codesign --force -s - pcm-mac-helper` (arm64 binaries must be signed to run; no Developer ID needed).
- electron-builder: `mac.target: [dmg, zip]`, universal arch, and `extraResources: [{ from: "build/mac/pcm-mac-helper", to: "helper/pcm-mac-helper" }]`.
  The helper is already universal; if the universal merge complains about a pre-merged Mach-O, list it in `x64ArchFiles`.
- Spawn from main with `child_process.spawn(path.join(process.resourcesPath, 'helper', 'pcm-mac-helper'), ['stream', '--interval', '2'])`.
- Gatekeeper: files inside the app bundle follow the app's decision, so after the user right-click > Opens the app the helper should run
  with no second prompt. This must be validated on a real Mac; it cannot be tested from Windows.

### Polling and cost
- **Poll only while the window is visible.** Main listens to show/hide/minimize/restore and `powerMonitor` suspend. Hidden or minimized
  kills the stream (IOReport subscription released); shown spawns it again, first tick in about 300 ms. A slow 60 s battery/disk poll
  only if alerts are enabled later.
- Estimated cost (unmeasured, to verify on hardware): helper RSS about 8 to 15 MB and roughly 0.5 to 1 % of one core at a 2 s interval;
  zero while the window is hidden. Electron itself is the larger RAM cost (order of 150 to 250 MB with a window).

## 4. Feature map: Windows to Mac

| Windows feature | Mac v1 equivalent |
|---|---|
| Dashboard live stats / telemetry | **Yes**, via `pcm-mac-helper`: CPU, GPU, RAM, temps, fans (read-only), battery health, power |
| History charts | In-memory charts while the window is open; no history files in v1 |
| Crash black box, crash history, heat alerts | Not in v1 (notifications could come later; reports live in `~/Library/Logs/DiagnosticReports`) |
| Game Mode | **Not in v1** (DESIGN.md) |
| Fan view / control | Fans read-only; no control |
| Startup apps | **Login items**: list user and system LaunchAgents plus Login Items (AppleScript `System Events` or `SMAppService` status); toggle only user-level items, deep-link System Settings > General > Login Items for the rest |
| Cleanup | **Caches** (`~/Library/Caches`, Xcode DerivedData, Homebrew/npm/pip caches, logs) and **big files** scan. Always shows a list and asks before deleting; deletes go to the Trash (`shell.trashItem`), never permanent; never touches `/System` |
| Storage view | Volume totals plus per-folder sizes for user folders |
| Launch pad | List `.app` bundles in `/Applications`, `~/Applications`, `/System/Applications` (icons via `app.getFileIcon`), open with `shell.openPath` |
| Guides | Same guide content; Windows-only guides hidden, Mac text where steps differ |
| Phone companion | Not in v1 |
| Integrity + selftest | Reduced selftest button (helper present, JSON valid, non-null sensor counts, cleanup dry run); no elevated task, so no integrity backup job |
| Desktop widget | Not in v1 (a menu bar item is a cheap later option) |
| GPU benchmark | Not in v1 |

First-run text for unsigned builds: right-click > Open; on newer macOS, System Settings > Privacy & Security > "Open Anyway".

## 5. Alternatives if porting Stats is impractical

1. **`systeminformation` (npm, MIT), pure Node.** Good: CPU load and speed, memory, filesystems, network, `battery()` (percent, cycles,
   design/max capacity), basic `graphics()` info, processes, OS info. No native build. Limits (from its docs and its reliance on
   `system_profiler`/`ioreg`/`sysctl`; **verify on an Apple Silicon Mac**): temperatures on macOS depend on the optional
   `osx-temperature-sensor` package, which targets Intel SMC and gives little or nothing on Apple Silicon; no GPU load, no cluster
   frequency, no power in watts, no fan RPM.
2. **Shell out to Apple tools.** `powermetrics` gives power, thermal pressure and (Intel) fans/temps but **needs root**: rejected for v1.
   `ioreg -r -c AppleSmartBattery` (no root) is a good battery source; `vm_stat`, `top -l 1`, `df` cover basics.
3. **Hybrid fallback.** Ship `systeminformation` for what it does and show temps/fans/power tiles as "needs sensors" until the helper
   lands. Both feed the same JSON shape, so adding the helper later changes no UI.
4. **Read the Stats app's data**: rejected; it has no CLI or documented IPC.
5. **Other permissive-license binaries** (for example `macmon`, Rust, Apple Silicon only, JSON output) could replace the Apple Silicon sensor
   path; check license and maintenance first; Intel would still need SMC.

## Recommendation

Port the needed readers from Stats (MIT) into one small Swift/ObjC CLI, `pcm-mac-helper`: unprivileged, streaming JSON only while the
window is visible, built universal in CI with `lipo`, ad-hoc signed, bundled as an extraResource. Use `systeminformation` as the
day-one fallback for basics. No root, no privileged helper, no fan control, no Game Mode. Main risks: private APIs (IOReport/IOHID) and
per-chip sensor keys. Budget a real-Mac test pass (M1 to M4 plus one Intel Mac) and a CI smoke test that runs `pcm-mac-helper snapshot`
and validates the JSON.

## Open questions for the owner
1. Is a Mac available for testing (Apple Silicon and Intel)? CI can build but cannot exercise sensors.
2. Minimum macOS version (proposed 12).
3. Keep history and alerts out of Mac v1 (proposed)?
