"""Small drawing and timing kit shared by the three videos (Pillow only)."""
import re
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1280, 720, 24
BAND_TOP = 634          # the caption band starts here; scene content must stay above it
SAFE = (40, 20, W - 40, BAND_TOP - 6)
ROOT = Path(__file__).resolve().parent

PAPER, INK, MUTED, LINE, CARD = "#F6F4EE", "#1B2430", "#5C6673", "#CFCBC0", "#FFFFFF"
TEAL, AMBER, RED, BLUE = "#0B7A75", "#B4540A", "#B3322B", "#2F5DA8"
CODE_BG, CODE_FG, CODE_HI = "#17202B", "#E6EBF0", "#2C4257"

FONT_DIR = Path("/usr/share/fonts/truetype")
FONTS = {
    "sans": FONT_DIR / "liberation/LiberationSans-Regular.ttf",
    "bold": FONT_DIR / "liberation/LiberationSans-Bold.ttf",
    "mono": FONT_DIR / "jetbrains-mono/JetBrainsMono-Regular.ttf",
    "monob": FONT_DIR / "jetbrains-mono/JetBrainsMono-Bold.ttf",
}


@lru_cache(None)
def font(name, size):
    # BASIC layout keeps JetBrains Mono ligatures off, so "=>" and "!==" stay literal.
    return ImageFont.truetype(str(FONTS[name]), size, layout_engine=ImageFont.Layout.BASIC)


def rgb(color):
    return tuple(int(color[i:i + 2], 16) for i in (1, 3, 5)) if isinstance(color, str) else color


def mix(color, under, a):
    a = max(0.0, min(1.0, a))
    return tuple(round(u + (c - u) * a) for c, u in zip(rgb(color), rgb(under)))


def ease(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def ramp(t, start, length=0.5):
    return ease((t - start) / length)


@lru_cache(512)
def round_mask(w, h, r):
    big = Image.new("L", (w * 3, h * 3), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, w * 3 - 1, h * 3 - 1), r * 3, fill=255)
    return big.resize((w, h), Image.LANCZOS)


CODE_TOKENS = re.compile(
    r"(?P<comment>(?<!:)//.*|#.*)|(?P<string>'[^']*'|\"[^\"]*\")"
    r"|(?P<word>\b(?:const|await|return|new|try|catch|if|async|super|this|throw|typeof|function|import|from|undefined|true)\b)"
    r"|(?P<number>\b0x[0-9a-f]+\b|\b\d[\d_.]*n?\b)|(?P<other>.)")
CODE_COLORS = {"comment": "#8A99A8", "string": "#A5D6A0", "word": "#8FC1F5", "number": "#F2B872", "other": CODE_FG}


class Canvas:
    """One frame. Records every text box so check.py can test clipping and overlaps."""

    def __init__(self):
        self.img = Image.new("RGB", (W, H), PAPER)
        self.d = ImageDraw.Draw(self.img)
        self.boxes, self.problems = [], []

    def text(self, x, y, s, size=22, face="sans", color=INK, a=1.0, under=PAPER, anchor="la", maxw=None, safe=SAFE):
        if a <= 0.02 or not s:
            return x
        f = font(face, size)
        box = self.d.textbbox((x, y), s, font=f, anchor=anchor)
        self.d.text((x, y), s, font=f, fill=mix(color, under, a), anchor=anchor)
        self.boxes.append((box, s))
        if box[0] < safe[0] or box[1] < safe[1] or box[2] > safe[2] or box[3] > safe[3]:
            self.problems.append(f"outside safe area {box}: {s!r}")
        if maxw is not None and box[2] - box[0] > maxw:
            self.problems.append(f"wider than its container ({box[2] - box[0]:.0f} > {maxw}): {s!r}")
        return box[2]

    def lines(self, x, y, rows, size=22, step=None, **kw):
        for i, row in enumerate(rows):
            self.text(x, y + i * (step or round(size * 1.4)), row, size, **kw)

    def rect(self, x, y, w, h, fill=CARD, a=1.0, r=10, outline=None, under=PAPER, width=2):
        w, h = round(w), round(h)
        if w < 1 or h < 1 or a <= 0.02:
            return
        r = min(r, w // 2, h // 2)
        at = (round(x), round(y))
        if outline:
            self.img.paste(mix(outline, under, a), at, round_mask(w, h, r))
            if w > 2 * width and h > 2 * width:
                inner = (w - 2 * width, h - 2 * width)
                self.img.paste(mix(fill, under, a), (at[0] + width, at[1] + width), round_mask(*inner, max(0, r - width)))
        else:
            self.img.paste(mix(fill, under, a), at, round_mask(w, h, r))

    def dot(self, x, y, r, color, a=1.0):
        self.rect(x - r, y - r, 2 * r, 2 * r, color, a, r=round(r))

    def arrow(self, x1, y1, x2, y2, color=MUTED, p=1.0, width=3):
        """Axis-aligned arrow that grows with p."""
        if p <= 0.02:
            return
        x, y = x1 + (x2 - x1) * p, y1 + (y2 - y1) * p
        self.d.line((x1, y1, x, y), fill=rgb(color), width=width)
        if p > 0.97:
            s, sx, sy = 9, (x2 > x1) - (x2 < x1), (y2 > y1) - (y2 < y1)
            if sx:
                self.d.polygon([(x2 + 2 * sx, y2), (x2 - s * sx, y2 - 7), (x2 - s * sx, y2 + 7)], fill=rgb(color))
            else:
                self.d.polygon([(x2, y2 + 2 * sy), (x2 - 7, y2 - s * sy), (x2 + 7, y2 - s * sy)], fill=rgb(color))

    def code(self, x, y, w, rows, size=19, a=1.0, hi=(), first=None, title=None, shown=None):
        """Code panel. `hi` holds highlighted row indexes, `first` the first source line number."""
        step = round(size * 1.55)
        top = 40 if title else 14
        h = top + step * len(rows) + 14
        if a <= 0.02:
            return h
        self.rect(x, y, w, h, CODE_BG, a, r=12)
        if title:
            self.text(x + 20, y + 12, title, 15, "mono", "#9FB0C0", a, CODE_BG, maxw=w - 40)
        gutter = 52 if first is not None else 0
        advance = font("mono", size).getlength("M")
        for i, row in enumerate(rows):
            if shown is not None and i >= shown:
                break
            yy, under = y + top + i * step, CODE_BG
            if i in hi and a > 0.9:
                self.rect(x + 8, yy - 2, w - 16, step, CODE_HI, 1, r=5, under=CODE_BG)
                under = CODE_HI
            if gutter:
                self.text(x + 18 + 34, yy + 2, str(first + i), size - 4, "mono", "#72818F", a, under, anchor="ra")
            left = x + 20 + gutter
            if left + advance * len(row) > x + w - 10:
                self.problems.append(f"code wider than its panel: {row!r}")
            if row.strip():
                self.boxes.append(((left, yy, left + advance * len(row), yy + size), row))
            for m in CODE_TOKENS.finditer(row):
                if m.group().strip():
                    self.d.text((left + advance * m.start(), yy), m.group(), font=font("mono", size),
                                fill=mix(CODE_COLORS[m.lastgroup], under, a))
        return h


class Scene:
    """A drawing function plus captions. The captions set the timing; `cue(i)` is when caption i starts."""

    def __init__(self, title, source, captions, draw, tail=0.5):
        self.title, self.source, self.captions, self.draw = title, source, captions, draw
        self.cues, at = [], 0.0
        for caption in captions:
            length = round(max(2.6, len(caption) / 15.5 + 0.55) * FPS) / FPS
            self.cues.append((at, at + length))
            at += length
        self.duration = at + tail

    def cue(self, i):
        return self.cues[i][0]


class Video:
    def __init__(self, key, kicker, scenes):
        self.key, self.kicker, self.scenes = key, kicker, scenes
        self.starts, at = [], 0.0
        for scene in scenes:
            self.starts.append(at)
            at += scene.duration
        self.duration = at
        self.frames = round(at * FPS)

    def captions(self):
        return [(start + a, start + b, text) for scene, start in zip(self.scenes, self.starts)
                for (a, b), text in zip(scene.cues, scene.captions)]

    def scene_at(self, t):
        index = max(i for i, start in enumerate(self.starts) if start <= t + 1e-9)
        return index, self.scenes[index], t - self.starts[index]

    def frame(self, n):
        t = n / FPS
        index, scene, local = self.scene_at(t)
        c = Canvas()
        fade = 1.0 if index == 0 else ramp(local, 0, 0.35)
        c.text(56, 26, self.kicker, 16, "monob", TEAL)
        c.text(W - 56, 26, f"{index + 1} / {len(self.scenes)}", 16, "mono", MUTED, anchor="ra")
        c.text(56, 52, scene.title, 36, "bold", INK, fade, maxw=W - 112)
        scene.draw(c, local, scene)
        if scene.source:
            c.text(56, 604, scene.source, 15, "sans", MUTED, fade, maxw=W - 112)
        self.band(c, t)
        return c

    def band(self, c, t):
        c.d.rectangle((0, BAND_TOP, W, H), fill=rgb(INK))
        c.d.rectangle((0, BAND_TOP, round(W * min(1, t / self.duration)), BAND_TOP + 3), fill=rgb("#46B5AE"))
        for start, end, text in self.captions():
            if start <= t < end:
                rows = wrap(text)
                y = BAND_TOP + (45 if len(rows) == 1 else 28)
                for i, row in enumerate(rows):
                    c.text(W / 2, y + i * 33, row, 25, "sans", "#FFFFFF", 1, INK, anchor="mm",
                           safe=(40, BAND_TOP + 6, W - 40, H - 6))


def wrap(text, limit=1120, size=25):
    f = font("sans", size)
    if f.getlength(text) <= limit:
        return [text]
    words = text.split()
    options = [(" ".join(words[:i]), " ".join(words[i:])) for i in range(1, len(words))]
    return list(min(options, key=lambda pair: max(map(f.getlength, pair))))


def vtt(video):
    def stamp(s):
        ms = round(s * 1000)
        return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}"
    cues = [f"{i}\n{stamp(a)} --> {stamp(b)}\n" + "\n".join(wrap(text)) for i, (a, b, text) in enumerate(video.captions(), 1)]
    return "WEBVTT\n\n" + "\n\n".join(cues) + "\n"
