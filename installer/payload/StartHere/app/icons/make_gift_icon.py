# Generates PCManager-gift.ico and PCManager-gift-ai.ico (16..256) plus their 256 PNGs.
# Palette: black, blue, light blue only; white only for outlines/borders. No gold.
from PIL import Image, ImageDraw
import os
HERE = os.path.dirname(os.path.abspath(__file__))
S = 1024  # supersample canvas
BLACK = (8, 10, 18, 255); NAVY = (14, 22, 48, 255)
BLUE = (37, 99, 235, 255); BLUE_D = (29, 78, 190, 255)
LIGHT = (125, 200, 255, 255); LIGHT_D = (88, 168, 240, 255)
WHITE = (255, 255, 255, 255)

def draw(ai=False):
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    ow = 28  # white outline width
    BODY, LID, RIB, RIB_D = (LIGHT, LIGHT_D, BLUE, BLUE_D) if ai else (BLUE, BLUE_D, LIGHT, LIGHT_D)  # AI variant swaps box and ribbon colours
    # rounded black tile background
    d.rounded_rectangle((32, 32, S-32, S-32), radius=210, fill=BLACK)
    # box body
    bx0, bx1, by0, by1 = 212, 812, 480, 880
    d.rounded_rectangle((bx0, by0, bx1, by1), radius=36, fill=BODY, outline=WHITE, width=ow)
    # lid
    lx0, lx1, ly0, ly1 = 172, 852, 360, 500
    d.rounded_rectangle((lx0, ly0, lx1, ly1), radius=34, fill=LID, outline=WHITE, width=ow)
    # vertical ribbon (light blue) over body and lid
    cx0, cx1 = 452, 572
    d.rectangle((cx0, by0+ow//2, cx1, by1-ow//2), fill=RIB)
    d.rectangle((cx0, ly0+ow//2, cx1, ly1-ow//2), fill=RIB_D)
    # re-outline ribbon edges lightly via navy strip? keep clean: thin black separators
    # bow: two loops (light blue, white outline) + knot
    d.ellipse((282, 160, 512, 372), fill=RIB, outline=WHITE, width=ow)
    d.ellipse((512, 160, 742, 372), fill=RIB, outline=WHITE, width=ow)
    d.ellipse((330, 214, 470, 330), fill=NAVY)
    d.ellipse((554, 214, 694, 330), fill=NAVY)
    d.rounded_rectangle((452, 262, 572, 392), radius=34, fill=RIB_D, outline=WHITE, width=ow)
    return im

sizes = [16, 24, 32, 48, 64, 128, 256]
for ai, stem in ((False, 'PCManager-gift'), (True, 'PCManager-gift-ai')):
    big = draw(ai)
    imgs = [big.resize((s, s), Image.LANCZOS) for s in sizes]
    imgs[-1].save(os.path.join(HERE, stem + '-256.png'))
    imgs[-1].save(os.path.join(HERE, stem + '.ico'), format='ICO', sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
print('ok')