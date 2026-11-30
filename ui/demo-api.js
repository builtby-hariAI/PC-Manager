// Built by Hari - MIT License
// Fake api for the browser demo (ui/demo.html). Implements the interface in API.md with timers.
export function createFakeApi(opts = {}) {
  const flags = { gameMode: false, failTest: false, ...opts };
  const settings = { name: '', theme: 'system', accent: 'blue', showBuiltByHari: true, channel: 'stable', aiFlavor: 'standard', voice: false, phoneCompanion: false, deviceSync: false, setByHari: false, setByHariUnlocked: false };
  const upd = new Set(), prog = new Set();
  let ustate = { state: 'idle', version: '1.4.0' }, installed = null, timer = null, got = {};
  const emitU = (s) => { ustate = { ...ustate, ...s }; upd.forEach((f) => f(ustate)); };
  const catalog = [
    { id: 'qwen-3b', name: 'Small and quick (3B)', flavor: 'standard', sizeBytes: 2.0e9, minRamGb: 8, blurb: 'Fast on any PC.', recommended: true },
    { id: 'llama-8b', name: 'Balanced (8B)', flavor: 'standard', sizeBytes: 4.9e9, minRamGb: 16, blurb: 'Better answers.' },
    { id: 'abl-3b', name: 'Small and quick, uncensored (3B)', flavor: 'uncensored', sizeBytes: 2.0e9, minRamGb: 8, blurb: 'Fewer refusals.', recommended: true },
    { id: 'abl-8b', name: 'Balanced, uncensored (8B)', flavor: 'uncensored', sizeBytes: 4.9e9, minRamGb: 16, blurb: 'Fewer refusals, better answers.' }
  ];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const emitP = (p) => prog.forEach((f) => f(p));
  return {
    flags,
    app: { info: async () => ({ version: '1.4.0', platform: 'win32', arch: 'x64', ramGb: 16 }), openExternal: async (u) => { console.log('openExternal', u); window.__lastOpened = u; }, copyText: async (s) => { window.__lastCopied = s; try { await navigator.clipboard.writeText(s); } catch (e) { /* ignore */ } } },
    settings: { get: async () => ({ ...settings }), set: async (p) => { Object.assign(settings, p); } },
    updates: {
      getState: async () => ({ ...ustate }),
      check: async () => { if (flags.gameMode) return emitU({ state: 'paused' }); emitU({ state: 'checking' }); await wait(900); emitU({ state: 'downloading', version: '1.4.1' }); await wait(1200); emitU({ state: 'ready', version: '1.4.1' }); },
      onChange(cb) { upd.add(cb); return () => upd.delete(cb); }
    },
    ai: {
      catalog: async () => { await wait(300); return catalog; },
      status: async () => ({ installedModelId: installed, downloading: null }),
      checkSystem: async () => { await wait(700); return { gpu: { name: 'NVIDIA RTX 3060', vramGb: 12 }, ramGb: 16, diskFreeGb: 220, ollama: { found: true, path: 'C:\\AI\\ollama\\ollama.exe' } }; },
      recommend: async (flavor) => ({ modelId: flavor === 'uncensored' ? 'abl-3b' : 'qwen-3b', reason: '16 GB memory and a 12 GB GPU run a small model smoothly.' }),
      download(id) {
        const m = catalog.find((c) => c.id === id); clearInterval(timer);
        return new Promise((resolve) => {
          got[id] = got[id] || 0;
          timer = setInterval(() => {
            if (flags.gameMode) return emitP({ modelId: id, state: 'waiting', received: got[id], total: m.sizeBytes });
            got[id] = Math.min(m.sizeBytes, got[id] + m.sizeBytes * 0.04);
            const done = got[id] >= m.sizeBytes;
            emitP({ modelId: id, state: done ? 'done' : 'downloading', received: got[id], total: m.sizeBytes });
            if (done) { clearInterval(timer); installed = id; resolve(); }
          }, 150);
          flags._resolve = resolve;
        });
      },
      cancel: async () => { clearInterval(timer); const id = Object.keys(got).pop(); const m = catalog.find((c) => c.id === id); emitP({ modelId: id, state: 'paused', received: got[id], total: m.sizeBytes }); },
      onProgress(cb) { prog.add(cb); return () => prog.delete(cb); },
      quickTest: async () => { await wait(1200); return flags.failTest ? { ok: false, error: 'connection refused 127.0.0.1:11434' } : { ok: true, reply: 'Four.', ms: 1400 }; },
      voiceTest: async () => { await wait(1000); return { ok: true }; }
    },
    sync: { pair: async () => { await wait(300); return { code: '482 913' }; } },
    report: { collect: async () => ({ version: '1.4.0', channel: settings.channel, platform: 'win32', arch: 'x64', ramGb: 16, gameMode: flags.gameMode, model: installed, recentLog: '12:00:01 started\n12:00:05 sensors ok' }) },
    diagnostics: { save: async () => ({ path: 'C:\\Users\\you\\AppData\\Roaming\\HariAI\\diagnostics-demo.txt' }) }
  };
}
