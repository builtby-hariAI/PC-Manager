// Built by Hari - MIT License
'use strict';
// What counts as a crash. A crash needs evidence that Windows went down: Kernel-Power 41 (rebooted without a clean shutdown), EventLog 6008
// (the previous shutdown was unexpected) or a BugCheck / WER-SystemErrorReporting 1001 (blue screen). Disk, NTFS and storage-driver warnings
// alone are NEVER a crash, and neither is anything from a USB / removable disk (a stick being pulled, a bad card reader): those are at most a
// low-severity "disk warning" for the diagnostics page and never a notification. Stopping or restarting the collector writes no such event,
// so it can never become a crash either.
// The collector's older builds wrote disk-only incidents as "disk error" crashes; classify() re-labels those records on read (the files stay).

const CRASH_TYPES = new Set(['bsod', 'hard reset/power loss']);
const DISK_TYPES = new Set(['disk error', 'disk warning']);

/** true when one event row (collector shape {provider, id} or crashlog shape {source, id}) is evidence of an unexpected shutdown or bugcheck */
function isCrashEvidence(e) {
  if (!e) return false;
  const p = String(e.provider || e.source || '').toLowerCase(), id = Number(e.id);
  if (id === 41 && p === 'microsoft-windows-kernel-power') return true;
  if (id === 6008 && p === 'eventlog') return true;
  if (id === 1001 && (p === 'microsoft-windows-wer-systemerrorreporting' || p === 'bugcheck')) return true;
  return false;
}

/** true for storage chatter: disk / NTFS / storport / volume events. Never crash evidence on their own. */
function isDiskEvent(e) {
  const p = String((e && (e.provider || e.source)) || '').toLowerCase();
  return /^(disk|ntfs|microsoft-windows-ntfs|stornvme|storahci|storport|volmgr|partmgr|usbstor|uaspstor|microsoft-windows-storport)$/.test(p);
}

/**
 * Category of one crash entry: an index summary ({type, bugcheck, ...}) or a full record ({type, counts, events, ...}).
 *   'crash'        a real unexpected shutdown / blue screen (the only thing that may notify)
 *   'disk-warning' disk / NTFS / USB storage errors with no shutdown behind them (low severity, diagnostics page only)
 *   'other'        app crash, GPU driver reset, WHEA: shown as before, never notified as "your PC crashed"
 */
function category(c) {
  if (!c || typeof c !== 'object') return 'other';
  const type = String(c.type || '').toLowerCase();
  const events = Array.isArray(c.events) ? c.events : null;
  if (events) {                                           // full record: the events decide, whatever the label says
    if (events.some(isCrashEvidence)) return 'crash';
    if (c.bugcheck && typeof c.bugcheck === 'object') return 'crash';   // decoded from a 41 / 1001 the record held
    if (events.length && events.every(isDiskEvent)) return 'disk-warning';
    return CRASH_TYPES.has(type) ? 'other' : DISK_TYPES.has(type) ? 'disk-warning' : 'other';
  }
  const counts = c.counts && typeof c.counts === 'object' ? c.counts : null;
  if (counts) {
    if ((+counts.unexpectedShutdown || 0) > 0 || (+counts.bugcheck || 0) > 0) return 'crash';
    if ((+counts.disk || 0) > 0 && !(+counts.whea || 0) && !(+counts.gpuTdr || 0) && !(+counts.app || 0)) return 'disk-warning';
  }
  if (CRASH_TYPES.has(type) || c.bugcheck) return 'crash';  // index summary: the collector only labels these from 41 / 6008 / 1001
  if (DISK_TYPES.has(type)) return 'disk-warning';
  return 'other';
}

/** Copy of an entry with a disk-only "crash" re-labelled as a low-severity disk warning. Real crashes and others are returned unchanged. */
function relabel(c) {
  if (category(c) !== 'disk-warning') return c;
  return { ...c, type: 'disk warning', originalType: c.type, severity: 'low', notCrash: true,
    likelyCause: 'Disk or USB storage I/O errors (often a USB stick or card reader being plugged or pulled). Not a crash: the PC kept running.' };
}

/** Splits an index list into real entries (crashes + others, unchanged) and disk warnings (re-labelled). */
function split(items) {
  const crashes = [], diskWarnings = [];
  for (const c of Array.isArray(items) ? items : []) (category(c) === 'disk-warning' ? diskWarnings.push(relabel(c)) : crashes.push(c));
  return { crashes, diskWarnings };
}

module.exports = { category, relabel, split, isCrashEvidence, isDiskEvent };
