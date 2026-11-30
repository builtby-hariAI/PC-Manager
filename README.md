# PC Manager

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
- **Optional HariAI add-on**: when [HariAI](../HariAI) (AI chat, voice orb, notes vault; separate repo and installer)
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
```

## Third-party components

`installer\payload\StartHere\app\telemetry\lib` ships unmodified NuGet builds of LibreHardwareMonitorLib, BlackSharp.Core,
DiskInfoToolkit, RAMSPDToolkit-NDD (MPL-2.0) and HidSharp (Apache-2.0). Their licences and source links are in
`installer\payload\licenses\`. The MIT licence of this repo does not cover those files.

## Licence

[MIT](LICENSE), copyright Hari.
