"""CarTrends AutoFlow — 15-second WhatsApp order-punching demo.

A SIMULATED conversation, drawn frame by frame with Pillow and encoded with
the ffmpeg that ships inside imageio-ffmpeg. Fictional customer, mock data
only; nothing here talks to WhatsApp, the bot or the Dealer Portal.

    python render.py            -> ../output/cartrends-order-demo.mp4
    python render.py --still 6  -> a PNG of the frame at 6.0 s (for checking)
"""
import math
import os
import subprocess
import sys
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFilter, ImageFont

import mockdata as D

W, H, FPS, SECONDS = 1920, 1080, 30, 15
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'output', 'cartrends-order-demo.mp4'))

# ---------------------------------------------------------------- look
FONT_DIR = os.path.join(os.environ.get('WINDIR', 'C:\\Windows'), 'Fonts')
REG, SEMI, BOLD = 'segoeui.ttf', 'seguisb.ttf', 'segoeuib.ttf'


@lru_cache(None)
def font(name, size):
    return ImageFont.truetype(os.path.join(FONT_DIR, name), size)


C = {
    'bg_top': (7, 41, 38), 'bg_bot': (2, 18, 24),
    'chat': (239, 234, 226), 'dots': (226, 219, 208),
    'side': (255, 255, 255), 'side_sel': (240, 242, 245), 'bar': (240, 242, 245),
    'line': (233, 237, 239), 'text': (17, 27, 33), 'muted': (102, 119, 129),
    'out': (217, 253, 211), 'in': (255, 255, 255), 'green': (0, 168, 132), 'dark_green': (0, 92, 75),
    'blue_tick': (83, 189, 235), 'grey_tick': (140, 150, 156),
    'warn_bg': (255, 236, 179), 'warn_fg': (130, 72, 0), 'ok': (31, 160, 85),
}

WIN = (80, 96, 1840, 1044)          # the WhatsApp window
SIDE_W = 500
CHAT_X0 = WIN[0] + SIDE_W
HEADER_H, FOOTER_H = 84, 76
MSG_TOP = WIN[1] + HEADER_H
MSG_BOT = WIN[3] - FOOTER_H
PAD = 60                             # chat side padding
BUBBLE_MAX = 760


def ease_out(x):
    x = max(0.0, min(1.0, x))
    return 1 - (1 - x) ** 3


def ease_in_out(x):
    x = max(0.0, min(1.0, x))
    return 3 * x * x - 2 * x * x * x


def prog(t, a, b):
    return 0.0 if t <= a else 1.0 if t >= b else (t - a) / (b - a)


def wrap(text, f, maxw):
    words, lines, cur = text.split(), [], ''
    for w in words:
        trial = (cur + ' ' + w).strip()
        if f.getlength(trial) <= maxw or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def tick(d, x, y, color, s=1.0, double=True, width=3):
    """WhatsApp-style tick(s), drawn as lines (no glyph needed)."""
    pts = [(x, y + 7 * s), (x + 5 * s, y + 12 * s), (x + 15 * s, y)]
    d.line(pts, fill=color, width=width, joint='curve')
    if double:
        pts2 = [(x + 9 * s, y + 10 * s), (x + 11 * s, y + 12 * s), (x + 21 * s, y)]
        d.line(pts2, fill=color, width=width, joint='curve')


def check_circle(d, cx, cy, r, color, fill=True):
    if fill:
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)
        c = (255, 255, 255)
    else:
        d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=color, width=3)
        c = color
    d.line([(cx - r * 0.45, cy), (cx - r * 0.1, cy + r * 0.38), (cx + r * 0.5, cy - r * 0.35)], fill=c, width=max(3, int(r / 4)), joint='curve')


def spinner(d, cx, cy, r, t, color):
    a = (t * 540) % 360
    d.arc((cx - r, cy - r, cx + r, cy + r), a, a + 270, fill=color, width=4)


# ------------------------------------------------------- static backdrop
def make_backdrop():
    img = Image.new('RGB', (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):
        k = y / H
        d.line([(0, y), (W, y)], fill=tuple(int(C['bg_top'][i] * (1 - k) + C['bg_bot'][i] * k) for i in range(3)))
    # window shadow
    sh = Image.new('L', (W, H), 0)
    ImageDraw.Draw(sh).rounded_rectangle((WIN[0], WIN[1] + 14, WIN[2], WIN[3] + 14), 18, fill=150)
    sh = sh.filter(ImageFilter.GaussianBlur(28))
    img.paste((0, 0, 0), mask=sh)
    # window
    d.rounded_rectangle(WIN, 16, fill=C['chat'])
    # chat wallpaper: a quiet dot pattern
    for yy in range(MSG_TOP + 20, MSG_BOT, 46):
        for xx in range(CHAT_X0 + 24 + (yy // 46 % 2) * 23, WIN[2] - 10, 46):
            d.ellipse((xx, yy, xx + 4, yy + 4), fill=C['dots'])
    # sidebar
    d.rounded_rectangle((WIN[0], WIN[1], CHAT_X0, WIN[3]), 16, fill=C['side'])
    d.rectangle((CHAT_X0 - 20, WIN[1], CHAT_X0, WIN[3]), fill=C['side'])
    d.line([(CHAT_X0, WIN[1]), (CHAT_X0, WIN[3])], fill=C['line'], width=2)
    d.rounded_rectangle((WIN[0], WIN[1], CHAT_X0, WIN[1] + HEADER_H), 16, fill=C['bar'])
    d.rectangle((WIN[0], WIN[1] + 20, CHAT_X0, WIN[1] + HEADER_H), fill=C['bar'])
    d.ellipse((WIN[0] + 24, WIN[1] + 17, WIN[0] + 74, WIN[1] + 67), fill=(207, 216, 220))
    d.text((WIN[0] + 49, WIN[1] + 42), 'R', font=font(SEMI, 26), fill=(255, 255, 255), anchor='mm')
    d.text((WIN[0] + 92, WIN[1] + 42), 'Chats', font=font(BOLD, 30), fill=C['text'], anchor='lm')
    # search
    sy = WIN[1] + HEADER_H + 14
    d.rounded_rectangle((WIN[0] + 20, sy, CHAT_X0 - 20, sy + 50), 10, fill=C['bar'])
    d.text((WIN[0] + 48, sy + 25), 'Search or start a new chat', font=font(REG, 22), fill=C['muted'], anchor='lm')
    # chat list (fictional)
    ly = sy + 70
    for i, (name, last, when) in enumerate(D.CHAT_LIST):
        top = ly + i * 96
        if i == 0:
            d.rectangle((WIN[0], top, CHAT_X0 - 1, top + 96), fill=C['side_sel'])
        col = C['green'] if i == 0 else (180, 190, 196)
        d.ellipse((WIN[0] + 22, top + 16, WIN[0] + 86, top + 80), fill=col)
        d.text((WIN[0] + 54, top + 48), name[0], font=font(BOLD, 28), fill=(255, 255, 255), anchor='mm')
        d.text((WIN[0] + 106, top + 30), name, font=font(SEMI, 25), fill=C['text'], anchor='lm')
        d.text((CHAT_X0 - 24, top + 30), when, font=font(REG, 19), fill=C['muted'], anchor='rm')
        d.text((WIN[0] + 106, top + 64), last, font=font(REG, 21), fill=C['muted'], anchor='lm')
        d.line([(WIN[0] + 106, top + 95), (CHAT_X0, top + 95)], fill=C['line'], width=1)
    # chat header
    d.rectangle((CHAT_X0 + 1, WIN[1], WIN[2] - 16, WIN[1] + HEADER_H), fill=C['bar'])
    d.rounded_rectangle((WIN[2] - 40, WIN[1], WIN[2], WIN[1] + HEADER_H), 16, fill=C['bar'])
    d.rectangle((WIN[2] - 40, WIN[1] + 20, WIN[2], WIN[1] + HEADER_H), fill=C['bar'])
    d.ellipse((CHAT_X0 + 24, WIN[1] + 15, CHAT_X0 + 78, WIN[1] + 69), fill=C['green'])
    d.text((CHAT_X0 + 51, WIN[1] + 42), 'CT', font=font(BOLD, 22), fill=(255, 255, 255), anchor='mm')
    d.text((CHAT_X0 + 96, WIN[1] + 28), D.BOT_NAME, font=font(SEMI, 27), fill=C['text'], anchor='lm')
    bx = CHAT_X0 + 96 + font(SEMI, 27).getlength(D.BOT_NAME) + 10
    d.ellipse((bx, WIN[1] + 18, bx + 20, WIN[1] + 38), fill=C['green'])
    tick(d, bx + 4, WIN[1] + 23, (255, 255, 255), s=0.6, double=False, width=2)
    # footer
    d.rectangle((CHAT_X0 + 1, MSG_BOT, WIN[2], WIN[3] - 16), fill=C['bar'])
    d.rounded_rectangle((CHAT_X0 + 1, WIN[3] - 40, WIN[2], WIN[3]), 16, fill=C['bar'])
    d.rectangle((CHAT_X0 + 1, WIN[3] - 40, CHAT_X0 + 40, WIN[3]), fill=C['bar'])
    d.rounded_rectangle((CHAT_X0 + 80, MSG_BOT + 14, WIN[2] - 90, MSG_BOT + 62), 12, fill=(255, 255, 255))
    d.text((CHAT_X0 + 104, MSG_BOT + 38), 'Type a message', font=font(REG, 23), fill=C['muted'], anchor='lm')
    d.text((CHAT_X0 + 40, MSG_BOT + 38), '+', font=font(REG, 40), fill=C['muted'], anchor='mm')
    d.ellipse((WIN[2] - 70, MSG_BOT + 18, WIN[2] - 30, MSG_BOT + 58), fill=C['green'])
    return img


# ------------------------------------------------------------ bubbles
TXT = font(REG, 30)
SMALL = font(REG, 19)


def bubble_size(lines, extra_w=0):
    w = max(TXT.getlength(l) for l in lines) if lines else 0
    return int(max(w + extra_w, 150) + 44), int(len(lines) * 42 + 56)


@lru_cache(None)
def text_bubble(text, out, read):
    lines = wrap(text, TXT, BUBBLE_MAX - 44)
    bw, bh = bubble_size(lines, extra_w=0)
    bw = max(bw, int(TXT.getlength(lines[-1]) + 44 + (96 if out else 60)))
    img = Image.new('RGBA', (bw + 12, bh + 6), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x0 = 12 if not out else 0
    fill = C['out'] if out else C['in']
    d.rounded_rectangle((x0, 2, x0 + bw - 12, bh + 2), 14, fill=(0, 0, 0, 22))
    d.rounded_rectangle((x0, 0, x0 + bw - 12, bh), 14, fill=fill)
    # tail
    if out:
        d.polygon([(bw - 22, 0), (bw + 4, 0), (bw - 12, 22)], fill=fill)
    else:
        d.polygon([(x0 + 10, 0), (x0 - 12, 0), (x0, 22)], fill=fill)
    for i, l in enumerate(lines):
        d.text((x0 + 18, 14 + i * 42), l, font=TXT, fill=C['text'])
    tm = D.TIME
    tx = x0 + bw - 12 - 16 - (36 if out else 0)
    d.text((tx, bh - 12), tm, font=SMALL, fill=C['muted'], anchor='rs')
    if out:
        tick(d, x0 + bw - 12 - 44, bh - 28, C['blue_tick'] if read else C['grey_tick'], s=0.95, width=3)
    return img


def card(width, height, out=False):
    img = Image.new('RGBA', (width + 12, height + 6), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x0 = 0 if out else 12
    fill = C['out'] if out else C['in']
    d.rounded_rectangle((x0, 2, x0 + width, height + 2), 14, fill=(0, 0, 0, 22))
    d.rounded_rectangle((x0, 0, x0 + width, height), 14, fill=fill)
    if not out:
        d.polygon([(x0 + 10, 0), (x0 - 12, 0), (x0, 22)], fill=fill)
    return img, d, x0


def lookup_card(t, t0):
    img, d, x0 = card(600, 250)
    done_at = [t0 + 0.35, t0 + 0.7, t0 + 1.0]
    all_done = t >= done_at[-1]
    d.text((x0 + 24, 22), 'Inventory lookup' if all_done else 'Checking inventory…', font=font(SEMI, 28), fill=C['dark_green'])
    p = ease_in_out(prog(t, t0, done_at[-1]))
    d.rounded_rectangle((x0 + 24, 66, x0 + 576, 76), 5, fill=(230, 236, 238))
    d.rounded_rectangle((x0 + 24, 66, x0 + 24 + max(10, int(552 * p)), 76), 5, fill=C['green'])
    for i, (label, at) in enumerate(zip(D.LOOKUP_STEPS, done_at)):
        y = 108 + i * 44
        if t >= at:
            check_circle(d, x0 + 40, y + 14, 13, C['ok'])
        else:
            spinner(d, x0 + 40, y + 14, 12, t, C['muted'])
        d.text((x0 + 66, y + 14), label, font=font(REG, 26), fill=C['text'] if t >= at else C['muted'], anchor='lm')
    return img


@lru_cache(None)
def product_card():
    rows = D.PRODUCT_ROWS
    img, d, x0 = card(620, 108 + len(rows) * 46 + 18)
    d.rounded_rectangle((x0 + 16, 16, x0 + 604, 84), 10, fill=(232, 247, 241))
    d.text((x0 + 34, 50), D.PRODUCT_NAME, font=font(BOLD, 32), fill=C['dark_green'], anchor='lm')
    for i, (k, v) in enumerate(rows):
        y = 112 + i * 46
        d.text((x0 + 34, y), k, font=font(REG, 27), fill=C['muted'], anchor='lm')
        strong = k in ('Total', 'Stock')
        col = C['ok'] if k == 'Stock' else C['text']
        d.text((x0 + 586, y), v, font=font(BOLD if strong else SEMI, 28), fill=col, anchor='rm')
        if k == 'Quantity':
            d.line([(x0 + 34, y + 24), (x0 + 586, y + 24)], fill=C['line'], width=2)
    d.text((x0 + 604, 108 + len(rows) * 46 + 8), D.TIME, font=SMALL, fill=C['muted'], anchor='rs')
    return img


def punch_card(t, t0):
    img, d, x0 = card(620, 236)
    steps_at = [t0 + 0.55, t0 + 1.15, t0 + 1.75]
    d.text((x0 + 24, 22), 'Order punching', font=font(SEMI, 28), fill=C['dark_green'])
    for i, (label, at) in enumerate(zip(D.PUNCH_STEPS, steps_at)):
        y = 82 + i * 48
        if t >= at:
            check_circle(d, x0 + 40, y + 14, 14, C['ok'])
        elif t >= (steps_at[i - 1] if i else t0):
            spinner(d, x0 + 40, y + 14, 12, t, C['green'])
        else:
            d.ellipse((x0 + 28, y + 2, x0 + 52, y + 26), outline=(200, 208, 212), width=3)
        d.text((x0 + 68, y + 14), label, font=font(SEMI if t >= at else REG, 27), fill=C['text'] if t >= at else C['muted'], anchor='lm')
    return img


@lru_cache(None)
def confirm_card():
    img, d, x0 = card(640, 300)
    d.rounded_rectangle((x0 + 14, 14, x0 + 626, 92), 12, fill=C['ok'])
    check_circle(d, x0 + 56, 53, 22, (255, 255, 255), fill=True)
    d.line([(x0 + 46, 53), (x0 + 53, 61), (x0 + 67, 45)], fill=C['ok'], width=5, joint='curve')
    d.text((x0 + 92, 53), 'DEMO ORDER CONFIRMED', font=font(BOLD, 31), fill=(255, 255, 255), anchor='lm')
    for i, (k, v) in enumerate(D.CONFIRM_ROWS):
        y = 128 + i * 50
        d.text((x0 + 34, y), k, font=font(REG, 28), fill=C['muted'], anchor='lm')
        d.text((x0 + 606, y), v, font=font(BOLD, 30), fill=C['text'], anchor='rm')
    d.text((x0 + 620, 290), D.TIME, font=SMALL, fill=C['muted'], anchor='rs')
    return img


@lru_cache(None)
def typing_bubble_base():
    img, d, x0 = card(110, 58)
    return img


def typing_bubble(t):
    img = typing_bubble_base().copy()
    d = ImageDraw.Draw(img)
    for i in range(3):
        k = (math.sin(t * 10 - i * 0.9) + 1) / 2
        r = 6
        cx, cy = 12 + 30 + i * 22, 29 - int(k * 5)
        g = int(170 - k * 60)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(g, g + 6, g + 10))
    return img


@lru_cache(None)
def date_chip():
    f = font(SEMI, 20)
    w = int(f.getlength('TODAY')) + 40
    img = Image.new('RGBA', (w, 40), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, w - 1, 39), 10, fill=(255, 255, 255, 235))
    d.text((w // 2, 20), 'TODAY', font=f, fill=C['muted'], anchor='mm')
    return img


# ------------------------------------------------------------ the chat
# (kind, appear_s, extra): what is in the chat, and when each appears.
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
GAP = 14


def element(kind, appear, extra, t):
    if kind == 'date':
        return date_chip(), 'center'
    if kind in ('out', 'in'):
        read = kind == 'out' and t >= READ_AT.get(extra, 99)
        return text_bubble(extra, kind == 'out', read), 'right' if kind == 'out' else 'left'
    if kind == 'lookup':
        return lookup_card(t, appear), 'left'
    if kind == 'product':
        return product_card(), 'left'
    if kind == 'punch':
        return punch_card(t, appear), 'left'
    if kind == 'confirm':
        return confirm_card(), 'left'
    raise ValueError(kind)


def draw_chat(frame, t):
    shown = [(k, a, x) for (k, a, x) in EVENTS if t >= a]
    typing = next(((a, b) for a, b in TYPING if a <= t < b), None)
    parts = []
    for k, a, x in shown:
        img, side = element(k, a, x, t)
        grow = ease_out(prog(t, a, a + 0.28))
        parts.append((img, side, a, grow, k, x))
    if typing:
        parts.append((typing_bubble(t), 'left', typing[0], ease_out(prog(t, typing[0], typing[0] + 0.2)), 'typing', None))
    # total height, each item easing in so the chat scrolls smoothly
    total = sum((p[0].height + GAP) * p[3] for p in parts)
    view = MSG_BOT - MSG_TOP - 30
    y = MSG_BOT - 18 - total if total > view else MSG_TOP + 22
    layer = Image.new('RGBA', (WIN[2] - CHAT_X0, MSG_BOT - MSG_TOP), (0, 0, 0, 0))
    for img, side, a, grow, k, x in parts:
        h = (img.height + GAP) * grow
        ly = int(y - MSG_TOP + (1 - grow) * 26)
        if side == 'right':
            lx = layer.width - PAD - img.width + 12
        elif side == 'left':
            lx = PAD - 12
        else:
            lx = (layer.width - img.width) // 2
        if -img.height < ly < layer.height:
            piece = img
            if grow < 1:
                piece = img.copy()
                piece.putalpha(piece.getchannel('A').point(lambda v, g=grow: int(v * g)))
            # the confirm message, highlighted while the bot reads it
            if k == 'out' and x == D.MSG_CUSTOMER_2:
                hl = prog(t, 8.1, 8.4) * (1 - prog(t, 9.6, 10.0))
                if hl > 0:
                    pulse = 0.65 + 0.35 * math.sin((t - 8.1) * 7)
                    glow = Image.new('RGBA', (img.width + 40, img.height + 40), (0, 0, 0, 0))
                    ImageDraw.Draw(glow).rounded_rectangle((14, 14, img.width + 14, img.height + 22), 18, outline=(0, 200, 120, int(255 * hl * pulse)), width=10)
                    glow = glow.filter(ImageFilter.GaussianBlur(4))
                    layer.alpha_composite(glow, (max(0, lx - 20), max(0, ly - 18)))
            layer.alpha_composite(piece, (lx, max(0, ly)) if ly >= 0 else (lx, 0), (0, 0 if ly >= 0 else -ly) if ly < 0 else (0, 0))
        y += h
    frame.alpha_composite(layer, (CHAT_X0, MSG_TOP))
    # header status
    d = ImageDraw.Draw(frame)
    status = 'typing…' if typing or (10.05 <= t < 12.0) else 'online'
    d.rectangle((CHAT_X0 + 96, WIN[1] + 46, CHAT_X0 + 400, WIN[1] + 76), fill=C['bar'])
    d.text((CHAT_X0 + 96, WIN[1] + 61), status, font=font(REG, 22), fill=C['green'] if status != 'online' else C['muted'], anchor='lm')
    # last message in the sidebar
    sy = WIN[1] + HEADER_H + 84
    last = D.MSG_CUSTOMER_2 if t >= 8 else D.MSG_BOT_2 if t >= 5.95 else D.MSG_BOT_1 if t >= 3.55 else D.MSG_CUSTOMER_1 if t >= 2.25 else D.CHAT_LIST[0][1]
    if t >= 12:
        last = 'DEMO ORDER CONFIRMED · ' + D.ORDER_ID
    d.rectangle((WIN[0] + 104, sy + 50, CHAT_X0 - 10, sy + 80), fill=C['side_sel'])
    f21, room = font(REG, 21), CHAT_X0 - 24 - (WIN[0] + 106)
    while f21.getlength(last) > room:
        last = last[:-2].rstrip() + '…'
    d.text((WIN[0] + 106, sy + 64), last, font=f21, fill=C['muted'], anchor='lm')


# ------------------------------------------------------- title / closing
def brand_overlay(t, title_mode):
    o = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(o)
    for y in range(0, H, 2):
        k = y / H
        col = tuple(int(c1 * (1 - k) + c2 * k) for c1, c2 in zip((0, 92, 75), (3, 30, 34)))
        d.rectangle((0, y, W, y + 1), fill=col + (255,))
    # logo mark
    s = ease_out(prog(t, 0.0 if title_mode else 13.0, 0.5 if title_mode else 13.5))
    cx, cy, r = W // 2, 400, int(70 * (0.85 + 0.15 * s))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(37, 211, 102, 255))
    d.text((cx, cy + 2), 'CT', font=font(BOLD, int(56 * (0.85 + 0.15 * s))), fill=(255, 255, 255), anchor='mm')
    rise = int((1 - s) * 30)
    d.text((W // 2, 560 + rise), 'CarTrends AutoFlow', font=font(BOLD, 92), fill=(255, 255, 255), anchor='mm')
    sub = D.SUBTITLE if title_mode else D.TAGLINE
    d.text((W // 2, 660 + rise), sub, font=font(REG, 40), fill=(190, 240, 220), anchor='mm')
    if not title_mode:
        d.rounded_rectangle((W // 2 - 190, 730 + rise, W // 2 + 190, 790 + rise), 30, outline=(37, 211, 102, 255), width=3)
        d.text((W // 2, 760 + rise), 'WhatsApp AI Sales Bot', font=font(SEMI, 28), fill=(37, 211, 102), anchor='mm')
    return o


def disclaimer(frame):
    d = ImageDraw.Draw(frame)
    txt = D.DISCLAIMER
    f = font(BOLD, 24)
    w = int(f.getlength(txt)) + 60
    x0 = (W - w) // 2
    d.rounded_rectangle((x0, 26, x0 + w, 72), 23, fill=C['warn_bg'])
    d.text((W // 2, 49), txt, font=f, fill=C['warn_fg'], anchor='mm')


# ------------------------------------------------------------- frames
BACKDROP = None


def render(t):
    global BACKDROP
    if BACKDROP is None:
        BACKDROP = make_backdrop().convert('RGBA')
    frame = BACKDROP.copy()
    if t >= 1.6:
        draw_chat(frame, t)
    title_a = 1 - ease_in_out(prog(t, 1.6, 2.0))
    if title_a > 0:
        ov = brand_overlay(t, True)
        ov.putalpha(ov.getchannel('A').point(lambda v: int(v * title_a)))
        frame.alpha_composite(ov)
    close_a = ease_in_out(prog(t, 13.0, 13.45))
    if close_a > 0:
        ov = brand_overlay(t, False)
        ov.putalpha(ov.getchannel('A').point(lambda v: int(v * close_a)))
        frame.alpha_composite(ov)
    disclaimer(frame)
    return frame.convert('RGB')


def main():
    if '--still' in sys.argv:
        t = float(sys.argv[sys.argv.index('--still') + 1])
        p = os.path.join(HERE, '..', 'output', f'still-{t:04.1f}s.png')
        render(t).save(p)
        print('wrote', os.path.normpath(p))
        return
    import imageio_ffmpeg

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    cmd = [
        imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-loglevel', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', OUT,
    ]
    enc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = FPS * SECONDS
    for i in range(n):
        enc.stdin.write(render(i / FPS).tobytes())
        if i % 60 == 0:
            print(f'frame {i}/{n}', flush=True)
    enc.stdin.close()
    if enc.wait() != 0:
        sys.exit('ffmpeg failed')
    print('wrote', OUT)


if __name__ == '__main__':
    main()
