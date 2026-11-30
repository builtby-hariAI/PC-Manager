# PC Manager add-on: "Brain" view (brain.js). Read-only browser for the {{AI_NAME}} vault (Developer\{{AI_NAME}}).
# Nothing leaves 127.0.0.1 and nothing in the vault is ever written by this module.
#
# Routes (after the shell's token/origin checks, via Invoke-HGExtraRoute*):
#   GET  /api/brain/tree             -> { ok, version, notes:[{p,t,s,e,m,k}], folders:[...] }   p = vault-relative path with '/'
#   GET  /api/brain/note?path=       -> { ok, path, title, kind, mtime, size, frontmatter, props:[{k,v}], body, links:{target:path}, backlinks:[{p,t,s}] }
#   GET  /api/brain/search?q=        -> { ok, q, tokens, results:[{p,t,s,score,where,snippet}] }   top 30; title/summary/heading/tag/body
#   GET  /api/brain/recent           -> { ok, notes:[...], chats:[...] }   recently changed notes + recent chats (00 Inbox/Chats)
#   GET  /api/brain/version          -> { ok, version }   changes on any relevant vault change (FileSystemWatcher)
#   POST /api/brain/open {path, app:'obsidian'|'vscode'|'folder'}   opens one indexed note (path must be in the index)
# Safety: only .md/.base/.canvas files inside the vault are listed or served; any path segment starting with '.' (.obsidian,
# .continue, .trash) is hidden; '..', ':', absolute paths and reparse points are refused; /note only serves paths that are
# in the in-memory index. The index lives in a small compiled class (HGBrain, cached as app\cache\HGBrain-<hash>.dll) so it
# is shared by every worker runspace, rebuilt lazily after a change and answers in a few ms.

# (a function, not a variable: worker runspaces only get the shell's -HG functions)
function Get-HGBrainSource {
@'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Text.RegularExpressions;

public static class HGBrain {
    public class Note {
        public string Path, Title, Name, Folder, Kind, Summary, Excerpt, Body, Lower, Fm;
        public long Mtime, Size;
        public List<string> Headings = new List<string>();
        public List<string> Tags = new List<string>();
        public List<string> Links = new List<string>();
        public List<Note> Back = new List<Note>();
        public List<KeyValuePair<string, object>> Props = new List<KeyValuePair<string, object>>();
    }
    static readonly object Gate = new object();
    static string root;
    static FileSystemWatcher fsw;
    static long ver = 1;
    static long builtVer = 0;
    static readonly string boot = DateTime.UtcNow.Ticks.ToString("x");
    static List<Note> notes = new List<Note>();
    static List<string> folders = new List<string>();
    static Dictionary<string, Note> byPath = new Dictionary<string, Note>(StringComparer.OrdinalIgnoreCase);
    static Dictionary<string, List<Note>> byName = new Dictionary<string, List<Note>>(StringComparer.OrdinalIgnoreCase);
    static string treeJson, recentJson;
    public static long LastBuildMs;
    const int MaxRead = 2 * 1024 * 1024;

    static readonly Regex ReLink = new Regex(@"(!?)\[\[([^\]\|#\^\r\n]+)(?:[#\^][^\]\|\r\n]*)?(?:\|[^\]\r\n]*)?\]\]", RegexOptions.Compiled);
    static readonly Regex ReMdLink = new Regex(@"\]\(([^)\s]+?\.md)(?:#[^)]*)?\)", RegexOptions.Compiled);
    static readonly Regex ReTag = new Regex(@"(?<![\w#/&`])#([A-Za-z][\w/-]{1,40})", RegexOptions.Compiled);
    static readonly Regex ReHead = new Regex(@"^(#{1,6})\s+(.+?)\s*#*\s*$", RegexOptions.Compiled);

    public static string Version { get { return boot + "-" + Interlocked.Read(ref ver); } }
    public static string Root { get { return root; } }

    public static void Start(string vault) {
        lock (Gate) {
            if (fsw != null && string.Equals(root, vault, StringComparison.OrdinalIgnoreCase)) return;
            root = System.IO.Path.GetFullPath(vault).TrimEnd('\\');
            Interlocked.Increment(ref ver);
            if (fsw != null) { try { fsw.EnableRaisingEvents = false; fsw.Dispose(); } catch { } fsw = null; }
            if (!Directory.Exists(root)) return;
            var w = new FileSystemWatcher(root);
            w.IncludeSubdirectories = true;
            w.InternalBufferSize = 65536;
            w.NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size;
            w.Changed += OnFs; w.Created += OnFs; w.Deleted += OnFs;
            w.Renamed += OnRen;
            w.Error += delegate(object s, ErrorEventArgs e) { Interlocked.Increment(ref ver); };
            w.EnableRaisingEvents = true;
            fsw = w;
        }
    }
    static void OnFs(object s, FileSystemEventArgs e) {
        // a folder's own "Changed" event just means something inside it changed (that file gets its own event)
        if (e.ChangeType == WatcherChangeTypes.Changed && System.IO.Path.GetExtension(e.FullPath).Length == 0) return;
        if (Relevant(e.FullPath)) Interlocked.Increment(ref ver);
    }
    static void OnRen(object s, RenamedEventArgs e) { if (Relevant(e.FullPath) || Relevant(e.OldFullPath)) Interlocked.Increment(ref ver); }
    static bool Relevant(string full) {
        if (root == null || full == null || full.Length <= root.Length) return false;
        string rel = full.Substring(root.Length).TrimStart('\\');
        foreach (var seg in rel.Split('\\')) if (seg.Length == 0 || seg[0] == '.') return false;
        string ext = System.IO.Path.GetExtension(full).ToLowerInvariant();
        if (ext == ".md" || ext == ".base" || ext == ".canvas") return true;
        return ext.Length == 0;   // a folder (created, renamed or deleted)
    }
    static bool Allowed(string ext) { return ext == ".md" || ext == ".base" || ext == ".canvas"; }

    // ------------------------------------------------------------------ index
    public static void Ensure() {
        long v = Interlocked.Read(ref ver);
        if (builtVer == v && treeJson != null) return;
        lock (Gate) {
            v = Interlocked.Read(ref ver);
            if (builtVer == v && treeJson != null) return;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            Build();
            builtVer = v;
            LastBuildMs = sw.ElapsedMilliseconds;
        }
    }

    static void Build() {
        var list = new List<Note>(); var fl = new List<string>();
        if (root != null && Directory.Exists(root)) Walk(root, "", list, fl, 0);
        var bp = new Dictionary<string, Note>(StringComparer.OrdinalIgnoreCase);
        var bn = new Dictionary<string, List<Note>>(StringComparer.OrdinalIgnoreCase);
        foreach (var n in list) {
            bp[n.Path] = n;
            string key = n.Kind == "md" ? n.Name : n.Name + "." + n.Kind;
            List<Note> l; if (!bn.TryGetValue(key, out l)) { l = new List<Note>(); bn[key] = l; } l.Add(n);
        }
        notes = list; folders = fl; byPath = bp; byName = bn;
        foreach (var n in list) {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var t in n.Links) {
                var r = ResolveIn(t, n.Path, bp, bn);
                if (r != null && r != n && seen.Add(r.Path)) r.Back.Add(n);
            }
        }
        treeJson = MakeTree(); recentJson = MakeRecent();
    }

    static void Walk(string dir, string rel, List<Note> list, List<string> fl, int depth) {
        if (depth > 12) return;
        string[] subs, files;
        try { subs = Directory.GetDirectories(dir); files = Directory.GetFiles(dir); } catch { return; }
        Array.Sort(subs, StringComparer.OrdinalIgnoreCase); Array.Sort(files, StringComparer.OrdinalIgnoreCase);
        foreach (var f in files) {
            string nm = System.IO.Path.GetFileName(f);
            if (nm.Length == 0 || nm[0] == '.') continue;
            string ext = System.IO.Path.GetExtension(nm).ToLowerInvariant();
            if (!Allowed(ext)) continue;
            try {
                var fi = new FileInfo(f);
                if ((fi.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                list.Add(Parse(fi, rel.Length == 0 ? nm : rel + "/" + nm, rel, ext));
            } catch { }
        }
        foreach (var d in subs) {
            string nm = System.IO.Path.GetFileName(d);
            if (nm.Length == 0 || nm[0] == '.') continue;
            try { if ((new DirectoryInfo(d).Attributes & FileAttributes.ReparsePoint) != 0) continue; } catch { continue; }
            string r = rel.Length == 0 ? nm : rel + "/" + nm;
            fl.Add(r);
            Walk(d, r, list, fl, depth + 1);
        }
    }

    public static string ReadText(string full) {
        using (var fs = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
            int len = (int)Math.Min(fs.Length, (long)MaxRead);
            var buf = new byte[len]; int got = 0;
            while (got < len) { int k = fs.Read(buf, got, len - got); if (k <= 0) break; got += k; }
            string t = new UTF8Encoding(false).GetString(buf, 0, got);
            if (t.Length > 0 && t[0] == '\uFEFF') t = t.Substring(1);
            return t;
        }
    }

    static Note Parse(FileInfo fi, string path, string folder, string ext) {
        var n = new Note();
        n.Path = path; n.Folder = folder; n.Kind = ext.Substring(1);
        n.Name = System.IO.Path.GetFileNameWithoutExtension(fi.Name);
        n.Title = n.Name;
        n.Mtime = (long)(fi.LastWriteTimeUtc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        n.Size = fi.Length;
        string text = "";
        try { text = ReadText(fi.FullName); } catch { }
        string body = text; string fm = null;
        if (n.Kind == "md") SplitFm(text, out fm, out body);
        n.Fm = fm; n.Body = body; n.Lower = (n.Name + "\n" + body).ToLowerInvariant();
        if (fm != null) n.Props = ParseYaml(fm);
        foreach (var kv in n.Props) {
            string k = kv.Key.ToLowerInvariant();
            if ((k == "summary" || k == "description") && n.Summary == null && kv.Value is string) n.Summary = Clip((string)kv.Value, 240);
            if (k == "tags" || k == "tag") {
                var l = kv.Value as List<string>;
                if (l != null) foreach (var t in l) n.Tags.Add(t.TrimStart('#'));
                else if (kv.Value is string) foreach (var t in ((string)kv.Value).Split(new[] { ',', ' ' }, StringSplitOptions.RemoveEmptyEntries)) n.Tags.Add(t.TrimStart('#'));
            }
        }
        if (n.Kind == "md") {
            bool fence = false;
            foreach (var raw in body.Split('\n')) {
                string line = raw.TrimEnd('\r');
                string tl = line.TrimStart();
                if (tl.StartsWith("```") || tl.StartsWith("~~~")) { fence = !fence; continue; }
                if (fence) continue;
                var m = ReHead.Match(line);
                if (m.Success) { if (n.Headings.Count < 80) n.Headings.Add(m.Groups[2].Value.Trim()); continue; }
                if (n.Excerpt == null) {
                    string p = tl;
                    if (p.Length > 0 && !p.StartsWith("|") && !p.StartsWith("![[") && !p.StartsWith("<!--") && !p.StartsWith("---") && !p.StartsWith(">")) {
                        p = Plain(p.TrimStart('-', '*', ' '));
                        if (p.Length >= 12) n.Excerpt = Clip(p, 160);
                    }
                }
                foreach (Match tm in ReTag.Matches(line)) { if (n.Tags.Count < 40 && !n.Tags.Contains(tm.Groups[1].Value)) n.Tags.Add(tm.Groups[1].Value); }
            }
            foreach (Match lm in ReLink.Matches(body)) n.Links.Add(lm.Groups[2].Value.Trim());
            foreach (Match lm in ReMdLink.Matches(body)) { try { n.Links.Add(Uri.UnescapeDataString(lm.Groups[1].Value)); } catch { } }
        } else if (n.Kind == "canvas") {
            foreach (Match lm in Regex.Matches(body, "\"file\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)+)\"")) n.Links.Add(lm.Groups[1].Value.Replace("\\/", "/"));
            foreach (Match lm in ReLink.Matches(body)) n.Links.Add(lm.Groups[2].Value.Trim());
            n.Excerpt = "A canvas (a board of cards and links).";
        } else {
            n.Excerpt = "An Obsidian Base (a live table of notes).";
        }
        return n;
    }

    static void SplitFm(string text, out string fm, out string body) {
        fm = null; body = text;
        if (!(text.StartsWith("---\n") || text.StartsWith("---\r\n"))) return;
        int start = text.IndexOf('\n') + 1;
        int pos = start;
        while (pos < text.Length) {
            int nl = text.IndexOf('\n', pos);
            string line = (nl < 0 ? text.Substring(pos) : text.Substring(pos, nl - pos)).TrimEnd('\r');
            if (line == "---" || line == "...") {
                fm = text.Substring(start, pos - start).TrimEnd('\r', '\n');
                body = nl < 0 ? "" : text.Substring(nl + 1);
                return;
            }
            if (nl < 0) break;
            pos = nl + 1;
        }
    }

    static string Unq(string v) {
        v = v.Trim();
        if (v.Length >= 2 && ((v[0] == '"' && v[v.Length - 1] == '"') || (v[0] == '\'' && v[v.Length - 1] == '\''))) {
            v = v.Substring(1, v.Length - 2);
            v = v.Replace("\\\"", "\"").Replace("''", "'");
        }
        return v;
    }
    static List<string> SplitFlow(string inner) {
        var r = new List<string>(); var sb = new StringBuilder(); int depth = 0; char q = '\0';
        foreach (char c in inner) {
            if (q != '\0') { sb.Append(c); if (c == q) q = '\0'; continue; }
            if (c == '"' || c == '\'') { q = c; sb.Append(c); continue; }
            if (c == '[' || c == '{') depth++;
            if (c == ']' || c == '}') depth--;
            if (c == ',' && depth == 0) { var s = Unq(sb.ToString()); if (s.Length > 0) r.Add(s); sb.Length = 0; continue; }
            sb.Append(c);
        }
        var last = Unq(sb.ToString()); if (last.Length > 0) r.Add(last);
        return r;
    }
    // Small YAML subset: key: value | key: [a, b] | key: followed by "- item" lines. Anything nested stays as raw text.
    public static List<KeyValuePair<string, object>> ParseYaml(string fm) {
        var res = new List<KeyValuePair<string, object>>();
        var lines = fm.Replace("\r", "").Split('\n');
        for (int i = 0; i < lines.Length; i++) {
            string line = lines[i];
            if (line.Length == 0 || line[0] == ' ' || line[0] == '\t' || line[0] == '#' || line[0] == '-') continue;
            int c = line.IndexOf(':'); if (c <= 0) continue;
            string key = line.Substring(0, c).Trim(); string val = line.Substring(c + 1).Trim();
            if (key.Length == 0 || key.Length > 60) continue;
            if (val.Length == 0) {
                var items = new List<string>(); var rawSb = new StringBuilder(); bool simple = true;
                int j = i + 1;
                while (j < lines.Length && (lines[j].StartsWith(" ") || lines[j].StartsWith("\t") || lines[j].StartsWith("-"))) {
                    string t = lines[j].Trim();
                    rawSb.Append(lines[j]).Append('\n');
                    if (t.StartsWith("- ")) { string it = t.Substring(2).Trim(); if (it.Contains(": ") || it.StartsWith("{")) simple = false; items.Add(Unq(it)); }
                    else if (t == "-") { simple = false; }
                    else if (t.Length > 0) simple = false;
                    j++;
                }
                i = j - 1;
                if (items.Count > 0 && simple) res.Add(new KeyValuePair<string, object>(key, items));
                else if (rawSb.Length > 0) res.Add(new KeyValuePair<string, object>(key, rawSb.ToString().TrimEnd()));
                else res.Add(new KeyValuePair<string, object>(key, ""));
            } else if (val.StartsWith("[") && val.EndsWith("]")) {
                var inner = val.Substring(1, val.Length - 2);
                if (inner.Contains("{")) res.Add(new KeyValuePair<string, object>(key, val));
                else res.Add(new KeyValuePair<string, object>(key, SplitFlow(inner)));
            } else {
                res.Add(new KeyValuePair<string, object>(key, Unq(val)));
            }
        }
        return res;
    }

    static string Plain(string s) {
        s = Regex.Replace(s, @"!?\[\[([^\]\|]+)\|([^\]]+)\]\]", "$2");
        s = Regex.Replace(s, @"!?\[\[([^\]]+)\]\]", "$1");
        s = Regex.Replace(s, @"\[([^\]]+)\]\([^)]*\)", "$1");
        s = s.Replace("**", "").Replace("__", "").Replace("==", "").Replace("`", "");
        s = Regex.Replace(s, @"\s+", " ");
        return s.Trim();
    }
    static string Clip(string s, int n) { s = s.Trim(); return s.Length <= n ? s : s.Substring(0, n - 3).TrimEnd() + "..."; }

    // ------------------------------------------------------------------ link resolution (Obsidian style: shortest path wins)
    static Note ResolveIn(string target, string from, Dictionary<string, Note> bp, Dictionary<string, List<Note>> bn) {
        if (string.IsNullOrEmpty(target)) return null;
        string t = target.Trim().Replace('\\', '/').TrimStart('/');
        if (t.Length == 0) return null;
        Note hit;
        if (bp.TryGetValue(t, out hit)) return hit;
        if (bp.TryGetValue(t + ".md", out hit)) return hit;
        string fromDir = "";
        if (from != null) { int k = from.LastIndexOf('/'); if (k > 0) fromDir = from.Substring(0, k); }
        if (fromDir.Length > 0 && (bp.TryGetValue(fromDir + "/" + t, out hit) || bp.TryGetValue(fromDir + "/" + t + ".md", out hit))) return hit;
        string key = t; int sl = key.LastIndexOf('/'); if (sl >= 0) key = key.Substring(sl + 1);
        if (key.EndsWith(".md", StringComparison.OrdinalIgnoreCase)) key = key.Substring(0, key.Length - 3);
        List<Note> cands;
        if (!bn.TryGetValue(key, out cands)) return null;
        Note best = null;
        string want = t.EndsWith(".md", StringComparison.OrdinalIgnoreCase) ? t.Substring(0, t.Length - 3) : t;
        foreach (var c in cands) {
            if (sl >= 0) {
                string cp = c.Kind == "md" ? c.Path.Substring(0, c.Path.Length - 3) : c.Path;
                if (!cp.EndsWith(want, StringComparison.OrdinalIgnoreCase)) continue;
            }
            if (best == null) { best = c; continue; }
            bool cSame = c.Folder.Equals(fromDir, StringComparison.OrdinalIgnoreCase), bSame = best.Folder.Equals(fromDir, StringComparison.OrdinalIgnoreCase);
            if (cSame && !bSame) { best = c; continue; }
            if (bSame && !cSame) continue;
            if (c.Path.Length < best.Path.Length) best = c;
        }
        return best;
    }

    // ------------------------------------------------------------------ JSON
    static void S(StringBuilder sb, string s) {
        if (s == null) { sb.Append("null"); return; }
        sb.Append('"');
        foreach (char c in s) {
            switch (c) {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                case '<': sb.Append("\\u003c"); break;
                case '>': sb.Append("\\u003e"); break;
                case '&': sb.Append("\\u0026"); break;
                case '\u2028': sb.Append("\\u2028"); break;
                case '\u2029': sb.Append("\\u2029"); break;
                default: if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4")); else sb.Append(c); break;
            }
        }
        sb.Append('"');
    }
    static void NoteMini(StringBuilder sb, Note n) {
        sb.Append("{\"p\":"); S(sb, n.Path); sb.Append(",\"t\":"); S(sb, n.Title);
        sb.Append(",\"s\":"); S(sb, n.Summary); sb.Append(",\"e\":"); S(sb, n.Excerpt);
        sb.Append(",\"m\":").Append(n.Mtime); sb.Append(",\"k\":"); S(sb, n.Kind); sb.Append('}');
    }
    static string MakeTree() {
        var sb = new StringBuilder(8192);
        sb.Append("{\"ok\":true,\"version\":"); S(sb, Version); sb.Append(",\"root\":\"{{AI_NAME}}\",\"notes\":[");
        for (int i = 0; i < notes.Count; i++) { if (i > 0) sb.Append(','); NoteMini(sb, notes[i]); }
        sb.Append("],\"folders\":[");
        for (int i = 0; i < folders.Count; i++) { if (i > 0) sb.Append(','); S(sb, folders[i]); }
        sb.Append("]}");
        return sb.ToString();
    }
    static bool IsChat(Note n) { return n.Path.StartsWith("00 Inbox/Chats/", StringComparison.OrdinalIgnoreCase); }
    static string MakeRecent() {
        var all = new List<Note>(notes);
        all.Sort(delegate(Note a, Note b) { return b.Mtime.CompareTo(a.Mtime); });
        var sb = new StringBuilder(4096);
        sb.Append("{\"ok\":true,\"version\":"); S(sb, Version); sb.Append(",\"notes\":[");
        int c = 0;
        foreach (var n in all) {
            if (IsChat(n) || n.Path.StartsWith("Templates/", StringComparison.OrdinalIgnoreCase)) continue;
            if (c > 0) sb.Append(','); NoteMini(sb, n); if (++c >= 12) break;
        }
        sb.Append("],\"chats\":[");
        c = 0;
        foreach (var n in all) {
            if (!IsChat(n)) continue;
            if (c > 0) sb.Append(','); NoteMini(sb, n); if (++c >= 10) break;
        }
        sb.Append("]}");
        return sb.ToString();
    }
    public static string Tree() { Ensure(); return treeJson; }
    public static string Recent() { Ensure(); return recentJson; }

    // Safe lookup: the path must be a vault-relative path of an indexed note (so nothing outside the index is ever served).
    public static string Clean(string p) {
        if (p == null) return null;
        p = p.Replace('\\', '/').Trim();
        if (p.Length == 0 || p.Length > 400 || p.StartsWith("/") || p.IndexOf(':') >= 0 || p.IndexOfAny(new[] { '*', '?', '"', '<', '>', '|', '\0' }) >= 0) return null;
        foreach (var seg in p.Split('/')) if (seg.Length == 0 || seg[0] == '.' || seg == "..") return null;
        if (!Allowed(System.IO.Path.GetExtension(p).ToLowerInvariant())) return null;
        return p;
    }
    public static string FullPathOf(string rel) {
        Ensure();
        string p = Clean(rel); if (p == null || root == null) return null;
        Note n; if (!byPath.TryGetValue(p, out n)) return null;
        string full = System.IO.Path.GetFullPath(System.IO.Path.Combine(root, n.Path.Replace('/', '\\')));
        if (!full.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) return null;
        return full;
    }

    public static string NoteJson(string rel, out int code) {
        Ensure(); code = 200;
        string p = Clean(rel);
        if (p == null) { code = 400; return "{\"ok\":false,\"message\":\"That is not a note path.\"}"; }
        Note n; var bp = byPath;
        if (!bp.TryGetValue(p, out n)) { code = 404; return "{\"ok\":false,\"message\":\"That note is not in your vault (moved or renamed?).\"}"; }
        string full = FullPathOf(n.Path);
        if (full == null) { code = 404; return "{\"ok\":false,\"message\":\"That note is not in your vault.\"}"; }
        string text; long size; long mt;
        try { var fi = new FileInfo(full); text = ReadText(full); size = fi.Length; mt = (long)(fi.LastWriteTimeUtc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
        catch { code = 404; return "{\"ok\":false,\"message\":\"Couldn't read that note right now.\"}"; }
        string fm = null, body = text;
        if (n.Kind == "md") SplitFm(text, out fm, out body);
        var props = fm != null ? ParseYaml(fm) : new List<KeyValuePair<string, object>>();
        var sb = new StringBuilder(text.Length + 2048);
        sb.Append("{\"ok\":true,\"version\":"); S(sb, Version);
        sb.Append(",\"path\":"); S(sb, n.Path); sb.Append(",\"title\":"); S(sb, n.Title); sb.Append(",\"kind\":"); S(sb, n.Kind);
        sb.Append(",\"folder\":"); S(sb, n.Folder);
        sb.Append(",\"mtime\":").Append(mt).Append(",\"size\":").Append(size).Append(",\"truncated\":").Append(size > MaxRead ? "true" : "false");
        sb.Append(",\"frontmatter\":"); S(sb, fm);
        sb.Append(",\"props\":[");
        for (int i = 0; i < props.Count; i++) {
            if (i > 0) sb.Append(',');
            sb.Append("{\"k\":"); S(sb, props[i].Key); sb.Append(",\"v\":");
            var l = props[i].Value as List<string>;
            if (l != null) { sb.Append('['); for (int j = 0; j < l.Count; j++) { if (j > 0) sb.Append(','); S(sb, l[j]); } sb.Append(']'); }
            else S(sb, props[i].Value as string);
            sb.Append('}');
        }
        sb.Append("],\"body\":"); S(sb, body);
        // resolved link targets for this note (fresh text, current index)
        sb.Append(",\"links\":{");
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase); bool first = true;
        var targets = new List<string>();
        foreach (Match lm in ReLink.Matches(body)) targets.Add(lm.Groups[2].Value.Trim());
        foreach (Match lm in ReMdLink.Matches(body)) { try { targets.Add(Uri.UnescapeDataString(lm.Groups[1].Value)); } catch { } }
        if (n.Kind == "canvas") foreach (Match lm in Regex.Matches(body, "\"file\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)+)\"")) targets.Add(lm.Groups[1].Value.Replace("\\/", "/"));
        foreach (var t in targets) {
            if (!seen.Add(t)) continue;
            var r = ResolveIn(t, n.Path, bp, byName);
            if (!first) sb.Append(','); first = false;
            S(sb, t); sb.Append(':'); S(sb, r == null ? null : r.Path);
        }
        sb.Append("},\"backlinks\":[");
        var back = new List<Note>(n.Back);
        back.Sort(delegate(Note a, Note b) { return b.Mtime.CompareTo(a.Mtime); });
        for (int i = 0; i < back.Count && i < 60; i++) { if (i > 0) sb.Append(','); NoteMini(sb, back[i]); }
        sb.Append("]}");
        return sb.ToString();
    }

    // ------------------------------------------------------------------ search
    class Hit { public Note N; public int Score; public string Where; }
    public static string Search(string q) {
        Ensure();
        q = (q ?? "").Trim(); if (q.Length > 120) q = q.Substring(0, 120);
        var toks = new List<string>();
        foreach (var t in Regex.Split(q.ToLowerInvariant(), @"[\s,;]+")) { var x = t.Trim('"', '\'', '#', '[', ']', '(', ')'); if (x.Length > 0 && !toks.Contains(x) && toks.Count < 8) toks.Add(x); }
        var sb = new StringBuilder(4096);
        sb.Append("{\"ok\":true,\"version\":"); S(sb, Version); sb.Append(",\"q\":"); S(sb, q); sb.Append(",\"tokens\":[");
        for (int i = 0; i < toks.Count; i++) { if (i > 0) sb.Append(','); S(sb, toks[i]); }
        sb.Append("],\"results\":[");
        if (toks.Count == 0) { sb.Append("]}"); return sb.ToString(); }
        string ql = q.ToLowerInvariant();
        var hits = new List<Hit>();
        foreach (var n in notes) {
            int score = 0; string where = null; bool all = true;
            string tl = n.Title.ToLowerInvariant(), sl = (n.Summary ?? "").ToLowerInvariant();
            if (tl == ql) score += 60; else if (tl.StartsWith(ql)) score += 30; else if (tl.Contains(ql)) score += 20;
            foreach (var t in toks) {
                int s = 0;
                if (tl.Contains(t)) { s += 12; if (where == null) where = "title"; }
                if (sl.Contains(t)) { s += 6; if (where == null) where = "summary"; }
                foreach (var h in n.Headings) if (h.ToLowerInvariant().Contains(t)) { s += 4; if (where == null) where = "heading"; break; }
                foreach (var tg in n.Tags) if (tg.ToLowerInvariant().Contains(t)) { s += 3; if (where == null) where = "tag"; break; }
                if (n.Path.ToLowerInvariant().Contains(t)) s += 2;
                int cnt = 0, at = 0;
                while (cnt < 6 && (at = n.Lower.IndexOf(t, at, StringComparison.Ordinal)) >= 0) { cnt++; at += t.Length; }
                if (cnt > 0) { s += cnt; if (where == null) where = "text"; }
                if (s == 0) { all = false; break; }
                score += s;
            }
            if (!all) continue;
            if (IsChat(n)) score -= 1;
            hits.Add(new Hit { N = n, Score = score, Where = where ?? "text" });
        }
        hits.Sort(delegate(Hit a, Hit b) { int c = b.Score.CompareTo(a.Score); return c != 0 ? c : b.N.Mtime.CompareTo(a.N.Mtime); });
        for (int i = 0; i < hits.Count && i < 30; i++) {
            var h = hits[i]; var n = h.N;
            if (i > 0) sb.Append(',');
            sb.Append("{\"p\":"); S(sb, n.Path); sb.Append(",\"t\":"); S(sb, n.Title); sb.Append(",\"s\":"); S(sb, n.Summary);
            sb.Append(",\"k\":"); S(sb, n.Kind); sb.Append(",\"m\":").Append(n.Mtime);
            sb.Append(",\"score\":").Append(h.Score); sb.Append(",\"where\":"); S(sb, h.Where);
            sb.Append(",\"snippet\":"); S(sb, Snippet(n, toks)); sb.Append('}');
        }
        sb.Append("],\"total\":").Append(hits.Count).Append('}');
        return sb.ToString();
    }
    static string Snippet(Note n, List<string> toks) {
        string body = n.Body ?? ""; string low = body.ToLowerInvariant(); int at = -1;
        foreach (var t in toks) { at = low.IndexOf(t, StringComparison.Ordinal); if (at >= 0) break; }
        if (at < 0) return n.Summary ?? n.Excerpt ?? "";
        int a = Math.Max(0, at - 70), b = Math.Min(body.Length, at + 130);
        if (a > 0) { int sp = body.IndexOf(' ', a); if (sp > 0 && sp < at) a = sp + 1; }
        string s = Plain(body.Substring(a, b - a).Replace("#", "").Replace("|", " "));
        return (a > 0 ? "..." : "") + s + (b < body.Length ? "..." : "");
    }
}
'@
}

function Initialize-HGBrain {
    if (-not ('HGBrain' -as [type])) {
        $HGBrainSource = Get-HGBrainSource
        # compile once per source version and reuse the dll on later starts (keeps helper start-up fast)
        $sha = [Security.Cryptography.SHA1]::Create()
        $h = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($HGBrainSource))) -replace '-', '').Substring(0, 12)
        $dir = Join-Path $State.AppDir 'cache'
        if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
        $dll = Join-Path $dir "HGBrain-$h.dll"
        $loaded = $false
        if (Test-Path -LiteralPath $dll) { try { Add-Type -Path $dll -ErrorAction Stop; $loaded = $true } catch { Write-HGLog "brain: cached dll failed: $($_.Exception.Message)" } }
        if (-not $loaded) {
            $tmp = Join-Path $env:TEMP "HGBrain-$h-$PID.dll"
            try {
                Add-Type -TypeDefinition $HGBrainSource -OutputAssembly $tmp -OutputType Library -ErrorAction Stop
                try { Copy-Item -LiteralPath $tmp -Destination $dll -Force } catch { }
                Add-Type -Path $tmp -ErrorAction Stop
                Get-ChildItem -LiteralPath $dir -Filter 'HGBrain-*.dll' -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne "HGBrain-$h.dll" } | Remove-Item -Force -ErrorAction SilentlyContinue
            } catch {
                Write-HGLog "brain: compile to dll failed ($($_.Exception.Message)), compiling in memory"
                if (-not ('HGBrain' -as [type])) { Add-Type -TypeDefinition $HGBrainSource -ErrorAction Stop }
            }
        }
    }
    $vault = Join-Path $State.DevDir '{{AI_NAME}}'
    if ([HGBrain]::Root -ne ([IO.Path]::GetFullPath($vault).TrimEnd('\'))) { [HGBrain]::Start($vault) }
}

function Send-HGBrainRaw($ctx, [string]$json, [int]$code = 200) {
    Send-HGBytes $ctx $code 'application/json; charset=utf-8' ([Text.Encoding]::UTF8.GetBytes($json))
}

function Invoke-HGBrainOpen($body) {
    $rel = $null; if ($body -and $body.path -is [string]) { $rel = $body.path }
    $app = 'obsidian'; if ($body -and $body.app -is [string] -and $body.app -in 'obsidian', 'vscode', 'folder') { $app = $body.app }
    $full = [HGBrain]::FullPathOf($rel)
    if (-not $full) { return [ordered]@{ ok = $false; message = 'That note is not in your vault.'; code = 400 } }
    $vault = [HGBrain]::Root
    try {
        switch ($app) {
            'obsidian' {
                $obs = (Test-Path 'Registry::HKEY_CURRENT_USER\Software\Classes\obsidian') -or (Test-Path 'Registry::HKEY_CLASSES_ROOT\obsidian')
                if (-not $obs) { return [ordered]@{ ok = $false; message = 'Obsidian is not installed yet.' } }
                Start-Process -FilePath ('obsidian://open?path=' + [uri]::EscapeDataString($full))
                return [ordered]@{ ok = $true; message = 'Opening it in Obsidian...' }
            }
            'vscode' {
                $code = @("$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe", "$env:ProgramFiles\Microsoft VS Code\Code.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
                if (-not $code) { return [ordered]@{ ok = $false; message = 'VS Code is not installed.' } }
                Start-Process -FilePath $code -ArgumentList @(('"' + $vault + '"'), ('"' + $full + '"'))
                return [ordered]@{ ok = $true; message = 'Opening it in VS Code...' }
            }
            'folder' {
                Start-Process (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('/select,"' + $full + '"')
                return [ordered]@{ ok = $true; message = 'Showing it in File Explorer...' }
            }
        }
    } catch { Write-HGLog "brain open: $($_.Exception.Message)"; return [ordered]@{ ok = $false; message = "Couldn't open it right now." } }
}

function Invoke-HGExtraRouteBrain($ctx, $method, $ep, $body) {
    if (-not $ep.StartsWith('brain/')) { return $false }
    try { Initialize-HGBrain } catch { Write-HGLog "brain init: $($_.Exception.Message)"; Send-HGJson $ctx @{ ok = $false; message = 'The Brain index could not start. Details are in server.log.' } 500; return $true }
    if ($method -eq 'GET') {
        switch ($ep) {
            'brain/version' { Send-HGBrainRaw $ctx ('{"ok":true,"version":"' + [HGBrain]::Version + '"}'); return $true }
            'brain/tree' { Send-HGBrainRaw $ctx ([HGBrain]::Tree()); return $true }
            'brain/recent' { Send-HGBrainRaw $ctx ([HGBrain]::Recent()); return $true }
            'brain/search' { Send-HGBrainRaw $ctx ([HGBrain]::Search((Get-HGQuery $ctx 'q'))); return $true }
            'brain/note' { $code = 200; $j = [HGBrain]::NoteJson((Get-HGQuery $ctx 'path'), [ref]$code); Send-HGBrainRaw $ctx $j $code; return $true }
        }
    } elseif ($method -eq 'POST' -and $ep -eq 'brain/open') {
        $r = Invoke-HGBrainOpen $body; $c = 200; if ($r.Contains('code')) { $c = [int]$r['code']; $r.Remove('code') }
        Send-HGJson $ctx $r $c; return $true
    }
    $false
}
