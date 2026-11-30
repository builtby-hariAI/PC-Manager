# Roadmap

## Next

- **Auto-update from GitHub Releases.** Installed copies check this repo's latest release (on demand, or at most once a
  day, only when the owner allows it), show what changed, download the release zip, verify its SHA-256 against the release
  notes, and run the installer in upgrade mode (backups first, owner data never touched). Needs: a version number in the
  installed app, a release workflow that builds the zip and publishes hashes, and an "Updates" card in Settings.
- **Tests and selftest green on Hari's main PC.** `tests\Smoke-WhatIf.ps1` and `app\selftest\Test-PCManager.ps1` both
  pass with zero FAIL on Hari's own PC after a clean install and after an upgrade from a "Hari's Gift" install.
  Then run them in CI (Windows runner) for every pull request: PowerShell parse check, `python -I -m py_compile`,
  the dry-run smoke test, and the page build.
- **Split the big page so it loads faster.** `index.html` is about 1.5 MB with every module inlined. Load the shell
  first and fetch each view's module from the helper when it is opened (keep a single-file fallback for when the
  helper is not running).

## Later

- Rename the internal "gift" file names (`gift-page-template.html`, `gift-modules`, `build-gift-page.py`,
  `recenter-gift.ps1`, `gift-config.json`) with a migration step in the installer.
- Pin SHA-256 hashes for everything the optional steps download.
- Move the remaining legacy names (`harisGift.*` storage keys, shared mutex names) once HariAI and PC Manager both
  read the new and old names.
- Honour a custom `installPath` everywhere (some helper and test scripts still assume the default folder).
