// Built by Hari - MIT License
'use strict';
// The old app's AI data (notes/memory vault, importer state, voice settings) is NOT PC Manager's business. It is copied into one
// clearly marked folder, userData/HariAI-handoff, and HariAI adopts it from there. The originals are never deleted.
const fs = require('node:fs');
const path = require('node:path');

const FOLDER = 'HariAI-handoff';
const MARKER = 'HARIAI-HANDOFF.json';
const AI_GROUPS = ['vault', 'importers', 'voice'];

/** Split a detection result: ai = only vault/importers/voice, rest = everything else (PC Manager's own settings, history, phone pairing). */
function split(det) {
  const rest = { ...det };
  const ai = { ...det };
  for (const [k, v] of Object.entries(det)) {
    if (Array.isArray(v)) { if (AI_GROUPS.includes(k)) rest[k] = []; else ai[k] = []; }
  }
  ai.localStorage = null;
  ai.found = AI_GROUPS.some((k) => det[k].length > 0);
  return { ai, rest };
}

/** Writes the marker + README once (never rewritten, so a second run changes nothing). */
function writeMarker(handoffDir, { importResult, sources, now = new Date() }) {
  const marker = path.join(handoffDir, MARKER);
  if (fs.existsSync(marker)) return marker;
  fs.mkdirSync(handoffDir, { recursive: true });
  fs.writeFileSync(marker, JSON.stringify({
    kind: 'hariai-handoff', version: 1, createdAt: now.toISOString(), from: 'PC Manager first-launch migration',
    layout: { vault: 'vault/', importers: 'importers/state/', voice: 'voice/' },
    originalLocations: sources, filesCopied: importResult.files.length, verified: importResult.verified,
    note: 'Copies only. The originals were left where they were. HariAI adopts these on its first run.',
  }, null, 2));
  fs.writeFileSync(path.join(handoffDir, 'README.txt'),
    'Built by Hari\r\nThese are copies of your old AI notes, memory and voice settings, kept for HariAI.\r\nPC Manager does not use them. Do not delete this folder until HariAI has imported it.\r\n');
  return marker;
}

module.exports = { FOLDER, MARKER, AI_GROUPS, split, writeMarker };
