// Built by Hari - MIT License
// The tour's "Turn on detailed sensors" step, offered once after the welcome to people who installed from Setup.exe (which cannot set up the elevated sensor task).
// It talks to the same trusted flow as the card on Home (GET / POST /api/sensors/setup: one Windows prompt) and is skippable. Text goes in with textContent only.
export const COPY = Object.freeze({
  title: 'Turn on detailed sensors',
  body: 'See temperatures and fan speeds. Windows will ask once.',
  on: 'Turn on',
  skip: 'Skip for now',
  next: 'Continue',
  wait: 'Waiting for the Windows prompt. Choose Yes to continue.',
});

/** Offer the step only when the card on Home would offer it too: sensors off, the task not installed, and this PC can do it. */
export function shouldOffer(d) { return !!(d && d.ok && d.supported !== false && d.mode === 'offer'); }

const el = (doc, tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/** Draw the step into `stage`. call(method, url, body) is the page's token-carrying fetch. onDone() runs when the person moves on (after Skip, or after Continue). */
export function mount(doc, stage, { call, onDone, pollMs = 1500 }) {
  stage.textContent = '';
  const root = el(doc, 'div', 'hu-root'), card = el(doc, 'section', 'hu-card hu-wrap');
  card.setAttribute('aria-labelledby', 'sn-h');
  const h = el(doc, 'h2', null, COPY.title); h.id = 'sn-h'; h.tabIndex = -1;
  const p = el(doc, 'p', null, COPY.body), msg = el(doc, 'p', 'hint', ''); msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite'); msg.hidden = true;
  const row = el(doc, 'div', 'hu-actions hu-end');
  const skip = el(doc, 'button', 'hu-btn hu-ghost', COPY.skip), on = el(doc, 'button', 'hu-btn', COPY.on);
  skip.type = 'button'; on.type = 'button';
  let finished = false;
  const done = () => { if (finished) return; finished = true; onDone(); };
  skip.addEventListener('click', done);
  const showMsg = (t) => { msg.textContent = t; msg.hidden = !t; };
  const finish = (d) => {
    showMsg((d && d.message) || '');
    on.hidden = true; skip.textContent = COPY.next; skip.disabled = false;
    skip.focus();
  };
  const poll = async () => {
    let d = null;
    try { d = await call('GET', '/api/sensors/setup'); } catch { /* try again */ }
    if (d && d.ok && !d.busy && d.state !== 'running' && d.state !== 'verifying') return finish(d);
    if (d && d.message) showMsg(d.message);
    setTimeout(poll, pollMs);
  };
  on.addEventListener('click', async () => {
    on.disabled = true; skip.disabled = true; showMsg(COPY.wait);
    let r = null;
    try { r = await call('POST', '/api/sensors/setup', { action: 'install' }); } catch { /* shown below */ }
    if (!r || r.ok === false) return finish(r || { message: 'That did not start. You can turn it on later from Home.' });
    poll();
  });
  row.append(skip, on); card.append(h, p, msg, row); root.append(card); stage.append(root);
  on.focus();
  return { root, on, skip, msg };
}
