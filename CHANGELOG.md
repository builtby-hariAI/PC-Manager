# Changelog

All notable changes to PC Manager. Versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] - unreleased

### Changed
- **Page split:** 13 page modules (Stats, Fans, Brain, Settings, ...) and their CSS load on first visit instead of at start-up; glossary rows are drawn on first visit; stylesheets are minified. `build-gift-page.py --split` writes them to `app/lazy/` (see docs/handoff/page-split.md).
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
