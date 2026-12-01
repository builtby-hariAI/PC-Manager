<!-- Built by Hari - MIT License -->
# Building PC Manager for macOS

Native SwiftUI + AppKit menu bar app. macOS 13 and newer, Apple Silicon and Intel (universal). No Apple Developer fee:
the app is ad-hoc signed and friends open it with System Settings > Privacy & Security > Open Anyway.

## Why SwiftPM and not XcodeGen

The app is a **pure SwiftPM executable** and `build.sh` assembles the `.app` bundle by hand (Info.plist, Sparkle.framework,
ad-hoc signature). That builds with only the **Xcode command line tools** (`xcode-select --install`): no full Xcode, no
XcodeGen, no `.xcodeproj` to keep in sync. Open `mac/Package.swift` in Xcode if you want the IDE; it works there too.
Trade-off: no asset catalog or app icon yet. Add `Contents/Resources/AppIcon.icns` and `CFBundleIconFile` in `build.sh` later.

## Layout

```
mac/
  Package.swift              app package (PCManager) + Sparkle 2 dependency
  Sources/PCManager/         SwiftUI/AppKit app
  Tests/PCManagerTests/      Markdown parser, cleanup safety, formatting
  Packages/Nearby/           Nearby share (LocalSend v2), vendored from HariAI, see VENDORED.md
  Packages/PCMSensors/       sensor library (ported from Stats, MIT) + pcm-mac-helper CLI + XCTests
  build.sh  test.sh
```

## Commands (on the Mac)

```
mac/test.sh                  build + unit tests + helper snapshot validated against the schema
mac/build.sh                 universal build -> mac/dist/PC Manager.app, .zip, .dmg, SHA256SUMS-mac.txt
VERSION=0.2.0 mac/build.sh
swift run PCManager          quick dev run (no bundle: no Sparkle plist keys, version shows "dev")
```

Nothing is uploaded. Release steps (draft release, appcast) follow MASTER-BUILD-PLAN section 4.

## Sparkle 2 setup (before the first release; full steps in hari-app-kit docs/MAC-RELEASE.md and docs/handoff/mac-nearby-sparkle.md)

1. Build once, then generate the key: `.build/artifacts/sparkle/Sparkle/bin/generate_keys` (private key goes to the Mac's Keychain; **back it up**).
2. Run `ED_KEY=<public key> FEED_URL=https://<host>/updates/appcast.xml mac/build.sh`. Until both placeholders (`REPLACE_ME`)
   are replaced, the updater stays off and "Check for updates" is disabled.
3. `generate_appcast` on the folder of release zips writes `updates/appcast.xml`. Mark beta items with
   `<sparkle:channel>beta</sparkle:channel>`; the app offers them only when Settings > "Get beta updates" is on.

## What was not verified (written on Windows, never compiled)

Everything. First run on the Mac: `mac/test.sh`, then fix any compile errors. Likely spots: the private IOReport/IOHID
bridge (`Packages/PCMSensors/Sources/CPCMBridge`, linked with `-lIOReport`), `swift build --arch` per architecture in
`build.sh`, `@testable import` of the executable target, Sparkle framework path under `.build/artifacts`, and the status
item / popover show-hide events that gate sensor polling. Then check idle RAM (goal under 80 MB) with `footprint`.

## Privacy

Sensors are read locally; the app sends nothing anywhere except Sparkle's appcast request once the feed URL is set.
