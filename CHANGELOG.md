# Changelog

All notable changes to PC Manager. Versions follow [Semantic Versioning](https://semver.org/).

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
