// Built by Hari - MIT License
'use strict';
// electron-builder beforePack hook: regenerate every baked-in hash table from the files that are about to be packed, so a build can never ship
// stale pins (fixes/hashes.json + electron/api/gm-hashes.json for the trusted admin folder, and the table embedded in installer/Install-PCManager.ps1).
// The rest of the trusted folder (admin runners, catalog, sensors runner, collector) is hashed at run time from the shipped files themselves.
// The test suite still checks that the committed tables are current (scripts/fix-hashes.js --check, scripts/installer-hashes.js --check).
const fixHashes = require('./fix-hashes');
const installerHashes = require('./installer-hashes');

function regenerate(log = console.log) {
  const changed = [];
  if (!fixHashes.check().ok) { require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, 'fix-hashes.js')], { stdio: 'ignore' }); changed.push('fixes/hashes.json, electron/api/gm-hashes.json'); }
  if (!installerHashes.check().ok) { installerHashes.write ? installerHashes.write() : require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, 'installer-hashes.js')], { stdio: 'ignore' }); changed.push('installer/Install-PCManager.ps1'); }
  if (!fixHashes.check().ok || !installerHashes.check().ok) throw new Error('hash tables are still stale after regenerating');
  log(changed.length ? '  hash tables regenerated: ' + changed.join(', ') : '  hash tables current');
  return changed;
}

module.exports = async function beforePack() { regenerate(); };
module.exports.regenerate = regenerate;
