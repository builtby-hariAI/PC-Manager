<!-- Built by Hari - MIT License -->
# Mac handoff: Nearby share + Sparkle (written on Windows, never compiled on a Mac)

Branch `feat/mac-nearby-sparkle` (from `fix/mac-review`). Local only, not pushed. Only `mac/` and this file changed.

## What changed

- **Nearby share page** (sidebar "Nearby share"): drop or choose files, pick a device, Send. Devices = LocalSend peers (multicast) plus
  the person's own online Tailscale peers (registered by address; only ones that answer appear), plus "add by address".
  Incoming files show an Accept/Decline card (60 s, no answer = decline), save to `~/Downloads/Nearby`, quarantine xattr set by the
  receiver. The listener (HTTPS + multicast) runs only while the page is open: `onAppear` starts, `onDisappear`, window close and app quit stop it.
  PIN is off on receive (the accept prompt is the gate); the Send row has a PIN field for peers that require one.
- **Vendored, not a git dependency:** SwiftPM cannot depend on a repo sub-folder, so `mac/Packages/Nearby` is a copy of HariAI's Nearby
  sources (commit `d31cc77c`, see `VENDORED.md`). The portable part compiled on Windows (`swift build` in `mac/Packages/Nearby`).
  The Apple-only files (`NearbyApple*.swift`: Network.framework, Security, URLSession mTLS) did not compile here.
- **Sparkle:** `UpdaterModel` uses `SPUStandardUpdaterController`, daily check, auto-download, install on quit, `allowedChannels` = beta
  only when Settings > Get beta updates is on. `build.sh` writes `SUFeedURL` = the raw.githubusercontent appcast, `SUPublicEDKey` placeholder
  (`REPLACE_ME...`, with a TODO), `SUScheduledCheckInterval`, `SUAutomaticallyUpdate`. No Game Mode gate on Mac.
- **About** shows Sparkle's full LICENSE, copied by `build.sh` into `Contents/Resources/Licenses/Sparkle-LICENSE.txt` (build stops if missing).
- **Matches hari-app-kit `docs/MAC-RELEASE.md`:** `CFBundleVersion` via `BUILD_NUMBER`, `CODESIGN_IDENTITY` honoured (ad-hoc default),
  `SHA256SUMS-mac.txt`, `ED_KEY`/`FEED_URL` env, zip/dmg names `PC-Manager-<v>-mac.*`, `NSLocalNetworkUsageDescription` added.

## Mac build

```sh
git checkout feat/mac-nearby-sparkle
cd mac
./test.sh                      # first compile ever: expect small fixes in NearbyModel/NearbyView and Nearby Apple files
swift build -c release         # also fetches swift-crypto (unused on Mac, only conditional for Windows)
# Sparkle key, once (see MAC-RELEASE.md): .build/artifacts/sparkle/Sparkle/bin/generate_keys   -> back up the private key offline
ED_KEY=<public key> BUILD_NUMBER=1 ./build.sh
open "dist/PC Manager.app"     # first launch: System Settings > Privacy & Security > Open Anyway
```

## 5-minute test

1. Open the app, About > Licenses: the Sparkle text is long (lists bundled code), not one paragraph.
2. Nearby share: macOS asks for Local Network access, allow. Status says "Listening". `lsof -iTCP:53317 -sTCP:LISTEN` shows the app.
3. Phone with LocalSend on the same Wi-Fi: the phone appears under Devices; send a file from the phone, Accept, file lands in
   `~/Downloads/Nearby`; `xattr ~/Downloads/Nearby/<file>` shows `com.apple.quarantine`.
4. Drop a file, pick the phone, Send, accept on the phone. Repeat over Tailscale (phone and Mac both on it): the phone shows as "Tailscale".
5. Leave the page (or close the window): `lsof -iTCP:53317` shows nothing; the phone no longer sees the Mac.
6. Updates: with the key set, Settings > Check for updates opens Sparkle. Without it the button is disabled. Beta items appear only with the toggle on.

## Not verified

Everything Apple-side. Likely fixes: Sendable/actor annotations in `NearbyModel` closures, `NearbyService` API use, `Host.current()` deprecation
warning, `onDrop` URL loading, Sparkle LICENSE path under `.build/checkouts`. Idle RAM goal still under 80 MB (the listener is off by default).
Receive uses a self-signed RSA identity stored in the login Keychain (label "HariAI Nearby"), shared by name with HariAI if both run.
