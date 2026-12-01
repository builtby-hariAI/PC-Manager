// DOM tests for the paged Settings: keyboard, focus order and ARIA (installer/payload/Tools/gift-modules/settings.js).
// jsdom has no layout, so the few size reads the pager makes are stubbed with fixed numbers; the logic under test is real.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const MOD = path.join(__dirname, '../../installer/payload/Tools/gift-modules');
const src = f => fs.readFileSync(path.join(MOD, f), 'utf8');

function boot() {
  const dom = new JSDOM('<!doctype html><html data-theme="light"><body><main><div id="box"></div></main></body></html>', { url: 'http://localhost/#home', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.defineProperty(w, 'innerHeight', { value: 760, configurable: true });
  const P = w.Element.prototype;
  const gone = el => !el.isConnected || !!el.closest('[hidden]') || w.getComputedStyle(el).display === 'none' || w.getComputedStyle(el).visibility === 'hidden' || !!el.closest('.hg-settings[style*="display: none"]');
  P.getClientRects = function () { return gone(this) ? [] : [{ width: 100, height: 40 }]; };
  P.getBoundingClientRect = function () { return { top: 0, left: 0, right: 800, bottom: 400, width: 800, height: 400, x: 0, y: 0 }; };
  Object.defineProperty(P, 'offsetHeight', { configurable: true, get() { return 90; } });
  w.scrollTo = () => {};
  w.eval(src('settings-pages.js'));
  w.eval(src('settings.js'));
  const nav = [];
  const ctx = {
    settings: { get() { return undefined; }, set() {}, onChange() { return () => {}; } },
    api: { get: () => new Promise(() => {}), post: () => new Promise(() => {}) }, // never answers: the helper is 'not running yet'
    navigate: id => { nav.push(id); w.location.hash = '#' + id; }, toast() {}
  };
  w.location.hash = '#settings';
  w.HGViews.settings.render(w.document.getElementById('box'), ctx);
  const key = (k, target) => { const e = new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); (target || w.document.body).dispatchEvent(e); return e; };
  return { w, doc: w.document, nav, key, done: () => { w.HGViews.settings.destroy(); w.close(); } };
}
const label = d => d.querySelector('.hg-settings-pagelabel').textContent;
const count = d => +/of (\d+)/.exec(label(d))[1];
const wait = ms => new Promise(r => setTimeout(r, ms));
const reachable = scope => [...scope.querySelectorAll('button,input,select,textarea,a[href],[tabindex]')]
  .filter(e => !e.disabled && e.tabIndex >= 0 && !e.closest('[hidden]') && e.getClientRects().length);

// pick a topic that really has more than one page in the stubbed layout
function multiPageTopic(env) {
  for (const t of env.doc.querySelectorAll('.hg-settings-tab')) {
    t.click();
    if (count(env.doc) > 1) return t.getAttribute('data-topic');
  }
  return null;
}

test('ARIA: tablist, tabs, tabpanel and a live "Page X of Y"', () => {
  const e = boot(), d = e.doc;
  const list = d.querySelector('[role="tablist"]');
  assert.ok(list && list.getAttribute('aria-label'));
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  assert.equal(tabs.length, 6, 'six sections in the left list');
  assert.equal(tabs.filter(t => t.getAttribute('aria-selected') === 'true').length, 1);
  const panel = d.querySelector('[role="tabpanel"]');
  assert.ok(panel && panel.id);
  for (const t of tabs) { assert.equal(t.getAttribute('aria-controls'), panel.id); assert.ok(t.id); }
  const sel = tabs.find(t => t.getAttribute('aria-selected') === 'true');
  assert.equal(panel.getAttribute('aria-labelledby'), sel.id);
  assert.equal(sel.tabIndex, 0);
  assert.ok(tabs.filter(t => t !== sel).every(t => t.tabIndex === -1), 'roving tabindex: one tab stop');
  const lab = d.querySelector('.hg-settings-pagelabel');
  assert.equal(lab.getAttribute('aria-live'), 'polite');
  assert.equal(lab.getAttribute('aria-atomic'), 'true');
  assert.match(lab.textContent, /^Page \d+ of \d+$/);
  const other = tabs.find(t => t !== sel); other.click();
  assert.equal(other.getAttribute('aria-selected'), 'true');
  assert.equal(sel.getAttribute('aria-selected'), 'false');
  assert.equal(panel.getAttribute('aria-labelledby'), other.id);
  e.done();
});

test('the page label follows the page', () => {
  const e = boot(), d = e.doc;
  assert.ok(multiPageTopic(e), 'a topic with several pages exists in the test layout');
  const n = count(d);
  assert.equal(label(d), 'Page 1 of ' + n);
  e.key('ArrowRight');
  assert.equal(label(d), 'Page 2 of ' + n);
  e.key('ArrowLeft'); e.key('ArrowLeft');
  assert.equal(label(d), 'Page 1 of ' + n, 'cannot go before page 1');
  e.done();
});

test('tab order: tabs, then the page controls, then Previous/Next; nothing hidden or off-page is reachable', () => {
  const e = boot(), d = e.doc;
  multiPageTopic(e);
  const root = d.querySelector('.hg-settings');
  const order = reachable(root);
  const pos = el => order.indexOf(el);
  const tab = d.querySelector('.hg-settings-tab[aria-selected="true"]');
  const [prev, next] = d.querySelectorAll('.hg-settings-pgbtn');
  assert.equal(pos(tab), 0, 'the selected tab is the first stop');
  assert.equal(order.filter(x => x.matches('.hg-settings-tab')).length, 1, 'only one tab stop');
  const pageCtl = order.filter(x => x.closest('.hg-settings-page'));
  assert.ok(pageCtl.length > 0);
  assert.ok(pageCtl.every(x => pos(x) > pos(tab)));
  assert.ok(prev.disabled, 'Previous is off on page 1 and so not a stop');
  assert.ok(pos(next) > Math.max(...pageCtl.map(pos)), 'Next comes after every page control');
  assert.equal(order.filter(x => x.matches('.hg-settings-dot-btn')).length, 0, 'page dots are not extra tab stops');
  assert.equal(order.filter(x => x.closest('.hg-settings-measure,.hg-settings-src')).length, 0);
  assert.equal(order[order.length - 1], next, 'the last stop is Next, so Tab leaves Settings and is never trapped');
  e.done();
});

test('on the last page Next is off, so Previous is the final stop', () => {
  const e = boot(), d = e.doc;
  multiPageTopic(e);
  for (let i = 1, n = count(d); i < n; i++) e.key('ArrowRight');
  const [prev, next] = d.querySelectorAll('.hg-settings-pgbtn');
  assert.ok(next.disabled && !prev.disabled);
  const order = reachable(d.querySelector('.hg-settings'));
  assert.equal(order[order.length - 1], prev);
  e.done();
});

test('changing page moves focus to the first control on the new page', () => {
  const e = boot(), d = e.doc;
  multiPageTopic(e);
  const next = d.querySelectorAll('.hg-settings-pgbtn')[1];
  next.focus(); next.click();
  assert.match(label(d), /^Page 2 /);
  const first = reachable(d.querySelector('.hg-settings-page'))[0];
  assert.ok(first);
  assert.equal(d.activeElement, first);
  d.querySelectorAll('.hg-settings-pgbtn')[0].click();
  assert.match(label(d), /^Page 1 /);
  assert.equal(d.activeElement, reachable(d.querySelector('.hg-settings-page'))[0]);
  e.done();
});

test('Left/Right flip pages and Up/Down change topic', () => {
  const e = boot(), d = e.doc;
  const t0 = multiPageTopic(e);
  const n = count(d);
  e.key('ArrowRight');
  assert.equal(label(d), 'Page 2 of ' + n);
  const ids = [...d.querySelectorAll('.hg-settings-tab')].map(t => t.getAttribute('data-topic'));
  const sel = () => d.querySelector('.hg-settings-tab[aria-selected="true"]').getAttribute('data-topic');
  const i = ids.indexOf(t0);
  e.key('ArrowDown');
  assert.equal(sel(), ids[(i + 1) % ids.length]);
  e.key('ArrowUp');
  assert.equal(sel(), t0);
  assert.match(label(d), /^Page 1 /, 'a new topic starts on its first page');
  e.done();
});

test('arrow keys do nothing while typing in a text box or a select', () => {
  const e = boot(), d = e.doc;
  multiPageTopic(e);
  const before = label(d), topic = d.querySelector('.hg-settings-tab[aria-selected="true"]').id;
  const host = d.querySelector('.hg-settings-page');
  const fields = ['input', 'textarea', 'select'].map(t => host.appendChild(d.createElement(t)));
  const num = host.appendChild(d.createElement('input')); num.type = 'number';
  for (const f of [...fields, num]) {
    for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      assert.equal(e.key(k, f).defaultPrevented, false, f.tagName + ' ' + k);
    }
  }
  assert.equal(label(d), before);
  assert.equal(d.querySelector('.hg-settings-tab[aria-selected="true"]').id, topic);
  e.done();
});

test('Escape closes Settings, returns to the page you came from and frees the page scroll', async () => {
  const e = boot(), d = e.doc;
  e.w.location.hash = '#stats'; await wait(30);
  e.w.location.hash = '#settings'; await wait(30);
  assert.ok(d.documentElement.classList.contains('hg-settings-lock'), 'the page behind is frozen while Settings shows');
  e.key('Escape');
  assert.ok(!d.documentElement.classList.contains('hg-settings-lock'), 'scroll is given back at once');
  assert.deepEqual(e.nav, ['stats']);
  assert.equal(e.w.location.hash, '#stats');
  e.done();
});

test('Escape on a directly opened Settings goes Home; keys are ignored while Settings is not showing', () => {
  const e = boot(), d = e.doc;
  e.key('Escape');
  assert.deepEqual(e.nav, ['home']);
  d.querySelector('.hg-settings').style.display = 'none'; // still mounted behind another page
  const before = label(d);
  e.key('ArrowRight'); e.key('Escape');
  assert.equal(label(d), before);
  assert.deepEqual(e.nav, ['home']);
  e.done();
});

test('Escape answers an open confirm box first and keeps Settings open', () => {
  const e = boot(), d = e.doc;
  let box = null;
  for (const t of d.querySelectorAll('.hg-settings-tab')) {
    t.click();
    for (let i = 0, n = count(d); i < n && !box; i++) { box = d.querySelector('.hg-settings-confirm'); if (!box) e.key('ArrowRight'); }
    if (box) break;
  }
  assert.ok(box, 'the phone confirm box is on a page');
  box.hidden = false;
  e.key('Escape');
  assert.equal(box.hidden, true);
  assert.deepEqual(e.nav, []);
  e.done();
});
