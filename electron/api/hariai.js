// Built by Hari - MIT License
'use strict';
// AI, life log, notes brain, file inbox, voice and vision moved to HariAI, a separate app. These routes stay 501 with a
// friendly "Get HariAI" card the page can show, instead of an error.
const HARIAI_URL = 'https://github.com/builtby-hariAI/HariAI';

const PREFIXES = ['ai/', 'life/', 'brain/', 'inbox/', 'voice/', 'vision/'];
const EXACT = new Set(['ai', 'ask', 'askai', 'life', 'brain', 'inbox', 'voice', 'vision']);

const isHariAi = (ep) => EXACT.has(ep) || PREFIXES.some((p) => ep.startsWith(p));

const card = () => ({
  ok: false, notPorted: true, hariAI: true, code: 501,
  message: 'This part lives in HariAI now.',
  card: { title: 'Get HariAI', text: 'Chat, voice, notes, your life log and the file inbox moved to HariAI, a separate app that works together with PC Manager. Install it to switch them on.', url: HARIAI_URL, button: 'Get HariAI' },
});

module.exports = { isHariAi, card, HARIAI_URL };
