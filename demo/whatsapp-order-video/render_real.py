"""The phone demo, from a REAL order chat (realchat.py): every bot message
exactly as the bot sent it — its part card, the draft SO and SO PDFs, its
"Sahi hai?" and its confirmation — drawn as WhatsApp on an Android phone.

    python render_real.py            -> ../output/cartrends-order-demo-mobile.mp4
    python render_real.py --still 8  -> a PNG of the frame at 8.0 s
"""
import math
import os
import re
import subprocess
import sys
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont

import realchat as R
from render import BOLD, REG, SEMI, ease_in_out, ease_out, font, prog, tick
import render_mobile
from render_mobile import C, H, INPUT_TOP, STATUS_H, W

# No banner (founder, 27 Oct): the header sits right under the status bar,
# as on a real phone, and the chat starts below it.
render_mobile.BANNER_H = BANNER_H = 0
render_mobile.MSG_TOP = MSG_TOP = STATUS_H + render_mobile.HEADER_H

FPS, SECONDS = 30, 15
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'output', 'cartrends-order-demo-mobile.mp4'))
MSG_BOT = INPUT_TOP - 8
SIZE, LINE_H = 40, 54
BUBBLE_MAX = 900
PAD, GAP = 26, 14
EMOJI = ImageFont.truetype(os.path.join(os.environ.get('WINDIR', 'C:\\Windows'), 'Fonts', 'seguiemj.ttf'), int(SIZE * 0.85))
SMALL = font(REG, 25)


# ------------------------------------------------- WhatsApp-style rich text
def is_emoji(ch):
    o = ord(ch)
    return o >= 0x1F000 or 0x2600 <= o <= 0x27BF


def segs(word):
    """'✅x' -> [('✅', True), ('x', False)]"""
    out = []
    for ch in word:
        e = is_emoji(ch)
        if out and out[-1][1] == e:
            out[-1] = (out[-1][0] + ch, e)
        else:
            out.append((ch, e))
    return out


def tfont(bold):
    return font(SEMI if bold else REG, SIZE)


def width(word, bold):
    return sum(EMOJI.getlength(s) if e else tfont(bold).getlength(s) for s, e in segs(word))


def layout(text, maxw):
    """-> lines, each [(x, word, bold)], wrapped like WhatsApp; *x* is bold."""
    lines = []
    for raw in text.split('\n'):
        indent = len(raw) - len(raw.lstrip(' '))
        x0 = tfont(False).getlength(' ' * indent)
        words = []
        for i, part in enumerate(re.split(r'\*([^*]+)\*', raw.strip(' '))):
            for w in part.split(' '):
                if w:
                    words.append((w, i % 2 == 1))
        line, x = [], x0
        sp = tfont(False).getlength(' ')
        for w, b in words:
            ww = width(w, b)
            if line and x + ww > maxw:
                lines.append(line)
                line, x = [], x0
            line.append((x, w, b))
            x += ww + sp
        lines.append(line)
    return lines


def draw_words(d, img, ox, oy, line):
    for x, w, b in line:
        cx = ox + x
        for s, e in segs(w):
            if e:
                d.text((cx, oy + 9), s, font=EMOJI, embedded_color=True)
                cx += EMOJI.getlength(s)
            else:
                d.text((cx, oy), s, font=tfont(b), fill=C['text'])
                cx += tfont(b).getlength(s)


def shell(w, h, out):
    img = Image.new('RGBA', (w + 16, h + 6), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x0 = 0 if out else 16
    fill = C['out'] if out else C['in']
    d.rounded_rectangle((x0, 3, x0 + w, h + 3), 18, fill=(0, 0, 0, 24))
    d.rounded_rectangle((x0, 0, x0 + w, h), 18, fill=fill)
    if out:
        d.polygon([(x0 + w - 24, 0), (x0 + w + 16, 0), (x0 + w, 26)], fill=fill)
    else:
        d.polygon([(x0 + 24, 0), (x0 - 16, 0), (x0, 26)], fill=fill)
    return img, d, x0


@lru_cache(None)
def text_bubble(text, out, clock, read):
    lines = layout(text, BUBBLE_MAX - 48)
    last_w = max((x + width(w, b) for x, w, b in lines[-1]), default=0)
    stamp = (SMALL.getlength(clock) + (44 if out else 0)) + 26
    widest = max((max((x + width(w, b) for x, w, b in l), default=0) for l in lines), default=0)
    inline = last_w + stamp + 48 <= BUBBLE_MAX
    w = int(max(widest + 48, (last_w + stamp + 48) if inline else 0, 160))
    h = len(lines) * LINE_H + (30 if inline else 62)
    img, d, x0 = shell(w, h, out)
    for i, l in enumerate(lines):
        draw_words(d, img, x0 + 24, 14 + i * LINE_H, l)
    right = x0 + w - 18
    d.text((right - (44 if out else 0), h - 10), clock, font=SMALL, fill=C['muted'], anchor='rs')
    if out:
        tick(d, right - 34, h - 30, C['blue_tick'] if read else C['grey_tick'], s=1.1, width=3)
    return img


@lru_cache(None)
def file_bubble(name, clock):
    w, h = 640, 166
    img, d, x0 = shell(w, h, False)
    d.rounded_rectangle((x0 + 12, 12, x0 + w - 12, 128), 12, fill=(245, 246, 246))
    d.rounded_rectangle((x0 + 30, 30, x0 + 92, 110), 8, fill=(229, 57, 53))
    d.text((x0 + 61, 70), 'PDF', font=font(BOLD, 24), fill=(255, 255, 255), anchor='mm')
    nm = name
    while font(SEMI, 32).getlength(nm) > w - 150:
        nm = nm[:-5] + '….pdf'
    d.text((x0 + 112, 50), nm, font=font(SEMI, 32), fill=C['text'], anchor='lm')
    d.text((x0 + 112, 92), '1 page · PDF', font=font(REG, 26), fill=C['muted'], anchor='lm')
    d.text((x0 + w - 18, h - 12), clock, font=SMALL, fill=C['muted'], anchor='rs')
    return img


@lru_cache(None)
def typing_base():
    return shell(150, 78, False)[0]


def typing_bubble(t):
    img = typing_base().copy()
    d = ImageDraw.Draw(img)
    for i in range(3):
        k = (math.sin(t * 10 - i * 0.9) + 1) / 2
        cx, cy, r = 16 + 42 + i * 32, 39 - int(k * 7), 9
        g = int(170 - k * 60)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(g, g + 6, g + 10))
    return img


@lru_cache(None)
def date_chip():
    f = font(SEMI, 28)
    w = int(f.getlength('TODAY')) + 52
    img = Image.new('RGBA', (w, 52), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, w - 1, 51), 14, fill=(255, 255, 255, 235))
    d.text((w // 2, 26), 'TODAY', font=f, fill=C['muted'], anchor='mm')
    return img


# ------------------------------------------------------------- the chat
def items(t):
    out = [(date_chip(), 'center', ease_out(prog(t, 1.4, 1.7)))] if t >= 1.4 else []
    for i, (who, at, kind, content) in enumerate(R.CHAT):
        if t < at:
            continue
        mine = who == 'customer'
        img = file_bubble(content, R.CLOCK[i]) if kind == 'file' else text_bubble(content, mine, R.CLOCK[i], mine and t >= at + R.READ_AFTER)
        out.append((img, 'right' if mine else 'left', ease_out(prog(t, at, at + 0.26))))
    ty = next(((a, b) for a, b in R.TYPING if a <= t < b), None)
    if ty:
        out.append((typing_bubble(t), 'left', ease_out(prog(t, ty[0], ty[0] + 0.2))))
    return out, ty


def draw_chat(frame, t):
    parts, ty = items(t)
    total = sum((img.height + GAP) * g for img, _, g in parts)
    view_h = MSG_BOT - MSG_TOP
    layer = Image.new('RGBA', (W, view_h), (0, 0, 0, 0))
    y = view_h - 14 - total if total > view_h - 30 else 20
    for img, side, g in parts:
        ly = int(y + (1 - g) * 30)
        lx = W - PAD - img.width + 16 if side == 'right' else PAD - 16 if side == 'left' else (W - img.width) // 2
        if -img.height < ly < view_h:
            piece = img
            if g < 1:
                piece = img.copy()
                piece.putalpha(piece.getchannel('A').point(lambda v, k=g: int(v * k)))
            if ly >= 0:
                layer.alpha_composite(piece, (lx, ly))
            else:
                layer.alpha_composite(piece, (lx, 0), (0, -ly))
        y += (img.height + GAP) * g
    frame.alpha_composite(layer, (0, MSG_TOP))
    d = ImageDraw.Draw(frame)
    y0 = STATUS_H + BANNER_H
    d.text((190, y0 + 104), 'typing…' if ty else 'online', font=font(REG, 32), fill=(220, 245, 238), anchor='lm')


# ------------------------------------------------- the phone, like WhatsApp
ICON = os.path.join(os.environ.get('WINDIR', 'C:\\Windows'), 'Fonts', 'segmdl2.ttf')
HEADER_H = render_mobile.HEADER_H
TEAL, TEAL_DARK = (0, 128, 105), (0, 110, 90)


@lru_cache(None)
def icon(size):
    return ImageFont.truetype(ICON, size)


def doodle_tile(size=420, seed=7):
    """WhatsApp's chat wallpaper: faint line doodles on beige, tiled."""
    import random

    rnd = random.Random(seed)
    tile = Image.new('RGB', (size, size), C['chat'])
    d = ImageDraw.Draw(tile)
    ink = (226, 219, 207)
    cells = 4
    step = size // cells
    for gy in range(cells):
        for gx in range(cells):
            cx = gx * step + step // 2 + rnd.randint(-14, 14)
            cy = gy * step + step // 2 + rnd.randint(-14, 14)
            r = rnd.randint(16, 24)
            kind = (gx + gy * 3 + seed) % 8
            if kind == 0:  # chat bubble
                d.rounded_rectangle((cx - r, cy - r * 0.7, cx + r, cy + r * 0.6), 9, outline=ink, width=3)
                d.line([(cx - r * 0.4, cy + r * 0.6), (cx - r * 0.7, cy + r), (cx - r * 0.05, cy + r * 0.6)], fill=ink, width=3)
            elif kind == 1:  # star
                pts = []
                for i in range(10):
                    a = math.pi / 2 + i * math.pi / 5
                    rr = r if i % 2 == 0 else r * 0.45
                    pts.append((cx + rr * math.cos(a), cy - rr * math.sin(a)))
                d.polygon(pts, outline=ink, width=3)
            elif kind == 2:  # heart
                d.arc((cx - r, cy - r * 0.8, cx, cy + r * 0.1), 150, 360, fill=ink, width=3)
                d.arc((cx, cy - r * 0.8, cx + r, cy + r * 0.1), 180, 30, fill=ink, width=3)
                d.line([(cx - r * 0.93, cy - r * 0.15), (cx, cy + r * 0.9), (cx + r * 0.93, cy - r * 0.15)], fill=ink, width=3)
            elif kind == 3:  # phone
                d.rounded_rectangle((cx - r * 0.55, cy - r, cx + r * 0.55, cy + r), 6, outline=ink, width=3)
                d.line([(cx - 5, cy + r * 0.75), (cx + 5, cy + r * 0.75)], fill=ink, width=3)
            elif kind == 4:  # smile
                d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=ink, width=3)
                d.arc((cx - r * 0.55, cy - r * 0.4, cx + r * 0.55, cy + r * 0.55), 20, 160, fill=ink, width=3)
            elif kind == 5:  # music note
                d.ellipse((cx - r * 0.6, cy + r * 0.3, cx - r * 0.05, cy + r * 0.8), outline=ink, width=3)
                d.line([(cx - r * 0.05, cy + r * 0.55), (cx - r * 0.05, cy - r * 0.8), (cx + r * 0.6, cy - r * 0.55)], fill=ink, width=3)
            elif kind == 6:  # cloud
                d.arc((cx - r, cy - r * 0.3, cx - r * 0.1, cy + r * 0.5), 90, 270, fill=ink, width=3)
                d.arc((cx - r * 0.6, cy - r * 0.8, cx + r * 0.4, cy + r * 0.2), 180, 360, fill=ink, width=3)
                d.arc((cx + r * 0.1, cy - r * 0.4, cx + r, cy + r * 0.5), 270, 90, fill=ink, width=3)
                d.line([(cx - r * 0.55, cy + r * 0.5), (cx + r * 0.55, cy + r * 0.5)], fill=ink, width=3)
            else:  # little car (it is a parts business)
                d.rounded_rectangle((cx - r, cy - r * 0.2, cx + r, cy + r * 0.45), 6, outline=ink, width=3)
                d.line([(cx - r * 0.6, cy - r * 0.2), (cx - r * 0.35, cy - r * 0.65), (cx + r * 0.35, cy - r * 0.65), (cx + r * 0.6, cy - r * 0.2)], fill=ink, width=3)
                for wx in (-0.55, 0.55):
                    d.ellipse((cx + r * wx - 7, cy + r * 0.35, cx + r * wx + 7, cy + r * 0.35 + 14), outline=ink, width=3)
    return tile


def make_backdrop():
    img = Image.new('RGB', (W, H), C['chat'])
    tile = doodle_tile()
    for y in range(MSG_TOP, INPUT_TOP + 140, tile.height):
        for x in range(0, W, tile.width):
            img.paste(tile, (x, y))
    d = ImageDraw.Draw(img)
    white = (255, 255, 255)
    # status bar: clock; wifi, signal and battery on the right
    d.rectangle((0, 0, W, STATUS_H), fill=TEAL_DARK)
    d.text((40, STATUS_H // 2), R.CLOCK[-1], font=font(SEMI, 30), fill=white, anchor='lm')
    d.text((810, STATUS_H // 2 + 2), '\ue701', font=icon(32), fill=white, anchor='mm')
    for i in range(4):
        h = 10 + i * 7
        d.rectangle((852 + i * 13, 46 - h, 861 + i * 13, 46), fill=white)
    d.text((W - 60, STATUS_H // 2 + 1), '\ue83f', font=icon(44), fill=white, anchor='mm')
    d.text((W - 92, STATUS_H // 2), '86%', font=font(SEMI, 24), fill=white, anchor='rm')
    # header: back, avatar, name + tick, video, call, menu
    y0 = STATUS_H
    d.rectangle((0, y0, W, y0 + HEADER_H), fill=TEAL)
    d.text((44, y0 + 75), '\ue72b', font=icon(40), fill=white, anchor='mm')
    d.ellipse((84, y0 + 36, 162, y0 + 114), fill=(37, 211, 102))
    d.text((123, y0 + 75), 'CT', font=font(BOLD, 34), fill=white, anchor='mm')
    d.text((188, y0 + 56), R.BOT_NAME, font=font(SEMI, 40), fill=white, anchor='lm')
    bx = 188 + font(SEMI, 40).getlength(R.BOT_NAME) + 12
    d.ellipse((bx, y0 + 40, bx + 30, y0 + 70), fill=(37, 211, 102))
    tick(d, bx + 6, y0 + 48, white, s=0.85, double=False, width=3)
    d.text((812, y0 + 75), '\ue714', font=icon(46), fill=white, anchor='mm')
    d.text((920, y0 + 75), '\ue717', font=icon(42), fill=white, anchor='mm')
    for i in range(3):
        d.ellipse((1032, y0 + 55 + i * 15, 1041, y0 + 64 + i * 15), fill=white)
    # input bar: emoji, "Message", attach, camera; green mic button
    d.rounded_rectangle((18, INPUT_TOP + 16, 928, INPUT_TOP + 118), 52, fill=white)
    d.text((76, INPUT_TOP + 67), '\ue76e', font=icon(44), fill=C['muted'], anchor='mm')
    d.text((128, INPUT_TOP + 67), 'Message', font=font(REG, 38), fill=C['muted'], anchor='lm')
    d.text((800, INPUT_TOP + 67), '\ue723', font=icon(42), fill=C['muted'], anchor='mm')
    d.text((876, INPUT_TOP + 67), '\ue722', font=icon(42), fill=C['muted'], anchor='mm')
    d.ellipse((944, INPUT_TOP + 16, 1048, INPUT_TOP + 120), fill=C['green'])
    d.text((996, INPUT_TOP + 68), '\ue720', font=icon(44), fill=white, anchor='mm')
    d.rounded_rectangle((W // 2 - 110, H - 30, W // 2 + 110, H - 20), 5, fill=(90, 90, 90))
    return img


def brand_overlay(t, title_mode):
    o = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(o)
    for y in range(0, H, 2):
        k = y / H
        d.rectangle((0, y, W, y + 1), fill=tuple(int(a * (1 - k) + b * k) for a, b in zip((0, 92, 75), (3, 30, 34))) + (255,))
    s = ease_out(prog(t, 0.0 if title_mode else 13.2, 0.5 if title_mode else 13.7))
    cx, cy, r = W // 2, 720, int(100 * (0.85 + 0.15 * s))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(37, 211, 102, 255))
    d.text((cx, cy + 3), 'CT', font=font(BOLD, int(80 * (0.85 + 0.15 * s))), fill=(255, 255, 255), anchor='mm')
    rise = int((1 - s) * 40)
    d.text((W // 2, 930 + rise), 'CarTrends', font=font(BOLD, 110), fill=(255, 255, 255), anchor='mm')
    d.text((W // 2, 1050 + rise), 'Sales', font=font(BOLD, 110), fill=(255, 255, 255), anchor='mm')
    lines = ['WhatsApp Sales Bot', 'Order punching in seconds'] if title_mode else ['Smarter conversations.', 'Faster order processing.']
    for i, l in enumerate(lines):
        d.text((W // 2, 1180 + i * 64 + rise), l, font=font(REG, 50), fill=(190, 240, 220), anchor='mm')
    return o


BACKDROP = None


def render(t):
    global BACKDROP
    if BACKDROP is None:
        BACKDROP = make_backdrop().convert('RGBA')
    frame = BACKDROP.copy()
    if t >= 1.0:
        draw_chat(frame, t)
    for alpha, title in ((1 - ease_in_out(prog(t, 1.0, 1.4)), True), (ease_in_out(prog(t, 13.2, 13.6)), False)):
        if alpha > 0:
            ov = brand_overlay(t, title)
            ov.putalpha(ov.getchannel('A').point(lambda v, a=alpha: int(v * a)))
            frame.alpha_composite(ov)
    return frame.convert('RGB')


def main():
    if '--still' in sys.argv:
        t = float(sys.argv[sys.argv.index('--still') + 1])
        p = os.path.normpath(os.path.join(HERE, '..', 'output', f'real-still-{t:04.1f}s.png'))
        render(t).save(p)
        print('wrote', p)
        return
    import imageio_ffmpeg

    cmd = [
        imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-loglevel', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT,
    ]
    enc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = FPS * SECONDS
    for i in range(n):
        enc.stdin.write(render(i / FPS).tobytes())
        if i % 90 == 0:
            print(f'frame {i}/{n}', flush=True)
    enc.stdin.close()
    if enc.wait() != 0:
        sys.exit('ffmpeg failed')
    print('wrote', OUT)


if __name__ == '__main__':
    main()
