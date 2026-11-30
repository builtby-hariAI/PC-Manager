<!-- Built by Hari - MIT License -->
# Integration (for the electron/ owner)

1. `package.json` test script: add `fixes/test/*.test.js`. `electron-builder.yml`: add `fixes/**` to files and `fixes/ps/**` to asarUnpack (PowerShell needs real files).
2. In `electron/api/router.js`: `const { createRunner } = require('../../fixes/runner'); const fixes = createRunner({ detect: async (n) => n === 'hariai-installed' && fs.existsSync(<HariAI path>), logFile: <actions log path> });`
3. Endpoints: `GET /api/fixes?triggers=a,b` -> `fixes.list({triggers})`; `POST /api/fixes/preview {ids}` -> `fixes.preview(ids)`; `POST /api/fixes/run {ids, params}` -> `fixes.run(ids, params)`; `POST /api/fixes/undo {runId, ids}` -> `fixes.undo(runId, ids)`. Show preview first, then confirm.
4. Triggers are guessed names (e.g. startup-apps, search-slow, update-stuck, disk-low, dns). Map them to the real health check ids, or edit `triggers` in catalog.json.
