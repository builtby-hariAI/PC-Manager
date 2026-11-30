"""Build {{OWNER_PLAIN}}'s game-art mosaic wallpaper (JARVIS / command-center look), for any screen size.

Run:     <python with Pillow+numpy> -I make-games-wallpaper.py [--width 2560 --height 1440] [--seed N] [--out PATH] [--preview]
         e.g. "<Developer>\\AI\\ComfyUI\\python_embeded\\python.exe" -I make-games-wallpaper.py --width 1920 --height 1080
Input:   %USERPROFILE%\\Pictures\\Wallpapers\\game-art\\<appid>-<name>-cap2x.jpg (or -cap.jpg / -header.jpg)
Output:  %USERPROFILE%\\Pictures\\Wallpapers\\Games-Wallpaper-<W>x<H>.jpg (quality 92) unless --out is given
Design:  every pixel size is scaled by height/1440, so the look (tile density, calm centre, HUD) is the same at any size.
"""
import argparse, glob, math, os, random, re
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

ART = r"%USERPROFILE%\Pictures\Wallpapers\game-art"
OUTDIR = r"%USERPROFILE%\Pictures\Wallpapers"
BG = (5, 8, 15)                 # deep navy-black
CYAN = (64, 220, 255)           # electric cyan accent
TILT = -10                      # degrees

# set by configure()
W = H = 0
S = 1.0
TW = TH = GAP = RADIUS = 0
CENTER = (0, 0)


def configure(w, h):
    global W, H, S, TW, TH, GAP, RADIUS, CENTER
    W, H = int(w), int(h)
    S = H / 1440.0
    TW, TH = max(60, round(236 * S)), max(90, round(354 * S))
    GAP, RADIUS = max(4, round(12 * S)), max(4, round(12 * S))
    # desktop work area excludes the ~48px taskbar; the centred "PC Manager" icon + label sit here
    CENTER = (W // 2, round((H - 48 * S) / 2))


def px(v):
    return max(1, round(v * S))


def load_art():
    best = {}
    rank = {"cap2x": 0, "cap": 1, "header": 2}
    for p in glob.glob(os.path.join(ART, "*.jpg")):
        m = re.match(r"(\d+)-(.+)-(cap2x|cap|header)\.jpg$", os.path.basename(p))
        if not m:
            continue
        gid, kind = m.group(1), m.group(3)
        with open(p, "rb") as f:
            if f.read(3) != b"\xff\xd8\xff":
                continue
        if gid not in best or rank[kind] < rank[best[gid][0]]:
            best[gid] = (kind, p)
    tiles = []
    for gid, (kind, p) in sorted(best.items()):
        im = Image.open(p).convert("RGB")
        im = ImageOps.fit(im, (TW, TH), Image.LANCZOS, centering=(0.5, 0.4))
        tiles.append((gid, grade_tile(im)))
    if len(tiles) < 4:
        raise SystemExit("need at least 4 art files in " + ART)
    return tiles


def grade_tile(im):
    """Darken, desaturate, push toward cool cyan/blue."""
    a = np.asarray(im).astype(np.float32) / 255.0
    lum = a @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    a = a * 0.55 + lum[..., None] * 0.45                       # ~45% desaturate
    a = np.clip((a - 0.5) * 1.08 + 0.5, 0, 1)                  # tiny contrast boost
    a = a ** 1.15 * 0.74                                       # darken
    a = a * np.array([0.70, 0.93, 1.12], np.float32)           # cool grade
    a = a + np.array([0.02, 0.035, 0.07], np.float32) * (1 - lum[..., None])   # navy shadows
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))


def build_grid(n_games, cols, rows, rng):
    """Assign games so no cell matches any neighbour (same column above/below, and +-2 rows in adjacent staggered columns)."""
    for _ in range(200):
        grid = [[-1] * rows for _ in range(cols)]
        bag, ok = [], True
        for c in range(cols):
            for r in range(rows):
                banned = set()
                for dc in (-1, 0, 1):
                    for dr in (-2, -1, 0, 1, 2):
                        cc, rr = c + dc, r + dr
                        if (dc, dr) == (0, 0) or (dc == 0 and abs(dr) > 1):
                            continue
                        if 0 <= cc < cols and 0 <= rr < rows and grid[cc][rr] >= 0:
                            banned.add(grid[cc][rr])
                if not bag:
                    bag = list(range(n_games)); rng.shuffle(bag)
                pick = next((g for g in bag if g not in banned), None)
                if pick is None:
                    cand = [g for g in range(n_games) if g not in banned]
                    if not cand:
                        ok = False; break
                    pick = rng.choice(cand)
                else:
                    bag.remove(pick)
                grid[c][r] = pick
            if not ok:
                break
        if ok:
            return grid
    raise RuntimeError("could not build grid")


def rounded_mask(w, h, r):
    m = Image.new("L", (w * 4, h * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), r * 4, fill=255)
    return m.resize((w, h), Image.LANCZOS)


def mosaic(tiles, rng):
    diag = int(math.hypot(W, H)) + 2 * TH
    big = Image.new("RGB", (diag, diag), BG)
    pitch_x, pitch_y = TW + GAP, TH + GAP
    cols, rows = diag // pitch_x + 2, diag // pitch_y + 3
    grid = build_grid(len(tiles), cols, rows, rng)
    mask = rounded_mask(TW, TH, RADIUS)
    edge = Image.new("RGBA", (TW, TH), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle((0, 0, TW - 1, TH - 1), RADIUS, outline=CYAN + (38,), width=1)
    for c in range(cols):
        off = int((c % 3) * pitch_y / 3) - pitch_y      # staggered columns = poster-wall rhythm
        for r in range(rows):
            x, y = c * pitch_x - pitch_x // 2, off + r * pitch_y
            big.paste(tiles[grid[c][r]][1], (x, y), mask)
            big.paste(edge, (x, y), edge)
    rot = big.rotate(-TILT, resample=Image.BICUBIC, fillcolor=BG)
    cx, cy = rot.width // 2, rot.height // 2
    return rot.crop((cx - W // 2, cy - H // 2, cx - W // 2 + W, cy - H // 2 + H))


def field_masks():
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx, ny = (xx - W / 2) / (W / 2), (yy - H / 2) / (H / 2)
    vig = np.clip(1 - 0.55 * np.clip(np.sqrt(nx ** 2 * 0.75 + ny ** 2 * 0.9) - 0.35, 0, None) ** 1.4, 0.35, 1)
    # calm zone behind the centre icon + label (size relative to screen height, capped for narrow screens)
    rx, ry = min(720 * S, W * 0.26), 470 * S
    dx, dy = (xx - CENTER[0]) / rx, (yy - CENTER[1]) / ry
    d = np.sqrt(dx ** 2 + dy ** 2)
    calm = np.clip((1 - d) / 0.75, 0, 1)
    calm = calm * calm * (3 - 2 * calm)
    # desktop icon columns on the left + right edge
    left = np.clip((xx - 40 * S) / (480 * S), 0, 1)
    right = np.clip((W - 40 * S - xx) / (260 * S), 0, 1)
    edges = (0.36 + 0.64 * left ** 1.2) * (0.58 + 0.42 * right)
    tb = np.clip(yy / (160 * S), 0, 1) * 0.25 + 0.75
    tb = tb * (np.clip((H - yy) / (220 * S), 0, 1) * 0.3 + 0.7)
    return vig, calm, edges, tb, d


def hud(img):
    lay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    g = ImageDraw.Draw(lay)
    step = px(86)
    for x in range(0, W, step):
        g.line((x, 0, x, H), fill=CYAN + (7,), width=1)
    for y in range(0, H, step):
        g.line((0, y, W, y), fill=CYAN + (7,), width=1)
    m, L, tbar = px(34), px(70), px(48)
    for (x, y, sx, sy) in ((m, m, 1, 1), (W - m, m, -1, 1), (m, H - m - tbar, 1, -1), (W - m, H - m - tbar, -1, -1)):
        g.line((x, y, x + sx * L, y), fill=CYAN + (90,), width=px(2))
        g.line((x, y, x, y + sy * L), fill=CYAN + (90,), width=px(2))
    cx, cy = CENTER
    for rad, alpha, segs in ((250, 46, ((200, 340), (20, 160))), (272, 24, ((-60, 60), (120, 240))), (420, 14, ((0, 360),))):
        r = rad * S
        for a0, a1 in segs:
            g.arc((cx - r, cy - r, cx + r, cy + r), a0, a1, fill=CYAN + (alpha,), width=px(2) if rad < 300 else 1)
    for k in range(0, 360, 10):
        a = math.radians(k)
        r0, r1 = 236 * S, (244 if k % 30 else 228) * S
        g.line((cx + r0 * math.cos(a), cy + r0 * math.sin(a), cx + r1 * math.cos(a), cy + r1 * math.sin(a)), fill=CYAN + (34,), width=1)
    glow = Image.new("L", (W, H), 0)
    rg = 260 * S
    ImageDraw.Draw(glow).ellipse((cx - rg, cy - rg, cx + rg, cy + rg), outline=150, width=px(10))
    glow = glow.filter(ImageFilter.GaussianBlur(28 * S))
    glow_rgba = Image.new("RGBA", (W, H), CYAN + (0,))
    glow_rgba.putalpha(glow.point(lambda v: int(v * 0.22)))
    out = img.convert("RGBA")
    out.alpha_composite(glow_rgba)
    out.alpha_composite(lay)
    return out.convert("RGB")


def render(seed):
    rng = random.Random(seed)
    tiles = load_art()
    print(f"{W}x{H}: {len(tiles)} games:", ", ".join(t[0] for t in tiles))
    base = mosaic(tiles, rng)
    blurred = base.filter(ImageFilter.GaussianBlur(14 * S))
    vig, calm, edges, tb, d = field_masks()
    A = np.asarray(base).astype(np.float32)
    B = np.asarray(blurred).astype(np.float32)
    A = A * (1 - calm[..., None]) + B * calm[..., None]            # blur the calm zone
    shade = vig * edges * tb * (1 - 0.93 * calm)                   # and darken it
    bgc = np.array(BG, np.float32)
    A = bgc + (A - bgc) * shade[..., None]
    ring = np.exp(-((d - 0.62) ** 2) / 0.02)[..., None]
    A = A + ring * np.array([0, 10, 16], np.float32)
    A = A + np.random.default_rng(seed).normal(0, 1.6, A.shape[:2])[..., None]   # grain vs banding
    img = Image.fromarray(np.clip(A, 0, 255).astype(np.uint8))
    return hud(img)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--out", default=None, help="output .jpg path (default Pictures\\Wallpapers\\Games-Wallpaper-WxH.jpg)")
    ap.add_argument("--preview", action="store_true")
    a = ap.parse_args()
    if not (320 <= a.width <= 16384 and 240 <= a.height <= 8640):
        raise SystemExit("unreasonable size")
    configure(a.width, a.height)
    img = render(a.seed)
    out = a.out or os.path.join(OUTDIR, f"Games-Wallpaper-{W}x{H}.jpg")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.save(out, quality=92, subsampling=0, optimize=True)
    print("wrote", out)
    if a.preview:
        pv = os.path.join(os.environ.get("TEMP", OUTDIR), "games-wallpaper-preview.png")
        img.resize((W // 2, H // 2), Image.LANCZOS).save(pv)
        print("preview", pv)


if __name__ == "__main__":
    main()
