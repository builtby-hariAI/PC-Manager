# Security policy

PC Manager's installer runs with admin rights once and sets up scheduled tasks, a local web helper and an elevated
sensor collector. Please report security problems privately so they can be fixed before details are public.

## Supported versions

| Version | Supported |
|---|---|
| 0.1.0 (`main`) | Yes |
| "Hari's Gift" (before the rename) | No. Install PC Manager over it to upgrade |

## How to report

1. On GitHub, open the repo's **Security** tab and choose **Report a vulnerability** (private advisory), if that
   button is shown.
2. If it is not shown, open a normal issue that says only "I have a security report, please give me a private
   contact". Do not put details, proof-of-concept code or logs in the issue.

Please include the PC Manager version, the Windows version, the steps to reproduce, and what an attacker could do.
Do not include your tokens (`token.dat`), settings, telemetry files or support reports unless asked; remove personal
data from anything you send.

There is no bug bounty. Response times are not guaranteed; this is a one-person project.

## In scope

- The installer and uninstaller (`installer/*.ps1`, `*.cmd`), including the elevated half and the plan file it reads
  from `%TEMP%`
- Scheduled tasks `PCManager-*` and their run levels
- The local helper (`server.ps1`, `server-ext.ps1`) on `127.0.0.1:48777`: token checks, endpoints, launch actions
- The telemetry code in `C:\Program Files\PCManager\telemetry` and its folder permissions
- The optional phone companion (port 48778, firewall rule, URL reservation) and integrity checker
- Game Mode (which processes it closes or restarts)
- The page build (`build-gift-page.py`) and anything it puts into the page
- The optional Mole cleaner download step in the installer

## Out of scope

- Mole itself ([tw93/Mole](https://github.com/tw93/Mole)) and the third-party libraries in `telemetry/lib`: report
  those to their own projects
- The HariAI add-on (separate repo)
- Problems that need an attacker who is already an admin on the PC
- The static download site in `site/`, unless it can harm a visitor

## Known design notes

These are documented on purpose and are not bugs by themselves (see [installer/README.md](installer/README.md)):

- The elevated half reads its plan from a file in `%TEMP%`. Do not leave the installer unattended at the UAC prompt.
- On a standard (non-admin) account the sensors task may not run elevated, so some sensor readings may be missing.
- Browser storage keys (`harisGift.*`) and some named mutexes keep their old names so settings survive the rename.
