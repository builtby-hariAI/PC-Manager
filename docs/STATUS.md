# Status and progress

Last updated: 2026-11-30

Exact progress of PC Manager, item by item. Every row points at the file, commit or branch that proves it.
Plans come from [ROADMAP.md](ROADMAP.md), [MAC.md](MAC.md) and [CHANGELOG.md](../CHANGELOG.md).

**Legend:** ✅ done on `main` · 🟡 started (partial, or on an unmerged branch) · ⬜ not started or not verified

**How % is computed:** ✅ items ÷ all items in the area. 🟡 counts as not done.

## Summary

| Area | ✅ / 🟡 / ⬜ | Done |
|---|---|---|
| [Windows app 0.1.0](#windows-app-010) | 8 / 0 / 0 | 100% |
| [Installer and uninstaller](#installer-and-uninstaller) | 5 / 0 / 1 | 83% |
| [Roadmap: Next](#roadmap-next) | 1 / 0 / 4 | 20% |
| [Roadmap: Later](#roadmap-later) | 0 / 1 / 3 | 0% |
| [macOS](#macos) | 1 / 3 / 3 | 14% |
| [Site and docs](#site-and-docs) | 2 / 1 / 1 | 50% |
| [Other unmerged work](#other-unmerged-work) | 0 / 5 / 0 | 0% |
| **All** | **17 / 10 / 12** | **44%** (17 of 39) |

Released versions: **none yet** (no GitHub Releases). The latest version in the changelog is **0.1.0** (2026-11-30).

## Windows app 0.1.0

On `main` since the initial import ([e5a4ea0](https://github.com/builtby-hariAI/PC-Manager/commit/e5a4ea0)).

| Item | State | Evidence |
|---|---|---|
| Dashboard and hardware telemetry (LibreHardwareMonitorLib) | ✅ | [telemetry/collector.ps1](../installer/payload/StartHere/app/telemetry/collector.ps1), [SCHEMA.md](../installer/payload/StartHere/app/telemetry/SCHEMA.md) |
| Crash black box and heat alerts | ✅ | [blackbox.ps1](../installer/payload/StartHere/app/telemetry/blackbox.ps1), [alerts.ps1](../installer/payload/StartHere/app/telemetry/alerts.ps1) |
| Game Mode (close background apps, restore) | ✅ | [GameMode.ps1](../installer/payload/GameMode/GameMode.ps1) |
| Local helper on `127.0.0.1:48777` with a per-PC token | ✅ | [server.ps1](../installer/payload/StartHere/app/server.ps1), [installer/README.md](../installer/README.md#what-goes-where) |
| Read-only selftest | ✅ | [Test-PCManager.ps1](../installer/payload/StartHere/app/selftest/Test-PCManager.ps1) |
| Optional integrity checker and user-data backup | ✅ | [integrity/](../installer/payload/StartHere/app/integrity/) |
| Optional widget, GPU benchmark, phone companion | ✅ | [widget/](../installer/payload/StartHere/app/widget/), [bench/](../installer/payload/StartHere/app/bench/), [phone/](../installer/payload/StartHere/app/phone/) |
| HariAI add-on detection (AI pages on only when present) | ✅ | Step 10 in [Install-PCManager.ps1](../installer/Install-PCManager.ps1), [CHANGELOG](../CHANGELOG.md) |

## Installer and uninstaller

| Item | State | Evidence |
|---|---|---|
| One-click install with one UAC prompt | ✅ | [Install-PCManager.cmd](../installer/Install-PCManager.cmd), [Install-PCManager.ps1](../installer/Install-PCManager.ps1) |
| Dry run with `-WhatIf` (changes nothing) | ✅ | [Install-PCManager.ps1](../installer/Install-PCManager.ps1), [Smoke-WhatIf.ps1](../tests/Smoke-WhatIf.ps1) |
| Uninstall keeps data; `-RemoveData` moves it to the Recycle Bin | ✅ | [Uninstall-PCManager.ps1](../installer/Uninstall-PCManager.ps1) |
| Upgrade from "Hari's Gift" installs | ✅ | Legacy names at the top of both scripts, [CHANGELOG](../CHANGELOG.md) |
| Optional Mole cleaner (asks first) | ✅ | Step 9 in [Install-PCManager.ps1](../installer/Install-PCManager.ps1), [installer/README.md](../installer/README.md#mole-cleaner-optional-off-by-default) |
| Packaged Setup download on GitHub Releases | ⬜ | No releases yet. The flow is described in [install-windows.md](guide/install-windows.md) |

## Roadmap: Next

From [ROADMAP.md](ROADMAP.md#next).

| Item | State | Evidence |
|---|---|---|
| Auto-update from GitHub Releases | ⬜ | No release workflow and no Updates card on `main`. Planned flow: [updates.md](guide/updates.md) |
| Dry-run smoke test script | ✅ | [tests/Smoke-WhatIf.ps1](../tests/Smoke-WhatIf.ps1) |
| Smoke test and selftest pass with zero FAIL on Hari's PC (clean install and upgrade) | ⬜ | TBD: no result is recorded in the repo |
| CI on every pull request (Windows runner) | ⬜ | No workflow files on `main` |
| Split the big page so it loads faster | ⬜ | [index.html](../installer/payload/StartHere/index.html) is still one file (1,580,433 bytes) |

## Roadmap: Later

From [ROADMAP.md](ROADMAP.md#later).

| Item | State | Evidence |
|---|---|---|
| Rename internal "gift" file names, with a migration step | ⬜ | `gift-page-template.html`, `gift-modules/`, `build-gift-page.py` still in [payload/Tools](../installer/payload/Tools/) |
| Pin SHA-256 hashes for optional downloads | ⬜ | [ROADMAP.md](ROADMAP.md#later) |
| Move remaining legacy names (`harisGift.*` keys, shared mutexes) | ⬜ | Kept on purpose for now: [installer/README.md](../installer/README.md#upgrading-an-install-made-under-the-old-name) |
| Honour a custom `installPath` everywhere | 🟡 | Installer accepts it; some helper and test scripts assume the default folder ([config reference](../installer/README.md#customising-configjson)) |

## macOS

| Item | State | Evidence |
|---|---|---|
| macOS v1 plan (Stats reuse, helper schema, feature map) | ✅ | [MAC.md](MAC.md), PR #2 ([3843a9d](https://github.com/builtby-hariAI/PC-Manager/commit/3843a9d)) |
| `pcm-mac-helper` Swift CLI | 🟡 | Unmerged branch [feat/mac-helper](https://github.com/builtby-hariAI/PC-Manager/tree/feat/mac-helper) (d60a0f8) |
| Native menu-bar app (SwiftUI) | 🟡 | Unmerged branch [feat/mac-app](https://github.com/builtby-hariAI/PC-Manager/tree/feat/mac-app) (latest 07b3807) |
| Sparkle updates and Nearby share | 🟡 | Unmerged branch [feat/mac-nearby-sparkle](https://github.com/builtby-hariAI/PC-Manager/tree/feat/mac-nearby-sparkle) (91b1ed9) |
| Full Stats MIT text in the third-party notice | ⬜ | Placeholder in [THIRD-PARTY-MAC.md](THIRD-PARTY-MAC.md) |
| Test pass on a real Mac | ⬜ | Open question 1 in [MAC.md](MAC.md#open-questions-for-the-owner) |
| `.dmg` on GitHub Releases | ⬜ | No releases yet. Flow described in [install-mac.md](guide/install-mac.md) |

## Site and docs

| Item | State | Evidence |
|---|---|---|
| Download site (hub, PC Manager and HariAI pages) | ✅ | [site/](../site/), [9a1261b](https://github.com/builtby-hariAI/PC-Manager/commit/9a1261b) |
| Site published on GitHub Pages | ⬜ | Pages is not enabled; the Pages workflow was removed in 9a1261b. Options: [site/README.md](../site/README.md) |
| README, CHANGELOG, ROADMAP | ✅ | [README.md](../README.md), [CHANGELOG.md](../CHANGELOG.md), [ROADMAP.md](ROADMAP.md) |
| Plain-English friend guides | 🟡 | [docs/guide/](guide/README.md): written, but several steps are still marked "(check)" and some describe flows not yet released |

## Other unmerged work

Branches pushed to GitHub but not merged into `main`. Their scope is not described in the roadmap.

| Item | State | Evidence |
|---|---|---|
| First-run, settings and AI setup wizard UI | 🟡 | [feat/firstrun-settings-ui](https://github.com/builtby-hariAI/PC-Manager/tree/feat/firstrun-settings-ui) (64a2741) |
| First-launch migration from the old Hari's Gift app | 🟡 | [feat/migrate-old-gift](https://github.com/builtby-hariAI/PC-Manager/tree/feat/migrate-old-gift) (1e1af21) |
| Local API and opt-in Tailscale device sync | 🟡 | [feat/local-api-and-sync](https://github.com/builtby-hariAI/PC-Manager/tree/feat/local-api-and-sync) (d9972a7) |
| AI agent engine core (Ollama client, tool loop) | 🟡 | [feat/ai-core](https://github.com/builtby-hariAI/PC-Manager/tree/feat/ai-core) (9610b18) |
| Voice engine (whisper.cpp and Kokoro) | 🟡 | [feat/voice](https://github.com/builtby-hariAI/PC-Manager/tree/feat/voice) (a0c0bf9) |

## Keeping this page up to date

When a pull request finishes or starts a row, change its state and evidence in the same pull request, recount the
area, and update "Last updated" and the Progress block in the [README](../README.md#progress).
