// Built by Hari - MIT License
'use strict';
// The phone companion must bind to 127.0.0.1 and the Tailscale address (LAN addresses only when the LAN switch is on),
// never to all interfaces. Runs only the pure address-selection functions of PhoneBind.ps1 (no network, no admin, nothing started).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PHONE = path.join(__dirname, '..', '..', 'installer', 'payload', 'StartHere', 'app', 'phone');
const PS = path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const run = (script) => execFileSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `. '${path.join(PHONE, 'PhoneBind.ps1')}'; ${script}`], { encoding: 'utf8', windowsHide: true }).trim();

test('selection: loopback + Tailscale; LAN only with the switch; never wildcard', () => {
  const addrs = "'192.168.1.20','100.101.102.103','10.0.0.5','172.20.1.1','8.8.8.8','100.50.0.1','169.254.1.1'";
  assert.strictEqual(run(`(Select-PhoneBindAddress @(${addrs}) $false) -join ','`), '127.0.0.1', 'Tailscale is NOT bound directly (plain HTTP): it comes in through tailscale serve (HTTPS) from loopback');
  assert.strictEqual(run(`(Select-PhoneBindAddress @(${addrs}) $true) -join ','`), '127.0.0.1,192.168.1.20,10.0.0.5,172.20.1.1', 'LAN plain HTTP only with the LAN switch');
  assert.strictEqual(run('(Select-PhoneBindAddress @() $false) -join \',\''), '127.0.0.1');
  assert.strictEqual(run("Test-TailscaleIp '100.64.0.1'") + run("Test-TailscaleIp '100.127.255.255'") + run("Test-TailscaleIp '100.128.0.1'"), 'TrueTrueFalse');
});
test('prefixes use the exact addresses and the LAN switch comes from settings.json', () => {
  const f = path.join(require('os').tmpdir(), `pcm-phone-settings-${process.pid}.json`);
  try {
    fs.writeFileSync(f, '{"ui":{}}');
    assert.strictEqual(run(`(Get-PhoneBindPrefix 48778 '${f}' @('192.168.1.20','100.100.1.1')) -join ' '`), 'http://127.0.0.1:48778/');
    fs.writeFileSync(f, '{"ui":{"phone.lan":true}}');
    assert.strictEqual(run(`(Get-PhoneBindPrefix 48778 '${f}' @('192.168.1.20','100.100.1.1')) -join ' '`), 'http://127.0.0.1:48778/ http://192.168.1.20:48778/');
  } finally { fs.rmSync(f, { force: true }); }
});
test('no phone script reserves or binds all interfaces', () => {
  for (const f of ['phone-server.ps1', 'Setup-PhoneAccess.ps1', 'Pair-Phone.ps1', 'PhoneBind.ps1']) {
    const txt = fs.readFileSync(path.join(PHONE, f), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
    assert.ok(!/https?:\/\/(\+|\*):/.test(txt.replace(/netsh\.exe http delete urlacl url=http:\/\/\+:48778\//g, '')), f + ' binds all interfaces');
    assert.ok(!/0\.0\.0\.0/.test(txt), f);
  }
});

test('remote access is tailscale serve (HTTPS to 127.0.0.1), never funnel; LAN mode carries a plain-HTTP warning', () => {
  assert.strictEqual(run("(Get-TailscaleServeArgs 48778) -join ' '"), 'serve --bg --https=8443 http://127.0.0.1:48778');
  assert.ok(!/funnel/i.test(fs.readFileSync(path.join(PHONE, 'PhoneBind.ps1'), 'utf8').replace(/^\s*#.*$/gm, '').replace(/never Funnel/gi, '')), 'Funnel (public internet) must never be used');
  assert.match(run('Get-PhoneLanWarning'), /plain HTTP/);
  const pair = fs.readFileSync(path.join(PHONE, 'Pair-Phone.ps1'), 'utf8');
  assert.match(pair, /https:\/\/\$\{hostName\}/, 'the pairing URL is https via the tailnet name');
  assert.match(pair, /Get-PhoneLanWarning/, 'LAN pairing shows the warning');
  const srv = fs.readFileSync(path.join(PHONE, 'phone-server.ps1'), 'utf8');
  assert.match(srv, /Tailscale-User-Login/, 'serve-proxied requests are recognised');
  assert.match(srv, /WARNING: ' \+ \(Get-PhoneLanWarning\)/, 'LAN mode warns in the log');
  const setup = fs.readFileSync(path.join(PHONE, 'Setup-PhoneAccess.ps1'), 'utf8');
  assert.ok(!/New-NetFirewallRule -Name 'PCManagerPhoneTailscale'/.test(setup), 'no inbound tailnet-IP firewall rule any more');
});
