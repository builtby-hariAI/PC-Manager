<!-- Built by Hari - MIT License -->
# Windows pre-compile of PCMSensors

Done on the Windows PC with Swift 6.4.3 (x86_64-unknown-windows-msvc).

## What changed
`mac/Packages/PCMSensors` now has a portable target, **PCMSensorsCore**:
- `sensor_table.swift` (SMC key table, now `public`), `LiveSample.swift` (`LiveSample`, `FanSample`, parsing of the schema-1 dictionary) and `JSONLine.swift` (`jsonLine`, moved out of Collector.swift unchanged).
- `PCMSensors` depends on it and does `@_exported import PCMSensorsCore`, so the app and `pcm-mac-helper` still just `import PCMSensors`. `SensorSampler` moved to `SensorSampler.swift` in PCMSensors (it needs `Collector`).
- `Package.swift`: the IOKit/SMC/IOReport targets (`CPCMBridge`, `PCMSensors`, `pcm-mac-helper`, `PCMSensorsTests`) are declared under `#if os(macOS)` (manifest host). Product names are unchanged on the Mac, plus a new `PCMSensorsCore` library.
- Fixture tests moved to `Tests/PCMSensorsCoreTests` and gained JSON-encoding and sensor-table checks. The live snapshot and `staticInfo` tests stay in `PCMSensorsTests`.

## Result on Windows
`swift test` in `mac/Packages/PCMSensors`: 5 tests, 0 failures (PCMSensorsCoreTests).

## Still for the Mac (never compiled on Windows)
All of IOKit/SMC (`smc.swift`), IOReport (`ioreport.swift`), `sensors.swift`, `system.swift`, `util.swift`, `Collector.swift`, `SensorSampler.swift`, the Objective-C `CPCMBridge`, `pcm-mac-helper`, `PCMSensorsTests` (live snapshot), and the whole PCManager app (SwiftUI, Sparkle). The split itself is unverified on Apple: watch for access-level errors (the moved types needed `public`) and the `@_exported` re-export.

```sh
cd mac && ./test.sh                      # whole flow
# or by hand:
cd mac/Packages/PCMSensors
swift build && swift test                # expect 5 core + 2 live tests
swift run pcm-mac-helper snapshot > /tmp/snap.json
swift run pcm-mac-helper static   > /tmp/static.json
./scripts/validate.sh /tmp/snap.json /tmp/static.json
cd ../.. && swift build                  # app
```

## Windows commands used
VS 2022 Build Tools env (vcvars64.bat) and `SDKROOT=%LOCALAPPDATA%\Programs\Swift\Platforms\6.4.3\Windows.platform\Developer\SDKs\Windows.sdk`, then `swift test`.
