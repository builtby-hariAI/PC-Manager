# Changelog

All notable changes to PC Manager. Versions follow [Semantic Versioning](https://semver.org/).

## [1.0.1] - 2026-12-01

### Fixed
- Game detection no longer reports a game running all the time on PCs whose game list has a launcher entry. For example, the Minecraft Launcher starts through `explorer.exe`, and explorer.exe is always running. HariAI asks PC Manager this every few seconds and unloaded its AI and voice whenever the answer was yes, so on such PCs HariAI was effectively always in "a game is running" mode. Launchers and system programs (Explorer, cmd, PowerShell, Steam, Epic, EA, Battle.net, Ubisoft, Xbox, Java hosts and so on) never count as a game now. Install folders that are a drive root or a Windows/Program Files folder are ignored.
- Lighter in the background: game detection lists running processes (a short PowerShell child, about a quarter of a second of CPU) at most once every 15 seconds instead of every 4. It skips the list entirely when the game list has nothing to match. Full-screen detection is event-driven and stays instant.

## [Unreleased]

### Fixed (1.0 sensors and review findings)
- Detailed sensors: Home offers "Turn on detailed sensors" (See temperatures and fan speeds. Windows will ask once.) when the elevated collector task was never set up, which is the case after a normal Setup.exe install. One Windows prompt; Undo is in Settings, under Sensors and fans, where a "Detailed sensors" row shows On or Off with "Turn on" or "Undo" (the same one-prompt flow). The card never shows when sensors already work. Network speed is measured without admin. The first-run tour offers the same step once (skippable), and `--setup-sensors` runs it with no window (exit 0 done, 1223 declined, 1 error) for the USB launcher.
- Game Mode summary counted "Windows extras paused" as 0 and showed browser ids; it now counts the steps and shows Chrome, Edge, Firefox, Brave.
- The saved theme now applies in the compact view (the window follows it through Electron's theme setting); the sidebar Theme label shows the theme that is really showing, including Match Windows. People who upgraded from Beta 3 and never picked a theme are moved back to Match Windows once.
- Settings: the first Escape in a text box with an unsaved draft only leaves the box; the next one closes.
- First run: the welcome and tour use a 1040 x 760 centred window and finish on the full dashboard. The welcome asks "What should I call you?" (prefilled from the Windows account, or from the USB installer's welcome.json) and saves it as the Home greeting name; Settings keeps a field to change it.
- Your first hour card has Hide (and goes away for good once finished). The app icon is fixed: the old icon picker is gone and the desktop shortcut uses the new icon. About is a card inside the app. No "Health Check" wording is left, and the Ready page no longer has a "Check again" button.
- `npm test` removes the temp folders its tests make.

### Changed (the 1.0 look)
- No Windows title bar and no dark frame: every window (full dashboard, compact view, welcome, the first-launch import window, Licenses) draws its own top bar, which is the page itself in light and dark. Minimize, Maximize / Restore and Close sit flush in the top right corner (Close turns red on hover); drag the bar to move, double-click it to maximise; resize, snap, Alt+F4 and Alt+Space work as before. The window opens already in the page colour of your theme, so there is no dark or white flash.
- Only the content area scrolls, with thin scrollbars that show on hover or while scrolling. In the full dashboard the sidebar starts under the top bar, has no line beside it and uses 32 px rows.
- Calmer surfaces: cards rest on a soft shadow instead of a border, separators are hairlines, quiet buttons use a soft fill, chips and sub-tabs are pills, letter spacing follows the text size, presses give a little, each screen eases in. All motion stops when Windows asks for reduced motion.
- A one-screen welcome ("Welcome. This was made for you.") on a brand-new install, once, before the tour. Someone who already had PC Manager never sees it.
- New app icon (a gauge ring with a pulse line) in the window, the taskbar, the tray, notifications, the installer and the program file itself.
- Diagnostics runs its read-only check-up by itself when you open that page; the "Run health check" button is gone. The tour's last card is "Care".
- The compact view's sound, theme and settings buttons moved into the top bar; a saved light or dark choice is now applied there too.
- The repository no longer has a GitHub workflow; everything builds on this PC.

### Changed (Hari Signature v1 design)
- One shared token file (`electron/theme/tokens.css`) replaces the copies in the page theme, the compact view and the first-run window; one bundled Inter variable font replaces the four static files (no web fonts). One component set (`components.css`, scoped under `.v1`).
- The window opens to the full dashboard; the compact view is one click away and the last choice is remembered.
- Home is rebuilt around a greeting ("Good evening", plus the name when the app knows one: the name typed in Settings, else the Windows account name): four live tiles (processor, graphics, memory, storage), a Game Mode card, a temperatures chart, quick fixes (only clean-up and starting the sensors or the AI engine, when they apply) and a sensor table. The HUD strip and the ring hero are gone; the old widgets and guides sit under "More widgets and guides". Empty states say so in one friendly line; nothing shows sample numbers.
- Game Mode has its own page under Games (first tab) with a clear on and off state, what it paused, and one button style.
- Settings: a left list of six sections (Look and feel, Notifications, Sensors and fans, Life and AI, Backup and repair, About), the same paged view; Theme has three preview cards including "Match Windows" (now the default); the accent swatches stay and the default accent is Shore blue; the background grid is Soft or Stronger and never off; darker control borders (3:1).
- Compact view: greeting title, icons on the tiles, fans as a tile, one wide Game Mode card with a 44 px button, settings behind a gear. The health-check card is gone.
- The "Compact view" button moved from floating over the page into the sidebar footer. The window and the first-run window take their colour from Windows before the first paint.
- The "Note from Hari" overlay no longer opens when there is no note.

## [1.0.0] - 2026-12-01

First stable release. Includes everything from the betas, plus:

### Changed
- Settings is a paged view with topics, keyboard navigation (arrows flip pages and topics, Escape closes) and focus that follows the page.
- The app and its installer are versioned 1.0.0.
### Added
- Detailed sensors card on the home page, shown only when CPU temperature, fans and power are unavailable: one button runs a guided admin step (one Windows prompt), shows progress and checks that the CPU temperature appears. It installs the collector into Program Files and the on-demand PCManager-Sensors task (no sign-in trigger: it runs only while the window is open) through the admin-owned trusted folder, and "Undo detailed sensors" removes both.
- Network speed (`network.rxBps` / `network.txBps`) in the shared stats, measured in the app with no admin setup.

## [0.2.0-beta.3] - Windows Beta

### Added
- Hub PC feed: with sharing on, the Mac hub reads a snapshot of this PC (`GET /stats`) and a light game poll (`GET /stats/game`), same shape as the Mac feed. Off by default, Tailscale only. Settings says plainly that program names and the game name are shared and has a switch to leave them out.
- Kit v0.3.1 vendored (updater, local-api-base, first-run UI).

### Changed
- Lower memory: lazy-loaded modules, and the installed Start Menu and Desktop shortcuts start the main process with `--js-flags=--max-semi-space-size=1` (about 15 MB less; Electron cannot set it at runtime, so the NSIS installer rewrites the shortcuts with the argument; the portable build runs without it).

### Security (review 10)
- The one-time admin setup is rate limited (one UAC attempt per 30 seconds, 5 per hour).
- Auto-install is on only with the signing key: an update is downloaded and installed on next launch only after the kit verifier accepts the signed beta.yml (app id, channel, expiry, no rollback) and the downloaded file matches it; never during Game Mode. Tests cover refused updates never installing.
- Fixed the L8 test (it failed on CRLF line endings; no app bug).

### Security (review 5)
- Admin steps (Game Mode's Windows Update pause, fix batches) now run only from an admin-owned `ProgramData\PCManager	rusted` folder that a normal user process cannot write. A one-time admin setup copies the scripts and SHA-256 pins there; every elevation re-checks owner, ACL and links and refuses otherwise. Without the setup, Game Mode still works and says the Windows Update step needs it. Limits: the setup trusts the app files at that moment, and the UAC prompt still reads "Windows PowerShell" (Windows has no description hook for unsigned third-party elevation).
- Stats sharing: the allow-list matches the stable node id, full MagicDNS name or `user:<login>`, never the short device name; nodes shared into your tailnet are refused unless explicitly allowed.
- At most one UAC prompt per Game Mode action per minute; external links must be plain https to a real host; API token compare is constant-time; the page's connect-src no longer allows a foreign port.

## [0.2.0-beta.2] - Windows Beta

### Fixed
- Beta builds now get Beta updates by default (an explicit channel choice in Settings still wins).

## [0.2.0-beta.1] - Windows Beta

### Added
- Quiet updater (vendored hari-app-kit, Ed25519-signed manifests): checks at launch and daily, downloads in the background, installs on the next launch, paused while Game Mode is on, Beta channel is an opt-in setting.
- First-launch migration from the old Hari's Gift: confirmation screen, import, ONE admin prompt to retire the old app; AI data copied to a marked folder (`HariAI-handoff`) for HariAI. Resumable and idempotent.
- About > Licenses and a generated third-party notices file; the release fails on any GPL/AGPL/NC/UNLICENSED dependency.
- Game Mode journals every step, so a crash mid-engage can still be restored; Restore only clears what really restored.
- Fix undo restores the old value or deletes a value that never existed.

### Security
- Installer: the elevated half runs from an admin-only staging copy, verified against SHA-256 hashes embedded in the installer; parameters are validated; no plan or script in TEMP; the sensors task uses an absolute Program Files pwsh.
- Phone companion: loopback only by default; Tailscale phones come in over HTTPS through `tailscale serve`; plain-HTTP LAN only with the LAN switch (with a warning).

### Changed
- Game detection is event-driven (foreground-window hook + fullscreen state, compiled once) instead of polling; the sensors collector is stopped synchronously on quit and orphans are ended at launch; the nightly memory task is gone; logs are cleaned after 30 days in every log folder; missing sensor values show as a dash / "Unknown".

## [Unreleased] - Windows Beta features

### Added
- **Game Mode** (Node engine + `GameModeExtras.ps1`): unloads local AI (Ollama API + HariAI voice), closes Brave/Chrome/Edge/Firefox (asked once with the list, choice remembered, closed politely, never forced), pauses Windows Update (needs admin: skipped unless allowed), notifications off, High performance plan. Launchers and chat apps stay. Turning it off restores everything.
- **Compact home** (the window opens to it): live CPU/GPU/RAM/temperature/fan tiles, Game Mode, Cleanup and Health quick actions, "Full dashboard" link. Subtle motion, reduce-motion respected, light and dark.
- Kit **local API** (vendored `vendor/hari-app-kit/local-api-base`): `/v1/system_stats`, `/v1/game_mode`, `/v1/game_detect`.
- Endpoints ported: `/api/ready` (fixes the "Reconnecting..." pill), `/api/icons`, `/api/clips`, `/api/netstats`, `/api/bench/status`, crash event-log summary.
- Notifications: update ready, high temperatures, problems (thresholds configurable); no file-arrival notifications. Soft sound cues with one mute switch.
- Help: Report a problem (prefilled GitHub issue), Ask HariAI / Get HariAI card, Discord link setting.
- "Set up by Hari" mode (hidden, 5-tap unlock): note, before/after, changelog.

## [0.2.0] - unreleased

### Changed
- Electron shell is the Windows app: one lean window, API served in-process, **tray mode is opt-in** (default: closing the window quits;
  with tray mode on, closing destroys the window and its renderer, only the tray icon stays). Sensors run only while the window is visible.
- **Nothing starts at sign-in.** `PCManager-Helper` (logon task) is gone; `PCManager-Sensors` stays installed but has no trigger and is
  started on demand by the app (`schtasks /run`) while it is open. Installer, uninstaller, selftest and README updated; the old helper
  task is removed on upgrade.
- Phone companion binds to 127.0.0.1 and the Tailscale address only (LAN addresses only when `phone.lan` is switched on); never all interfaces.
- Hari Signature theme (light "Shore mist", dark "Dusk indigo", follows the system, toggle in the page) as one override stylesheet; Inter bundled locally.
- AI, life, notes, inbox and voice routes answer 501 with a "Get HariAI" card (HariAI is a separate app).
- Removed the macOS stub (the Mac app is native Swift).

### Added
- Node ports of history, journal, projects, updates, cleanup (list + confirmed Recycle Bin), storage, codestats, energy, games, report.
- `electron-builder --win` works without Developer Mode (no executable editing); produces Setup and portable builds.

## [0.1.0] - 2026-11-30

First public version, prepared from the private "Hari's Gift" build.

### Changed
- Renamed the app from "Hari's Gift" to **PC Manager**: window and page titles, desktop shortcut, installer
  (`Install-PCManager.*`, `Uninstall-PCManager.*`), launcher (`Start-PCManager.vbs`), selftest (`Test-PCManager.ps1`),
  scheduled tasks (`PCManager-Sensors`, `PCManager-Helper`, `PCManager-Memory`, `PCManager-Integrity`, `PCManager-Phone`),
  Program Files folder (`C:\Program Files\PCManager`), icons and named mutexes.
- The AI suite and Life AI (chat, voice, notes vault, importers, Continue rules) moved to the separate **HariAI** repo.
  The installer no longer installs them: it detects HariAI (`config.json` `"hariAI": "auto"`), switches the AI pages on
  when it is present and skips cleanly when it is not. `aiTools` now defaults to `"auto"`.
- The prebuilt page (`installer/payload/StartHere/index.html`) is regenerated from the template with `build-gift-page.py --prebuilt`.

### Added
- Upgrade path from "Hari's Gift" installs: the installer replaces the legacy `HarisGift-*` tasks, Program Files code and
  desktop shortcut; the uninstaller removes legacy and current names. Legacy names are listed at the top of both scripts.
- `tests/Smoke-WhatIf.ps1` (dry-run smoke test), README, roadmap, MIT licence, `.gitignore`.
- PC setup scripts moved to the separate [Hari-Toolkit](https://github.com/builtby-hariAI/Hari-Toolkit) repo.

### Removed
- Client-specific scripts, notes and the private builder that generated the generic package from a personal install.
- `-SkipLifeAI` and `-AITier` installer switches and the `aiSuite`, `continueRules`, `lifeAI`, `lifeVault`,
  `obsidianRegister`, `lifeVoice`, `lifeImporters`, `lifeTasks` config keys (they belong to HariAI now).
