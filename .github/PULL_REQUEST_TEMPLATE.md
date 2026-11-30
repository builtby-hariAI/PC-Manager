## What and why

<!-- One or two sentences. Link the issue if there is one: Fixes #123 -->

## Area

- [ ] Installer / uninstaller
- [ ] Page (template, gift-modules, build script)
- [ ] Helper / telemetry / selftest
- [ ] Game Mode
- [ ] Site
- [ ] Docs only

## Tests run

<!-- Say which, and on which Windows version. See CONTRIBUTING.md > Testing. -->

- [ ] `tests\Smoke-WhatIf.ps1` exits 0
- [ ] `Install-PCManager.cmd -WhatIf` reviewed
- [ ] Real install, then `Test-PCManager.ps1` has no FAIL
- [ ] Prebuilt `index.html` regenerated (if the template or a module changed)
- [ ] Not needed (docs only)

## Checklist

- [ ] Changes to the PC honour `-WhatIf` and back up files first
- [ ] No per-PC data, tokens, logs or personal details committed
- [ ] No new network calls, no new admin prompts (or explained above)
- [ ] `docs/STATUS.md` and `CHANGELOG.md` updated if a roadmap item moved
