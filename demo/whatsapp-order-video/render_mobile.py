"""CarTrends AutoFlow — 15-second order demo, as it looks on a phone.

The same conversation as render.py (mockdata.py), drawn as WhatsApp on an
Android phone: a vertical 1080 x 1920 video. SIMULATED — fictional customer,
mock data, nothing connects to WhatsApp, the bot or the Dealer Portal.

    python render_mobile.py            -> ../output/cartrends-order-demo-mobile.mp4
    python render_mobile.py --still 6  -> a PNG of the frame at 6.0 s
"""
import math
import os
import subprocess
import sys
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFilter

import mockdata as D
from render import BOLD, REG, SEMI, check_circle, ease_in_out, ease_out, font, prog, spinner, tick, wrap

W, H, FPS, SECONDS = 1080, 1920, 30, 15
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'output', 'cartrends-order-demo-mobile.mp4'))

C = {
    'teal': (0, 128, 105), 'teal_dark': (0, 110, 90), 'chat': (239, 234, 226), 'dots': (225, 218, 207),
    'text': (17, 27, 33), 'muted': (102, 119, 129), 'out': (217, 253, 211), 'in': (255, 255, 255),
    'green': (0, 168, 132), 'dark_green': (0, 92, 75), 'ok': (31, 160, 85), 'line': (233, 237, 239),
    'blue_tick': (83, 189, 235), 'grey_tick': (140, 150, 156), 'warn_bg': (255, 214, 102), 'warn_fg': (110, 60, 0),
}

STATUS_H, BANNER_H, HEADER_H = 64, 64, 150
MSG_TOP = STATUS_H + BANNER_H + HEADER_H
INPUT_TOP = 1752
MSG_BOT = INPUT_TOP - 8
PAD = 28
TXT = font(REG, 44)
SMALL = font(REG, 26)
LINE_H = 60
BUBBLE_MAX = 860
CARD_W = 860
GAP = 18


# ------------------------------------------------------------- phone frame
def make_backdrop():
    img = Image.new('RGB', (W, H), C['chat'])
    d = ImageDraw.Draw(img)
    for yy in range(MSG_TOP + 24, INPUT_TOP, 58):
        for xx in range(30 + (yy // 58 % 2) * 29, W, 58):
            d.ellipse((xx, yy, xx + 5, yy + 5), fill=C['dots'])
    # status bar
    d.rectangle((0, 0, W, STATUS_H), fill=C['teal_dark'])
    d.text((40, STATUS_H // 2), D.TIME, font=font(SEMI, 30), fill=(255, 255, 255), anchor='lm')
    for i in range(4):  # signal
        h = 10 + i * 7
        d.rectangle((880 + i * 14, 46 - h, 889 + i * 14, 46), fill=(255, 255, 255))
    d.rounded_rectangle((960, 22, 1022, 44), 5, outline=(255, 255, 255), width=3)  # battery
    d.rectangle((966, 28, 1004, 38), fill=(255, 255, 255))
    d.rectangle((1023, 28, 1028, 38), fill=(255, 255, 255))
    # header
    y0 = STATUS_H + BANNER_H
    d.rectangle((0, y0, W, y0 + HEADER_H), fill=C['teal'])
    d.line([(58, y0 + 75), (30, y0 + 75)], fill=(255, 255, 255), width=6)  # back arrow
    d.line([(30, y0 + 75), (48, y0 + 57)], fill=(255, 255, 255), width=6)
    d.line([(30, y0 + 75), (48, y0 + 93)], fill=(255, 255, 255), width=6)
    d.ellipse((76, y0 + 30, 166, y0 + 120), fill=(37, 211, 102))
    d.text((121, y0 + 75), 'CT', font=font(BOLD, 36), fill=(255, 255, 255), anchor='mm')
    d.text((190, y0 + 56), D.BOT_NAME, font=font(SEMI, 40), fill=(255, 255, 255), anchor='lm')
    bx = 190 + font(SEMI, 40).getlength(D.BOT_NAME) + 12
    d.ellipse((bx, y0 + 40, bx + 30, y0 + 70), fill=(37, 211, 102))
    tick(d, bx + 6, y0 + 48, (255, 255, 255), s=0.85, double=False, width=3)
    # call icons: a camera and a phone, drawn plainly
    d.rounded_rectangle((870, y0 + 60, 912, y0 + 92), 6, outline=(255, 255, 255), width=4)
    d.polygon([(914, y0 + 76), (932, y0 + 62), (932, y0 + 90)], fill=(255, 255, 255))
    for i in range(3):
        d.ellipse((1042, y0 + 52 + i * 15, 1050, y0 + 60 + i * 15), fill=(255, 255, 255))
    # input bar
    d.rounded_rectangle((20, INPUT_TOP + 14, 930, INPUT_TOP + 118), 52, fill=(255, 255, 255))
    d.text((120, INPUT_TOP + 66), 'Message', font=font(REG, 38), fill=C['muted'], anchor='lm')
    d.ellipse((50, INPUT_TOP + 46, 90, INPUT_TOP + 86), outline=C['muted'], width=4)
    d.ellipse((946, INPUT_TOP + 14, 1050, INPUT_TOP + 118), fill=C['green'])
    d.rounded_rectangle((986, INPUT_TOP + 40, 1010, INPUT_TOP + 80), 12, fill=(255, 255, 255))  # mic
    d.arc((976, INPUT_TOP + 56, 1020, INPUT_TOP + 92), 0, 180, fill=(255, 255, 255), width=4)
    # gesture bar
    d.rounded_rectangle((W // 2 - 110, H - 30, W // 2 + 110, H - 20), 5, fill=(90, 90, 90))
    return img


def banner(frame):
    d = ImageDraw.Draw(frame)
    d.rectangle((0, STATUS_H, W, STATUS_H + BANNER_H), fill=C['warn_bg'])
    d.text((W // 2, STATUS_H + BANNER_H // 2), D.DISCLAIMER, font=font(BOLD, 30), fill=C['warn_fg'], anchor='mm')


# ------------------------------------------------------------- bubbles
def card(width, height, out=False):
    img = Image.new('RGBA', (width + 16, height + 6), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x0 = 0 if out else 16
    fill = C['out'] if out else C['in']
    d.rounded_rectangle((x0, 3, x0 + width, height + 3), 20, fill=(0, 0, 0, 24))
    d.rounded_rectangle((x0, 0, x0 + width, height), 20, fill=fill)
    if out:
        d.polygon([(x0 + width - 24, 0), (x0 + width + 16, 0), (x0 + width, 28)], fill=fill)
    else:
        d.polygon([(x0 + 24, 0), (x0 - 16, 0), (x0, 28)], fill=fill)
    return img, d, x0


@lru_cache(None)
def text_bubble(text, out, read):
    lines = wrap(text, TXT, BUBBLE_MAX - 52)
    w = max(TXT.getlength(l) for l in lines)
    bw = int(max(w + 52, TXT.getlength(lines[-1]) + 52 + (130 if out else 90)))
    bh = len(lines) * LINE_H + 66
    img, d, x0 = card(bw, bh, out)
    for i, l in enumerate(lines):
        d.text((x0 + 26, 16 + i * LINE_H), l, font=TXT, fill=C['text'])
    right = x0 + bw - 20
    d.text((right - (52 if out else 0), bh - 14), D.TIME, font=SMALL, fill=C['muted'], anchor='rs')
    if out:
        tick(d, right - 40, bh - 34, C['blue_tick'] if read else C['grey_tick'], s=1.25, width=4)
    return img


def lookup_card(t, t0):
    img, d, x0 = card(CARD_W, 340)
    done_at = [t0 + 0.35, t0 + 0.7, t0 + 1.0]
    d.text((x0 + 32, 28), 'Inventory lookup' if t >= done_at[-1] else 'Checking inventory…', font=font(SEMI, 40), fill=C['dark_green'])
    p = ease_in_out(prog(t, t0, done_at[-1]))
    d.rounded_rectangle((x0 + 32, 94, x0 + CARD_W - 32, 108), 7, fill=(230, 236, 238))
    d.rounded_rectangle((x0 + 32, 94, x0 + 32 + max(14, int((CARD_W - 64) * p)), 108), 7, fill=C['green'])
    for i, (label, at) in enumerate(zip(D.LOOKUP_STEPS, done_at)):
        y = 152 + i * 60
        if t >= at:
            check_circle(d, x0 + 54, y + 18, 18, C['ok'])
        else:
            spinner(d, x0 + 54, y + 18, 16, t, C['muted'])
        d.text((x0 + 88, y + 18), label, font=font(REG, 38), fill=C['text'] if t >= at else C['muted'], anchor='lm')
    return img


@lru_cache(None)
def product_card():
    rows = D.PRODUCT_ROWS
    h = 140 + len(rows) * 64 + 30
    img, d, x0 = card(CARD_W, h)
    d.rounded_rectangle((x0 + 20, 20, x0 + CARD_W - 20, 110), 14, fill=(232, 247, 241))
    d.text((x0 + 44, 65), D.PRODUCT_NAME, font=font(BOLD, 46), fill=C['dark_green'], anchor='lm')
    for i, (k, v) in enumerate(rows):
        y = 150 + i * 64
        d.text((x0 + 44, y), k, font=font(REG, 38), fill=C['muted'], anchor='lm')
        strong = k in ('Total', 'Stock')
        d.text((x0 + CARD_W - 40, y), v, font=font(BOLD if strong else SEMI, 40), fill=C['ok'] if k == 'Stock' else C['text'], anchor='rm')
        if k == 'Quantity':
            d.line([(x0 + 44, y + 32), (x0 + CARD_W - 40, y + 32)], fill=C['line'], width=2)
    d.text((x0 + CARD_W - 22, h - 12), D.TIME, font=SMALL, fill=C['muted'], anchor='rs')
    return img


def punch_card(t, t0):
    img, d, x0 = card(CARD_W, 320)
    at = [t0 + 0.55, t0 + 1.15, t0 + 1.75]
    d.text((x0 + 32, 28), 'Order punching', font=font(SEMI, 40), fill=C['dark_green'])
    for i, (label, a) in enumerate(zip(D.PUNCH_STEPS, at)):
        y = 106 + i * 66
        if t >= a:
            check_circle(d, x0 + 54, y + 20, 19, C['ok'])
        elif t >= (at[i - 1] if i else t0):
            spinner(d, x0 + 54, y + 20, 16, t, C['green'])
        else:
            d.ellipse((x0 + 36, y + 2, x0 + 72, y + 38), outline=(200, 208, 212), width=4)
        d.text((x0 + 92, y + 20), label, font=font(SEMI if t >= a else REG, 38), fill=C['text'] if t >= a else C['muted'], anchor='lm')
    return img


@lru_cache(None)
def confirm_card():
    h = 420
    img, d, x0 = card(CARD_W, h)
    d.rounded_rectangle((x0 + 18, 18, x0 + CARD_W - 18, 124), 16, fill=C['ok'])
    check_circle(d, x0 + 76, 71, 30, (255, 255, 255))
    d.line([(x0 + 62, 71), (x0 + 72, 82), (x0 + 91, 60)], fill=C['ok'], width=7, joint='curve')
    d.text((x0 + 124, 71), 'DEMO ORDER CONFIRMED', font=font(BOLD, 44), fill=(255, 255, 255), anchor='lm')
    for i, (k, v) in enumerate(D.CONFIRM_ROWS):
        y = 182 + i * 70
        d.text((x0 + 44, y), k, font=font(REG, 40), fill=C['muted'], anchor='lm')
        d.text((x0 + CARD_W - 40, y), v, font=font(BOLD, 42), fill=C['text'], anchor='rm')
    d.text((x0 + CARD_W - 22, h - 12), D.TIME, font=SMALL, fill=C['muted'], anchor='rs')
    return img


@lru_cache(None)
def typing_base():
    return card(150, 80)[0]


def typing_bubble(t):
    img = typing_base().copy()
    d = ImageDraw.Draw(img)
    for i in range(3):
        k = (math.sin(t * 10 - i * 0.9) + 1) / 2
        cx, cy, r = 16 + 42 + i * 32, 40 - int(k * 7), 9
        g = int(170 - k * 60)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(g, g + 6, g + 10))
    return img


@lru_cache(None)
def date_chip():
    f = font(SEMI, 30)
    w = int(f.getlength('TODAY')) + 56
    img = Image.new('RGBA', (w, 56), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, w - 1, 55), 14, fill=(255, 255, 255, 235))
    d.text((w // 2, 28), 'TODAY', font=f, fill=C['muted'], anchor='mm')
    return img


# ------------------------------------------------------------- the chat
EVENTS = [
    ('date', 2.0, None),
    ('out', 2.25, D.MSG_CUSTOMER_1),
    ('in', 3.55, D.MSG_BOT_1),
    ('lookup', 3.85, None),
    ('product', 5.05, None),
    ('in', 5.95, D.MSG_BOT_2),
    ('out', 8.0, D.MSG_CUSTOMER_2),
    ('punch', 10.05, None),
    ('confirm', 12.0, None),
]
TYPING = [(2.95, 3.55), (5.45, 5.95), (9.55, 10.05)]
READ_AT = {D.MSG_CUSTOMER_1: 2.85, D.MSG_CUSTOMER_2: 8.55}


def element(kind, appear, extra, t):
    if kind == 'date':
        return date_chip(), 'center'
    if kind in ('out', 'in'):
        return text_bubble(extra, kind == 'out', kind == 'out' and t >= READ_AT.get(extra, 99)), 'right' if kind == 'out' else 'left'
    return {'lookup': lambda: lookup_card(t, appear), 'product': product_card, 'punch': lambda: punch_card(t, appear), 'confirm': confirm_card}[kind](), 'left'


def draw_chat(frame, t):
    parts = []
    for k, a, x in EVENTS:
        if t >= a:
            img, side = element(k, a, x, t)
            parts.append((img, side, ease_out(prog(t, a, a + 0.28)), k, x))
    typing = next(((a, b) for a, b in TYPING if a <= t < b), None)
    if typing:
        parts.append((typing_bubble(t), 'left', ease_out(prog(t, typing[0], typing[0] + 0.2)), 'typing', None))
    total = sum((p[0].height + GAP) * p[2] for p in parts)
    view_h = MSG_BOT - MSG_TOP
    layer = Image.new('RGBA', (W, view_h), (0, 0, 0, 0))
    y = view_h - 16 - total if total > view_h - 40 else 24
    for img, side, grow, k, x in parts:
        ly = int(y + (1 - grow) * 34)
        lx = W - PAD - img.width + 16 if side == 'right' else PAD - 16 if side == 'left' else (W - img.width) // 2
        if -img.height < ly < view_h:
            piece = img
            if grow < 1:
                piece = img.copy()
                piece.putalpha(piece.getchannel('A').point(lambda v, g=grow: int(v * g)))
            if k == 'out' and x == D.MSG_CUSTOMER_2:
                hl = prog(t, 8.1, 8.4) * (1 - prog(t, 9.6, 10.0))
                if hl > 0:
                    pulse = 0.65 + 0.35 * math.sin((t - 8.1) * 7)
                    glow = Image.new('RGBA', (img.width + 50, img.height + 50), (0, 0, 0, 0))
                    ImageDraw.Draw(glow).rounded_rectangle((18, 18, img.width + 18, img.height + 26), 24, outline=(0, 200, 120, int(255 * hl * pulse)), width=12)
                    glow = glow.filter(ImageFilter.GaussianBlur(5))
                    layer.alpha_composite(glow, (max(0, lx - 25), max(0, ly - 22)))
            if ly >= 0:
                layer.alpha_composite(piece, (lx, ly))
            else:
                layer.alpha_composite(piece, (lx, 0), (0, -ly))
        y += (img.height + GAP) * grow
    frame.alpha_composite(layer, (0, MSG_TOP))
    # header status line
    d = ImageDraw.Draw(frame)
    y0 = STATUS_H + BANNER_H
    status = 'typing…' if typing or 10.05 <= t < 12.0 else 'online'
    d.text((190, y0 + 104), status, font=font(REG, 32), fill=(220, 245, 238), anchor='lm')


# ------------------------------------------------------- title / closing
def brand_overlay(t, title_mode):
    o = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(o)
    for y in range(0, H, 2):
        k = y / H
        col = tuple(int(a * (1 - k) + b * k) for a, b in zip((0, 92, 75), (3, 30, 34)))
        d.rectangle((0, y, W, y + 1), fill=col + (255,))
    s = ease_out(prog(t, 0.0 if title_mode else 13.0, 0.5 if title_mode else 13.5))
    cx, cy, r = W // 2, 720, int(100 * (0.85 + 0.15 * s))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(37, 211, 102, 255))
    d.text((cx, cy + 3), 'CT', font=font(BOLD, int(80 * (0.85 + 0.15 * s))), fill=(255, 255, 255), anchor='mm')
    rise = int((1 - s) * 40)
    d.text((W // 2, 930 + rise), 'CarTrends', font=font(BOLD, 110), fill=(255, 255, 255), anchor='mm')
    d.text((W // 2, 1050 + rise), 'AutoFlow', font=font(BOLD, 110), fill=(255, 255, 255), anchor='mm')
    lines = ['WhatsApp AI Sales Bot', 'Order Punching Demo'] if title_mode else ['Smarter conversations.', 'Faster order processing.']
    for i, l in enumerate(lines):
        d.text((W // 2, 1180 + i * 64 + rise), l, font=font(REG, 50), fill=(190, 240, 220), anchor='mm')
    return o


# ------------------------------------------------------------- frames
BACKDROP = None


def render(t):
    global BACKDROP
    if BACKDROP is None:
        BACKDROP = make_backdrop().convert('RGBA')
    frame = BACKDROP.copy()
    if t >= 1.6:
        draw_chat(frame, t)
    for alpha, title in ((1 - ease_in_out(prog(t, 1.6, 2.0)), True), (ease_in_out(prog(t, 13.0, 13.45)), False)):
        if alpha > 0:
            ov = brand_overlay(t, title)
            ov.putalpha(ov.getchannel('A').point(lambda v, a=alpha: int(v * a)))
            frame.alpha_composite(ov)
    banner(frame)
    return frame.convert('RGB')


def main():
    if '--still' in sys.argv:
        t = float(sys.argv[sys.argv.index('--still') + 1])
        p = os.path.normpath(os.path.join(HERE, '..', 'output', f'mobile-still-{t:04.1f}s.png'))
        render(t).save(p)
        print('wrote', p)
        return
    import imageio_ffmpeg

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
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
