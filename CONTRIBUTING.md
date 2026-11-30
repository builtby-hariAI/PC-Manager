# Contributing to PC Manager

Thanks for helping. This page covers setup, where things live, how to send a change, and how to test it.
What is done and what is next: [docs/STATUS.md](docs/STATUS.md) and [docs/ROADMAP.md](docs/ROADMAP.md).
How it fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Setup

You need a Windows PC to run the installer and the tests.

- Windows 10 or 11 (64-bit) with Windows PowerShell 5.1 (built in)
- Optional: PowerShell 7 (live sensors), Python 3.8+ (page build), git
- Admin rights only if you do a real install (one UAC prompt). The dry run and the smoke test need no admin.

```
git clone https://github.com/builtby-hariAI/PC-Manager.git
cd PC-Manager
```

Docs and the `site/` folder can be edited on any OS. `site/` has no build step: open `site/index.html` from disk or
serve the folder (see [site/README.md](site/README.md)).

## Folder map

| Path | What it is |
|---|---|
| `installer/` | Installer package: `Install-` / `Uninstall-PCManager.cmd/.ps1`, `config.json` |
| `installer/payload/StartHere/` | Prebuilt page and `app/` (helper, telemetry, selftest, widget, bench, phone, integrity) |
| `installer/payload/GameMode/` | Game Mode |
| `installer/payload/Tools/` | Page template, `gift-modules/`, `build-gift-page.py` |
| `installer/payload/licenses/` | Third-party licences for `telemetry/lib` |
| `tests/` | `Smoke-WhatIf.ps1` dry-run smoke test |
| `site/` | Static download site |
| `docs/` | Roadmap, status, architecture, macOS plan, friend guides |

## Branches and pull requests

1. Branch from `main`. Names used in this repo: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`.
2. Keep each pull request to one topic. Do not commit per-PC data (see `.gitignore`: tokens, settings, telemetry,
   logs, `before-after.json`, `changes.json`).
3. Commit messages in this repo start with a type: `feat:`, `fix:`, `docs:`, `chore:`, `site:` (a scope is optional,
   for example `feat(mac):`).
4. Open the pull request against `main` and fill in the template. Say which tests you ran and on which Windows version.
5. If your change finishes or starts a roadmap item, update [docs/STATUS.md](docs/STATUS.md) and
   [CHANGELOG.md](CHANGELOG.md) in the same pull request.

There is no CI on `main` yet, so tests are run by hand (see below).

## PowerShell style

Follow what the existing scripts do:

- Target **Windows PowerShell 5.1**. Only the sensor collector needs PowerShell 7.
- Keep a script ASCII only if it already is (for example the selftest, which says so in its header).
- Put a comment-based help block (`<# .SYNOPSIS ... #>`) and a `param()` block at the top.
- Use `-LiteralPath` for paths and `$ErrorActionPreference` set explicitly.
- Anything that changes the PC must honour `-WhatIf` in the installer and uninstaller (print a `WHATIF:` line instead).
- Back up a file before overwriting it. Never overwrite the owner's own files.
- Anything that needs admin goes into the single elevated half of the installer. Do not add more UAC prompts.
- The helper binds to `127.0.0.1` only and runs actions from fixed lists. Keep it that way.
- No network calls from the app. The only download is the optional Mole cleaner, shown and confirmed first.

## Testing

### Dry-run smoke test (no admin, changes nothing)

From Windows PowerShell in the repo root:

```
powershell -NoProfile -ExecutionPolicy Bypass -File tests\Smoke-WhatIf.ps1
```

It runs `Install-PCManager.ps1 -WhatIf` twice (as is, then with Mole on and `-SkipAI`), fingerprints everything an
install would touch before and after, and exits 0 only if both passes print the dry-run line and nothing changed.
Options: `-Quiet`, `-Package <installer folder>`, `-LiveDev <Developer folder>`.

### Installer dry run by hand

```
installer\Install-PCManager.cmd -WhatIf
```

### Selftest (after a real install)

```
powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\Developer\Start Here\app\selftest\Test-PCManager.ps1" -StartIfNeeded
```

Read-only. Exit code 0 means no FAIL. Results are also written to `last-result.json` next to the script.

### Page build

After changing `gift-page-template.html` or a module in `gift-modules/`, regenerate the prebuilt page and commit it:

```
cd installer
python -I payload\Tools\build-gift-page.py --config config.json --prebuilt --no-backup --out payload\StartHere\index.html
```

The roadmap also plans these checks for CI: a PowerShell parse check and `python -I -m py_compile`. You can run them
by hand before you open a pull request.

## Reporting

- Bugs and ideas: [open an issue](https://github.com/builtby-hariAI/PC-Manager/issues/new/choose).
- Security problems: see [SECURITY.md](SECURITY.md). Do not open a public issue.

## Licence

By contributing you agree that your contribution is released under the [MIT licence](LICENSE) of this repo.
Third-party files in `installer/payload/StartHere/app/telemetry/lib` keep their own licences.
