# PC Manager

> **Built by Hari.** Released under the [MIT License](LICENSE).

**An offline Windows dashboard (live sensors, Game Mode, guides, health checks) plus a one-click installer, for people
who get a PC set up by Hari and for anyone who wants a no-cloud "welcome to your PC" app.**

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Platform: Windows 10 | 11](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6)
![macOS: planned](https://img.shields.io/badge/macOS-planned-lightgrey)
![Version: 0.1.0](https://img.shields.io/badge/version-0.1.0-informational)
![Status: no release yet](https://img.shields.io/badge/status-pre--release-orange)

## Quick links

| Read | Link |
|---|---|
| Guide (plain English) | [docs/guide](docs/guide/README.md) |
| Install on Windows | [Install](#install) · [friend guide](docs/guide/install-windows.md) |
| Install on Mac | [friend guide](docs/guide/install-mac.md) (no Mac build yet, see [plan](docs/MAC.md)) |
| Roadmap and progress | [ROADMAP](docs/ROADMAP.md) · [STATUS](docs/STATUS.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
| Architecture | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Contributing and security | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) |
| Issues | [builtby-hariAI/PC-Manager/issues](https://github.com/builtby-hariAI/PC-Manager/issues) |
| Pull requests | [builtby-hariAI/PC-Manager/pulls](https://github.com/builtby-hariAI/PC-Manager/pulls) |
| Releases | [builtby-hariAI/PC-Manager/releases](https://github.com/builtby-hariAI/PC-Manager/releases) (none yet) |

## At a glance

```mermaid
flowchart LR
    Installer["Installer (Install-PCManager.cmd)"] --> Payload["Payload (installer/payload)"]
    Payload --> Page["Page (Start Here index.html)"]
    Payload --> Helper["Helper (server.ps1, 127.0.0.1 only)"]
    Payload --> Sensors["Sensor collector (elevated task)"]
    Payload --> GM["Game Mode (PowerShell)"]
    Payload --> Tools["Tools (page build, wallpaper, icons)"]
    Tools -->|"builds"| Page
    Sensors -->|"writes files"| Helper
    Helper -->|"live data"| Page
    Helper -->|"runs"| GM
    Site["Download site (site/)"] -.->|"links to"| Releases["GitHub Releases"]
```

More detail, install and uninstall flows: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Progress

Version **0.1.0** is on `main` (2026-11-30). No GitHub Release has been published yet.
Overall **44%** of tracked items are done (17 of 39). Full tables with evidence: [docs/STATUS.md](docs/STATUS.md).

| Area | State | Done |
|---|---|---|
| Windows app 0.1.0 | ✅ | 100% |
| Installer and uninstaller | ✅ (Setup download ⬜) | 83% |
| Roadmap: Next (auto-update, CI, faster page) | 🟡 | 20% |
| Roadmap: Later | 🟡 (installPath partly honoured) | 0% |
| macOS | 🟡 (on unmerged branches) | 14% |
| Site and docs | 🟡 (site not hosted yet) | 50% |
| Other unmerged work | 🟡 | 0% |

✅ done on `main` · 🟡 started · ⬜ not started

> **Note on the friend guides:** [docs/guide](docs/guide/README.md) is written for the packaged app (a Setup file and
> `.dmg` from Releases, automatic updates). Those are not released yet. Today, install with the
> [installer folder](#install) below.

## About

An offline "welcome to your PC" dashboard for Windows, plus the one-click installer that puts it on a PC.
Built by Hari, who leaves it on the PCs he sets up. His PC setup scripts live in [Hari-Toolkit](https://github.com/builtby-hariAI/Hari-Toolkit).

Everything runs on the PC itself: a single HTML page served by a small PowerShell helper bound to `127.0.0.1`.
No accounts, no cloud, no analytics.

## Features

- **Dashboard**: live CPU, GPU, RAM, VRAM, temperatures, fans and drives, with history charts
- **Hardware sensors / telemetry**: a collector built on LibreHardwareMonitorLib writes sensor readings to files in the
  owner's folder (never sent anywhere), plus a crash "black box" and heat alerts
- **Game Mode**: one click before playing closes background apps and frees graphics memory (asks once what to keep)
- **Guides**: "your first hour", play your first game, record a clip, monitor at full speed, and more, in plain English
- **Launch pad**: one-click buttons for the apps and games that are really installed
- **Diagnostics**: health check, crash history, quick fixes, a troubleshooter, a support report the owner can choose to send
- **Integrity + selftest**: a read-only selftest of the helper, endpoints, security, telemetry and shortcuts; an optional
  integrity checker that verifies the app code and backs up user data
- **Widget**: an optional mini desktop widget; also a GPU benchmark and an optional phone companion
- **Before / After and change log** for the PC (optional, filled in by whoever set it up)
- **Glossary** that explains every term
- **Optional HariAI add-on**: when [HariAI](https://github.com/builtby-hariAI/HariAI) (AI chat, voice orb, notes vault; separate repo and installer)
  is installed, PC Manager detects it and shows its AI pages. Without it, PC Manager works on its own.

## Requirements

- Windows 10 or 11 (64-bit), Windows PowerShell 5.1 (built in)
- Optional: PowerShell 7 (live sensors), Python 3.8+ (builds the page; a prebuilt page is used otherwise),
  NVIDIA GPU (NVIDIA-only guide steps), the PawnIO driver (full sensor coverage), git (only for the optional Mole cleaner)
- Admin rights once (one UAC prompt) for the Program Files code and the elevated sensor task

## Install

1. Copy the `installer` folder to the PC.
2. Fill in `installer\config.json` (owner name, app name, theme, games drive...). Empty fields are asked for.
3. Optional dry run, changes nothing: `installer\Install-PCManager.cmd -WhatIf`
4. Double-click `installer\Install-PCManager.cmd` and approve the one UAC prompt. The selftest runs at the end.

Details, switches and the full `config.json` reference: [installer/README.md](installer/README.md).

## Uninstall

Double-click `installer\Uninstall-PCManager.cmd` (one UAC prompt). It removes the scheduled tasks, shortcuts and the
Program Files code and **keeps** the owner's data. `Uninstall-PCManager.cmd -RemoveData` also moves the `Start Here`
and `Game Mode` folders to the Recycle Bin. Installs made under the old name "Hari's Gift" are upgraded or removed too.

## How the page is built

The app UI is one large offline HTML file, `Start Here\index.html`. It is generated, not edited by hand:

- `installer\payload\Tools\gift-page-template.html`: the page template with `{{TOKENS}}` and `<!--IF:X-->` sections
- `installer\payload\Tools\gift-modules\`: one `.js` / `.css` pair per view (stats, care, fans, storage, settings...) and
  the matching `*-server-snippet.ps1` helper endpoints
- `installer\payload\Tools\build-gift-page.py`: inlines the modules into the template and fills in the owner's values
  (standard library only, run with `python -I`)

At install time the installer runs `build-gift-page.py` with the resolved config and the detected hardware. When the PC
has no Python it uses `installer\payload\StartHere\index.html`, a prebuilt page with `@@TOKENS@@` that PowerShell fills in.
After changing the template or a module, regenerate the prebuilt page:

```
cd installer
python -I payload\Tools\build-gift-page.py --config config.json --prebuilt --no-backup --out payload\StartHere\index.html
```

## Folder map

```
installer\                     one-click installer package
  Install-PCManager.cmd/.ps1   install (supports -WhatIf)
  Uninstall-PCManager.cmd/.ps1 uninstall (keeps data unless -RemoveData)
  config.json                  per-PC settings; *.example.json for Before/After and the change log
  payload\StartHere\           prebuilt index.html + app\ (helper server, telemetry, selftest, widget, bench, phone, integrity, icons)
  payload\GameMode\            Game Mode
  payload\Tools\               page template, build script, gift-modules, wallpaper and desktop-icon helpers
  payload\licenses\            third-party licences for telemetry\lib
tests\Smoke-WhatIf.ps1         dry-run smoke test: installer -WhatIf exits 0 and changes nothing on the PC
docs\ROADMAP.md                what comes next
docs\STATUS.md                 exact progress per area
docs\ARCHITECTURE.md           components, install and uninstall flows
docs\MAC.md                    macOS v1 plan
docs\guide\                    plain-English friend guides
site\                          static download site (hub, PC Manager, HariAI pages)
```

## Third-party components

`installer\payload\StartHere\app\telemetry\lib` ships unmodified NuGet builds of LibreHardwareMonitorLib, BlackSharp.Core,
DiskInfoToolkit, RAMSPDToolkit-NDD (MPL-2.0) and HidSharp (Apache-2.0). Their licences and source links are in
`installer\payload\licenses\`. The MIT licence of this repo does not cover those files.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: see [SECURITY.md](SECURITY.md), do not open a public issue.

## Licence

[MIT](LICENSE), copyright Hari.
