// Built by Hari - MIT License
'use strict';
// GET /api/journal: an automatic timeline (installs, Windows updates, drivers, crashes, records, benchmarks, Game Mode) for 90 days.
// Windows event logs are read by one short read-only PowerShell call; everything else is JSON/log files. No game titles ever leave
// this process: an item that names a game from games.json is made generic.
const fs = require('fs');
const os = require('os');
const path = require('path');
const platform = require('../platform');
const games = require('./games');
const crashclass = require('./crashclass');   // disk-only "crashes" from older collectors are not crashes: left out of the timeline
const { readJson, readText, cached, isoLocal, parseLocal, psJson } = require('./common');
const { dataDir } = require('./history');

const EVENTS_PS = '$since=(Get-Date).AddDays(-90);$o=@();'
  + 'function A($t,$k,$ti,$s){$script:o+=@{time=$t.ToString("s");kind=$k;title=$ti;detail="";source=$s}};'
  + 'foreach($e in @(Get-WinEvent -FilterHashtable @{LogName="Application";ProviderName="MsiInstaller";Id=11707,11724;StartTime=$since} -MaxEvents 200 -EA SilentlyContinue)){$n="";try{$n=("$($e.Properties[0].Value)" -replace "^Product:\\s*","" -replace "\\s*--.*$","").Trim()}catch{};if($e.Id -eq 11707){A $e.TimeCreated "install" "Installed $n" "Windows Installer"}else{A $e.TimeCreated "uninstall" "Uninstalled $n" "Windows Installer"}};'
  + 'foreach($e in @(Get-WinEvent -FilterHashtable @{LogName="System";ProviderName="Microsoft-Windows-WindowsUpdateClient";Id=19;StartTime=$since} -MaxEvents 200 -EA SilentlyContinue)){$n="";try{$n="$($e.Properties[0].Value)"}catch{};A $e.TimeCreated "update" "Windows Update installed: $n" "Windows Update"};'
  + 'foreach($e in @(Get-WinEvent -FilterHashtable @{LogName="System";ProviderName="Microsoft-Windows-UserPnp";Id=20001;StartTime=$since} -MaxEvents 100 -EA SilentlyContinue)){$n="";try{$n="$($e.Properties[2].Value) ($($e.Properties[3].Value))"}catch{};A $e.TimeCreated "driver" "Driver installed: $n" "Device setup"};'
  + 'ConvertTo-Json -Compress -Depth 3 @($o)';

const RECORD_NAMES = { maxCpuTemp: 'Hottest CPU', maxGpuTemp: 'Hottest GPU', maxGpuPower: 'Highest GPU power', longestSession: 'Longest gaming session' };
function recordValue(k, x) {
  const n = Number(x);
  if (k === 'maxCpuTemp' || k === 'maxGpuTemp') return `${Math.round(n)} \u00B0C / ${Math.round(n * 9 / 5 + 32)} \u00B0F`;
  if (k === 'maxGpuPower') return `${Math.round(n)} W`;
  if (k === 'longestSession') return n >= 60 ? `${Math.floor(n / 60)} h ${Math.round(n % 60)} min` : `${Math.round(n)} min`;
  return String(x);
}

// pure: builds the item list from already-read inputs (the part the tests drive)
function assemble({ events = [], crashes = null, records = null, bench = null, gameLog = '', titleRx = null, now = new Date() }) {
  const items = [];
  const add = (t, kind, title, detail, source) => { const d = t instanceof Date ? t : parseLocal(t); if (d) items.push({ time: isoLocal(d), kind, title, detail: detail || '', source }); };
  for (const e of events) add(e.time, e.kind, e.title, e.detail, e.source);
  if (crashes) for (const c of crashes) if (c.time && crashclass.category(c) !== 'disk-warning') add(c.time, 'crash', 'Crash: ' + (c.likelyCause || c.type || 'unknown'), c.bugcheck != null ? String(c.bugcheck) : '', 'Black box');
  if (records) for (const [k, name] of Object.entries(RECORD_NAMES)) { const v = records[k]; if (v && v.date && v.value != null) add(v.date, 'record', `New record: ${name} = ${recordValue(k, v.value)}`, '', 'Telemetry'); }
  if (bench) for (const b of Array.isArray(bench.results) ? bench.results : Array.isArray(bench) ? bench : []) { const t = b.time || b.date; if (t) add(t, 'benchmark', 'Benchmark: ' + (b.name || 'run') + (b.score ? ` - score ${b.score}` : ''), '', 'Benchmark'); }
  for (const l of String(gameLog).split(/\r?\n/).slice(-300)) {
    const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+(.*)$/.exec(l);
    if (m && /^(ENGAGE done|RESTORE|ENGAGE \(|engaged|restored)/.test(m[2])) add(m[1], 'gamemode', /RESTORE|restore/.test(m[2]) ? 'Game Mode turned off' : 'Game Mode turned on', m[2], 'Game Mode');
  }
  if (titleRx) for (const it of items) {
    if (it.title.search(titleRx) >= 0 || it.detail.search(titleRx) >= 0) {
      it.title = it.kind === 'install' ? 'Installed a game' : it.kind === 'uninstall' ? 'Uninstalled a game' : it.title.replace(titleRx, 'a game');
      it.detail = it.detail.replace(titleRx, 'a game');
    }
  }
  const sorted = items.sort((a, b) => b.time.localeCompare(a.time)).slice(0, 300);
  return { ok: true, generated: isoLocal(now), days: 90, count: sorted.length, items: sorted };
}

async function journal() {
  return cached('journal', 300000, async () => {
    const dir = dataDir();
    const ix = readJson(path.join(dir, 'crashes', 'index.json'));
    const crashes = ix ? (Array.isArray(ix.crashes) ? ix.crashes : Array.isArray(ix) ? ix : []) : null;
    const events = (await psJson(EVENTS_PS, 40000)) || [];
    return assemble({
      events: Array.isArray(events) ? events : [events], crashes, records: readJson(path.join(dir, 'records.json')),
      bench: readJson(path.join(platform.appDir(), 'bench', 'results.json')),
      gameLog: readText(path.join(platform.devDir(), 'Game Mode', 'gamemode.log')) || '', titleRx: games.titleRegex(),
    });
  });
}

module.exports = { journal, assemble };
