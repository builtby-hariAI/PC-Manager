/* Built by Hari - MIT License. Lazy page modules: the menu entry (title + icon) is known up front, the module's CSS and code load the first time its page is opened.
   Code comes from an inline <script type="text/plain" data-lazy="NAME"> block when the page was built as one file, otherwise from app/lazy/NAME (split build). */
(function () {
  var M = __LAZY_MANIFEST__, V = window.HGViews = window.HGViews || {}, P = {}, BASE = "app/lazy/";
  function load(file) {
    if (P[file]) return P[file];
    P[file] = new Promise(function (ok, bad) {
      var css = /\.css$/.test(file), inl = document.querySelector('script[type="text/plain"][data-lazy="' + file + '"]');
      if (inl) {
        var t = inl.textContent, el = document.createElement(css ? "style" : "script"); inl.remove();
        el.setAttribute("data-module", file); el.textContent = t; document.body.appendChild(el); ok(); return;
      }
      var x = document.createElement(css ? "link" : "script");
      if (css) { x.rel = "stylesheet"; x.href = BASE + file; } else x.src = BASE + file;
      x.setAttribute("data-module", file); x.onload = function () { ok(); }; x.onerror = function () { x.remove(); bad(new Error("could not load " + file)); };
      document.body.appendChild(x);
    });
    P[file].catch(function () { delete P[file]; });
    return P[file];
  }
  function stub(name, jsFile, cssFile, m) {
    var s = {
      title: m.title, icon: m.icon, lazy: true, destroy: function () {},
      render: function (box, ctx) {
        box.innerHTML = '<div class="panel"><p class="count">Loading...</p></div>';
        return Promise.all([cssFile ? load(cssFile) : null, load(jsFile)]).then(function () {
          var real = V[name];
          if (!real || real === s || typeof real.render !== "function") throw new Error("module " + name + " did not register");
          box.innerHTML = ""; real.render(box, ctx); if (ctx && ctx.enhance) ctx.enhance(box);
        }).catch(function (e) {
          if (window.console) console.error("[HGViews." + name + "]", e);
          box.innerHTML = '<div class="panel"><p><b>This page could not load.</b> The rest of the app is fine.</p><button class="act primary" type="button">Try again</button></div>';
          box.querySelector("button").addEventListener("click", function () { s.render(box, ctx); });
        });
      }
    };
    return s;
  }
  Object.keys(M).forEach(function (file) {
    M[file].views.forEach(function (v) { if (!V[v.name]) V[v.name] = stub(v.name, file, M[file].css, v); });
  });
  window.HGLazy = { load: load, modules: Object.keys(M) };
})();
