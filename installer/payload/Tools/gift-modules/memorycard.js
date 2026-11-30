/* PC Manager: Home card "{{AI_NAME_JS}} learned N things today" (the memory loop). Local only.
   Data: GET /api/ai/memory/today ; actions POST /api/ai/memory/keep|forget|edit {id[,text]} and /api/ai/memory/answer {i,q,text}.
   Contract: HGViews.memorycard = { title, widget:true, icon, render(container, ctx), destroy() } */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};
  const ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4a3 3 0 0 0-3 3v.5A3 3 0 0 0 4 10.3 3 3 0 0 0 5 15a3 3 0 0 0 4 3.8V4z"/><path d="M15 4a3 3 0 0 1 3 3v.5a3 3 0 0 1 2 2.8 3 3 0 0 1-1 4.7 3 3 0 0 1-4 3.8V4z"/></svg>';
  const insts = [];

  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function b(cls, text, label) { const x = h('button', cls, text); x.type = 'button'; if (label) x.setAttribute('aria-label', label); return x; }
  const clean = s => String(s == null ? '' : s).replace(/[\u2013\u2014]/g, ', ');

  function render(container, ctx) {
    const inst = { ctx: ctx || window.HGctx || {}, alive: true, root: h('div', 'hg-mem'), timer: null, editing: false };
    container.appendChild(inst.root); insts.push(inst);
    inst.root.appendChild(h('p', 'hg-mem-muted', 'Checking what {{AI_NAME_JS}} learned...'));
    load(inst);
    inst.timer = setInterval(() => { if (inst.root.offsetParent !== null && document.visibilityState === 'visible' && !inst.editing) load(inst); }, 60000);
  }
  function api(inst) { return inst.ctx && inst.ctx.api ? inst.ctx.api : null; }
  function load(inst) {
    const a = api(inst);
    if (!a || !inst.ctx.online) return draw(inst, { off: 'Open PC Manager from the desktop icon to see what your AI learned.' });
    Promise.resolve(a.get('/api/ai/memory/today')).then(r => draw(inst, r), e => draw(inst, { off: /not found/i.test(String(e && e.message)) ? '{{AI_NAME_JS}} memory is still being set up.' : 'Couldn\'t reach the app\'s background part right now.' }));
  }
  function post(inst, path, body) { const a = api(inst); return a ? Promise.resolve(a.post(path, body)).catch(() => null) : Promise.resolve(null); }
  function toast(inst, m, k) { try { inst.ctx.toast && inst.ctx.toast(m, k); } catch (e) { /* ignore */ } }

  function draw(inst, r) {
    if (!inst.alive) return;
    const root = inst.root; root.textContent = '';
    if (!r || r.off || r.ok === false) { root.appendChild(h('p', 'hg-mem-muted', (r && (r.off || r.message)) || '{{AI_NAME_JS}} memory is still being set up.')); return; }
    if (r.enabled === false) { root.appendChild(h('p', 'hg-mem-muted', 'Memory is off in Settings, so {{AI_NAME_JS}} isn\'t learning from chats.')); return; }
    const facts = r.facts || [];
    const head = h('div', 'hg-mem-head');
    const n = facts.length;
    head.appendChild(h('p', 'hg-mem-big', n ? '{{AI_NAME_JS}} learned ' + n + (n === 1 ? ' thing' : ' things') + ' today' : 'Nothing new learned today'));
    const prof = b('hg-mem-link', 'Open profile', 'Open your profile note');
    prof.addEventListener('click', () => post(inst, '/api/ai/open-note', { path: r.profile || '02 Areas/Me/Profile.md' }).then(x => toast(inst, x && x.ok ? (x.message || 'Opening...') : 'Your profile is at {{AI_NAME_JS}}\\02 Areas\\Me\\Profile.md', x && x.ok ? 'ok' : 'bad')));
    head.appendChild(prof);
    root.appendChild(head);
    if (!n) root.appendChild(h('p', 'hg-mem-muted', 'Chat with {{AI_NAME_JS}} and it slowly gets to know you. ' + (r.total ? 'It knows ' + r.total + ' things so far.' : '') ));
    const ul = h('ul', 'hg-mem-list');
    facts.slice(0, 8).forEach(f => ul.appendChild(factRow(inst, f, r.review !== false)));
    if (n) root.appendChild(ul);
    const qs = (r.questions || []).filter(q => !q.a);
    if (qs.length) {
      root.appendChild(h('p', 'hg-mem-sub', 'Questions to get to know you'));
      const ql = h('ul', 'hg-mem-qs');
      qs.slice(0, 3).forEach(q => ql.appendChild(questionRow(inst, q)));
      root.appendChild(ql);
    }
    const me = b('hg-mem-link', 'Get to know me', 'Open the chat in interview mode');
    me.addEventListener('click', () => { try { sessionStorage.setItem('hg-chat-interview', '1'); } catch (e) { /* ignore */ } location.hash = '#aichat'; });
    const foot = h('p', 'hg-mem-foot'); foot.append('All on this PC. ', me);
    root.appendChild(foot);
  }
  function factRow(inst, f, review) {
    const li = h('li', 'hg-mem-fact' + (f.status === 'kept' ? ' kept' : ''));
    const tx = h('span', 'hg-mem-text', clean(f.text)); li.appendChild(tx);
    li.appendChild(h('span', 'hg-mem-cat', f.categoryName || f.category));
    if (!review) return li;
    const row = h('span', 'hg-mem-acts');
    const keep = b('hg-mem-act', f.status === 'kept' ? 'Kept' : 'Keep', 'Keep this'); keep.disabled = f.status === 'kept';
    const edit = b('hg-mem-act', 'Edit', 'Edit this');
    const forget = b('hg-mem-act hg-mem-forget', 'Forget', 'Forget this');
    keep.addEventListener('click', () => act(inst, 'keep', { id: f.id }, keep));
    forget.addEventListener('click', () => act(inst, 'forget', { id: f.id }, forget));
    edit.addEventListener('click', () => {
      inst.editing = true;
      const inp = h('input', 'hg-mem-input'); inp.value = f.text; inp.maxLength = 220; inp.setAttribute('aria-label', 'Edit fact');
      const save = b('hg-mem-act', 'Save'); const cancel = b('hg-mem-act', 'Cancel');
      li.textContent = ''; li.append(inp, save, cancel); inp.focus();
      const done = () => { inst.editing = false; load(inst); };
      save.addEventListener('click', () => act(inst, 'edit', { id: f.id, text: inp.value }, save).then(done));
      cancel.addEventListener('click', done);
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') save.click(); if (e.key === 'Escape') done(); });
    });
    row.append(keep, edit, forget); li.appendChild(row);
    return li;
  }
  function questionRow(inst, q) {
    const li = h('li', 'hg-mem-q');
    li.appendChild(h('span', 'hg-mem-qt', clean(q.q)));
    const f = h('div', 'hg-mem-qrow');
    const inp = h('input', 'hg-mem-input'); inp.placeholder = 'Your answer (or skip it)'; inp.maxLength = 400; inp.setAttribute('aria-label', q.q);
    inp.addEventListener('focus', () => { inst.editing = true; }); inp.addEventListener('blur', () => { inst.editing = false; });
    const go = b('hg-mem-act', 'Answer');
    go.addEventListener('click', () => { if (!inp.value.trim()) return inp.focus(); act(inst, 'answer', { i: q.i, q: q.q, text: inp.value.trim() }, go).then(ok => { if (ok) { li.textContent = ''; li.appendChild(h('span', 'hg-mem-muted', 'Thanks, filing that into your profile.')); } }); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') go.click(); });
    f.append(inp, go); li.appendChild(f);
    return li;
  }
  function act(inst, what, body, btn) {
    btn.disabled = true;
    return post(inst, '/api/ai/memory/' + what, body).then(r => {
      btn.disabled = false;
      if (r && r.ok) { toast(inst, r.message || 'Done.', 'ok'); if (what !== 'answer') load(inst); return true; }
      toast(inst, (r && r.message) || 'That didn\'t work. Try again.', 'bad'); return false;
    });
  }
  function destroy() { insts.splice(0).forEach(i => { i.alive = false; clearInterval(i.timer); if (i.root.parentNode) i.root.parentNode.removeChild(i.root); }); }

  window.HGViews.memorycard = { title: '{{AI_NAME_JS}} learned', widget: true, icon: ICON, render, destroy };
})();
