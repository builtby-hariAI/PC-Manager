// Built by Hari - MIT License
'use strict';
// E2E robot findings: Settings > About had no working Licenses link (the footer link sits in a hidden view), and the theme toggle had no stable selector.
// The page is executed in a tiny fake DOM: the About card is built for real and the Licenses button is clicked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'installer', 'payload', 'StartHere', 'index.html'), 'utf8');

test('theme toggle has a stable data-testid (desktop one is "theme-toggle", the mobile twin has its own)', () => {
  const tags = html.match(/<button[^>]*data-theme-toggle[^>]*>/g);
  assert.equal(tags.length, 2);
  assert.equal(tags.filter((t) => /data-testid="theme-toggle"/.test(t)).length, 1, 'exactly one element matches [data-testid=theme-toggle]');
  assert.ok(tags.some((t) => /data-testid="theme-toggle-mobile"/.test(t)));
});

test('Settings About card: a visible Licenses button that calls window.pcm.about() (same as the footer link)', () => {
  const src = /function secAbout\(\) \{[\s\S]*?\r?\n  \}\r?\n/.exec(html)[0];
  assert.match(src, /'data-testid': 'about-licenses'/);
  assert.match(src, /'Licenses'\)/);
  // run the card builder with a recording fake `h`, then click the button
  const calls = []; let about = 0;
  const h = (tag, props, ...kids) => ({ tag, props: props || {}, kids });
  const card = (title, x, ...kids) => ({ title, kids });
  const st = { ui: {} }; const renderAbout = () => {};
  const fn = new Function('h', 'card', 'st', 'renderAbout', 'window', src + '; return secAbout();');
  const out = fn(h, card, st, renderAbout, { pcm: { about: () => { about++; } } });
  const find = (n) => (n && n.props && n.props['data-testid'] === 'about-licenses' ? n : (n && n.kids ? n.kids.map(find).find(Boolean) : null));
  const btn = find(out);
  assert.ok(btn, 'the button is part of the About card');
  assert.equal(btn.tag, 'button'); assert.equal(btn.props.type, 'button');
  btn.props.onclick();
  assert.equal(about, 1, 'click opens the Licenses window');
  const noBridge = new Function('h', 'card', 'st', 'renderAbout', 'window', src + '; return secAbout();')(h, card, { ui: {} }, renderAbout, {});
  assert.doesNotThrow(() => find(noBridge).props.onclick(), 'without the desktop bridge the click does nothing, no error');
  void calls;
});
