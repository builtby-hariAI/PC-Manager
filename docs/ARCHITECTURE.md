# Architecture

How PC Manager is built, where each part lives in the repo, and what the installer and uninstaller do on a PC.
For progress see [STATUS.md](STATUS.md). For every installer switch and `config.json` key see
[installer/README.md](../installer/README.md).

## In one paragraph

PC Manager is a Windows app with no cloud part. The UI is one offline HTML page (`Start Here\index.html`). A small
PowerShell helper serves it on `127.0.0.1:48777` only, with a random per-PC token, and runs actions from fixed lists.
An elevated scheduled task runs a sensor collector (LibreHardwareMonitorLib, PowerShell 7) that writes readings to
files in the owner's folder. Game Mode is a separate desktop app. The installer puts all of this on the PC and builds
the page from a template with the owner's settings and the detected hardware.

## Components

| Component | Repo path | Runs as |
|---|---|---|
| Page (app UI) | `installer/payload/StartHere/index.html` (prebuilt) or built from `payload/Tools/` | Browser window |
| Helper (local web server) | `payload/StartHere/app/server.ps1`, `server-ext.ps1`, `Start-PCManager.vbs` | User, task `PCManager-Helper` |
| Sensor collector, black box, alerts | `payload/StartHere/app/telemetry/` | Elevated, task `PCManager-Sensors` |
| Game Mode | `payload/GameMode/GameMode.ps1`, `Game Mode.vbs` | User, desktop app |
| Selftest | `payload/StartHere/app/selftest/Test-PCManager.ps1` | User, read-only |
| Optional extras | `app/widget`, `app/bench`, `app/phone`, `app/integrity` | User (phone and integrity have their own setup scripts) |
| Page tools | `payload/Tools/` (template, `gift-modules/`, `build-gift-page.py`) | Install time |
| Download site | `site/` | Static files, not installed on the PC |

Paths under `payload/` are relative to `installer/`.

## How the parts fit together

```mermaid
flowchart LR
    Installer["Installer (Install-PCManager.ps1)"] --> Build["Page build (build-gift-page.py)"]
    Installer --> Tasks["Scheduled tasks"]
    Installer --> GM["Game Mode (GameMode.ps1)"]
    Build --> Page["Page (Start Here index.html)"]
    Tasks --> Helper["Helper (server.ps1 on 127.0.0.1:48777)"]
    Tasks --> Sensors["Sensor collector (PowerShell 7, elevated)"]
    Sensors --> Data["Telemetry files (live.json, history CSVs)"]
    Helper --> Page
    Data --> Helper
    Helper -->|"runs"| GM
    HariAI["HariAI add-on (separate repo, optional)"] -.->|"detected"| Installer
    Site["Download site (site/)"] -.->|"reads GitHub Releases"| Releases["GitHub Releases"]
```

The page is also readable without the helper (no live data or actions then). The site is separate from the installed app: each
download page reads this repo's GitHub Releases in the browser and shows "Coming soon" when there is none.

## How the page is built

```mermaid
flowchart TD
    Config["config.json and detected hardware"] --> HasPy{"Python 3.8+ found?"}
    HasPy -->|"yes"| Py["build-gift-page.py inlines gift-modules into gift-page-template.html"]
    HasPy -->|"no"| Pre["Prebuilt index.html, tokens filled in by PowerShell"]
    Py --> Out["Start Here index.html"]
    Pre --> Out
```

- Template: `payload/Tools/gift-page-template.html`, with `{{TOKENS}}` and `<!--IF:X-->` sections.
- Modules: `payload/Tools/gift-modules/`, one `.js` / `.css` pair per view plus matching `*-server-snippet.ps1` endpoints.
- The build refuses config that contains an email address or something that looks like a password or key.
- After changing the template or a module, regenerate the prebuilt page (command in the [README](../README.md#how-the-page-is-built)).

## Install flow

The installer runs ten steps, as printed by `Install-PCManager.ps1`. The admin steps run in one elevated PowerShell.

```mermaid
sequenceDiagram
    participant U as Owner
    participant I as Installer (user)
    participant E as Elevated half (UAC)
    participant PC as Windows
    U->>I: Double-click Install-PCManager.cmd
    I->>I: 1. Settings from config.json (asks for empty fields)
    I->>PC: 2. Detect hardware
    I->>PC: 3. Find Python and PowerShell 7
    I->>PC: 4. Copy files (back up changed files first)
    I->>PC: 5. Build the page
    I->>E: 6. Admin steps (one UAC prompt)
    E->>PC: Program Files telemetry code, PCManager-Sensors task
    E-->>I: Log written to Start Here\app
    I->>PC: 7. Desktop shortcuts
    I->>PC: 8. Selftest (PASS / WARN / FAIL)
    I->>U: 9. Offer Mole cleaner (only if enabled, asks Y/N)
    I->>PC: 10. Detect HariAI add-on
    I-->>U: Done
```

- With `-WhatIf` every step only prints `WHATIF:` lines and nothing changes. `tests/Smoke-WhatIf.ps1` checks this.
- Re-running is safe: unchanged files are skipped, changed files are backed up, tasks and shortcuts are replaced.
  The owner's own files are never overwritten.
- Installing over a "Hari's Gift" install replaces its legacy tasks, Program Files code and shortcut.

## Uninstall flow

```mermaid
flowchart TD
    Start["Uninstall-PCManager.cmd (one UAC prompt)"] --> Tasks["Remove PCManager-* and legacy HarisGift-* tasks"]
    Tasks --> Links["Remove shortcuts for the app, Game Mode and widget"]
    Links --> PF["Remove Program Files telemetry code"]
    PF --> Ask{"-RemoveData?"}
    Ask -->|"no"| Keep["Keep Start Here and Game Mode folders"]
    Ask -->|"yes"| Bin["Move Start Here and Game Mode to the Recycle Bin"]
```

Not touched: the HariAI add-on, Mole, and `Developer\Developer - Hari\Tools`. `-WhatIf` works here too.

## Where things go on the PC

| Part | Installed to |
|---|---|
| Page, helper, selftest, extras | `%USERPROFILE%\Developer\Start Here` |
| Telemetry code | `C:\Program Files\PCManager\telemetry` |
| Telemetry data | `Start Here\app\telemetry` |
| Game Mode | `%USERPROFILE%\Developer\Game Mode` |
| Page tools | `%USERPROFILE%\Developer\Developer - Hari\Tools` |
| Backups of overwritten files | `%USERPROFILE%\Developer\Developer - Hari\Changelog\Backups\<date_time>` |

Full table with the scheduled tasks: [installer/README.md](../installer/README.md#what-goes-where).

## Folder map (repo)

```
installer/                      one-click installer package
  Install-PCManager.cmd/.ps1    install (supports -WhatIf)
  Uninstall-PCManager.cmd/.ps1  uninstall (keeps data unless -RemoveData)
  config.json                   per-PC settings; *.example.json for Before/After and the change log
  payload/StartHere/            prebuilt index.html + app/ (helper, telemetry, selftest, widget, bench, phone, integrity, icons)
  payload/GameMode/             Game Mode
  payload/Tools/                page template, build script, gift-modules, wallpaper and desktop-icon helpers
  payload/licenses/             third-party licences for telemetry/lib
tests/Smoke-WhatIf.ps1          dry-run smoke test
site/                           static download site (not installed on the PC)
docs/                           roadmap, status, architecture, macOS plan, friend guides
```

## Security boundaries

- The helper listens on `127.0.0.1` only, needs the per-PC token (`token.dat`, made on first start), and runs actions
  from fixed lists.
- Telemetry code in Program Files: Admins and SYSTEM write, Users read and execute only.
- The phone companion is not set up by the installer. Its setup script opens port 48778 for the Private network
  profile and the local subnet only.
- Nothing is uploaded. The only download is the optional Mole cleaner, shown and confirmed first.

See [SECURITY.md](../SECURITY.md) for how to report a problem.

## macOS

There is no macOS build on `main`. The plan is a small unprivileged Swift helper (`pcm-mac-helper`) that streams the
same JSON shape as the Windows `live.json`. See [MAC.md](MAC.md) and the macOS rows in [STATUS.md](STATUS.md#macos).
