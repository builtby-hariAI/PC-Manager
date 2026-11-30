<!-- Built by Hari - MIT License -->
# UI `api` interface

The shell injects one `api` object into each module's `mount(el, {api, ...})`. Modules never touch Node or Electron directly. All methods return Promises unless noted. In Electron, expose this from `preload.js` via `contextBridge`.

## Modules
| File | Export | Options | Returns |
|---|---|---|---|
| `ui/firstrun.js` | `mount(el, {api, onDone})` | `onDone({openWizard})` | `{destroy}` |
| `ui/settings.js` | `mount(el, {api, onOpenWizard})` | | `{destroy, select(tabId)}` |
| `ui/wizard.js` | `mount(el, {api, onDone})` | `onDone({ok})` | `{destroy}` |
| `ui/updatebadge.js` | `mount(el, {api, onClick})` | for the shell header | `{destroy}` |

Startup: `import {loadLocale} from './t.js'; await loadLocale('locales/en.json');` then link `ui/ui.css` and mount. Theme is applied by the modules (`data-hu-theme` + `--hu-accent*` on `<html>`).

## api
```
api.app.info()            -> {version, platform:'win32'|'darwin', arch, ramGb}
api.app.openExternal(url) -> void        // main process must allow https://github.com/builtby-hariAI/ only
api.app.copyText(text)    -> void        // clipboard

api.settings.get()        -> {name, theme:'light'|'dark'|'system', accent, showBuiltByHari, channel:'stable'|'beta',
                              aiFlavor:'standard'|'uncensored', aiModelId, voice, phoneCompanion, deviceSync,
                              setByHari, setByHariUnlocked, firstRunDone}
api.settings.set(patch)   -> void        // merge + persist

api.updates.getState()    -> {state:'idle'|'checking'|'none'|'downloading'|'ready'|'paused'|'error', version?, paused?}
api.updates.check()       -> void        // state changes arrive via onChange
api.updates.onChange(cb)  -> unsubscribe() // cb(stateObj). 'paused' while Game Mode is on.

api.ai.catalog()          -> [{id, name, flavor:'standard'|'uncensored', sizeBytes, minRamGb, blurb, recommended?}]
api.ai.status()           -> {installedModelId|null, downloading:{modelId, received, total}|null}
api.ai.checkSystem()      -> {gpu:{name, vramGb}|null, ramGb, diskFreeGb, ollama:{found, path?}}
api.ai.recommend(flavor)  -> {modelId, reason}
api.ai.download(modelId)  -> resolves when finished; resumes partial files. Progress via onProgress.
api.ai.cancel()           -> stops the current download, keeps the partial file (UI shows Resume)
api.ai.onProgress(cb)     -> unsubscribe() // cb({modelId, state:'downloading'|'paused'|'waiting'|'done'|'error', received, total, error?})
                          //   'waiting' = Game Mode on, download resumes when it ends
api.ai.quickTest(modelId) -> {ok, reply?, ms?, error?}
api.ai.voiceTest()        -> {ok, error?}

api.sync.pair()           -> {code}      // rejects with Error if sync cannot start

api.report.collect()      -> {version, channel, platform, arch, ramGb, gameMode, model, recentLog}
                          //   recentLog: last log lines, already scrubbed of paths with the user name

api.diagnostics.save(ctx) -> {path}      // ctx = {step, error, system, info, modelId}; main adds logs, writes a file in the app's data folder
```

## Rules
- Nothing here sends data anywhere. "Report a problem" only builds text and calls `openExternal` with a prefilled `https://github.com/builtby-hariAI/PC-Manager/issues/new?...` URL.
- The AI never starts from the UI on its own; only wizard/Settings buttons call `download`, `quickTest`, `voiceTest`.
- `download`/`check` must wait while Game Mode is on (emit `waiting` / `paused`).
- Text: add keys to `locales/en.json`; use `t('key', {vars})`.
