// Built by Hari - MIT License
import { loadLocale } from './t.js';
import { applyTheme } from './core.js';
import { createFakeApi } from './demo-api.js';
import * as firstrun from './firstrun.js';
import * as settings from './settings.js';
import * as wizard from './wizard.js';
import * as badge from './updatebadge.js';

await loadLocale('../locales/en.json');
applyTheme('system', 'blue');
const api = createFakeApi();
const stage = document.getElementById('stage');
let cur = null;

function show(name) {
  if (cur) cur.destroy();
  stage.textContent = '';
  const done = () => show('settings');
  if (name === 'firstrun') cur = firstrun.mount(stage, { api, onDone: (r) => show(r.openWizard ? 'wizard' : 'settings') });
  else if (name === 'wizard') cur = wizard.mount(stage, { api, onDone: done });
  else cur = settings.mount(stage, { api, onOpenWizard: () => show('wizard') });
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));
document.getElementById('gm').addEventListener('change', (e) => { api.flags.gameMode = e.target.checked; });
document.getElementById('fail').addEventListener('change', (e) => { api.flags.failTest = e.target.checked; });
badge.mount(document.getElementById('badge'), { api, onClick: () => show('settings') });
window.__api = api;
show(new URLSearchParams(location.search).get('m') || 'firstrun');
