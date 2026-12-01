<!-- Built by Hari - MIT License -->
# Fixes catalog

One-click fixes for the Health page, adapted from Hari-Toolkit. Nothing here runs by itself.

- `catalog.json`: 12 Windows fixes + 3 Mac placeholders (`implemented:false`). Fields: id, title, what, why, admin, reversible, undo (script/manual/none + steps), risk, platforms, triggers (health-check ids that suggest the fix), script, optional requires/params.
- `ps/`: one script per fix. Each supports `-WhatIf`, takes `-BackupDir`, exports registry keys before changing them, and never deletes (temp files go to the Recycle Bin, update folders are renamed).
- `runner.js`: `list`, `preview` (always `-WhatIf`, never elevates), `run` (user fixes one by one; all admin fixes in ONE elevated batch = one UAC prompt; declined UAC = nothing changed), `undo(runId)`. Requests carry ids only. Every result is appended to the actions log (JSONL).
- `test/fixes.test.js`: fake PowerShell and fake elevation. Run `node --test fixes/test/fixes.test.js`.

Backups live in `<backupRoot>/<runId>/<fixId>/`; `manifest.json` in the run folder drives undo.
