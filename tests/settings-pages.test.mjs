// Tests for the Settings paging maths (installer/payload/Tools/gift-modules/settings-pages.js).
// Run from the repo root:  node --test tests/settings-pages.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import P from '../installer/payload/Tools/gift-modules/settings-pages.js';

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
