![PC-Manager project cover](docs/visuals/project-cover-202612.svg)

# PC Manager

> **Built by Hari.** Released under the [MIT License](LICENSE).

**An offline "welcome to your PC" app: live sensors, Game Mode, guides and quick fixes. A desktop app for Windows and a
native menu bar app for macOS, for people who get a PC set up by Hari and for anyone who wants a no-cloud dashboard.**

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6)
![macOS 13+](https://img.shields.io/badge/macOS-13%2B-lightgrey)
![Version: 1.0.0](https://img.shields.io/badge/version-1.0.0-informational)

Built by Hari, who leaves it on the PCs he sets up. His PC setup scripts live in [Hari-Toolkit](https://github.com/builtby-hariAI/Hari-Toolkit).
Everything runs on the computer itself. No accounts, no cloud, no analytics.

## Quick links

| Read | Link |
|---|---|
| Guide (plain English) | [docs/guide](docs/guide/README.md) |
| Install on Windows | [friend guide](docs/guide/install-windows.md) |
| Install on Mac | [friend guide](docs/guide/install-mac.md) · [build](mac/BUILD.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
| Architecture and roadmap | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/ROADMAP.md](docs/ROADMAP.md) |
| Contributing and security | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) |
| Issues | [builtby-hariAI/PC-Manager/issues](https://github.com/builtby-hariAI/PC-Manager/issues) |
| Releases | [builtby-hariAI/PC-Manager/releases](https://github.com/builtby-hariAI/PC-Manager/releases) |

## The two apps

| | Windows | macOS |
|---|---|---|
| What it is | Desktop app (Electron), version 1.0.0 | Native SwiftUI + AppKit menu bar app |
| Code | `electron/`, `fixes/`, `migrate/`, `installer/` | `mac/` |
| Install | Setup file from Releases ([guide](docs/guide/install-windows.md)) | `.dmg` from Releases ([guide](docs/guide/install-mac.md)) |
| Updates | Signed update feed, checked by the app | Sparkle 2 |
| Build | `scripts/build.ps1` | `mac/build.sh` ([BUILD.md](mac/BUILD.md)) |
| Tests | `npm test`, `scripts/test.ps1` | `mac/test.sh` |

## Features (Windows)

- **Home**: a greeting, live processor, graphics, memory and storage tiles, a temperatures chart and a sensor table;
  a compact view is one click away
- **Detailed sensors**: one Windows prompt turns on temperatures, fans and power (a collector built on
  LibreHardwareMonitorLib); Undo is in Settings. Readings stay on the PC
- **Game Mode**: one click before playing closes background apps and frees graphics memory
- **Guides**: "your first hour", play your first game, record a clip, and more, in plain English
- **Care and diagnostics**: a read-only check-up, crash history, quick fixes with Undo, a support report the owner chooses to send
- **First run**: a short welcome and tour, and moving over from the old "Hari's Gift" install
- **Optional HariAI add-on**: when [HariAI](https://github.com/builtby-hariAI/HariAI) is installed, PC Manager shows its
  AI pages. Without it, PC Manager works on its own

## Features (macOS)

- Menu bar readout and a dashboard window: CPU, GPU, memory, power, temperatures and fans (sensor library ported from Stats, MIT)
- Light sampling while hidden; the full collector runs only while the window or popover is open
- **Nearby share**: send files to nearby devices (LocalSend v2) and to your own Tailscale devices
- Updates through Sparkle 2, with an opt-in beta channel

## Requirements

- **Windows**: Windows 10 or 11 (64-bit). Admin rights once, only for detailed sensors
- **macOS**: macOS 13 or newer, Apple Silicon or Intel. The app is ad-hoc signed: open it once with
  System Settings > Privacy & Security > Open Anyway

## Build and test (local only)

Everything builds on Hari's own machines. There is no CI, and the scripts upload nothing.

```
npm ci
npm test                      # Windows app unit tests
scripts/test.ps1              # local test gate: npm test, PowerShell parse check, Pester
scripts/scan.ps1              # secrets and personal-data scan
scripts/build.ps1 -Kind dev   # Windows build (electron-builder) into dist/
mac/test.sh                   # on a Mac: build, unit tests, helper snapshot check
mac/build.sh                  # on a Mac: universal .app, .zip, .dmg
```

The older one-click installer folder (`installer\Install-PCManager.cmd`, supports `-WhatIf`) is documented in
[installer/README.md](installer/README.md).

## Folder map

```
electron\              Windows app: main process, pages, settings, first run, updater, sensors setup
fixes\  migrate\       quick fixes with Undo; moving over from "Hari's Gift"
installer\             one-click installer package and payload (sensor collector, Game Mode, page tools)
mac\                   macOS app (SwiftPM), Packages\PCMSensors, Packages\Nearby
vendor\hari-app-kit\   shared kit (updater, local API base, first-run UI)
scripts\               build, test, scan, release and signing helpers
site\                  static download site
docs\                  guides, architecture, roadmap, update signing, Mac notes
tests\                 installer dry-run smoke test
```

## Third-party components

The Windows sensor collector ships unmodified NuGet builds of LibreHardwareMonitorLib, BlackSharp.Core, DiskInfoToolkit,
RAMSPDToolkit-NDD (MPL-2.0) and HidSharp (Apache-2.0); their licences are in `installer\payload\licenses\`. Mac notices
are in [docs/THIRD-PARTY-MAC.md](docs/THIRD-PARTY-MAC.md) (Stats) and
[mac/Packages/Nearby/VENDORED.md](mac/Packages/Nearby/VENDORED.md); Sparkle's licence ships inside the Mac app. The MIT
licence of this repo does not cover those files.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: see [SECURITY.md](SECURITY.md), do not open a public issue.

## Licence

[MIT](LICENSE), copyright Hari. Built by Hari.
