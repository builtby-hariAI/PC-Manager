"""Builds Developer\\Start Here\\index.html (the PC Manager page) from gift-page-template.html.

Generic version (USB toolkit). Everything personal comes from JSON files, nothing is hard-coded:
  --config        config.json (ownerName, appName, noteText, noteEnabled, theme, accent, topGames, gamesDrive, fastDrive, aiTools, devStarters)
  --hardware      pc-info.json written by Install-PCManager.ps1 (cpu, gpu, ram, board, drives, os); optional
  --before-after  before-after.json filled in by Hari for this PC; optional
  --changes       changes.json (what / where / undo per change); optional
  --out           where to write index.html
  --prebuilt      write the fallback page used when the target PC has no Python: personal values become
                  @@TOKENS@@ and the <!--IF:X--> blocks stay in, so the installer can finish it in PowerShell.

Run:  python -I build-gift-page.py --config ..\\config.json --hardware pc-info.json --out "...\\Start Here\\index.html"
Standard library only. Works with any Python 3.8+.
"""
import argparse
import datetime
import html
import json
import os
import re
import shutil
import sys

TOOLS = os.path.dirname(os.path.abspath(__file__))
TEMPLATE = os.path.join(TOOLS, "gift-page-template.html")
MODULES = os.path.join(TOOLS, "gift-modules")
STANDIN_GLOSSARY = os.path.join(TOOLS, "gift-glossary-standin.json")
LAZY_MANIFEST = os.path.join(TOOLS, "gift-lazy-manifest.json")
LAZY_LOADER = os.path.join(TOOLS, "gift-lazy-loader.js")
SECRET = re.compile(r"(password\s*[:=]|passwd|api[_-]?key\s*[:=]|BEGIN [A-Z ]*PRIVATE KEY)", re.I)
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}")


def nodash(s):
    """No em/en dashes in anything the page shows."""
    s = str(s)
    s = re.sub(r"(\d)\s*[\u2013\u2014]\s*(\d)", r"\1 to \2", s)
    return s.replace(" \u2014 ", ", ").replace("\u2014", "-").replace(" \u2013 ", ", ").replace("\u2013", "-")


def esc(s):
    return html.escape(nodash(s if s is not None else ""), quote=True)


def js_str(s):
    """Text that goes inside a JS string literal ('...' or "...")."""
    return nodash(s).replace("\\", "\\\\").replace('"', '\\"').replace("'", "\\'").replace("<", "\\x3c")


def read_json(path, default=None):
    if not path or not os.path.exists(path):
        return default
    with open(path, encoding="utf-8-sig") as fh:
        return json.load(fh)


# ------------------------------------------------------------------ glossary + modules (same as the original build)
def glossary_entries(fill):
    out = {}
    if os.path.exists(STANDIN_GLOSSARY):
        for k, v in read_json(STANDIN_GLOSSARY, {}).items():
            out[k] = (v["term"], v["text"])
    p = os.path.join(MODULES, "glossary.json")
    if os.path.exists(p):
        try:
            g = read_json(p, {})
            items = g.items() if isinstance(g, dict) else ((e.get("id"), e) for e in g)
            for k, e in items:
                if not k or not isinstance(e, dict):
                    continue
                text = " ".join(x for x in (e.get("short"), ("Normal: " + e["normal"]) if e.get("normal") else "",
                                            ("Worry if: " + e["worry"]) if e.get("worry") else "") if x)
                out[k] = (e.get("term") or k, text or e.get("text", ""))
        except Exception as ex:
            print(f"glossary.json skipped: {ex}")
    return {k: (fill(v[0]), fill(v[1])) for k, v in out.items()}


def glossary_html(fill):
    """The glossary is data, not markup: the shell builds the term lookup (info tooltips) from this JSON and draws the rows
    only when the Glossary page is first opened."""
    g = glossary_entries(fill)
    rows = [[k, nodash(v[0]), nodash(v[1])] for k, v in sorted(g.items(), key=lambda kv: kv[1][0].lower())]
    j = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/").replace("<!--", "<\\u0021--")
    return ('  <section class="panel" id="glossary-wrap" aria-labelledby="gl-h" style="margin-top:18px">\n'
            '    <div class="panel-h"><span class="label" id="gl-h">Glossary: every term in this app, in plain English</span><span class="count" id="gl-count"></span></div>\n'
            '    <input type="search" id="gl-q" placeholder="Search, e.g. VRAM, hotspot, G-SYNC" autocomplete="off" aria-label="Search the glossary">\n'
            '    <dl class="glossary" id="glossary"></dl>\n'
            f'    <script type="application/json" id="data-glossary">{j}</script>\n  </section>\n')


def module_scripts(fill, split_dir=None):
    """Page modules. Eager ones (charts first, then the rest) are inlined as before. Modules listed in gift-lazy-manifest.json
    (plain pages: Stats, Fans, Brain, Settings...) are not run at start-up: the shell gets a stub with their menu title and icon
    (gift-lazy-loader.js) and their CSS + code load when the page is first opened. One-file build: the code sits in inert
    <script type="text/plain" data-lazy> blocks that are dropped once loaded. split_dir: write app/lazy/<file> instead (needs a static route)."""
    if not os.path.isdir(MODULES):
        return ""
    man = read_json(LAZY_MANIFEST, {}) or {}
    lazy_files = set(man) | {m["css"] for m in man.values() if m.get("css")}
    js = sorted(f for f in os.listdir(MODULES) if f.endswith(".js"))
    js.sort(key=lambda f: (f != "charts.js", f))
    css = sorted(f for f in os.listdir(MODULES) if f.endswith(".css"))

    def read(f):
        with open(os.path.join(MODULES, f), encoding="utf-8-sig") as fh:
            return fill(nodash(fh.read()))

    def wrap(f, code):
        return "try {\n" + code + "\n} catch (e) { if (window.console) console.error(\"[module " + f + "]\", e); }"
    out, lazy_out = [], []
    for f in css:
        code = min_css(read(f))
        if f in lazy_files:
            lazy_out.append((f, code))
        else:
            out.append('<style data-module="' + f + '">\n' + code.replace("</style", "<\\/style") + "\n</style>")
    for f in js:
        code = read(f)
        if f in lazy_files:
            lazy_out.append((f, wrap(f, code)))
        else:
            out.append('<script data-module="' + f + '">\n' + wrap(f, code.replace("</script", "<\\/script")) + "\n</script>")
    if man:
        with open(LAZY_LOADER, encoding="utf-8") as fh:
            loader = fh.read().replace("__LAZY_MANIFEST__", json.dumps(man, ensure_ascii=False).replace("</", "<\\/"))
        out.append('<script data-module="gift-lazy-loader.js">\n' + fill(nodash(loader)) + "\n</script>")
        for f, code in lazy_out:
            if split_dir:
                os.makedirs(split_dir, exist_ok=True)
                with open(os.path.join(split_dir, f), "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(code + "\n")
            else:
                out.append('<script type="text/plain" data-lazy="' + f + '">\n' + code.replace("</script", "<\\/script") + "\n</script>")
    print("modules (eager):", ", ".join(f for f in css + js if f not in lazy_files))
    print("modules (lazy):", ", ".join(sorted(f for f, _ in lazy_out)), "->", "app/lazy/" if split_dir else "inline, loaded on first use")
    return "\n".join(out)


def min_css(c):
    """Strip comments and collapse whitespace in a stylesheet (quoted strings are left alone)."""
    parts = re.split(r"""("(?:[^"\\
]|\\.)*"|'(?:[^'\\
]|\\.)*')""", c)
    for i in range(0, len(parts), 2):
        t = re.sub(r"/\*.*?\*/", "", parts[i], flags=re.S)
        t = re.sub(r"\s+", " ", t)
        parts[i] = re.sub(r" ?([{};,>]) ?", r"\1", t)
    return "".join(parts).strip()


# ------------------------------------------------------------------ helpers for the personal parts
def possessive(name):
    name = name.strip()
    return name + ("'" if name.lower().endswith("s") else "'s")


def flag(v, auto_path):
    """true/false, or "auto": on when the folder exists."""
    if isinstance(v, bool):
        return v
    if str(v).lower() in ("true", "yes", "on", "1"):
        return True
    if str(v).lower() in ("false", "no", "off", "0"):
        return False
    return os.path.isdir(auto_path)


def letter(d):
    m = re.match(r"\s*([A-Za-z])", str(d or ""))
    return m.group(1).upper() + ":" if m else ""


def gb(x):
    try:
        return f"{float(x):.0f} GB"
    except (TypeError, ValueError):
        return ""


def table(head, rows, cls="stack cmp"):
    th = "".join(f"<th>{esc(h)}</th>" for h in head)
    body = ""
    for r in rows:
        cells = list(r) + [""] * (len(head) - len(r))
        body += "<tr>" + "".join(
            (f'<td data-label="{esc(head[i])}"><b>{esc(c)}</b></td>' if i == 0 else f'<td data-label="{esc(head[i])}">{esc(c)}</td>')
            for i, c in enumerate(cells[:len(head)])) + "</tr>"
    return f'<div class="tablewrap"><table class="{cls}"><thead><tr>{th}</tr></thead><tbody>{body}</tbody></table></div>'


def before_after_html(ba):
    if not ba or not ba.get("sections"):
        return ('<p class="lede">Nothing filled in for this PC yet.</p>'
                '<div class="note">Hari: copy <span class="path">before-after.example.json</span> to <span class="path">before-after.json</span> '
                'next to the installer, fill in what the PC looked like before and after, and run the installer again.</div>')
    out = []
    if ba.get("intro"):
        out.append(f'<p class="lede">{esc(ba["intro"])}</p>')
    secs = ba["sections"]
    nav = "".join(f'<a href="#ba-{i}">{esc(s.get("title", ""))}</a>' for i, s in enumerate(secs))
    out.append(f'<nav class="subnav" aria-label="Before and after sections">{nav}</nav>')
    for i, s in enumerate(secs):
        out.append(f'<h3 class="sub" id="ba-{i}">{esc(s.get("title", ""))}</h3>')
        if s.get("intro"):
            out.append(f'<p class="lede">{esc(s["intro"])}</p>')
        if s.get("rows"):
            out.append(table(s.get("columns") or ["Item", "Before", "After"], s["rows"]))
        if s.get("before") or s.get("after"):
            li = lambda xs: "".join(f"<li>{esc(x)}</li>" for x in (xs or []))
            out.append('<div class="grid">'
                       f'<div class="card"><h3>Before</h3><ul>{li(s.get("before"))}</ul></div>'
                       f'<div class="card"><h3>After</h3><ul>{li(s.get("after"))}</ul></div></div>')
    return "\n".join(out)


def icon_png(size):
    """Default app icon, drawn in pure Python: accent ring + 'H' on a dark rounded square (4x supersampled PNG)."""
    import struct, zlib, base64, math
    bg, ac = (15, 20, 29), (108, 196, 255)
    ss = 4; n = size * ss; c = n / 2.0; rr = n * 0.22
    def inside_round(x, y):
        dx = max(abs(x - c) - (c - rr), 0); dy = max(abs(y - c) - (c - rr), 0)
        return dx * dx + dy * dy <= rr * rr
    def ink(x, y):
        d = math.hypot(x - c, y - c)
        if n * 0.34 <= d <= n * 0.40:  # ring with a gap on the lower right (like the sidebar mark)
            ang = math.degrees(math.atan2(y - c, x - c)) % 360
            if not (20 <= ang <= 70):
                return True
        u, v = (x - c) / n, (y - c) / n
        if abs(v) <= 0.17 and (abs(u + 0.10) <= 0.035 or abs(u - 0.10) <= 0.035):
            return True
        if abs(v) <= 0.03 and abs(u) <= 0.10:
            return True
        return False
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            a = r = g = bl = 0
            for sy in range(ss):
                for sx in range(ss):
                    x = px * ss + sx + 0.5; y = py * ss + sy + 0.5
                    if inside_round(x, y):
                        col = ac if ink(x, y) else bg
                        r += col[0]; g += col[1]; bl += col[2]; a += 1
            k = ss * ss
            row += bytes([r // a if a else 0, g // a if a else 0, bl // a if a else 0, 255 * a // k])
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


def icon_links(app_name):
    import json, urllib.parse
    i32, i192 = icon_png(32), icon_png(192)
    man = json.dumps({"name": app_name, "short_name": app_name, "display": "standalone", "background_color": "#0b0f17", "theme_color": "#0b0f17",
                      "icons": [{"src": i192, "sizes": "192x192", "type": "image/png"}]})
    return (f'<link rel="icon" type="image/png" sizes="32x32" href="{i32}" id="fav32">\n'
            f'<link rel="icon" type="image/png" sizes="192x192" href="{i192}" id="fav192">\n'
            f'<link rel="apple-touch-icon" href="{i192}" id="favapple">\n'
            f'<link rel="manifest" href="data:application/manifest+json,{urllib.parse.quote(man)}">\n'
            '<meta name="theme-color" content="#0b0f17">\n'
            '<script>(function () { try { var f = localStorage.getItem("hg-favicon"); if (f && /^data:image\\/png;base64,/.test(f)) { ["fav32", "fav192", "favapple"].forEach(function (id) { var l = document.getElementById(id); if (l) l.href = f; }); } } catch (e) {} })();</script>')



def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--hardware")
    ap.add_argument("--before-after", dest="ba")
    ap.add_argument("--changes")
    ap.add_argument("--out", required=True)
    ap.add_argument("--profile", default=os.environ.get("USERPROFILE", r"C:\Users\you"))
    ap.add_argument("--prebuilt", action="store_true")
    ap.add_argument("--no-backup", action="store_true")
    ap.add_argument("--inline", action="store_true", help="accepted: this builder always inlines (one file)")
    ap.add_argument("--split", action="store_true", help="write the lazy page modules to <out folder>/app/lazy/ instead of inlining them (needs a static route for app/lazy/; not with --prebuilt)")
    a = ap.parse_args()

    cfg = read_json(a.config, {}) or {}
    hw = read_json(a.hardware, None) or cfg.get("hardware") or {}
    ba = read_json(a.ba, None)
    changes = read_json(a.changes, []) or []
    pre = a.prebuilt
    if a.split and pre:
        sys.exit("--split cannot be combined with --prebuilt (the installer fills the placeholders of a single file)")
    split_dir = os.path.join(os.path.dirname(os.path.abspath(a.out)), "app", "lazy") if a.split else None
    dev = os.path.join(a.profile, "Developer")

    owner = (cfg.get("ownerName") or "").strip() or "there"
    app = (cfg.get("appName") or "").strip() or "PC Manager"
    note = (cfg.get("noteText") or "").strip() or (
        f"{owner}, this PC is set up, cleaned and tested for you. This app shows what's on it, starts things in one click "
        f"and lists what was changed. Enjoy it! - Hari")
    note_on = cfg.get("noteEnabled", True) not in (False, "false", "no", 0)
    theme = "light" if str(cfg.get("theme", "dark")).lower() == "light" else "dark"
    accent = str(cfg.get("accent") or "").strip()
    fast = letter(cfg.get("fastDrive")) or "C:"
    games = letter(cfg.get("gamesDrive")) or letter(hw.get("gamesDrive")) or fast
    gpu = (hw.get("gpu") or "").strip()
    gpu_short = re.sub(r"^(NVIDIA\s+GeForce|NVIDIA|AMD\s+Radeon|AMD|Intel\(R\)|Intel)\s+", "", gpu).strip() if gpu else ""
    nvidia = "nvidia" in gpu.lower()
    vram = gb(hw.get("gpuVramGB"))

    # "<Owner> AI": the owner's local AI, vault and desktop shortcut (config.json "aiName" overrides)
    ai_name = re.sub(r"[^A-Za-z0-9 \-]", "", (cfg.get("aiName") or "").strip()) or (f"{owner} AI" if owner != "there" else "My AI")
    ai_name = re.sub(r"[^A-Za-z0-9 \-]", "", ai_name) or "My AI"
    vals = {
        "OWNER_NAME": owner, "OWNER_PLAIN": re.sub(r"[^A-Za-z0-9 \-]", "", owner) or "there", "AI_NAME": ai_name,
        "OWNER_POSS": possessive(owner) if owner != "there" else "Your",
        "APP_NAME": app, "NOTE": note, "THEME": theme,
        "GAMES_DRIVE": games, "GAMES_L": games[0].lower(), "FAST_DRIVE": fast, "FAST_L": fast[0].lower(),
        "PROFILE": a.profile, "GPU_NAME": gpu_short or "graphics card", "GPU_FULL": gpu or "your graphics card",
        "CPU_NAME": hw.get("cpu") or "your processor", "BOARD_NAME": hw.get("board") or "your motherboard",
        "PC_NAME": hw.get("computerName") or "MY-PC", "PC_MODEL": hw.get("model") or "Your PC", "GPU_VRAM": vram, "RAM_TYPE": hw.get("ramType") or "RAM",
        "RAM_DESC": hw.get("ram") or "", "OS_NAME": hw.get("os") or "Windows",
        "STORAGE": " + ".join(dict.fromkeys(d.get("kind") or "Drive" for d in (hw.get("drives") or []))) or "Storage",
        "STORAGE_SIZES": " + ".join(gb(d.get("sizeGB")) for d in (hw.get("drives") or []) if d.get("sizeGB")),
        "TOP_GAMES_LIST": json.dumps([g.get("name").strip() for g in (cfg.get("topGames") or [])
                                      if isinstance(g, dict) and (g.get("name") or "").strip()], ensure_ascii=False),
    }
    if pre:  # the installer fills these in PowerShell (html-escaped there)
        vals.update({k: f"@@{k}@@" for k in ("OWNER_NAME", "OWNER_PLAIN", "AI_NAME", "OWNER_POSS", "APP_NAME", "NOTE", "THEME", "GAMES_DRIVE", "GAMES_L", "FAST_DRIVE", "FAST_L", "PROFILE")})
        vals.update({"GPU_NAME": "graphics card", "GPU_FULL": "your graphics card", "CPU_NAME": "your processor", "BOARD_NAME": "your motherboard",
                     "PC_NAME": "MY-PC", "PC_MODEL": "Your PC", "GPU_VRAM": "", "RAM_TYPE": "RAM", "RAM_DESC": "", "OS_NAME": "Windows", "STORAGE": "Storage",
                     "STORAGE_SIZES": "", "TOP_GAMES_LIST": "[]"})

    def fill(text, js=False):
        """{{X}} -> html-escaped value; {{X_JS}} -> JS-string-escaped value. Used for template and modules."""
        def rep(m):
            k, kind = m.group(1), m.group(2)
            if k not in vals:
                return m.group(0)
            v = vals[k]
            if v.startswith("@@"):
                return v[:-2] + "_JS@@" if kind == "_JS" else v
            return js_str(v) if kind == "_JS" else esc(v)
        return re.sub(r"\{\{([A-Z_]+?)(_JS)?\}\}", rep, text)

    # ---------------- hardware bits
    chips, rig = [], []
    if not pre and hw:
        if hw.get("cpu"):
            chips.append(hw["cpu"]); rig.append(("CPU", hw["cpu"] + (f" ({hw['cores']} cores)" if hw.get("cores") else "")))
        if gpu:
            chips.append(gpu_short + (f" \u00b7 {vram}" if vram else "")); rig.append(("GPU", gpu + (f", {vram}" if vram else "")))
        if hw.get("ram"):
            chips.append(hw["ram"]); rig.append(("RAM", hw["ram"]))
        if hw.get("board"):
            chips.append(hw["board"]); rig.append(("Board", hw["board"]))
    chips_html = "".join(f'<span class="chip">{esc(c)}</span>' for c in chips)
    chips_html += '<span class="chip" id="chip-monitor">Monitor: yours</span>'
    if hw.get("os") and not pre:
        chips_html += f'<span class="chip">{esc(hw["os"])}</span>'
    rig_html = "<ul>" + "".join(f"<li><b>{esc(k)}</b> {esc(v)}</li>" for k, v in rig)
    if not rig:
        rig_html += '<li>Live details show here when the app is opened from the desktop icon.</li>'
    rig_html += '<li><b>Monitor</b> <span id="rig-monitor">Yours (set it up in <a href="#fh-monitor">your first hour</a>)</span></li></ul>'

    drives = [d for d in (hw.get("drives") or []) if letter(d.get("letter"))]
    if not drives or pre:
        drives = [{"letter": fast, "label": "System"}] + ([{"letter": games, "label": "Games"}] if games != fast else [])
    drive_html = ""
    for d in drives:
        L = letter(d.get("letter")); l = L[0].lower()
        model = " ".join(x for x in (d.get("model"), d.get("kind")) if x)
        drive_html += (f'<div class="drive"><div class="dh"><b>{esc(L)} {esc(d.get("label") or "")}</b><span class="count">{esc(model)}</span></div>'
                       f'<div class="bar"><i id="d-{l}-bar"></i></div><span class="count"><b id="d-{l}-free">{esc(gb(d.get("freeGB")) or "--")}</b> free'
                       f'<span id="d-{l}-tot"></span></span></div>')
    hw_rows = "".join(f'<tr><td data-label="Part"><b>{esc(k)}</b></td><td data-label="Details">{esc(v)}</td></tr>' for k, v in rig)
    hw_rows += "".join(f'<tr><td data-label="Part"><b>Drive {esc(letter(d.get("letter")))}</b></td><td data-label="Details">'
                       f'{esc(" ".join(str(x) for x in (d.get("model"), d.get("kind"), gb(d.get("sizeGB"))) if x))}</td></tr>'
                       for d in (hw.get("drives") or []) if not pre)
    if not hw_rows:
        hw_rows = '<tr><td data-label="Part"><b>Hardware</b></td><td data-label="Details">See the dashboard (live) or run the installer again.</td></tr>'

    stats = [(str(len(changes)), "changes logged, each with an undo")] if changes else []
    if hw.get("ramGB") and not pre:
        stats.append((f"{hw['ramGB']} GB", "of memory (RAM)"))
    if hw.get("cores") and not pre:
        stats.append((str(hw["cores"]), "processor cores"))
    stats.append(("100%", "offline: nothing here is sent anywhere"))
    stats_html = "".join(f'<div class="stat"><b>{esc(b)}</b><span>{esc(s)}</span></div>' for b, s in stats)

    # ---------------- top games
    tg = [g for g in (cfg.get("topGames") or []) if isinstance(g, dict) and (g.get("name") or "").strip()]
    if tg:
        tg_rows = "".join(f'<tr><td data-label="Game"><b>{esc(g["name"])}</b></td><td data-label="Launcher">{esc(g.get("launcher", ""))}</td>'
                          f'<td data-label="Install to"><span class="path">{esc(fast)}\\Games\\{esc(g.get("launcher") or "")}</span></td>'
                          f'<td data-label="Size">{esc(("~" + str(g["sizeGB"]) + " GB") if g.get("sizeGB") else "")}</td></tr>' for g in tg)
        tg_text = ", ".join(g["name"] for g in tg)
    else:
        tg_rows = ('<tr><td data-label="Game" colspan="4">Your most-played games: install them in '
                   f'<span class="path">{esc(fast)}\\Games</span> so they load fastest.</td></tr>')
        tg_text = "your most-played games"

    # ---------------- change log (optional)
    change_rows = "".join(
        f'<tr data-phase=""><td class="num" data-label="#">{i}</td><td class="num" data-label="Date">{esc(c.get("date"))}</td>'
        f'<td data-label="Phase"><span class="pill">{esc(c.get("area", ""))}</span></td><td data-label="What">{esc(c.get("what"))}</td>'
        f'<td data-label="Where"><span class="path">{esc(c.get("where"))}</span></td><td class="undo" data-label="How to undo">{esc(c.get("undo"))}</td></tr>'
        for i, c in enumerate(changes, 1))
    if not change_rows:
        change_rows = '<tr><td colspan="6">No change log for this PC. (Optional: put a changes.json next to the installer.)</td></tr>'
    areas = sorted({str(c.get("area")) for c in changes if c.get("area")})
    phase_opts = "".join(f'<option value="{esc(x)}">{esc(x)}</option>' for x in areas)

    def block(id_, data):
        j = nodash(json.dumps(data, ensure_ascii=False)).replace("</", "<\\/").replace("<!--", "<\\!--")
        return f'<script type="application/json" id="{id_}">{j}</script>'
    hw_list = [{"item": k, "value": v} for k, v in rig]
    data_blocks = "\n".join([block("data-changes", changes), block("data-scoreboard", []), block("data-findings", []),
                             block("data-hardware", [] if pre else hw_list), block("data-phases", []), block("data-log", [])])

    blob = json.dumps([cfg, hw, ba, changes], ensure_ascii=False)
    hit = SECRET.search(blob)
    if hit:
        sys.exit(f"Refusing to build: possible secret near {blob[max(0, hit.start()-40):hit.end()+40]!r}")
    if EMAIL.search(blob):
        sys.exit("Refusing to build: an email address is in the config / before-after / changes data. Remove it.")

    with open(TEMPLATE, encoding="utf-8") as fh:
        page = fh.read()

    # conditional blocks
    ai_on = flag(cfg.get("aiTools", "auto"), os.path.join(dev, "AI"))
    dev_on = flag(cfg.get("devStarters", "auto"), os.path.join(dev, "Playground"))
    tor_on = any(os.path.exists(p) for p in (os.path.join(a.profile, "Desktop", "Tor Browser"),
                                             os.path.join(a.profile, r"AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Tor Browser.lnk"),
                                             os.path.join(a.profile, "Desktop", "Tor Browser.lnk")))
    fan_on = any(os.path.exists(p) for p in (r"C:\Program Files (x86)\FanControl", r"C:\Program Files\FanControl",
                                             os.path.join(a.profile, r"AppData\Local\Programs\FanControl")))
    conds = {"AI": ai_on, "DEV": dev_on, "NOTE": note_on, "NVIDIA": nvidia or not gpu, "TOR": tor_on,
             "FANCONTROL": fan_on, "GAMESDRIVE": games != fast}
    if not pre:
        for k, on in conds.items():
            pat = re.compile(r"<!--IF:%s-->(.*?)<!--/IF:%s-->" % (k, k), re.S)
            page = pat.sub((lambda m: m.group(1)) if on else "", page)
        if re.search(r"<!--/?IF:", page):
            sys.exit("Unbalanced <!--IF:..--> markers left in the template")
    print("sections:", ", ".join(f"{k}={'on' if v else 'off'}" for k, v in conds.items()))

    accent_css = ""
    if re.fullmatch(r"#[0-9a-fA-F]{6}", accent) and not pre:
        accent_css = f'<style id="cfg-accent">:root{{--accent:{accent};}}</style>'
    subs = {
        "{{HARI_NOTE}}": esc(vals["NOTE"]) if not pre else "@@NOTE@@",
        "{{GLOSSARY}}": glossary_html(fill), "{{MODULE_SCRIPTS}}": module_scripts(lambda t: fill(t), split_dir),
        "{{ICON_LINKS}}": icon_links(app),
        "{{HW_CHIPS}}": chips_html, "{{RIG_LIST}}": rig_html, "{{DRIVE_CARDS}}": drive_html, "{{STATS}}": stats_html,
        "{{BEFORE_AFTER}}": before_after_html(ba) if not pre else before_after_html(None),
        "{{TOP_GAMES_ROWS}}": tg_rows, "{{TOP_GAMES_TEXT}}": esc(tg_text) if not pre else "your most-played games",
        "{{N_CHANGES}}": str(len(changes)), "{{CHANGE_ROWS}}": change_rows, "{{PHASE_OPTIONS}}": phase_opts,
        "{{HW_ROWS}}": hw_rows, "{{DATA_BLOCKS}}": data_blocks, "{{ACCENT_CSS}}": accent_css,
        "{{BUILD_TIME}}": datetime.datetime.now().strftime("%d %b %Y %H:%M"),
        "{{BUILD_MONTH}}": datetime.datetime.now().strftime("%B %Y"),
        # shown in Settings > About when the helper does not report its own version (same as the live builder)
        "{{BUILD_DATE}}": datetime.date.today().isoformat(), "{{BUILD_VERSION}}": "Page build " + datetime.date.today().strftime("%Y.%m.%d"),
        "{{GAMES_FREE}}": "--", "{{FAST_FREE}}": "--",
        # placeholders of the original one-PC tracker, if an older template still has them
        "{{LIVE_DATE}}": "", "{{SCORE_ROWS}}": "", "{{FINDING_ROWS}}": "", "{{LOG_ROWS}}": "", "{{N_LOG}}": "0", "{{PHASE_ROWS}}": "",
        "{{C_FREE}}": "--", "{{G_FREE}}": "--",
    }
    for k, v in subs.items():
        page = page.replace(k, v)
    page = fill(page)
    page = re.sub(r"(<style[^>]*>)(.*?)(</style>)", lambda m: m.group(1) + min_css(m.group(2)) + m.group(3), page, flags=re.S)
    left = sorted(set(re.findall(r"\{\{[A-Z_]+\}\}", page)))
    if left:
        sys.exit(f"Unfilled placeholders: {left}")
    if not pre and EMAIL.search(re.sub(r"<script data-module.*?</script>", "", page, flags=re.S)):
        print("warning: something that looks like an email address is in the page")

    out = os.path.abspath(a.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    if os.path.exists(out) and not a.no_backup:  # keep the previous page, timestamped
        bdir = os.path.join(os.path.dirname(out), "app", "backups")
        os.makedirs(bdir, exist_ok=True)
        shutil.copy2(out, os.path.join(bdir, "index-" + datetime.datetime.now().strftime("%Y%m%d_%H%M%S") + ".html"))
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(page)
    print(f"wrote {out}: {len(page):,} chars; owner={'(token)' if pre else owner}; {len(changes)} changes; "
          f"before/after sections={len((ba or {}).get('sections') or [])}")


if __name__ == "__main__":
    main()
