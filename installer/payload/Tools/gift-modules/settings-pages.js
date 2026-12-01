/* PC Manager: Settings paging maths.
   Pure functions only (no DOM), so they can be tested in Node. settings.js measures the real heights in the
   browser and hands them in here. Loaded as window.HGSettingsPages, or require()d by the tests.
   A "unit" is one piece of a topic that is never split: { h, card, first, chrome, cont }
     h       measured height in px of the unit's own content
     card    id of the card the unit belongs to (units of one card sit under one card frame)
     first   true for the first unit of a card (it carries the card title)
     chrome  extra height of a card frame (padding and border) when the card shows on a page
     cont    extra height of the "(continued)" title when a card carries over onto a later page */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HGSettingsPages = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const num = v => (typeof v === 'number' && isFinite(v) && v > 0 ? v : 0);

  // Height a set of unit indexes needs on one page.
  function pageHeight(units, idxs, gap) {
    gap = num(gap);
    let used = 0, prev = null;
    for (const i of idxs) {
      const u = units[i];
      const same = prev !== null && units[prev].card === u.card;
      used += same ? num(u.h) : (prev === null ? 0 : gap) + num(u.chrome) + num(u.h) + (u.first ? 0 : num(u.cont));
      prev = i;
    }
    return used;
  }

  // Greedy split of units (in order) into pages that each fit in `avail` px.
  // A unit taller than a whole page still gets a page of its own (never dropped, never split).
  // Returns an array of pages; each page is an array of unit indexes. No units gives no pages.
  function paginate(units, avail, gap) {
    const n = units ? units.length : 0;
    if (!n) return [];
    if (!(avail > 0)) return [Array.from({ length: n }, (_, i) => i)]; // size unknown: one page
    const pages = [];
    let cur = [];
    for (let i = 0; i < n; i++) {
      if (cur.length && pageHeight(units, cur.concat(i), gap) > avail) { pages.push(cur); cur = [i]; }
      else cur.push(i);
    }
    if (cur.length) pages.push(cur);
    return pages;
  }

  // True when some page needs more room than `avail` (only a single oversized unit can do that).
  function overflows(units, pages, avail, gap) {
    return avail > 0 && pages.some(p => pageHeight(units, p, gap) > avail);
  }

  // Move from `page` by `dir` (+1 or -1), staying inside 0..count-1.
  function step(page, count, dir) {
    const last = Math.max(0, (count | 0) - 1);
    const p = Math.min(last, Math.max(0, (page | 0) + (dir < 0 ? -1 : dir > 0 ? 1 : 0)));
    return p;
  }
  const clampPage = (page, count) => step(page, count, 0);
  const canPrev = (page) => page > 0;
  const canNext = (page, count) => page < count - 1;
  const label = (page, count) => 'Page ' + (clampPage(page, count) + 1) + ' of ' + Math.max(1, count | 0);

  // Which page holds a given unit (used to keep the reader's place after a re-page). 0 when not found.
  function pageOfUnit(pages, unitIndex) {
    for (let p = 0; p < pages.length; p++) if (pages[p].includes(unitIndex)) return p;
    return 0;
  }

  // Next or previous topic index, wrapping at the ends.
  function stepTopic(index, count, dir) {
    if (!count) return 0;
    return ((index + (dir < 0 ? -1 : 1)) % count + count) % count;
  }

  // Keyboard map. key = KeyboardEvent.key; ctx = { field: typing in a text box or list, inTabs: focus is on the topic tabs }.
  // Left/Right flip pages, Up/Down move between topics (Home/End jump to the first/last topic from the tabs),
  // Escape closes Settings (but the first Escape in a text box with an unsaved draft just leaves the box; the view's handler first closes an open confirm box). Typing fields keep Left/Right/Up/Down/Home/End for themselves.
  function keyAction(key, ctx) {
    ctx = ctx || {};
    if (key === 'Escape') return ctx.field && ctx.dirty ? 'blur' : 'close';   // typing a draft: the first Escape only leaves the box (the draft stays), the next one closes
    if (ctx.field) return null;
    switch (key) {
      case 'ArrowLeft': return 'prev';
      case 'ArrowRight': return 'next';
      case 'ArrowUp': return 'topicPrev';
      case 'ArrowDown': return 'topicNext';
      case 'Home': return ctx.inTabs ? 'first' : null;
      case 'End': return ctx.inTabs ? 'last' : null;
      default: return null;
    }
  }

  return { keyAction, paginate, pageHeight, overflows, step, clampPage, canPrev, canNext, label, pageOfUnit, stepTopic };
});
