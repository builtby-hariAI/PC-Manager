// Built by Hari - MIT License
'use strict';
// Thin, read-only wrapper over the tailscale CLI: `tailscale ip -4` and `tailscale whois --json <ip>`. The runner is injectable (tests).
const { execFile } = require('child_process');
const fs = require('fs');

const CANDIDATES = ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];
function defaultRun(args) {
  const bin = CANDIDATES.find((c, i) => i === 0 || fs.existsSync(c));
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 4000, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => (e ? reject(e) : resolve(String(out))));
  });
}
const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const valid4 = (s) => { const m = V4.exec(s || ''); return !!m && m.slice(1).every((x) => +x <= 255); };
// Tailscale hands out addresses in 100.64.0.0/10 (CGNAT). Anything else is refused as a bind address.
const isTailnetIp = (s) => { if (!valid4(s)) return false; const [a, b] = s.split('.').map(Number); return a === 100 && b >= 64 && b <= 127; };

function create(run = defaultRun) {
  const cache = new Map();   // ip -> { at, v }
  return {
    // the PC's own Tailscale IPv4, or null when Tailscale is down / not installed / not logged in
    async ip4() { try { const ip = String(await run(['ip', '-4'])).trim().split(/\s+/)[0]; return valid4(ip) ? ip : null; } catch { return null; } },
    // { user, login, id, fqdn, name, tagged, shared } for a peer IP, or null if unknown. Cached 60 s.
    //   id     = Node.StableID (falls back to Node.ID): stable for the device and assigned by the control plane, so a peer cannot choose it
    //   login  = UserProfile.LoginName, lower-case; shared = the node was shared INTO this tailnet from another one (Node.Sharer). name is display only.
    async whois(ip, now = Date.now()) {
      const c = cache.get(ip);
      if (c && now - c.at < 60000) return c.v;
      let v = null;
      try {
        const j = JSON.parse(await run(['whois', '--json', ip]));
        const node = (j && j.Node) || {}, prof = (j && j.UserProfile) || {};
        const user = prof.ID != null ? String(prof.ID) : node.User != null ? String(node.User) : null;
        const full = String(node.ComputedName || node.Name || '').replace(/\.$/, '');
        const id = node.StableID ? String(node.StableID) : node.ID != null ? String(node.ID) : null;
        v = {
          user, id, fqdn: full.toLowerCase(), login: prof.LoginName ? String(prof.LoginName).toLowerCase() : null,
          name: full.split('.')[0].toLowerCase(), tagged: Array.isArray(node.Tags) && node.Tags.length > 0,
          shared: node.Sharer != null && node.Sharer !== 0 && node.Sharer !== '',
        };
      } catch { v = null; }
      if (cache.size > 200) cache.clear();
      cache.set(ip, { at: now, v });
      return v;
    },
  };
}
module.exports = { create, isTailnetIp, valid4 };
