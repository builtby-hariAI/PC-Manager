# PC Manager integrity tools: how to hook in

Everything here is offline, uses no AI, needs no admin, and works in Windows PowerShell 5.1 and PowerShell 7.
Only one integrity run happens at a time (mutex `Local\PCManager.Integrity`). A second caller waits up to
60 seconds, then gets exit code 3 and `{"ok":false,"error":"Another integrity check is running..."}`.

| File | What it does |
| --- | --- |
| `Update-Snapshot.ps1` | Copies all app code to `snapshot\<yyyyMMdd-HHmmss>\`, writes `manifest.json` (SHA-256 per file). Keeps 3. |
| `Test-Integrity.ps1` | Checks code against the manifest, validates user data JSON and history CSVs. `-Repair` heals. |
| `Backup-UserData.ps1` | Writes `<name>.bak` for data JSON that parses, plus `backups\userdata-<date>.zip` (keeps 14). |
| `Run-Integrity.ps1` / `.vbs` | What the scheduled task runs: `Test-Integrity.ps1 -Repair`, then `Backup-UserData.ps1`. Logs to `integrity.log`. |
| `Register-IntegrityTask.ps1` | Creates the per-user, non-elevated task `PCManager-Integrity` (logon + 5 min, daily 3:00 AM). |
| `IntegrityCommon.ps1` | Shared helpers (dot-source it to reuse `Test-HGJsonFile`, `Write-HGTextAtomic` and friends). |

Command line used everywhere:

```
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\Developer\Start Here\app\integrity\Test-Integrity.ps1" [-Repair] [-Force] [-Json]
```

`-Json` prints only the JSON object (best for the server). Without it a readable summary comes first, then the JSON.
Exit codes: `0` clean or fully healed, `1` problems remain, `3` busy.

## 1. Server "repair" action (server.ps1 / server-ext.ps1, owned by the server agent)

In `Invoke-HGRepair`, add a step that runs:

```powershell
$ti = Join-Path $State.AppDir 'integrity\Test-Integrity.ps1'
$r  = Invoke-HGCapture (Get-HGPsExe) ('-NoProfile -ExecutionPolicy Bypass -File "' + $ti + '" -Repair -Json') 120000
$integrity = $null; try { $integrity = $r.out | ConvertFrom-Json } catch { }
$steps += $(if ($integrity) { 'Files: ' + $integrity.headline } else { 'File check could not run.' })
```

and return `$integrity` in the repair result (for example as `integrity`). Use plain `-Repair`, not `-Force`:
`-Repair` fixes missing and damaged files and anything changed by disk errors, but keeps healthy files that
were edited on purpose. `-Repair -Force` puts every changed file back to the snapshot (a "reset app code" button
for Hari, not for the everyday repair button).

If `code.needsAdmin` is not empty, the Program Files sensor code differs. The tool never elevates by itself.
`code.adminCommand` is always null now (security review 3: no ready-made elevated line over a user-writable script). Tell the user to run the installer again, so the
UAC prompt only appears when {{OWNER_PLAIN}} clicks.

## 2. Selftest (selftest\Test-PCManager.ps1, owned by the selftest agent)

Add one check that runs the tool without repairing:

```powershell
$ti = Join-Path $AppDir 'integrity\Test-Integrity.ps1'
$out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $ti -Json -NoResultFile
$ir = $null; try { $ir = $out | Out-String | ConvertFrom-Json } catch { }
$st = if (-not $ir) { 'FAIL' } elseif ($ir.status -eq 'problems') { 'FAIL' } elseif ($ir.status -eq 'clean') { 'PASS' } else { 'WARN' }
Add-Result 'Integrity' 'Code and data files' $st $(if ($ir) { $ir.headline } else { 'integrity check did not run' })
```

`-NoResultFile` keeps the selftest from overwriting what the Settings page shows. Status values:
`clean`, `clean-with-edits` (code changed on purpose since the last snapshot; still ok), `repaired`, `problems`.

## 3. Settings page (index.html / template, owned by the page agent)

Read `app\integrity\last-result.json` (served by the server, for example through a small `GET /api/integrity`
that returns the file as is). Useful fields:

```
status    "clean" | "clean-with-edits" | "repaired" | "problems"
headline  one friendly sentence, for example "Everything looks healthy."
time      when the last check ran (ISO with offset)
mode      "check" | "repair" | "repair-force"
summary   multi-line text, safe to show in a <pre>
code.snapshot, code.problems[], code.needsAdmin[], code.adminCommand
data.files[]  {id, status: ok|missing|bad|fixed, reason, action, badCopy}
csv.files[]   {file, status, reason, action, badCopy}
```

`app\integrity\last-backup.json` has the newest backup run (`zip.path`, `zip.kept`, `bak[]`).
Suggested display: a green dot and the headline when `ok` is true, an amber dot with the summary otherwise,
plus "Last checked: <time>".

## 4. Writers: how to save data so a power cut cannot break it

Every writer of a user data file should:

1. Write the new content to `<name>.tmp` in the same folder (flush it).
2. Swap it in with one rename: `[IO.File]::Replace(tmp, path, [NullString]::Value)` when the file exists,
   otherwise `[IO.File]::Move(tmp, path)`. (PowerShell 7 can use `[IO.File]::Move(tmp, path, $true)`.)
3. Keep a `.bak`: before replacing, if the current file parses, copy it to `<name>.bak` (or pass
   `path + '.bak'` as the third argument of `Replace`, which does this in the same step).
4. When reading, if the file does not parse, try `<name>.bak` before falling back to defaults.

Ready-made helpers (Windows PowerShell 5.1 and 7):

```powershell
. '%USERPROFILE%\Developer\Start Here\app\integrity\IntegrityCommon.ps1'
Write-HGTextAtomic $path $jsonText        # temp file + write-through + atomic swap
(Test-HGJsonFile $path).ok                 # $true when the file parses
```

`Backup-UserData.ps1` refreshes every `.bak` daily anyway and never copies a damaged file over a good `.bak`.

## 5. After a deliberate code change

Run `Update-Snapshot.ps1` after changing app code on purpose (new version, rebuilt gift page, new sensor
install). Until then the checker reports those files as "edited" and keeps them; nothing gets reverted.
`Update-Snapshot.ps1` refuses to save a file that looks damaged unless `-Force` is given.

## What counts as code and as data

- Code: `index.html`, `app\**\*.ps1 .vbs .cmd .bat .cs .dll .html .js .css .py` (widget, bench, gift-modules (fans),
  selftest, phone, telemetry, integrity), `Game Mode\GameMode.ps1`, `Game Mode\Game Mode.vbs`,
  `C:\Program Files\PCManager\telemetry\**` (read only; fixing it needs admin; the bundled `C:\Program Files\PCManager\pwsh` runtime is not included).
- Never treated as code: `token.dat`, `keys.json`, `settings.json`, `live.json`, `config.json`, other data JSON,
  `history\`, `crashes\`, `blackbox\`, logs, CSVs, and the server's temporary `elevated-*.ps1` files.
- Data JSON checked: `app\settings.json`, `telemetry\settings.json`, `records.json`, `sessions.json`,
  `crashes\index.json`, `state.json`, `Game Mode\config.json`, `widget\widget.json`, `bench\results.json`,
  `phone\keys.json`.
- Safe defaults when there is no good `.bak`: settings get the app defaults, records start empty, sessions,
  crash index and bench results become `[]`, state and widget become `{}`, `keys.json` becomes
  `{ "keys": [], "pairing": [] }` (same as Forget-Phones.ps1, so the phone must be paired again), and Game Mode
  `config.json` is moved aside so Game Mode shows its setup screen. The broken file is always kept as
  `<name>.bad-<stamp>` (newest 5 kept).

## Scheduled task

`PCManager-Integrity`, per user, `RunLevel Limited`, `LogonType Interactive`, action
`wscript.exe "...\app\integrity\Run-Integrity.vbs"`, triggers: at logon + 5 minutes, daily 3:00 AM
(runs later if the PC was off), below-normal priority, 30 minute limit. Re-create with
`Register-IntegrityTask.ps1`; remove with `Unregister-ScheduledTask -TaskName PCManager-Integrity -Confirm:$false`.
