// Built by Hari - MIT License
// Page glue for the first run: the one-screen welcome (a new install, once), then the tour. Configures the kit UI firstrun module for PC Manager (no AI plugin), gives it a tiny api
// over the app's own /api/settings, and shows Hari's note afterwards when "Set up by Hari" mode is on. Nothing leaves this PC.
import { loadLocale, addStrings, t } from '/welcome/kit/t.js';
import { configure } from '/welcome/kit/appconfig.js';
import { h } from '/welcome/kit/core.js';
import * as firstrun from '/welcome/kit/firstrun.js';
import * as sensorStep from '/welcome/sensor-step.js';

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
      return { name: ui['ui.name'] || '', theme, firstRunDone: ui['ui.firstRunDone'] === true, welcomed: ui['ui.welcomed'], greetName: ui['ui.greetName'] || '' };
    },
    async set(p) {
      const body = { ui: {} };
      if ('name' in p) body.ui['ui.name'] = String(p.name || '').slice(0, 40);
      if ('greetName' in p) body.ui['ui.greetName'] = String(p.greetName || '').replace(/\s+/g, ' ').trim().slice(0, 24);
      if ('theme' in p) { body.theme = toApp(p.theme); mirror(p.theme); }
      if ('firstRunDone' in p) body.ui['ui.firstRunDone'] = p.firstRunDone === true;
      if ('welcomed' in p) body.ui['ui.welcomed'] = p.welcomed === true;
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
// The tour ends on the full dashboard (the default start view): the normal switch path also resizes the window and remembers ui.startView.
const go = () => { const f = () => { location.href = '/'; }; try { if (window.pcm && window.pcm.openFull) { Promise.resolve(window.pcm.openFull('/')).then((ok) => { if (!ok) f(); }, f); return; } } catch { /* fall through */ } f(); };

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

// People who installed from Setup.exe have no sensor task: offer the one-prompt set-up once, after the welcome (skippable). Nothing is asked when sensors already work.
const offerSensors = async (after) => {
  let d = null; try { d = await call('GET', '/api/sensors/setup'); } catch { /* no offer */ }
  if (sensorStep.shouldOffer(d)) sensorStep.mount(document, stage, { call, onDone: () => { stage.textContent = ''; after(); } }); else after();
};

const tour = () => firstrun.mount(stage, {
  api,
  onDone: async () => {
    let note = ''; try { const r = await call('GET', '/welcome/note'); note = (r && r.note) || ''; } catch { /* no note */ }
    if (note) showNote(note); else go();
  },
});

/** The first line. With a name it greets by name; never a built-in name. */
const giftTitle = (name) => { const n = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 40); return n ? t('welcome.gift.title.named', { name: n }) : t('welcome.gift.title'); };

// The welcome: the first thing a new person sees, once. One calm screen: the app's mark, two short lines, one button.
// Continue, Enter or Esc move on to the tour; nothing is asked and nothing is switched on here.
function showGift(s) {
  const title = h('h1', { class: 'wl-title', id: 'wl-h', tabindex: '-1' }, giftTitle(s.name || s.greetName));
  let done = false;
  const next = async () => {
    if (done) return; done = true;
    document.removeEventListener('keydown', onKey);
    const typed = nameBox.value.replace(/\s+/g, ' ').trim().slice(0, 24);
    try { await api.settings.set({ welcomed: true, greetName: typed, ...(typed ? { name: typed } : {}) }); } catch { /* shown again next time: harmless */ }
    stage.textContent = ''; offerSensors(tour);
  };
  const nameBox = h('input', { class: 'wl-name', id: 'wl-name', type: 'text', maxlength: '24', autocomplete: 'off', spellcheck: 'false', value: s.greetName || s.name || '' });
  nameBox.addEventListener('input', () => { title.textContent = giftTitle(nameBox.value); });
  const onKey = (e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.target === document.body || e.target === nameBox))) { e.preventDefault(); next(); } };
  const btn = h('button', { class: 'btn lg wl-go', type: 'button', onclick: next }, t('welcome.gift.go'));
  stage.append(h('section', { class: 'wl-root', 'aria-labelledby': 'wl-h' },
    h('div', { class: 'wl-face', 'aria-hidden': 'true' }, h('img', { class: 'wl-mark', src: '/chrome/icon-256.png', alt: '', width: '128', height: '128' })),
    h('div', { class: 'wl-text' }, title, h('p', { class: 'wl-lead' }, t('welcome.gift.lead'))),
    h('div', { class: 'wl-ask' }, h('label', { class: 'wl-ask-l', for: 'wl-name' }, t('welcome.gift.ask')), nameBox),
    h('div', { class: 'wl-actions' }, btn, h('p', { class: 'wl-hint' }, t('welcome.gift.hint'))),
    h('p', { class: 'wl-foot' }, t('welcome.gift.foot'))));
  // nothing saved yet: offer the name from %LOCALAPPDATA%\HariApps\welcome.json (the USB installer), else the Windows account name, when it reads like a person's name
  if (!(s.name || s.greetName)) call('GET', '/welcome/prefill').then((r) => { if (r && r.name && !done && !nameBox.value) { nameBox.value = r.name; title.textContent = giftTitle(r.name); } }).catch(() => {});
  document.addEventListener('keydown', onKey);
  nameBox.focus({ preventScroll: true });
}

let first = {}; try { first = await api.settings.get(); } catch { /* no settings: straight to the tour */ }
if (first.welcomed === false && !first.firstRunDone) showGift(first); else tour();
