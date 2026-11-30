// Built by Hari - MIT License
// Soft sound cues for the pages: a short sine blip with a gentle fade, generated here (no sound files). On by default.
// ONE mute switch: settings ui["ui.muted"]; the page sets window.PCMCues.muted. Notifications use the same setting (silent toasts).
(function () {
  'use strict';
  var ctx = null;
  var NOTES = { on: [523, 784], off: [784, 523], done: [659], alert: [392, 392] };
  function ac() {
    if (ctx) return ctx;
    try { var A = window.AudioContext || window.webkitAudioContext; ctx = A ? new A() : null; } catch (e) { ctx = null; }
    return ctx;
  }
  var API = {
    muted: false,
    play: function (name) {
      if (API.muted) return false;
      var c = ac(), seq = NOTES[name];
      if (!c || !seq) return false;
      try {
        if (c.state === 'suspended') c.resume();
        var t = c.currentTime + 0.01;
        seq.forEach(function (f, i) {
          var o = c.createOscillator(), g = c.createGain(), s = t + i * 0.13;
          o.type = 'sine'; o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.05, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.16);
          o.connect(g); g.connect(c.destination); o.start(s); o.stop(s + 0.18);
        });
        return true;
      } catch (e) { return false; }
    },
  };
  window.PCMCues = API;
})();
