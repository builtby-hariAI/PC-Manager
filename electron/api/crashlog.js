// Built by Hari - MIT License
'use strict';
// 7-day Windows event-log summary for GET /api/crashes (the part the Node port had left empty): unexpected shutdowns, hardware
// errors (WHEA), graphics-driver resets and app crashes. Read-only: one short Get-WinEvent call, cached 30 s. Same output shape
// as the old Get-HGCrashes: { days, counts, items:[{time, kind, source, id, message}] }.
const { cached, psJson } = require('./common');

const KINDS = ['unexpected-shutdown', 'hardware-error', 'gpu-driver-reset', 'app-crash'];
const PS = '$since=(Get-Date).AddDays(-7);$o=@();'
  + '$defs=@(@("unexpected-shutdown",@{LogName="System";ProviderName="Microsoft-Windows-Kernel-Power";Id=41;StartTime=$since}),'
  + '@("hardware-error",@{LogName="System";ProviderName="Microsoft-Windows-WHEA-Logger";StartTime=$since}),'
  + '@("gpu-driver-reset",@{LogName="System";ProviderName="Display";Id=4101;StartTime=$since}),'
  + '@("gpu-driver-reset",@{LogName="System";ProviderName="nvlddmkm";StartTime=$since}),'
  + '@("app-crash",@{LogName="Application";ProviderName="Application Error";Id=1000;StartTime=$since}));'
  + 'foreach($d in $defs){foreach($e in @(Get-WinEvent -FilterHashtable $d[1] -MaxEvents 50 -EA SilentlyContinue)){$m="";'
  + 'if($d[0] -eq "app-crash"){try{$m="App closed unexpectedly: "+$e.Properties[0].Value}catch{}};'
  + 'if(-not $m){try{$m=(($e.Message -split "`r?`n")[0]).Trim()}catch{}};'
  + '$o+=@{time=$e.TimeCreated.ToString("s");kind=$d[0];source=$e.ProviderName;id=$e.Id;message=$m}}};'
  + 'ConvertTo-Json -Compress -Depth 3 @($o)';

// pure: raw event rows -> summary (the part the tests drive)
function summarize(rows, now = new Date()) {
  const items = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && KINDS.includes(r.kind) && r.time)
    .map((r) => ({ time: String(r.time), kind: r.kind, source: String(r.source || ''), id: Number.isFinite(+r.id) ? +r.id : null, message: String(r.message || '').replace(/\s+/g, ' ').slice(0, 163) }))
    .sort((a, b) => b.time.localeCompare(a.time));
  const counts = {};
  for (const k of KINDS) counts[k] = items.filter((i) => i.kind === k).length;
  return { generated: now.toISOString().slice(0, 19), days: 7, counts, items: items.slice(0, 50) };
}

let reader = (ms) => psJson(PS, ms);   // tests replace it so no PowerShell runs
const setReader = (f) => { reader = f; };
const summary = () => cached('crashlog', 30000, async () => summarize((await reader(40000)) || []));

module.exports = { summarize, summary, setReader, KINDS };
