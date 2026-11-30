// Built by Hari - MIT License
// Settings: Appearance, Updates, AI, Privacy, Advanced, About.
import { t } from './t.js';
import { h, applyTheme, themePicker, accentPicker, toggle, choice, liveRegion, say, downloadControl, fmtBytes } from './core.js';
import { mountReport } from './report.js';

/**
 * mount(el, {api, onOpenWizard}) -> {destroy, select(tabId)}
 */
export function mount(el, { api, onOpenWizard }) {
  const root = h('div', { class: 'hu-root' });
  el.append(root);
  const live = liveRegion();
  const cleanups = [];
  let S = {}, tabIdx = 0, version = '';
  const TABS = ['appearance', 'updates', 'ai', 'privacy', 'advanced', 'about'];

  const save = async (patch) => { Object.assign(S, patch); await api.settings.set(patch); say(live, t('settings.saved')); };

  const sections = {
    appearance(p) {
      const name = h('input', { type: 'text', id: 'st-name', value: S.name || '', maxlength: '40', autocomplete: 'off' });
      name.addEventListener('change', () => save({ name: name.value.trim() }));
      p.append(h('label', { class: 'hu-field' }, h('span', {}, t('appearance.name')), name),
        themePicker(S.theme || 'system', (v) => { save({ theme: v }); applyTheme(v, S.accent); }),
        accentPicker(S.accent || 'blue', (v) => { save({ accent: v }); applyTheme(S.theme, v); }),
        toggle(t('appearance.builtBy'), S.showBuiltByHari !== false, (v) => save({ showBuiltByHari: v }), t('appearance.builtBy.hint')));
    },

    updates(p) {
      const status = h('div', { class: 'hu-muted', role: 'status', 'aria-live': 'polite' });
      const badge = h('div');
      const btn = h('button', { class: 'hu-btn', type: 'button', onclick: () => api.updates.check() }, t('updates.check'));
      const render = (u) => {
        badge.textContent = '';
        btn.disabled = u.state === 'checking' || u.state === 'paused';
        const txt = {
          idle: '', none: t('updates.upToDate'), checking: t('updates.checking'), error: t('updates.error'),
          downloading: t('updates.downloading', { version: u.version || '' }),
          paused: t('updates.paused'), ready: ''
        }[u.state] || '';
        if (u.state === 'ready') badge.append(h('span', { class: 'hu-badge' }, t('updates.ready')), h('p', { class: 'hu-hint' }, t('updates.ready.body', { version: u.version })));
        if (u.paused && u.state !== 'paused') badge.append(h('p', { class: 'hu-hint' }, t('updates.paused')));
        status.textContent = txt;
      };
      cleanups.push(api.updates.onChange(render));
      p.append(
        h('p', { class: 'hu-muted' }, t('updates.current', { version })),
        choice('channel', t('updates.channel'), [
          { value: 'stable', label: t('updates.channel.stable'), hint: t('updates.channel.stable.hint') },
          { value: 'beta', label: t('updates.channel.beta'), hint: t('updates.channel.beta.hint') }
        ], S.channel || 'stable', (v) => save({ channel: v })),
        h('div', { class: 'hu-actions' }, btn), status, badge, h('p', { class: 'hu-hint' }, t('updates.note')));
      api.updates.getState().then(render);
    },

    ai(p) {
      const body = h('div');
      p.append(h('p', { class: 'hu-hint' }, t('ai.neverAuto')), body);
      let flavor = S.aiFlavor || 'standard', picked = null, dl = null, catalog = null, st = null;
      const draw = () => {
        if (dl) { dl.destroy(); dl = null; }
        body.textContent = '';
        const installed = catalog && st && st.installedModelId && catalog.find((m) => m.id === st.installedModelId);
        body.append(h('p', { class: 'hu-label' }, installed ? t('ai.model.installed', { name: installed.name }) : t('ai.model.none')));
        body.append(choice('flavor', t('ai.flavor'), [
          { value: 'standard', label: t('ai.flavor.standard'), hint: t('ai.flavor.standard.hint') },
          { value: 'uncensored', label: t('ai.flavor.uncensored'), hint: t('ai.flavor.uncensored.hint') }
        ], flavor, (v) => { flavor = v; picked = null; save({ aiFlavor: v }); draw(); }));
        if (!catalog) { body.append(h('p', { class: 'hu-hint' }, t('ai.catalog.loading'))); return; }
        const list = catalog.filter((m) => m.flavor === flavor);
        if (!picked) picked = (list.find((m) => m.recommended) || list[0] || {}).id;
        if (!list.length) body.append(h('p', { class: 'hu-hint' }, t('ai.catalog.empty')));
        else body.append(choice('model', t('ai.catalog.label'), list.map((m) => ({
          value: m.id, label: m.name + (m.recommended ? ' - ' + t('ai.catalog.recommended') : ''),
          hint: `${m.blurb} ${fmtBytes(m.sizeBytes)}, ${t('ai.catalog.needsRam', { ram: m.minRamGb })}`
        })), picked, (v) => { picked = v; }));
        const active = st && st.downloading;
        if (list.length) {
          dl = downloadControl({ api, modelId: picked, onDone: async () => { await save({ aiModelId: picked }); st = await api.ai.status(); } });
          if (active && active.modelId) { picked = active.modelId; }
          const go = h('button', { class: 'hu-btn', type: 'button', onclick: () => { go.disabled = true; dl.start(); } }, t('ai.download'));
          body.append(h('div', { class: 'hu-actions' }, go), dl.el);
          if (active) { go.disabled = true; dl.start(); }
        }
        body.append(h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => onOpenWizard && onOpenWizard() }, t('ai.wizard'))));
        body.append(toggle(t('ai.voice'), !!S.voice, (v) => save({ voice: v }), t('ai.voice.hint')));
      };
      draw();
      Promise.all([api.ai.catalog(), api.ai.status()]).then(([c, s]) => { catalog = c; st = s; draw(); });
    },

    privacy(p) {
      const pairOut = h('div', { role: 'status', 'aria-live': 'polite' });
      const pairBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => {
        pairOut.textContent = '';
        try {
          const r = await api.sync.pair();
          pairOut.append(h('p', { class: 'hu-label' }, t('privacy.sync.pairing')), h('p', { style: 'font:700 22px var(--hu-mono);letter-spacing:.15em' }, r.code), h('p', { class: 'hu-hint' }, t('privacy.sync.pairHint')));
        } catch (e) { pairOut.append(h('p', { class: 'hu-bad' }, t('privacy.sync.pairFail', { error: e.message }))); }
      } }, t('privacy.sync.pair'));
      pairBtn.hidden = !S.deviceSync;
      p.append(
        h('div', { class: 'hu-callout hu-info' }, h('strong', {}, t('privacy.local.title')), h('p', { style: 'margin:4px 0 0' }, t('privacy.local.body'))),
        toggle(t('privacy.phone'), !!S.phoneCompanion, (v) => save({ phoneCompanion: v }), t('privacy.phone.hint')),
        toggle(t('privacy.sync'), !!S.deviceSync, (v) => { save({ deviceSync: v }); pairBtn.hidden = !v; if (!v) pairOut.textContent = ''; }, t('privacy.sync.hint')),
        h('div', { class: 'hu-actions' }, pairBtn), pairOut);
    },

    advanced(p) {
      mountReport(p, api);
      if (S.setByHariUnlocked) {
        p.append(h('hr', { style: 'border:0;border-top:1px solid var(--hu-line);margin:16px 0' }),
          toggle(t('advanced.setByHari'), !!S.setByHari, (v) => save({ setByHari: v }), t('advanced.setByHari.hint')));
      }
    },

    about(p) {
      let taps = 0, timer;
      const note = h('div', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
      const ver = h('button', { class: 'hu-ver', type: 'button', onclick: async () => {
        clearTimeout(timer); timer = setTimeout(() => { taps = 0; note.textContent = ''; }, 2500);
        taps++;
        if (S.setByHariUnlocked) return;
        if (taps >= 5) {
          taps = 0; await save({ setByHariUnlocked: true }); note.textContent = t('advanced.unlocked');
        } else if (taps >= 2) note.textContent = t('about.taps', { n: 5 - taps });
      } }, t('about.version', { version }));
      p.append(h('p', { class: 'hu-label' }, t('app.name')), h('p', {}, ver), note,
        h('p', {}, t('about.body')), h('p', { class: 'hu-pill' }, t('about.builtBy')));
    }
  };

  async function render() {
    root.textContent = '';
    const tabs = h('div', { class: 'hu-tabs', role: 'tablist', 'aria-label': t('settings.nav'), 'aria-orientation': 'vertical' });
    const pane = h('div', { class: 'hu-card hu-pane', role: 'tabpanel', tabindex: '0' });
    TABS.forEach((id, i) => {
      const b = h('button', { class: 'hu-tab', role: 'tab', id: 'tab-' + id, type: 'button', 'aria-selected': String(i === tabIdx), tabindex: i === tabIdx ? '0' : '-1', 'aria-controls': 'pane' }, t('settings.tab.' + id));
      b.addEventListener('click', () => { tabIdx = i; render().then(() => root.querySelector('#tab-' + id).focus()); });
      tabs.append(b);
    });
    tabs.addEventListener('keydown', (e) => {
      const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
      if (e.key === 'Home' || e.key === 'End' || keys[e.key]) {
        e.preventDefault();
        tabIdx = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (tabIdx + keys[e.key] + TABS.length) % TABS.length;
        render().then(() => root.querySelector('#tab-' + TABS[tabIdx]).focus());
      }
    });
    pane.id = 'pane'; pane.setAttribute('aria-labelledby', 'tab-' + TABS[tabIdx]);
    cleanups.splice(0).forEach((f) => f());
    pane.append(h('h1', {}, t('settings.tab.' + TABS[tabIdx])));
    sections[TABS[tabIdx]](pane);
    const footer = S.showBuiltByHari !== false ? h('div', { class: 'hu-footer' }, t('app.builtBy')) : null;
    root.append(h('div', { class: 'hu-settings' }, tabs, h('div', {}, pane, footer)), live);
  }

  Promise.all([api.settings.get(), api.app.info()]).then(([s, info]) => {
    S = s; version = info.version; applyTheme(S.theme || 'system', S.accent || 'blue'); render();
  });
  return { destroy() { cleanups.splice(0).forEach((f) => f()); root.remove(); }, select(id) { tabIdx = Math.max(0, TABS.indexOf(id)); render(); } };
}
