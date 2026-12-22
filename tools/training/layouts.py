"""Random ad layouts: where the photo goes, and the color, panels and words around it."""

import random, numpy as np, subprocess
from PIL import Image, ImageDraw, ImageFont

fonts = sorted(
    set(
        l.split(":")[0]
        for l in subprocess.run(["fc-list", ":lang=en"], capture_output=True, text=True).stdout.splitlines()
        if l.split(":")[0].endswith((".ttf", ".otf")) and "moji" not in l and "ymbol" not in l
    )
)
WORDS = "SALE NEW FRESH OPEN 50% OFF TODAY FREE ONLY $5 NOW BEST LOCAL SHOP TRY ORDER VISIT US WEEKEND SPECIAL HOMEMADE QUALITY SINCE 1998 JOIN CLUB SUMMER WINTER DEAL TASTE MORE CALL BOOK STYLE YOUR DAY ENJOY".split()


def make(n, seed):
    r = random.Random(seed)
    C, M, B = [], [], []
    for _ in range(n):
        im = Image.new("RGB", (128, 128), tuple(r.randrange(256) for _ in range(3)))
        hole = Image.new("L", (128, 128), 0)
        g = ImageDraw.Draw(im)
        kind = r.random()
        if kind < 0.35:
            x0, y0, x1, y1 = 0, 0, 128, 128  # photo everywhere
        elif kind < 0.6:
            h = r.randrange(80, 112)
            x0, x1 = 0, 128
            y0 = r.choice([0, 128 - h])
            y1 = y0 + h  # strip above or below
        elif kind < 0.8:
            w = r.randrange(80, 112)
            y0, y1 = 0, 128
            x0 = r.choice([0, 128 - w])
            x1 = x0 + w
        else:
            w, h = r.randrange(80, 116), r.randrange(80, 116)
            x0, y0 = r.randrange(129 - w), r.randrange(129 - h)
            x1, y1 = x0 + w, y0 + h
        ImageDraw.Draw(hole).rectangle((x0, y0, x1 - 1, y1 - 1), fill=255)
        h = ImageDraw.Draw(hole)
        for _ in range(r.randrange(0, 4)):
            t = " ".join(r.sample(WORDS, r.randrange(1, 4)))
            f = (
                ImageFont.truetype(r.choice(fonts), r.randrange(9, 26))
                if fonts
                else ImageFont.load_default(r.randrange(9, 26))
            )
            at = (
                r.randrange(0, 90),
                r.choice([r.randrange(0, 20), r.randrange(95, 118), r.randrange(0, 118)]),
            )
            c = tuple(r.choice([(255,) * 3, (0,) * 3, tuple(r.randrange(256) for _ in range(3))]))
            if r.random() < 0.4:
                b = g.textbbox(at, t, font=f)
                g.rectangle(b, fill=tuple(r.randrange(256) for _ in range(3)))
                h.rectangle(b, fill=0)
            g.text(at, t, fill=c, font=f)
            h.text(at, t, fill=0, font=f)
        C.append(np.asarray(im))
        M.append(np.asarray(hole))
        B.append((x0, y0, x1, y1))
    return np.stack(C), np.stack(M), np.array(B, np.float32)


if __name__ == "__main__":
    print(len(fonts), "fonts")
    np.savez(
        "data/layouts.npz",
        **{
            k + n: v
            for n, (a, s) in {"_train": (4000, 1), "_test": (1500, 99)}.items()
            for k, v in zip("CMB", make(a, s))
        },
    )
