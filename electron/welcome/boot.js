// Built by Hari - MIT License
// Page glue for the first-run welcome: configures the kit UI firstrun module for PC Manager (no AI plugin), gives it a tiny api
// over the app's own /api/settings, and shows Hari's note afterwards when "Set up by Hari" mode is on. Nothing leaves this PC.
import { loadLocale, addStrings, t } from '/welcome/kit/t.js';
import { configure } from '/welcome/kit/appconfig.js';
import { h } from '/welcome/kit/core.js';
import * as firstrun from '/welcome/kit/firstrun.js';

const token = document.querySelector('meta[name="hg-token"]').content;
const call = (method, url, body) => fetch(url, { method, headers: { 'X-HG-Token': token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }).then((r) => r.json());
const HARIAI_URL = 'https://github.com/builtby-hariAI/HariAI';

// kit theme names <-> the app's stored theme ('auto' | 'light' | 'dark')
const toKit = (v) => (v === 'light' || v === 'dark' ? v : 'system');
const toApp = (v) => (v === 'light' || v === 'dark' ? v : 'auto');
const mirror = (v) => { try { if (v === 'light' || v === 'dark') localStorage.setItem('hg-theme-v2', v); else localStorage.removeItem('hg-theme-v2'); } catch { /* storage off: the app follows the system */ } };

const api = {
  settings: {
    async get() {
      const r = await call('GET', '/api/settings'); const s = (r && r.settings) || {}; const ui = s.ui || {};
      let theme = toKit(s.theme); try { const l = localStorage.getItem('hg-theme-v2'); if (l === 'light' || l === 'dark') theme = l; } catch { /* none */ }
      return { name: ui['ui.name'] || '', theme, firstRunDone: ui['ui.firstRunDone'] === true };
    },
    async set(p) {
      const body = { ui: {} };
      if ('name' in p) body.ui['ui.name'] = String(p.name || '').slice(0, 40);
      if ('theme' in p) { body.theme = toApp(p.theme); mirror(p.theme); }
      if ('firstRunDone' in p) body.ui['ui.firstRunDone'] = p.firstRunDone === true;
      await call('POST', '/api/settings', body);
    },
  },
};

await loadLocale('/welcome/kit-en.json');
addStrings(await fetch('/welcome/en.json').then((r) => r.json()));
configure({
  appName: 'PC Manager', repo: 'builtby-hariAI/PC-Manager', features: { setByHari: true }, ai: null,
  tour: [1, 2, 3, 4].map((i) => ({ title: t(`welcome.tour.${i}.title`), body: t(`welcome.tour.${i}.body`) })),
});

const stage = document.getElementById('stage');
const go = () => { location.href = '/home'; };

function showNote(note) {
  stage.textContent = '';
  stage.append(h('div', { class: 'hu-root' }, h('section', { class: 'hu-card hu-wrap', 'aria-labelledby': 'n-h' },
    h('h2', { id: 'n-h', tabindex: '-1' }, t('welcome.note.title')),
    h('p', { class: 'pcm-note' }, note),
    h('div', { class: 'hu-actions hu-end' }, h('button', { class: 'hu-btn', type: 'button', onclick: go }, t('common.done'))))));
  stage.querySelector('h2').focus();
}

// The optional HariAI link goes on the last card only (HariAI is a separate app; this app has no AI card).
new MutationObserver(() => {
  const card = stage.querySelector('.hu-card');
  const head = card && card.querySelector('h2');
  if (!head || card.querySelector('.pcm-get') || head.textContent !== t('firstrun.done.title')) return;
  card.insertBefore(h('p', { class: 'pcm-get' }, t('welcome.getAi.lead') + ' ', h('a', { href: HARIAI_URL, target: '_blank', rel: 'noopener' }, t('welcome.getAi.link'))), card.querySelector('.hu-actions'));
}).observe(stage, { childList: true, subtree: true });

firstrun.mount(stage, {
  api,
  onDone: async () => {
    let note = ''; try { const r = await call('GET', '/welcome/note'); note = (r && r.note) || ''; } catch { /* no note */ }
    if (note) showNote(note); else go();
  },
});
