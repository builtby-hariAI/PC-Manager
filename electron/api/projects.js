// Built by Hari - MIT License
'use strict';
// GET /api/projects (dev project list) and POST /api/launch-project {id} (open one in VS Code).
// Roots: <dev>/Playground and <dev>/Personal. The client only ever sends an id; paths stay in this process.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const platform = require('../platform');
const { cached, isoLocal } = require('./common');

const MARKERS = { 'package.json': 'JavaScript', 'tsconfig.json': 'TypeScript', 'pyproject.toml': 'Python', 'requirements.txt': 'Python', 'Cargo.toml': 'Rust', 'go.mod': 'Go', 'pom.xml': 'Java', 'build.gradle': 'Java', 'CMakeLists.txt': 'C/C++', Gemfile: 'Ruby', 'composer.json': 'PHP', 'pubspec.yaml': 'Dart' };
const EXT_LANG = { '.py': 'Python', '.js': 'JavaScript', '.ts': 'TypeScript', '.html': 'HTML', '.cs': 'C#', '.cpp': 'C/C++', '.c': 'C/C++', '.rs': 'Rust', '.go': 'Go', '.java': 'Java', '.r': 'R', '.ps1': 'PowerShell', '.ipynb': 'Jupyter', '.lua': 'Lua', '.gd': 'GDScript' };

let idMap = new Map();
const idOf = (p) => crypto.createHash('sha256').update(p.toLowerCase()).digest('hex').slice(0, 12);

const dirs = async (p) => { try { return (await fs.promises.readdir(p, { withFileTypes: true })).filter((e) => e.isDirectory()); } catch { return []; } };
const files = async (p) => { try { return (await fs.promises.readdir(p, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name); } catch { return []; } };
const exists = (p) => fs.promises.access(p).then(() => true, () => false);

function gitDirty(dir) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=NUL', '-c', 'protocol.file.allow=never', '-C', dir, 'status', '--porcelain'],
      { timeout: 4000, windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
      (err, out) => resolve(err ? null : String(out).trim().length > 0));
  });
}

async function scan(devDir) {
  const out = []; const map = new Map();
  for (const root of ['Playground', 'Personal'].map((n) => path.join(devDir, n))) {
    const cands = (await dirs(root)).filter((d) => !d.name.startsWith('.')).map((d) => path.join(root, d.name));
    const more = [];
    for (const c of cands) if (!(await exists(path.join(c, '.git')))) for (const s of await dirs(c)) if (await exists(path.join(c, s.name, '.git'))) more.push(path.join(c, s.name));
    for (const dir of [...cands, ...more]) {
      const names = await files(dir);
      const isGit = await exists(path.join(dir, '.git'));
      let lang = null;
      for (const n of names) if (MARKERS[n]) { lang = MARKERS[n]; break; }
      if (!lang) {
        const tally = {};
        for (const n of names) { const l = EXT_LANG[path.extname(n).toLowerCase()]; if (l) tally[l] = (tally[l] || 0) + 1; }
        lang = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
        lang = lang ? lang[0] : null;
      }
      if (!isGit && !lang && names.length === 0) continue;
      if (more.includes(dir) && !isGit) continue;
      let branch = null, dirty = null;
      if (isGit) {
        try { const head = fs.readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8').trim(); const m = /^ref: refs\/heads\/(.+)$/.exec(head); branch = m ? m[1] : 'detached'; } catch { /* worktree/submodule: no HEAD file here */ }
        dirty = await gitDirty(dir);
      }
      let last = 0;
      for (const n of names) { try { last = Math.max(last, fs.statSync(path.join(dir, n)).mtimeMs); } catch { /* gone */ } }
      try { last = Math.max(last, fs.statSync(dir).mtimeMs); } catch { /* gone */ }
      const id = idOf(dir);
      map.set(id, dir);
      out.push({ id, name: path.basename(dir), group: path.basename(path.dirname(dir)), lastModified: isoLocal(new Date(last)), lang, git: isGit, branch, dirty });
    }
  }
  idMap = map;
  return out.sort((a, b) => b.lastModified.localeCompare(a.lastModified));
}

const projects = async () => ({ ok: true, projects: await cached('projects|' + platform.devDir(), 60000, () => scan(platform.devDir())) });

function vscode() {
  const c = [process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe')].filter(Boolean);
  return c.find((p) => fs.existsSync(p)) || null;
}

async function launchProject(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id)) return { ok: false, message: 'Bad id', code: 400 };
  if (!idMap.has(id)) await projects();
  if (!idMap.has(id)) return { ok: false, message: 'Unknown project.', code: 404 };
  const p = idMap.get(id), code = vscode();
  if (!code) return { ok: false, message: 'VS Code is not installed.' };
  const c = spawn(code, [p], { detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref();
  return { ok: true, message: `Opening ${path.basename(p)} in VS Code...` };
}

module.exports = { projects, launchProject, scan, idOf };
