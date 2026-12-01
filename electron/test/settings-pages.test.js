// Tests for the paged Settings: paging maths, keyboard map and topic coverage
// (installer/payload/Tools/gift-modules/settings-pages.js, settings.js, customize.js, electron/page.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const MOD = path.join(__dirname, '../../installer/payload/Tools/gift-modules');
const P = require(path.join(MOD, 'settings-pages.js'));
const read = (f) => fs.readFileSync(f, 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));

const u = (h, card, first, extra = {}) => ({ h, card, first, chrome: 0, cont: 0, ...extra });

test('no units gives no pages', () => {
  assert.deepEqual(P.paginate([], 500, 0), []);
  assert.deepEqual(P.paginate(undefined, 500, 0), []);
});

test('everything fits on one page when it is short enough', () => {
  const units = [u(100, 0, true), u(100, 0, false), u(100, 0, false)];
  assert.deepEqual(P.paginate(units, 300, 0), [[0, 1, 2]]);
});

test('splits into pages by height, in order, nothing lost or repeated', () => {
  const units = [u(100, 0, true), u(100, 0, false), u(100, 0, false), u(100, 0, false), u(100, 0, false)];
  const pages = P.paginate(units, 250, 0);
  assert.deepEqual(pages, [[0, 1], [2, 3], [4]]);
  assert.deepEqual(pages.flat(), [0, 1, 2, 3, 4]);
});

test('a page may be filled exactly to the limit', () => {
  const units = [u(100, 0, true), u(100, 0, false), u(100, 0, false)];
  assert.deepEqual(P.paginate(units, 200, 0), [[0, 1], [2]]);
});

test('a unit taller than the panel still gets a page of its own', () => {
  const units = [u(80, 0, true), u(900, 0, false), u(80, 0, false)];
  const pages = P.paginate(units, 300, 0);
  assert.deepEqual(pages, [[0], [1], [2]]);
  assert.equal(P.overflows(units, pages, 300, 0), true);
});

test('overflows is false when every page fits', () => {
  const units = [u(100, 0, true), u(100, 0, false)];
  assert.equal(P.overflows(units, P.paginate(units, 250, 0), 250, 0), false);
});

test('card frame and gap count once per card on a page', () => {
  // two cards: frame 20 each, gap 10 between them
  const units = [u(100, 0, true, { chrome: 20 }), u(100, 1, true, { chrome: 20 })];
  assert.equal(P.pageHeight(units, [0, 1], 10), 20 + 100 + 10 + 20 + 100);
  assert.deepEqual(P.paginate(units, 249, 10), [[0], [1]]);
  assert.deepEqual(P.paginate(units, 250, 10), [[0, 1]]);
});

test('a card that carries onto a new page pays for its "(continued)" title', () => {
  const units = [u(100, 0, true, { chrome: 20, cont: 30 }), u(100, 0, false, { chrome: 20, cont: 30 })];
  assert.equal(P.pageHeight(units, [0, 1], 0), 20 + 100 + 100); // same card on one page: one frame, no continued title
  assert.equal(P.pageHeight(units, [1], 0), 20 + 100 + 30);     // alone on a later page: frame and continued title
});

test('unknown or zero panel height keeps everything on one page', () => {
  const units = [u(100, 0, true), u(100, 0, false)];
  assert.deepEqual(P.paginate(units, 0, 0), [[0, 1]]);
  assert.deepEqual(P.paginate(units, NaN, 0), [[0, 1]]);
  assert.equal(P.overflows(units, [[0, 1]], 0, 0), false);
});

test('a bigger panel never needs more pages than a smaller one', () => {
  const units = Array.from({ length: 12 }, (_, i) => u(60 + (i % 3) * 25, Math.floor(i / 4), i % 4 === 0, { chrome: 20, cont: 24 }));
  let last = Infinity;
  for (let avail = 120; avail <= 1200; avail += 40) {
    const n = P.paginate(units, avail, 8).length;
    assert.ok(n <= last, 'pages went up at ' + avail);
    last = n;
  }
});

test('previous and next stay inside the pages', () => {
  assert.equal(P.step(0, 3, -1), 0);
  assert.equal(P.step(0, 3, 1), 1);
  assert.equal(P.step(1, 3, 1), 2);
  assert.equal(P.step(2, 3, 1), 2);
  assert.equal(P.step(2, 3, -1), 1);
  assert.equal(P.step(0, 1, 1), 0);
  assert.equal(P.step(0, 0, 1), 0);
});

test('canPrev and canNext match the bounds', () => {
  assert.equal(P.canPrev(0), false);
  assert.equal(P.canPrev(1), true);
  assert.equal(P.canNext(0, 3), true);
  assert.equal(P.canNext(2, 3), false);
  assert.equal(P.canNext(0, 1), false);
});

test('clampPage pulls a stale page back in range', () => {
  assert.equal(P.clampPage(5, 3), 2);
  assert.equal(P.clampPage(-2, 3), 0);
  assert.equal(P.clampPage(1, 3), 1);
});

test('page label reads "Page 2 of 3" and never says page 0', () => {
  assert.equal(P.label(1, 3), 'Page 2 of 3');
  assert.equal(P.label(0, 1), 'Page 1 of 1');
  assert.equal(P.label(0, 0), 'Page 1 of 1');
  assert.equal(P.label(9, 3), 'Page 3 of 3');
});

test('pageOfUnit finds the page that holds a unit, 0 when missing', () => {
  const pages = [[0, 1], [2, 3], [4]];
  assert.equal(P.pageOfUnit(pages, 3), 1);
  assert.equal(P.pageOfUnit(pages, 4), 2);
  assert.equal(P.pageOfUnit(pages, 99), 0);
});

test('stepTopic moves one topic and wraps at the ends', () => {
  assert.equal(P.stepTopic(0, 22, 1), 1);
  assert.equal(P.stepTopic(21, 22, 1), 0);
  assert.equal(P.stepTopic(0, 22, -1), 21);
  assert.equal(P.stepTopic(0, 0, 1), 0);
});

// ---- pagination maths: more ----
test('every unit lands on exactly one page, in order, for many panel heights', () => {
  const units = Array.from({ length: 17 }, (_, i) => u(40 + (i * 37) % 90, Math.floor(i / 3), i % 3 === 0, { chrome: 22, cont: 26 }));
  for (let avail = 60; avail <= 900; avail += 23) {
    const pages = P.paginate(units, avail, 10);
    assert.deepEqual(pages.flat(), units.map((_, i) => i), 'avail ' + avail);
    pages.forEach(pg => assert.ok(pg.length > 0));
  }
});

test('no multi-unit page is taller than the panel, and overflows() agrees', () => {
  const units = Array.from({ length: 14 }, (_, i) => u(50 + (i % 4) * 30, Math.floor(i / 5), i % 5 === 0, { chrome: 20, cont: 24 }));
  for (let avail = 100; avail <= 700; avail += 17) {
    const pages = P.paginate(units, avail, 8);
    pages.forEach(pg => { if (pg.length > 1) assert.ok(P.pageHeight(units, pg, 8) <= avail, 'avail ' + avail); });
    assert.equal(P.overflows(units, pages, avail, 8), pages.some(pg => P.pageHeight(units, pg, 8) > avail));
  }
});

test('page count is ceil(total/avail) for equal units with no gaps', () => {
  const units = Array.from({ length: 10 }, (_, i) => u(100, 0, i === 0));
  assert.equal(P.paginate(units, 300, 0).length, 4);
  assert.equal(P.paginate(units, 1000, 0).length, 1);
  assert.equal(P.paginate(units, 100, 0).length, 10);
});

test('walking Next from page 0 reaches every page once and stops at the last', () => {
  const seen = [];
  let p = 0;
  for (let i = 0; i < 10; i++) { seen.push(p); const n = P.step(p, 4, 1); if (n === p) break; p = n; }
  assert.deepEqual(seen, [0, 1, 2, 3]);
});

// ---- keyboard map ----
test('Left and Right flip pages, Up and Down move between topics', () => {
  assert.equal(P.keyAction('ArrowLeft', {}), 'prev');
  assert.equal(P.keyAction('ArrowRight', {}), 'next');
  assert.equal(P.keyAction('ArrowUp', {}), 'topicPrev');
  assert.equal(P.keyAction('ArrowDown', {}), 'topicNext');
  assert.equal(P.keyAction('ArrowRight', { inTabs: true }), 'next');
});

test('Home and End jump between topics only from the tabs', () => {
  assert.equal(P.keyAction('Home', { inTabs: true }), 'first');
  assert.equal(P.keyAction('End', { inTabs: true }), 'last');
  assert.equal(P.keyAction('Home', {}), null);
  assert.equal(P.keyAction('End', {}), null);
});

test('typing fields keep their arrow keys; Escape closes Settings from anywhere, except the first one in a text box with an unsaved draft', () => {
  for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) assert.equal(P.keyAction(k, { field: true, inTabs: true }), null, k);
  assert.equal(P.keyAction('Escape', { field: true }), 'close');
  assert.equal(P.keyAction('Escape', { field: true, dirty: true }), 'blur', 'a draft is kept: the first Escape only leaves the box');
  assert.equal(P.keyAction('Escape', { field: false, dirty: true }), 'close', 'then the next Escape closes');
  assert.equal(P.keyAction('Escape', {}), 'close');
  assert.equal(P.keyAction('Escape', { inTabs: true }), 'close');
});

test('Tab, Enter and Space are left to the browser (not hijacked)', () => {
  for (const k of ['Tab', 'Enter', ' ', 'a', 'PageDown']) assert.equal(P.keyAction(k, {}), null, k);
  assert.equal(P.keyAction('ArrowLeft'), 'prev');
});

// ---- every setting has a topic ----
const settingsJs = read(path.join(MOD, 'settings.js'));
const customizeJs = read(path.join(MOD, 'customize.js'));
const topicBody = settingsJs.slice(settingsJs.indexOf('function topicDefs'), settingsJs.indexOf('function splitBlock'));

test('there are 22 topics and every id and label is unique', () => {
  const labels = [...topicBody.matchAll(/\['([a-z]+)', '([^']+)', \[/g)];
  assert.equal(labels.length, 22);
  assert.equal(new Set(labels.map(m => m[2])).size, 22);
  assert.equal(new Set(labels.map(m => m[1])).size, 22);
});

test('every settings card the view builds is listed in a topic', () => {
  const built = new Set(['look']);
  const own = settingsJs.slice(settingsJs.indexOf('const own = {'), settingsJs.indexOf('return own;'));
  for (const m of own.matchAll(/^\s{6}([a-z]+): card\(/gm)) built.add(m[1]);
  const rebuild = settingsJs.slice(settingsJs.indexOf('function rebuild'), settingsJs.indexOf('function adoptCustom'));
  for (const m of rebuild.matchAll(/own\.([a-z]+) = /g)) built.add(m[1]);
  assert.ok(built.size >= 14, 'found ' + built.size);
  for (const k of built) assert.match(topicBody, new RegExp('own\\.' + k + '\\b'), 'own.' + k + ' has no topic');
});

test('every Make it yours group (customize.js) is listed in a topic', () => {
  const groups = new Set([...customizeJs.matchAll(/\bcard\('([a-z]+)'/g)].map(m => m[1]));
  groups.add('backup'); groups.add('preview');
  assert.ok(groups.size >= 16, 'found ' + groups.size);
  for (const g of groups) assert.match(topicBody, new RegExp('cz\\.' + g + '\\b'), 'cz.' + g + ' has no topic');
});

test('the desktop app switches reach topics, including share-stats and ui.shareStatsApps', () => {
  const page = read(path.join(__dirname, '../page.js'));
  assert.match(page, /adoptCard\(cards\[0\],"appearance"\)/);
  assert.match(page, /adoptCard\(cards\[1\],"share"\)/);
  for (const slot of ['appearance', 'share']) assert.match(topicBody, new RegExp('own\\.' + slot + '\\b'));
  for (const id of ['pcm-share-toggle', 'pcm-share-apps', 'pcm-tray-toggle', 'pcm-bbh-toggle', 'pcm-tour-btn']) assert.ok(page.includes('"' + id + '"'), id);
  for (const key of ['ui.shareStats', 'ui.shareStatsApps', 'ui.trayMode']) assert.ok(page.includes(key), key);
  assert.match(settingsJs, /adoptCard\(el, slot\)/);
});

test('the built page carries the pager and the shipped styles', () => {
  const html = read(path.join(__dirname, '../../installer/payload/StartHere/index.html'));
  assert.ok(html.includes('HGSettingsPages') && html.includes('keyAction'));
  assert.ok(html.includes('minmax(150px, 1fr)'));
});

test('styles: tabs wrap in an auto-fill grid, labels are never cut, nothing scrolls', () => {
  const css = read(path.join(MOD, 'settings.css'));
  assert.match(css, /\.hg-settings-tabs \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(150px, 1fr\)\)/);
  const tab = css.match(/\.hg-settings-tablabel \{[^}]*\}/)[0];
  assert.ok(!/text-overflow|nowrap|overflow:\s*hidden/.test(tab), tab);
  assert.ok(!/\.hg-settings-tabs \{[^}]*\bheight:\s*\d/.test(css));
  assert.ok(!/text-overflow/.test(css));
  assert.ok(!/overflow(-y)?:\s*(auto|scroll)/.test(css));
  assert.match(css, /html\.hg-settings-lock, html\.hg-settings-lock body \{ overflow: hidden; \}/);
});

// Real heights measured in the app (Life tracking at 1366x768: row pieces of 87 to 155 px, card frame 22, "(continued)" title 24, gap 16).
const LIFE = [155.18, 106.79, 106.79, 87.3, 106.79, 87.3, 87.3, 126.27, 106.79, 106.79]
  .map((h, i) => u(h, 0, i === 0, { chrome: 22, cont: 24 }));

test('real Life tracking heights: every page fits and every page is as full as it can be', () => {
  for (const avail of [328, 332, 396, 420, 500, 640, 760]) {
    const pages = P.paginate(LIFE, avail, 16);
    assert.deepEqual(pages.flat(), LIFE.map((_, i) => i), 'nothing lost or repeated at ' + avail);
    assert.equal(P.overflows(LIFE, pages, avail, 16), false, 'no page overflows at ' + avail);
    for (let k = 0; k < pages.length - 1; k++) {
      const withNext = P.pageHeight(LIFE, pages[k].concat(pages[k + 1][0]), 16);
      assert.ok(withNext > avail, 'page ' + (k + 1) + ' at ' + avail + ' could have taken the next piece (' + withNext.toFixed(1) + ' <= ' + avail + ')');
    }
  }
});

test('a taller panel gives fewer pages for the real Life tracking heights', () => {
  const count = a => P.paginate(LIFE, a, 16).length;
  assert.equal(count(328), 5);
  assert.ok(count(396) < count(328));
  assert.ok(count(640) <= count(396));
  assert.equal(count(2000), 1);
});

test('the settings page lets the continued title sit above a full-size row (same height as measured)', () => {
  const css = read(path.join(MOD, 'settings.css'));
  assert.match(css, /\.hg-settings-h2:not\(\.hg-settings-cont\) \+ \.hg-settings-row/);
  const js = read(path.join(MOD, 'settings.js'));
  assert.ok((js.match(/hg-settings-h2 hg-settings-cont/g) || []).length >= 2, 'measured and shown titles use the same class');
});
