// Built by Hari - MIT License
// Small "Update ready" badge for the shell's header/footer. Click opens Settings > Updates via onClick.
import { t } from './t.js';
import { h } from './core.js';

/** mount(el, {api, onClick}) -> {destroy}. Shown only when an update is downloaded and waiting. */
export function mount(el, { api, onClick }) {
  const b = h('button', { class: 'hu-badge', type: 'button', hidden: true, onclick: () => onClick && onClick() });
  el.append(b);
  const off = api.updates.onChange((u) => {
    b.hidden = u.state !== 'ready';
    b.textContent = t('updates.ready') + (u.version ? ' ' + u.version : '');
    b.title = t('updates.ready.body', { version: u.version || '' });
  });
  api.updates.getState().then((u) => { b.hidden = u.state !== 'ready'; b.textContent = t('updates.ready') + (u.version ? ' ' + u.version : ''); });
  return { destroy() { off(); b.remove(); } };
}
