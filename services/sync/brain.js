// Built by Hari - MIT License
'use strict';
// Home brain: a paired device asks this machine's model to answer, and tokens stream back over the
// encrypted channel. Messages (after the authenticated handshake):
//   -> {t:'brain', messages:[{role,content}]}
//   <- {t:'brain-refused', reason}            (game_mode | app_closed | no_model | busy | bad_request)
//   <- {t:'brain-token', text} ...            then {t:'brain-end', tokens}
// Only paired devices reach this code (the handshake needs the pair key). The AI never starts by
// itself: if the app is not open, or Game Mode is on, the request is refused.
// A provider is { stream({messages, signal}) -> async iterable of string tokens }.
const MAX_MESSAGES = 50;
const MAX_CHARS = 32000;
const ROLES = new Set(['system', 'user', 'assistant']);

// Deterministic stand-in for a real model, used by tests and the "mock" setting.
function createMockProvider({ reply = (m) => `You said: ${(m[m.length - 1] || {}).content || ''}`, delayMs = 0 } = {}) {
  return {
    name: 'mock',
    async *stream({ messages, signal }) {
      for (const tok of reply(messages).split(/(?<=\s)/)) {
        if (signal && signal.aborted) return;
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        yield tok;
      }
    },
  };
}

function cleanMessages(m) {
  if (!Array.isArray(m) || !m.length || m.length > MAX_MESSAGES) return null;
  let total = 0; const out = [];
  for (const x of m) {
    if (!x || !ROLES.has(x.role) || typeof x.content !== 'string') return null;
    total += x.content.length;
    out.push({ role: x.role, content: x.content });
  }
  return total > 0 && total <= MAX_CHARS ? out : null;
}

// Decide whether to serve; returns a refusal reason or null.
function refusal({ provider, appOpen, gameMode, busy }, messages) {
  if (!appOpen()) return 'app_closed';
  if (gameMode()) return 'game_mode';
  if (!provider) return 'no_model';
  if (busy) return 'busy';
  if (!messages) return 'bad_request';
  return null;
}

async function serve(ch, msg, ctx) {
  const messages = cleanMessages(msg.messages);
  const why = refusal(ctx, messages);
  if (why) return ch.send({ t: 'brain-refused', reason: why });
  const ac = new AbortController();
  ctx.onAbort(() => ac.abort());
  let tokens = 0;
  try {
    for await (const text of ctx.provider.stream({ messages, signal: ac.signal })) {
      if (ac.signal.aborted) return;
      if (ctx.gameMode()) { await ch.send({ t: 'brain-refused', reason: 'game_mode' }); return; } // Game Mode started mid-answer
      await ch.send({ t: 'brain-token', text: String(text) });
      tokens++;
    }
    await ch.send({ t: 'brain-end', tokens });
  } catch { /* peer went away */ }
}

// Client side: read the stream until the end; onToken is called per token.
async function request(ch, messages, onToken) {
  await ch.send({ t: 'brain', messages });
  let text = ''; let tokens = 0;
  for (;;) {
    const m = await ch.recv(60000);
    if (m.t === 'brain-refused') { const e = new Error(`brain_refused:${m.reason}`); e.reason = m.reason; throw e; }
    if (m.t === 'brain-token') { text += m.text; tokens++; if (onToken) onToken(m.text); } else if (m.t === 'brain-end') return { text, tokens };
    else throw new Error('unexpected message');
  }
}

module.exports = { createMockProvider, serve, request, cleanMessages };
