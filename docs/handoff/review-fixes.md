<!-- Built by Hari - MIT License -->
# Mac review fixes (fix/mac-review)

## Menu bar no longer runs the full collector while hidden
Measured on the Mac: about 12% CPU at idle, because `SensorHub` ran `Collector.collect()` every 5 s.
- New `PCMSensors/LightSampler.swift` (macOS only): `host_statistics(HOST_CPU_LOAD_INFO)` + `host_statistics64(HOST_VM_INFO64)` + one `hw.memsize` sysctl. No SMC, HID, IOReport, GPU, battery or volumes.
- Pure math in `PCMSensorsCore/LightMath.swift` (portable): tick deltas with 32-bit wrap, RAM percent. 3 new tests; `swift test` on Windows: 8 tests pass.
- `SensorHub`: popover or window visible -> full collector every 2 s; hidden -> light sample every 10 s (was full every 5 s). New `@Published menuSample` feeds the status item; the temperature shown while hidden is the last value from a full sample.

## Mac must compile and check
- `swift build` of the app target (LightSampler uses `host_cpu_load_info.cpu_ticks` tuple order user, system, idle, nice).
- Activity Monitor: PCManager idle CPU with popover closed should be near 0-1%. Open popover: full data, history fills; close it: menu text keeps updating (CPU/RAM; temp may be stale until next open).
- Menu text shows RAM only for the first 10 s tick when hidden at launch (CPU needs a baseline).

## Not done
Other review items (async `trashItem`, IOReport release, volumes every N ticks, licenses) are untouched.
- Power: a null CPU or system power (M4, 0939d91) shows "n/a" in the dashboard, never 0 W; the menu bar text carries no power.
- SensorHub now uses a DispatchSourceTimer with leeway (1 s leeway while hidden) instead of Timer.
- First-run alert (once, UserDefaults `menuBarHintShown`) tells the person to allow PC Manager under System Settings > Menu Bar (macOS 26 can hide new menu-bar items). Mac: check the alert text/wording and that `MainActor.assumeIsolated` compiles in the timer handler.
