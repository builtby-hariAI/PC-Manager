/* PC Manager: Coding view.
   Offline only. Talks to nothing except the local helper through ctx.api.
   Contract: HGViews.coding = { title, icon, render(container, ctx), destroy() } */
(function () {
  'use strict';
  window.HGViews = window.HGViews || {};

  // Developer folder (on the second drive): the helper fills the hg-devdir meta tag when it serves the page.
  var DEV = (function () { try { var m = document.querySelector('meta[name="hg-devdir"]'); var v = m && m.getAttribute('content'); if (v && v.indexOf('__') !== 0) return v; } catch (e) { } return 'Developer'; })();
  var PLAY = DEV + '\\Playground';

  /* ---------- Plain-English fallbacks for the info tooltips ---------- */
  var INFO = {
    'coding.venv': 'A virtual environment (.venv) is a private box of Python packages for one project, so projects never fight over versions. uv makes and uses it for you.',
    'coding.uv': 'uv is a very fast Python project tool. It creates the .venv, installs packages and runs your code inside it. "uv run" means "run this using the project\'s own Python".',
    'coding.maven': 'Maven (mvn) is the standard Java build tool. pom.xml lists what the project needs; Maven downloads it once, compiles your code and runs the tests.',
    'coding.junit': 'JUnit is the Java testing library. A test is a small method that checks your code gives the right answer. "mvn test" runs them all and shows pass or fail.',
    'coding.make': 'make reads a Makefile, which is a list of named recipes like "build" or "run", so one short word replaces a long gcc command.',
    'coding.cmake': 'CMake describes a C or C++ project once and then generates the real build (here with Ninja). It is what bigger C++ projects and most classes use.',
    'coding.gdb': 'gdb is the debugger for C and C++. It lets you pause the program, step line by line and look at variables. In VS Code, F5 uses gdb for you.',
    'coding.path': 'PATH is the list of folders Windows searches when you type a command like "gcc". If a newly installed command is "not recognized", open a fresh terminal so it rereads PATH.',
    'coding.ssh-key': 'An SSH key is a pair of files that proves to GitHub it is really you, without typing a password. id_ed25519 stays secret on this PC; id_ed25519.pub is the public half you upload.',
    'coding.commit-push': 'A commit is a saved snapshot of your project with a message, stored on this PC. A push uploads your commits to GitHub so they are backed up and shareable.',
    'coding.continue': 'Continue is a VS Code extension that talks to Ollama on this PC. Nothing is sent to the internet and there is no account.',
    'coding.ollama': 'Ollama runs the AI models locally. It does not start with Windows, so open it from the Start menu before using Continue.',
    'coding.todo-vs-signin': 'Visual Studio Community is free, but it asks you to sign in with a Microsoft account within 30 days or it stops opening. Help > Sign in, any free account works.',
    'coding.todo-github': 'GitHub is where your code lives online. Your git email is still a placeholder; set it to your GitHub email so commits show up as yours. "gh auth login" connects this PC and uploads your SSH key in one go.',
    'coding.todo-extensions': 'Hari turned on file extensions (hello.c, not just hello) and hidden files. Windows only applies that after you sign out and back in once.',
    'coding.rag': 'Ask questions about your notes; answers list the notes they came from. Fully offline.',
    'coding.todo-continue': 'Continue may remember an old model the first time. Pick "1 Smart - Qwen3 8B (default)" from the dropdown once and it sticks.'
  };

  /* ---------- Cheat sheet data ---------- */
  var SHEET = [
    { id: 'c', label: 'C', intro: 'Compiler: gcc 16 (MSYS2 UCRT64). Practice project: Playground\\C-CPP-Starter.', info: ['coding.make', 'coding.gdb', 'coding.path'], cmds: [
      ['gcc -Wall -g -o hello.exe hello.c', 'Compile hello.c into hello.exe, with warnings on and debug info for gdb.'],
      ['.\\hello.exe', 'Run the program you just built (the .\\ means "in this folder").'],
      ['make run', 'In C-CPP-Starter: build both programs with the Makefile and run them.', 'coding.make'],
      ['make clean', 'Delete the built files so the next build starts fresh.', 'coding.make'],
      ['gdb .\\hello.exe', 'Open the program in the debugger. Type "break main", then "run", then "next".', 'coding.gdb'],
      ['gcc --version', 'Check the compiler is found. If not, open a new terminal.', 'coding.path']
    ] },
    { id: 'cpp', label: 'C++', intro: 'Compiler: g++ 16 with C++23. In VS Code, F5 builds and debugs the open file.', info: ['coding.cmake', 'coding.gdb'], cmds: [
      ['g++ -std=c++23 -Wall -g -o hello.exe hello.cpp', 'Compile hello.cpp as modern C++23 into hello.exe.'],
      ['g++ -std=c++23 -o hello.exe hello.cpp -lstdc++exp', 'Same, but needed if you use std::print or std::println (it will not link without it).'],
      ['cmake -G Ninja -B build', 'Set up a CMake build in a "build" folder using the fast Ninja builder.', 'coding.cmake'],
      ['cmake --build build', 'Compile everything CMake knows about. Run it again after each change.', 'coding.cmake'],
      ['.\\build\\hello.exe', 'Run the program CMake built.'],
      ['gdb -batch -ex run .\\hello.exe', 'Run once under the debugger; if it crashes, gdb shows where.', 'coding.gdb']
    ] },
    { id: 'java', label: 'Java', intro: 'JDK 25 (Microsoft) and Maven 3.9. Practice project: Playground\\Java-Starter.', info: ['coding.maven', 'coding.junit'], cmds: [
      ['javac Hello.java', 'Compile one Java file into Hello.class.'],
      ['java Hello', 'Run it (no .class at the end).'],
      ['java Hello.java', 'Shortcut: compile and run a single file in one step.'],
      ['mvn test', 'In a Maven project: compile and run all JUnit tests. Look for BUILD SUCCESS.', 'coding.junit'],
      ['mvn -q compile', 'Just compile the project quietly to check for errors.', 'coding.maven'],
      ['mvn package', 'Build the project into a .jar file in the target folder.', 'coding.maven']
    ] },
    { id: 'python', label: 'Python (uv)', intro: 'Python 3.15 plus uv for projects. Practice project: Playground\\Data-Science-Starter.', info: ['coding.uv', 'coding.venv'], cmds: [
      ['python hello.py', 'Run a single Python file with the normal Python.'],
      ['uv init my-project', 'Make a new Python project folder with its own settings file.', 'coding.uv'],
      ['uv add numpy pandas', 'Install packages into this project\'s .venv and remember them.', 'coding.venv'],
      ['uv run python main.py', 'Run your code using the project\'s own Python and packages.', 'coding.uv'],
      ['uv sync', 'Install everything the project lists, for example after cloning it.', 'coding.uv'],
      ['.venv\\Scripts\\activate', 'Optional: switch this terminal to the project\'s Python. Type "deactivate" to leave.', 'coding.venv']
    ] },
    { id: 'jupyter', label: 'Jupyter', intro: 'Notebooks mix code, charts and notes. Easiest: open the .ipynb file in VS Code.', info: ['coding.venv'], cmds: [
      ['code explore.ipynb', 'Open the notebook in VS Code. Top right, "Select Kernel" > the project\'s .venv.', 'coding.venv'],
      ['uv add jupyter ipykernel', 'Add notebook support to a new uv project (the starter already has it).', 'coding.uv'],
      ['uv run jupyter lab', 'Open the classic Jupyter in your browser instead (it runs on this PC only).'],
      ['uv run jupyter nbconvert --to notebook --execute explore.ipynb', 'Run every cell from top to bottom without opening it, to check it works.']
    ] },
    { id: 'r', label: 'R', intro: 'R 4.6 and RStudio. RStudio is the easiest place to write R.', info: ['coding.path'], cmds: [
      ['Rscript hello.R', 'Run an R script from the terminal.'],
      ['Rscript -e "print(summary(c(4, 8, 15, 16, 23, 42)))"', 'Run one line of R without making a file.'],
      ['Rscript -e "install.packages(\'ggplot2\', repos=\'https://cloud.r-project.org\')"', 'Install a package (this one needs internet, once).'],
      ['Rscript --version', 'Check R is found. If not, open a new terminal.', 'coding.path']
    ] },
    { id: 'js', label: 'JavaScript', intro: 'Node.js 26 and npm 11.', info: ['coding.path'], cmds: [
      ['node hello.js', 'Run a JavaScript file.'],
      ['node', 'Open an interactive prompt to try JavaScript. Ctrl+C twice to quit.'],
      ['npm init -y', 'Start a new Node project (creates package.json).'],
      ['npm install express', 'Add a package to the project (needs internet the first time).'],
      ['npm run start', 'Run the "start" script listed in package.json.']
    ] },
    { id: 'git', label: 'Git / GitHub', intro: 'Every Playground project is already a git repo. Default branch: main.', info: ['coding.commit-push', 'coding.ssh-key'], cmds: [
      ['git status', 'See which files changed since your last commit.'],
      ['git add .', 'Stage every change in this folder for the next commit.', 'coding.commit-push'],
      ['git commit -m "Describe what you changed"', 'Save a snapshot on this PC with a short message.', 'coding.commit-push'],
      ['git push', 'Upload your commits to GitHub.', 'coding.commit-push'],
      ['git log --oneline', 'List past commits, one per line.'],
      ['git config --global user.email "YOUR_GITHUB_EMAIL"', 'Set the email your commits use. Use the one from your GitHub account.'],
      ['gh auth login', 'Connect this PC to GitHub: GitHub.com > SSH > pick id_ed25519.pub > log in with browser.', 'coding.ssh-key'],
      ['gh repo create', 'Make a new GitHub repo for the current folder, step by step.'],
      ['Get-Content ~\\.ssh\\id_ed25519.pub', 'Show your public SSH key, to paste into GitHub > Settings > SSH and GPG keys.', 'coding.ssh-key'],
      ['ssh -T -l git github.com', 'Test the key works. "successfully authenticated" means yes.', 'coding.ssh-key']
    ] }
  ];

  /* Projects that get a friendly title, a short how-to and a copyable command on their card. */
  var SPECIAL = {
    'chat-with-my-notes': { title: 'Chat with {{AI_NAME_JS}} (RAG)', info: 'coding.rag', cmd: 'uv run chat.py',
      how: 'Open a terminal in this folder and run the command below.', note: 'Start {{AI_NAME_JS}} first so the AI is running.' }
  };
  var STARTERS = [
    { name: 'Chat-With-My-Notes', lang: 'Python', note: 'Ask questions about your own notes, offline.' },
    { name: 'Hello-World', lang: 'Mixed', note: 'A tiny "hello world" in every language.' },
    { name: 'C-CPP-Starter', lang: 'C/C++', note: 'Makefile and CMake. Press F5 in VS Code to build and debug.' },
    { name: 'Java-Starter', lang: 'Java', note: 'Maven project with 3 JUnit tests. Run mvn test.' },
    { name: 'Data-Science-Starter', lang: 'Python', note: 'uv project, explore.ipynb and a small dataset.' }
  ];

  var LAUNCH = [
    { key: 'vscode', label: 'VS Code', names: ['vscode', 'vs code', 'visual studio code', 'code'] },
    { key: 'visual-studio', label: 'Visual Studio', names: ['visual-studio', 'visual studio', 'visual studio community', 'visualstudio', 'vs'] },
    { key: 'terminal', label: 'Windows Terminal', names: ['terminal', 'windows terminal', 'wt'] },
    { key: 'rstudio', label: 'RStudio', names: ['rstudio', 'r studio'] },
    { key: 'folder-playground', label: 'Playground folder', names: ['folder-playground', 'playground', 'playground folder'] }
  ];

  var TODO = [
    { id: 'vs-signin', info: 'coding.todo-vs-signin', html: 'Sign in to <b>Visual Studio</b> with a free Microsoft account (Help &gt; Sign in) within 30 days.' },
    { id: 'github', info: 'coding.todo-github', html: 'Create a <b>GitHub</b> account, set your git email, run <code>gh auth login</code> and upload <code>~\\.ssh\\id_ed25519.pub</code>.' },
    { id: 'extensions', info: 'coding.todo-extensions', html: 'Sign out of Windows and back in once, so <b>file extensions</b> show.' },
    { id: 'continue', info: 'coding.todo-continue', html: 'In <b>Continue</b> (VS Code, Ctrl+L), pick <b>1 Smart - Qwen3 8B</b> from the model dropdown.' }
  ];

  var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="8 6 2 12 8 18"/><polyline points="16 6 22 12 16 18"/><line x1="14" y1="4" x2="10" y2="20"/></svg>';

  /* ---------- helpers ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function norm(s) { return String(s || '').toLowerCase().replace(/[_\s]+/g, ' ').trim(); }
  function ago(v) {
    if (v == null || v === '') return 'unknown';
    var t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
    if (!isFinite(t)) return 'unknown';
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    var m = s / 60, h = m / 60, d = h / 24;
    if (m < 60) return Math.round(m) + ' min ago';
    if (h < 24) return Math.round(h) + (Math.round(h) === 1 ? ' hour ago' : ' hours ago');
    if (d < 2) return 'yesterday';
    if (d < 30) return Math.round(d) + ' days ago';
    return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function copyText(text) {
    function fallback() {
      return new Promise(function (res, rej) {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        ta.remove(); ok ? res() : rej(new Error('copy failed'));
      });
    }
    if (navigator.clipboard && window.isSecureContext !== false) {
      return navigator.clipboard.writeText(text).catch(fallback);
    }
    return fallback();
  }

  var state = null;

  function render(container, ctx) {
    destroy();
    ctx = ctx || {};
    var api = ctx.api || { get: function () { return Promise.reject(new Error('no api')); }, post: function () { return Promise.reject(new Error('no api')); } };
    var toast = typeof ctx.toast === 'function' ? function (m) { try { ctx.toast(m); } catch (e) {} } : function () {};
    var st = { alive: true, timers: [], offs: [], container: container, pop: null };
    state = st;

    function on(target, ev, fn, opt) { target.addEventListener(ev, fn, opt); st.offs.push(function () { target.removeEventListener(ev, fn, opt); }); }
    function safe(p) { return Promise.resolve().then(function () { return p(); }); }
    function setGet(key) { try { return Promise.resolve(ctx.settings && ctx.settings.get ? ctx.settings.get(key) : null).catch(function () { return null; }); } catch (e) { return Promise.resolve(null); } }
    function setSet(key, val) { try { if (ctx.settings && ctx.settings.set) Promise.resolve(ctx.settings.set(key, val)).catch(function () {}); } catch (e) {} }

    /* ---- info (i) buttons ---- */
    function infoBtn(id) {
      var r = null;
      try { r = typeof ctx.info === 'function' ? ctx.info(id) : null; } catch (e) { r = null; }
      if (r && typeof r === 'object' && r.nodeType === 1) { r.classList.add('hg-coding-host-info'); return r; }
      if (typeof r === 'string' && /^\s*</.test(r)) { var w = el('span', 'hg-coding-host-info', r); return w; }
      var text = (typeof r === 'string' && r.trim()) ? r : (INFO[id] || '');
      var b = el('button', 'hg-coding-i', '\u24D8');
      b.type = 'button';
      b.setAttribute('aria-label', 'What is this?');
      b.dataset.tip = text;
      b.title = text;
      return b;
    }
    function closePop() { if (st.pop) { st.pop.remove(); st.pop = null; } }
    function openPop(btn) {
      closePop();
      var p = el('div', 'hg-coding-pop'); p.setAttribute('role', 'tooltip'); p.textContent = btn.dataset.tip;
      root.appendChild(p); st.pop = p; p._for = btn;
      var r = btn.getBoundingClientRect(), vw = document.documentElement.clientWidth;
      var w = Math.min(300, vw - 24); p.style.width = w + 'px';
      var left = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), vw - w - 12);
      var top = r.bottom + 6;
      if (top + p.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - p.offsetHeight - 6);
      p.style.left = left + 'px'; p.style.top = top + 'px';
    }

    /* ---- skeleton ---- */
    var root = el('div', 'hg-coding');
    root.innerHTML =
      '<header class="hg-coding-head"><span class="hg-coding-head-icon">' + ICON + '</span><div><h1>Coding</h1>' +
      '<p class="hg-coding-muted">Your projects, your tools and the commands you need. Everything here works offline.</p></div></header>' +
      '<section class="hg-coding-card" data-sec="projects"><div class="hg-coding-sec-head"><h2>Your projects</h2><span class="hg-coding-muted hg-coding-small" data-r="proj-note"></span></div><div class="hg-coding-projects" data-r="projects"><p class="hg-coding-muted">Loading projects...</p></div></section>' +
      '<section class="hg-coding-card" data-sec="launch"><div class="hg-coding-sec-head"><h2>Launch</h2><span class="hg-coding-muted hg-coding-small" data-r="launch-note"></span></div><div class="hg-coding-launch" data-r="launch"></div></section>' +
      '<section class="hg-coding-card" data-sec="sheet"><div class="hg-coding-sec-head"><h2>Cheat sheet</h2><span class="hg-coding-muted hg-coding-small">Type these in Windows Terminal, inside your project folder.</span></div><p class="hg-coding-aitip">Ctrl+L opens your local AI in VS Code. Type / there for shortcuts like Explain this error or Make a study plan.</p><div class="hg-coding-tabs" role="tablist" data-r="tabs"></div><div data-r="panel" role="tabpanel"></div></section>' +
      '<div class="hg-coding-grid">' +
      '<section class="hg-coding-card" data-sec="ai"><div class="hg-coding-sec-head"><h2>Your AI coding tool (offline)</h2></div><div data-r="ai"></div></section>' +
      '<section class="hg-coding-card" data-sec="todo"><div class="hg-coding-sec-head"><h2>To-do for you (coding)</h2><span class="hg-coding-muted hg-coding-small" data-r="todo-count"></span></div><ul class="hg-coding-todo" data-r="todo"></ul></section>' +
      '</div>';
    container.innerHTML = '';
    container.appendChild(root);
    function $(r) { return root.querySelector('[data-r="' + r + '"]'); }

    on(root, 'click', function (e) {
      var i = e.target.closest('.hg-coding-i');
      if (i && root.contains(i)) { e.preventDefault(); e.stopPropagation(); if (st.pop && st.pop._for === i) closePop(); else openPop(i); return; }
      var c = e.target.closest('[data-copy]');
      if (c) {
        var txt = c.getAttribute('data-copy');
        copyText(txt).then(function () {
          c.classList.add('hg-coding-copied'); c.textContent = 'Copied';
          st.timers.push(setTimeout(function () { if (st.alive) { c.classList.remove('hg-coding-copied'); c.textContent = 'Copy'; } }, 1400));
          toast('Copied: ' + txt);
        }, function () { toast('Could not copy. Select the text and press Ctrl+C.'); });
        return;
      }
    });
    on(document, 'click', function (e) { if (st.pop && !st.pop.contains(e.target)) closePop(); });
    on(document, 'keydown', function (e) { if (e.key === 'Escape') closePop(); });
    on(window, 'scroll', closePop, true);
    on(window, 'resize', closePop);

    /* ---- 1. projects ---- */
    function renderStarters(msg) {
      var box = $('projects');
      $('proj-note').textContent = msg;
      box.innerHTML = '';
      STARTERS.forEach(function (s) {
        var c = el('article', 'hg-coding-proj');
        c.innerHTML = '<div class="hg-coding-proj-top"><span class="hg-coding-badge">' + esc(s.lang) + '</span></div>' +
          '<h3>' + esc(s.name) + '</h3><p class="hg-coding-small">' + esc(s.note) + '</p>' +
          '<p class="hg-coding-path" title="' + esc(PLAY + '\\' + s.name) + '">' + esc(PLAY + '\\' + s.name) + '</p>';
        addSpecial(c, s.name);
        box.appendChild(c);
      });
    }
    /* Friendly title, how-to, copyable command and (i) for special projects such as the notes chat. */
    function addSpecial(card, name) {
      var sp = SPECIAL[String(name || '').toLowerCase()];
      if (!sp) return;
      card.classList.add('hg-coding-proj-special');
      var h3 = card.querySelector('h3');
      if (h3) { h3.textContent = sp.title + ' '; h3.appendChild(infoBtn(sp.info)); h3.insertAdjacentHTML('afterend', '<p class="hg-coding-small hg-coding-muted hg-coding-folder">' + esc(name) + '</p>'); }
      var wrap = el('div', 'hg-coding-special');
      wrap.appendChild(el('p', 'hg-coding-small', esc(sp.how)));
      var cw = el('div', 'hg-coding-codewrap'), pre = el('pre', 'hg-coding-code'); pre.tabIndex = 0;
      var code = document.createElement('code'); code.textContent = sp.cmd; pre.appendChild(code);
      var cp = el('button', 'hg-coding-copy', 'Copy'); cp.type = 'button'; cp.setAttribute('data-copy', sp.cmd); cp.setAttribute('aria-label', 'Copy command: ' + sp.cmd);
      cw.appendChild(pre); cw.appendChild(cp); wrap.appendChild(cw);
      wrap.appendChild(el('p', 'hg-coding-small hg-coding-muted', esc(sp.note)));
      var btns = card.querySelector('.hg-coding-btns');
      if (btns) card.insertBefore(wrap, btns); else card.appendChild(wrap);
    }
    function renderProjects(list) {
      var box = $('projects');
      box.innerHTML = '';
      $('proj-note').textContent = list.length + (list.length === 1 ? ' project' : ' projects') + ', newest first';
      list.slice().sort(function (a, b) {
        var ta = typeof a.lastModified === 'number' ? a.lastModified : Date.parse(a.lastModified) || 0;
        var tb = typeof b.lastModified === 'number' ? b.lastModified : Date.parse(b.lastModified) || 0;
        return tb - ta;
      }).forEach(function (p) {
        var c = el('article', 'hg-coding-proj');
        var dot = p.branch || p.dirty != null
          ? '<span class="hg-coding-git">' + (p.branch ? '<span class="hg-coding-branch" title="Git branch">' + esc(p.branch) + '</span>' : '') +
            (p.dirty ? '<span class="hg-coding-dot hg-coding-dot-dirty" title="Uncommitted changes"></span><span class="hg-coding-small hg-coding-muted">changes</span>'
                     : (p.branch ? '<span class="hg-coding-dot hg-coding-dot-clean" title="All changes committed"></span>' : '')) + '</span>'
          : '<span class="hg-coding-small hg-coding-muted">not a git repo</span>';
        c.innerHTML = '<div class="hg-coding-proj-top"><span class="hg-coding-badge">' + esc(p.lang || 'Code') + '</span>' + dot + '</div>' +
          '<h3>' + esc(p.name) + '</h3>' +
          '<p class="hg-coding-small hg-coding-muted">Last edited ' + esc(ago(p.lastModified)) + '</p>' +
          '<p class="hg-coding-path" title="' + esc(p.path || (DEV + '\\' + (p.group || 'Playground') + '\\' + p.name)) + '">' + esc(p.path || (DEV + '\\' + (p.group || 'Playground') + '\\' + p.name)) + '</p>' +
          '<div class="hg-coding-btns"><button type="button" class="hg-coding-btn hg-coding-btn-primary" data-act="code">Open in VS Code</button>' +
          '<button type="button" class="hg-coding-btn" data-act="folder">Open folder</button></div>';
        c.querySelector('[data-act="code"]').onclick = function () { launchProject(p, false, this); };
        c.querySelector('[data-act="folder"]').onclick = function () { launchProject(p, true, this); };
        addSpecial(c, p.name);
        box.appendChild(c);
      });
    }
    function launchProject(p, folder, btn) {
      btn.disabled = true;
      var body = folder ? { id: p.id, folder: true } : { id: p.id };
      safe(function () { return api.post('/api/launch-project', body); }).then(function (r) {
        if (r && r.ok === false) throw new Error(r.error || 'failed');
        toast((folder ? 'Opening folder ' : 'Opening in VS Code: ') + p.name);
      }).catch(function () { toast('Could not open ' + p.name + '. Is the app running?'); })
        .then(function () { st.timers.push(setTimeout(function () { btn.disabled = false; }, 1200)); });
    }
    safe(function () { return api.get('/api/projects'); }).then(function (r) {
      if (!st.alive) return;
      var list = Array.isArray(r) ? r : (r && Array.isArray(r.projects) ? r.projects : null);
      if (!list) throw new Error('bad');
      if (!list.length) renderStarters('No projects found yet. These are the starters in Developer\\Playground.');
      else renderProjects(list);
    }).catch(function () { if (st.alive) renderStarters('The app\'s background part is off, so here are the starter projects in your Playground folder. Open them from File Explorer.'); });

    /* ---- 2. launch ---- */
    var launchBox = $('launch');
    var launchBtns = LAUNCH.map(function (L) {
      var b = el('button', 'hg-coding-btn hg-coding-launch-btn', esc(L.label));
      b.type = 'button'; b.disabled = true; b.title = 'Checking...';
      launchBox.appendChild(b);
      return b;
    });
    function findApp(apps, L) {
      var byId = apps.filter(function (a) { return a && norm(a.id) === norm(L.key); })[0];
      if (byId) return byId;
      return apps.filter(function (a) { return a && (L.names.indexOf(norm(a.id)) >= 0 || L.names.indexOf(norm(a.name)) >= 0); })[0] || null;
    }
    function isAvail(a) { return !!a && a.available !== false && a.installed !== false && a.exists !== false && a.ok !== false; }
    safe(function () { return api.get('/api/apps'); }).then(function (r) {
      if (!st.alive) return;
      var apps = Array.isArray(r) ? r : (r && Array.isArray(r.apps) ? r.apps : (r && typeof r === 'object' ? Object.keys(r).map(function (k) { var v = r[k]; return typeof v === 'object' ? Object.assign({ id: k }, v) : { id: k, available: !!v }; }) : []));
      var missing = 0;
      LAUNCH.forEach(function (L, i) {
        var a = findApp(apps, L), b = launchBtns[i];
        if (isAvail(a)) {
          b.disabled = false; b.title = 'Open ' + L.label;
          b.onclick = function () {
            b.disabled = true;
            safe(function () { return api.post('/api/launch', { id: a.id }); }).then(function (res) {
              if (res && res.ok === false) throw new Error('failed');
              toast('Opening ' + L.label);
            }).catch(function () { toast('Could not open ' + L.label + '.'); })
              .then(function () { st.timers.push(setTimeout(function () { b.disabled = false; }, 1200)); });
          };
        } else { missing++; b.title = L.label + ' was not found on this PC'; }
      });
      $('launch-note').textContent = missing ? 'Greyed out = not found on this PC.' : '';
    }).catch(function () {
      if (!st.alive) return;
      launchBtns.forEach(function (b) { b.title = 'Needs the app\'s background part'; });
      $('launch-note').textContent = 'The app\'s background part is off. Use the Start menu instead.';
    });

    /* ---- 3. cheat sheet ---- */
    var tabs = $('tabs'), panel = $('panel');
    var tabBtns = SHEET.map(function (t) {
      var b = el('button', 'hg-coding-tab', esc(t.label));
      b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.tab = t.id;
      b.onclick = function () { showTab(t.id, true); };
      tabs.appendChild(b);
      return b;
    });
    on(tabs, 'keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      var i = tabBtns.indexOf(document.activeElement); if (i < 0) return;
      var n = tabBtns[(i + (e.key === 'ArrowRight' ? 1 : tabBtns.length - 1)) % tabBtns.length];
      n.focus(); n.click();
    });
    function showTab(id, save) {
      var t = SHEET.filter(function (s) { return s.id === id; })[0] || SHEET[0];
      tabBtns.forEach(function (b) { var on = b.dataset.tab === t.id; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
      panel.innerHTML = '';
      var intro = el('div', 'hg-coding-intro');
      intro.appendChild(el('span', '', esc(t.intro)));
      if (t.info && t.info.length) {
        var chips = el('span', 'hg-coding-chips');
        t.info.forEach(function (id) {
          var chip = el('span', 'hg-coding-chip', esc(id.replace('coding.', '').replace('ssh-key', 'SSH key').replace('commit-push', 'commit / push').replace('path', 'PATH').replace('maven', 'Maven').replace('junit', 'JUnit').replace('cmake', 'CMake')) + ' ');
          chip.appendChild(infoBtn(id));
          chips.appendChild(chip);
        });
        intro.appendChild(chips);
      }
      panel.appendChild(intro);
      var list = el('div', 'hg-coding-cmds');
      t.cmds.forEach(function (c) {
        var row = el('div', 'hg-coding-cmd');
        var codeWrap = el('div', 'hg-coding-codewrap');
        var pre = el('pre', 'hg-coding-code'); pre.tabIndex = 0;
        var code = document.createElement('code'); code.textContent = c[0]; pre.appendChild(code);
        var cp = el('button', 'hg-coding-copy', 'Copy'); cp.type = 'button'; cp.setAttribute('data-copy', c[0]); cp.setAttribute('aria-label', 'Copy command: ' + c[0]);
        codeWrap.appendChild(pre); codeWrap.appendChild(cp);
        var ex = el('p', 'hg-coding-explain'); ex.appendChild(document.createTextNode(c[1] + ' '));
        if (c[2]) ex.appendChild(infoBtn(c[2]));
        row.appendChild(codeWrap); row.appendChild(ex);
        list.appendChild(row);
      });
      panel.appendChild(list);
      if (save) setSet('coding.tab', t.id);
    }
    showTab('c', false);
    setGet('coding.tab').then(function (v) { if (st.alive && v && typeof v === 'string') showTab(v, false); });

    /* ---- 4. AI helper ---- */
    var ai = $('ai');
    ai.innerHTML =
      '<div class="hg-coding-status" data-r="ollama"><span class="hg-coding-dot"></span><span>Checking Ollama...</span></div>' +
      '<ol class="hg-coding-steps">' +
      '<li>Open <b>Ollama</b> from the Start menu (it does not start with Windows). <span data-i="coding.ollama"></span></li>' +
      '<li>In VS Code press <kbd>Ctrl</kbd>+<kbd>L</kbd> to open <b>Continue</b>. <span data-i="coding.continue"></span></li>' +
      '<li>Chat uses <b>1 Smart - Qwen3 8B</b> (the default). Ask it to explain an error or a line of code.</li>' +
      '<li><b>5 Coder</b> suggests code as you type. Press <kbd>Tab</kbd> to accept.</li>' +
      '<li>Select code and press <kbd>Ctrl</kbd>+<kbd>I</kbd> to ask for an inline edit.</li>' +
      '</ol>' +
      '<p class="hg-coding-small hg-coding-muted">It all runs on this PC: no account, nothing sent online. This app only shows how; it runs no AI itself.</p>';
    Array.prototype.forEach.call(ai.querySelectorAll('[data-i]'), function (s) { s.replaceWith(infoBtn(s.getAttribute('data-i'))); });
    function ollamaState(v) {
      if (v == null) return null;
      if (typeof v === 'boolean') return v;
      if (typeof v === 'string') return /^(up|on|ok|running|active|started|true)$/i.test(v);
      if (typeof v === 'object') {
        if ('running' in v) return !!v.running;
        if ('ok' in v) return !!v.ok;
        if ('up' in v) return !!v.up;
        if ('state' in v || 'status' in v) return ollamaState(v.state || v.status);
      }
      return null;
    }
    function pollOllama() {
      safe(function () { return api.get('/api/status'); }).then(function (r) {
        var s = ollamaState(r && r.services ? r.services.ollama : null);
        setOllama(s === true ? 'on' : s === false ? 'off' : 'unknown');
      }).catch(function () { setOllama('unknown'); });
    }
    function setOllama(k) {
      if (!st.alive) return;
      var box = $('ollama');
      box.className = 'hg-coding-status hg-coding-status-' + k;
      box.innerHTML = '<span class="hg-coding-dot"></span><span>' + (k === 'on' ? '<b>Ollama is running.</b> Continue is ready.'
        : k === 'off' ? '<b>Ollama is off.</b> Open it from the Start menu before using Continue.'
        : '<b>Ollama status unknown.</b> The app\'s background part could not check it.') + '</span>';
    }
    pollOllama();
    st.timers.push(setInterval(function () { if (!document.hidden) pollOllama(); }, 15000));

    /* ---- 5. to-do ---- */
    var todoBox = $('todo'), done = {};
    function drawTodo() {
      todoBox.innerHTML = '';
      var n = 0;
      TODO.forEach(function (t) {
        if (done[t.id]) n++;
        var li = el('li', 'hg-coding-todo-item' + (done[t.id] ? ' hg-coding-done' : ''));
        var lab = document.createElement('label');
        var cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!done[t.id];
        cb.onchange = function () { done[t.id] = cb.checked; setSet('coding.todo', Object.assign({}, done)); drawTodo(); };
        var span = el('span', '', t.html);
        lab.appendChild(cb); lab.appendChild(span);
        li.appendChild(lab); li.appendChild(infoBtn(t.info));
        todoBox.appendChild(li);
      });
      $('todo-count').textContent = n === TODO.length ? 'All done. Nice.' : n + ' of ' + TODO.length + ' done';
    }
    drawTodo();
    setGet('coding.todo').then(function (v) {
      if (!st.alive || !v) return;
      if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return; } }
      if (typeof v === 'object') { done = Object.assign({}, v); drawTodo(); }
    });
  }

  function destroy() {
    var st = state; state = null;
    if (!st) return;
    st.alive = false;
    st.timers.forEach(function (t) { clearTimeout(t); clearInterval(t); });
    st.offs.forEach(function (f) { try { f(); } catch (e) {} });
    if (st.pop) st.pop.remove();
    if (st.container) st.container.innerHTML = '';
  }

  window.HGViews.coding = { title: 'Coding', icon: ICON, render: render, destroy: destroy };
})();
