# Generates PCManager-taskmgr.ico (16..256) and a 256 PNG: an original small monitor/window
# with a green activity line graph (Task Manager style, drawn from scratch).
from PIL import Image, ImageDraw
import os
HERE = os.path.dirname(os.path.abspath(__file__))
S = 1024
im = Image.new('RGBA', (S, S), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
WHITE=(255,255,255,255); SCREEN=(10,16,32,255); FRAME=(30,64,150,255); GREEN=(60,220,110,255); GRID=(40,70,120,255)
# window frame
d.rounded_rectangle((60, 120, 964, 820), radius=70, fill=FRAME, outline=WHITE, width=30)
# title bar dots
for x in (150, 230, 310): d.ellipse((x-24, 176-24, x+24, 176+24), fill=(125,200,255,255))
# screen
d.rounded_rectangle((120, 250, 904, 760), radius=30, fill=SCREEN)
for gy in (380, 510, 640): d.line((150, gy, 874, gy), fill=GRID, width=10)
pts=[(150,680),(290,680),(370,520),(470,620),(570,330),(680,560),(760,470),(874,470)]
d.line(pts, fill=GREEN, width=44, joint='curve')
for p in (pts[0], pts[-1]): d.ellipse((p[0]-22,p[1]-22,p[0]+22,p[1]+22), fill=GREEN)
# stand
d.rounded_rectangle((420, 820, 604, 900), radius=10, fill=FRAME, outline=WHITE, width=24)
d.rounded_rectangle((300, 890, 724, 950), radius=26, fill=FRAME, outline=WHITE, width=24)
sizes=[16,24,32,48,64,128,256]
imgs=[im.resize((s,s), Image.LANCZOS) for s in sizes]
imgs[-1].save(os.path.join(HERE,'PCManager-taskmgr-256.png'))
imgs[-1].save(os.path.join(HERE,'PCManager-taskmgr.ico'), format='ICO', sizes=[(s,s) for s in sizes], append_images=imgs[:-1])
print('ok')
