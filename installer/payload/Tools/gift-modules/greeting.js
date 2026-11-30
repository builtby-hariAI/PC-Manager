/* PC Manager: time-of-day greeting for the Home heading.
   window.HGGreeting(name, nickname, date) returns one short sentence, for example "Morning, {{OWNER_NAME_JS}}."
   window.HGGreeting.parts(name, nickname, date) returns { lead, who, end } so the page can keep its own spans.
   Self-contained: no network, no DOM. Setting "fun.greeting.enabled" (stored in settings.json under ui) turns
   the time-of-day lines off; off means always "What's up". The 1-in-5 "{{OWNER_NAME_JS}}" pick is kept per browser session
   (same sessionStorage key the page already uses, so the nickname never flips between renders). */
(function () {
  'use strict';
  var SET_KEY = 'harisGift.settings', NICK_KEY = 'harisGift.nick';

  function enabled() {
    try {
      var s = JSON.parse(localStorage.getItem(SET_KEY) || '{}') || {};
      var v = s['fun.greeting.enabled']; if (v === undefined) v = s['ui.fun.greeting.enabled'];
      return v !== false;
    } catch (e) { return true; }
  }
  /* true about 1 time in 5, fixed for this browser session */
  function useNick() {
    var d = null;
    try { d = sessionStorage.getItem(NICK_KEY); if (d == null) { d = Math.random() < 0.2 ? '1' : '0'; sessionStorage.setItem(NICK_KEY, d); } } catch (e) { d = '0'; }
    return d === '1';
  }

  function parts(name, nickname, date) {
    name = String(name || '{{OWNER_NAME_JS}}'); nickname = String(nickname || '{{OWNER_NAME_JS}}');
    var d = (date instanceof Date && !isNaN(date.getTime())) ? date : new Date();
    var h = d.getHours(), dow = d.getDay(), who = useNick() ? nickname : name;
    if (!enabled()) return { lead: "What's up", who: who, end: '.' };
    if (h >= 1 && h < 5) return { lead: 'Still up', who: nickname, end: '?' };          // 1 to 5 AM
    if (h >= 5 && h < 11) return { lead: 'Morning', who: who, end: '.' };               // 5 to 11 AM
    if (dow === 5 && h >= 17) return { lead: 'Happy Friday', who: who, end: '.' };      // Friday evening
    if (dow === 0 && h >= 12 && h < 18) return { lead: 'Easy Sunday', who: who, end: '.' }; // Sunday afternoon
    return { lead: "What's up", who: who, end: '.' };
  }

  function HGGreeting(name, nickname, date) {
    try { var p = parts(name, nickname, date); return p.lead + ', ' + p.who + p.end; }
    catch (e) { return "What's up, " + (name || '{{OWNER_NAME_JS}}') + '.'; }
  }
  HGGreeting.parts = parts;
  /* Optional helper for the page: fills #greet / #greet-name (or the whole #home-h) in place. */
  HGGreeting.apply = function (name, nickname) {
    try {
      var p = parts(name, nickname, new Date());
      var g = document.getElementById('greet'), n = document.getElementById('greet-name'), h = document.getElementById('home-h');
      if (g && n && n.nextSibling && n.nextSibling.nodeType === 3) { g.textContent = p.lead; n.textContent = p.who; n.nextSibling.textContent = p.end; }
      else if (h) h.textContent = p.lead + ', ' + p.who + p.end;
    } catch (e) { /* the default heading stays */ }
  };
  window.HGGreeting = HGGreeting;
})();
