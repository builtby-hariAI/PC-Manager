# PC Manager installer (generic, one click)

This folder is the installer package. Nothing in it is about one person: everything personal comes from
`config.json` (and the optional `before-after.json` / `changes.json`), and the hardware is detected on the PC
during the install. See the [main README](../README.md) for what PC Manager is.

## Requirements

- Windows 10 or 11 (64-bit)
- Windows PowerShell 5.1 (built into Windows). Everything except the sensor collector runs on it.
- Optional: **PowerShell 7** for the live hardware sensors (the on-demand `PCManager-Sensors` task). Without it the
  app still works; the sensor task is skipped and the installer says so. (`winget install Microsoft.PowerShell`, then run the installer again.)
- Optional: **NVIDIA** graphics. NVIDIA-only guide steps are hidden on AMD / Intel GPUs. VRAM and GPU
  load come from `nvidia-smi` when it exists, otherwise from the sensors.
- Optional: **Python 3.8+** (python.org, the `py` launcher, or any embedded Python).
  Used to build the page from the template. Without Python the prebuilt page is used and personalised in PowerShell.
- Optional: the PawnIO driver (comes with FanControl / LibreHardwareMonitor) for full sensor coverage.
- Optional: the **HariAI** add-on (separate repo and installer) for the AI pages. PC Manager detects it; it never installs it.
- Admin rights once (one UAC prompt) for the Program Files code and the elevated sensor task.

## Install (one click)

1. Copy this folder to the PC (or run it from a USB stick).
2. Fill in `config.json` (see below). Empty fields are asked for during the install.
3. Optional: copy `before-after.example.json` to `before-after.json` and fill it in for this PC.
   Optional: copy `changes.example.json` to `changes.json` (one entry per change, with how to undo it).
4. Double-click **`Install-PCManager.cmd`**. Approve the one UAC prompt.
5. It runs the selftest and prints PASS / WARN / FAIL per check.

Dry run first (changes nothing, prints every step, builds a preview page in `%TEMP%\PCManager-WhatIf`):

```
Install-PCManager.cmd -WhatIf
```

Other switches: `-NoPrompt` (never ask, use config / defaults), `-InstallPath "D:\Somewhere\Start Here"`,
`-OwnerName Alex -AppName "Alex PC" -NoteText "..."`, `-SkipSensors`, `-SkipSelftest`, `-NoElevation`,
`-NoPython` (test the prebuilt fallback page), `-SkipAI` (ignore the HariAI add-on even if it is installed),
`-Mole` (offer the Mole cleaner even if `config.json` says `"mole": false`), `-SkipMole`.

Re-running is safe: unchanged files are skipped, changed files are backed up first, tasks and
shortcuts are replaced. The owner's own files (settings, history, crash reports, Game Mode keep-list) are never overwritten.

### Upgrading an install made under the old name

PC Manager used to be called "Hari's Gift". Running the installer over such an install replaces the old
`HarisGift-Sensors` task with the on-demand `PCManager-Sensors` and removes the logon helper tasks (`HarisGift-Helper`, `PCManager-Helper`), moves the old
`C:\Program Files\HarisGift\telemetry` code into the backup folder, and replaces the old desktop shortcut.
`HarisGift-Memory` is replaced by `PCManager-Memory` when HariAI is present. The legacy names are listed at the top
of `Install-PCManager.ps1` and `Uninstall-PCManager.ps1`. Browser storage keys (`harisGift.*`) and the named mutexes
shared with HariAI (`Local\HarisGiftLifeWrite`, `Local\HarisGift-LifeAuto`, `Local\HarisGift-Phone`) keep their old
names on purpose so saved settings survive and both products keep coordinating.

## HariAI add-on (optional, installed separately)

HariAI (AI chat, voice orb, notes vault, life importers, local AI suite) lives in its own repository with its own
installer. Step 10 of this installer only **detects** it (folders under `%USERPROFILE%\Developer\AI`):

- found: the AI pages of the app are switched on and the user task `PCManager-Memory` (nightly chat memory) is registered
- not found: the step is skipped with a message and the AI pages stay hidden

`config.json` `"hariAI"`: `"auto"` (default, detect), `true` (treat as present), `false` (ignore). `-SkipAI` ignores it too.

## Mole cleaner (optional, off by default)

[Mole](https://github.com/tw93/Mole) is a free, open-source (MIT) clean-up tool. With `"mole": true` (or `-Mole`) the
installer offers it at the end: it needs **git** (skipped with a message if git is missing), installs for the current
user only (no admin) into `%LOCALAPPDATA%\Programs\mole-cli`, shows exactly what it will download and asks Y/N first:

1. `git clone --depth 1 --branch windows https://github.com/tw93/Mole.git` (the scripts)
2. `git fetch --unshallow --tags` (so Mole's installer can find its release)
3. Mole's own `install.ps1 -InstallDir <dir> -AddToPath` (downloads its prebuilt `analyze.exe` / `status.exe` from
   Mole's GitHub releases, makes `mo.cmd`, adds the folder to the user PATH)

The log goes to `Start Here\app\mole-install-<date_time>.log`. `-WhatIf` only prints the plan. The app's Mole buttons
(Care > Clean-up) stay hidden until Mole is installed. Remove it with `mo remove`; the uninstaller leaves it alone.

## Uninstall

Double-click **`Uninstall-PCManager.cmd`** (one UAC prompt). It removes:

- the scheduled tasks `PCManager-*` and the legacy `HarisGift-Sensors`, `HarisGift-Helper`, `HarisGift-Integrity`,
  `HarisGift-Memory` (and `HarisGift-Phone` only when it runs this install's phone server)
- the desktop / Start menu / Startup shortcuts that point at the app, Game Mode or the widget
- `C:\Program Files\PCManager\telemetry` (and the legacy `C:\Program Files\HarisGift\telemetry`), plus the folder if it is then empty

It **keeps** the owner's data: the `Start Here` folder (page, settings, telemetry history, crash
reports) and the `Game Mode` folder. To also remove those (moved to the Recycle Bin, not deleted):

```
Uninstall-PCManager.cmd -RemoveData
```

The HariAI add-on, Mole and `Developer\Developer - Hari\Tools` are not touched. `-WhatIf` works here too. If the phone
companion was set up by hand, remove its firewall rule and URL reservation with `app\phone\Forget-Phones.ps1`.

## What goes where

| Part | Installed to | What it does |
|---|---|---|
| Page | `%USERPROFILE%\Developer\Start Here\index.html` | The app UI (one offline HTML file, also readable without the helper) |
| Helper | `Start Here\app\server.ps1`, `server-ext.ps1`, `Start-PCManager.vbs` | Local web helper on `127.0.0.1:48777` only; launch buttons, health check, live data. Random token per PC (`token.dat`, created on first start) |
| Telemetry code | `C:\Program Files\PCManager\telemetry` | Sensor collector (LibreHardwareMonitorLib), black box, alerts. Admins/SYSTEM write, Users read+execute only |
| Telemetry data | `Start Here\app\telemetry` | `live.json`, daily history CSVs, sessions, records, crash reports, black box |
| `PCManager-Sensors` task | Task Scheduler | **On demand, no logon trigger.** Elevated (needed for sensors); PC Manager starts it with `schtasks /run` while its window is open and ends it when the window is hidden or closed. Runs the collector from Program Files with PowerShell 7 |
| ~~`PCManager-Helper` task~~ | removed | Retired in 0.2: nothing runs at sign-in. The installer and uninstaller delete a leftover one |
| `PCManager-Memory` task | Task Scheduler | Only with HariAI: nightly, as the user, learns from the day's AI chats |
| Game Mode | `%USERPROFILE%\Developer\Game Mode` | Desktop app: first run asks what to keep; then closes background apps and frees graphics memory |
| Tools | `%USERPROFILE%\Developer\Developer - Hari\Tools` | `build-gift-page.py`, the template, `gift-modules`, `recenter-gift.ps1` (centers the two icons), `fit-wallpaper-to-screen.ps1`, `make-games-wallpaper.py`, `scan-games.ps1` |
| Selftest | `Start Here\app\selftest\Test-PCManager.ps1` | Read-only checks of the helper, endpoints, security, telemetry, Game Mode (dry run), shortcuts |
| Widget, benchmark, phone, integrity | `Start Here\app\widget`, `bench`, `phone`, `integrity` | Optional extras. Phone companion and integrity checker are NOT set up by the installer (run their own setup scripts if wanted; the integrity checker needs `Update-Snapshot.ps1` once to make its manifest for this PC) |
| Backups | `%USERPROFILE%\Developer\Developer - Hari\Changelog\Backups\<date_time>` | Every file the installer overwrote |

The admin steps all run in ONE elevated PowerShell started by the installer; it writes its log to `Start Here\app\install-<date_time>.log`.

Notes for hands-on installs:

- Standard (non-admin) Windows account: UAC then asks for an admin user and the elevated half runs as that admin. The sensors task is registered for the
  standard user, but its "highest" run level is not elevated for a standard user, so some sensor readings may be missing. Installing from an admin account avoids this.
- The elevated half reads its plan from a file in your `%TEMP%`. Do not leave the installer unattended at the UAC prompt, and read the prompt before you accept it.

## Privacy

- The app itself is offline: it never downloads or uploads anything, no accounts, no analytics.
  The only download is the Mole cleaner, if switched on (shown and confirmed first).
- No telemetry is sent anywhere. "Telemetry" here means sensor readings written to files in the owner's own folder.
- The helper listens on `127.0.0.1` only (this PC), requires a per-PC random token, and only runs actions from fixed lists.
- "Test my internet" contacts the internet only when that button is pressed.
- The exported support report is a file on the Desktop; the owner decides whether to send it.

## Customising `config.json`

| Key | Example | Meaning |
|---|---|---|
| `ownerName` | `"Alex"` | Name shown in the app ("What's up, Alex.", "Alex's PC"). Empty = asked. Letters (any language), numbers, spaces, `'` and `-` |
| `appName` | `"PC Manager"` | App name: window title, sidebar, desktop shortcut |
| `noteText` | `"Alex, enjoy it! - Hari"` | The note shown when the app opens. Empty = asked, Enter = a short default note |
| `noteEnabled` | `true` | `false` = no note popup and no note on the page |
| `theme` | `"dark"` | `dark` (default) or `light`. The owner can switch it in the app |
| `accent` | `"#38d0ff"` | Accent color (hex) |
| `installPath` | `""` | Empty = `%USERPROFILE%\Developer\Start Here`. Leave it empty: a custom path is only partly honoured (some helper and test scripts assume the default folder) |
| `topGames` | `[{"name":"Fortnite","launcher":"Epic","sizeGB":100}]` | The owner's favourites: shown in "where each game goes" (fast drive) and marked as top in My Games |
| `gamesDrive` | `"D:"` | Empty = auto (a drive labelled "Gam...", else the largest non-system drive, else the system drive) |
| `fastDrive` | `"C:"` | The fastest drive (favourite games go in `<fastDrive>\Games`) |
| `hardware.*` | `"cpu": "..."` | Leave empty to auto-detect. Fill in only to override what Windows reports |
| `aiTools` | `"auto"` | Show the AI pages: `auto` = only when the HariAI add-on is detected; or `true` / `false` |
| `hariAI` | `"auto"` | HariAI add-on detection: `auto`, `true` (treat as present), `false` (ignore) |
| `aiName` | `""` | Name of the owner's AI in the app (empty = "<Owner> AI") |
| `devStarters` | `"auto"` | `auto` = show the starter-project hints only if `%USERPROFILE%\Developer\Playground` exists; or `true` / `false` |
| `mole` | `false` | `true` = offer the Mole cleaner at the end of the install (needs git; asks first). See "Mole cleaner" |

Before / After: `before-after.json` has an `intro` and a list of `sections`. Each section is either a
table (`columns` + `rows`) or two lists (`before` + `after`). See `before-after.example.json`.
Without the file the section says it was not filled in.

Change log: `changes.json` is a list of `{ "date", "area", "what", "where", "undo" }`. See `changes.example.json`.

To change the page later on the PC itself: edit `Start Here\app\gift-config.json` (written by the installer)
and run `python -I "%USERPROFILE%\Developer\Developer - Hari\Tools\build-gift-page.py" --config "...\gift-config.json" --hardware "...\pc-info.json" --out "...\Start Here\index.html"`,
or simply run the installer again.

The build refuses to run if the config, before/after or change data contain an email address or
something that looks like a password or key, and it removes em/en dashes from everything it shows.

## Package contents

- `Install-PCManager.cmd` / `.ps1`, `Uninstall-PCManager.cmd` / `.ps1`, `config.json`, `before-after.example.json`, `changes.example.json`, this README
- `payload\StartHere\index.html`: prebuilt generic page (used when the PC has no Python)
- `payload\StartHere\app\...`: helper, telemetry code + `lib` DLLs, selftest, widget, benchmark, phone, integrity
- `payload\GameMode\...`, `payload\Tools\...`: Game Mode and the page tools (template, build script, modules)
- `payload\licenses\`: MPL-2.0 (LibreHardwareMonitorLib, BlackSharp.Core, DiskInfoToolkit, RAMSPDToolkit-NDD), Apache-2.0 (HidSharp), third-party notices

Not included on purpose: anyone's tokens and keys (each PC creates its own helper token on first start), settings, logs, telemetry history, crash reports and dumps,
benchmark results, scanned game lists, photos of a particular PC and wallpaper game art.
