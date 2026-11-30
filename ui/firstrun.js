// Built by Hari - MIT License
// First run: name, theme + accent, 4-step tour, then "Set up HariAI's brain?" card.
import { t } from './t.js';
import { h, applyTheme, themePicker, accentPicker } from './core.js';

/**
 * mount(el, {api, onDone}) -> {destroy}
 * onDone({openWizard: boolean}) is called when the user finishes.
 */
export function mount(el, { api, onDone }) {
  const root = h('div', { class: 'hu-root' });
  el.append(root);
  const TOTAL = 6; // name, theme, 4 tour steps... brain card is the final screen
  const state = { step: 0, name: '', theme: 'system', accent: 'blue' };
  api.settings.get().then((s) => {
    state.theme = s.theme || 'system'; state.accent = s.accent || 'blue'; state.name = s.name || '';
    applyTheme(state.theme, state.accent); render();
  });

  const finish = async (openWizard) => {
    await api.settings.set({ name: state.name.trim(), theme: state.theme, accent: state.accent, firstRunDone: true });
    onDone && onDone({ openWizard });
  };

  function render() {
    root.textContent = '';
    const s = state.step;
    const card = h('section', { class: 'hu-card hu-wrap', 'aria-labelledby': 'fr-h' });
    const dots = h('div', { class: 'hu-dots', 'aria-hidden': 'true' });
    for (let i = 0; i < TOTAL + 1; i++) dots.append(h('i', { class: i <= s ? 'on' : '' }));
    card.append(dots, h('div', { class: 'hu-muted' }, t('common.stepOf', { n: s + 1, total: TOTAL + 1 })));
    const actions = h('div', { class: 'hu-actions hu-end' });
    const back = () => h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => { state.step--; render(); } }, t('common.back'));
    const next = (label = t('common.next')) => h('button', { class: 'hu-btn', type: 'button', onclick: () => { state.step++; render(); } }, label);
    let focus;

    if (s === 0) {
      const input = h('input', { type: 'text', id: 'fr-name', value: state.name, placeholder: t('firstrun.name.placeholder'), autocomplete: 'off', maxlength: '40' });
      input.addEventListener('input', () => { state.name = input.value; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { state.step++; render(); } });
      card.append(h('h1', { id: 'fr-h' }, t('firstrun.title')), h('h2', {}, t('firstrun.name.title')),
        h('p', { class: 'hu-hint' }, t('firstrun.name.hint')),
        h('label', { class: 'hu-field' }, h('span', {}, t('firstrun.name.label')), input));
      actions.append(next());
      focus = input;
    } else if (s === 1) {
      card.append(h('h2', { id: 'fr-h', tabindex: '-1' }, t('firstrun.theme.title')), h('p', { class: 'hu-hint' }, t('firstrun.theme.hint')),
        themePicker(state.theme, (v) => { state.theme = v; applyTheme(v, state.accent); }),
        accentPicker(state.accent, (v) => { state.accent = v; applyTheme(state.theme, v); }));
      actions.append(back(), next());
    } else if (s >= 2 && s <= 5) {
      const n = s - 1;
      const head = h('h2', { id: 'fr-h', tabindex: '-1' }, t(`firstrun.tour.${n}.title`));
      card.append(head, h('p', {}, t(`firstrun.tour.${n}.body`)));
      actions.append(back(), next());
      focus = head;
    } else {
      const head = h('h2', { id: 'fr-h', tabindex: '-1' }, t('firstrun.brain.title'));
      card.append(head, h('p', {}, state.name.trim() ? t('firstrun.hello', { name: state.name.trim() }) : ''),
        h('p', {}, t('firstrun.brain.body')),
        h('ul', { class: 'hu-list' }, [1, 2, 3].map((i) => h('li', {}, t('firstrun.brain.point' + i)))));
      actions.append(back(),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => finish(false) }, t('firstrun.brain.no')),
        h('button', { class: 'hu-btn', type: 'button', onclick: () => finish(true) }, t('firstrun.brain.yes')));
      focus = head;
    }
    card.append(actions);
    root.append(card, h('div', { class: 'hu-footer' }, t('app.builtBy')));
    (focus || card.querySelector('h2')).focus();
  }

  render();
  return { destroy() { root.remove(); } };
}
