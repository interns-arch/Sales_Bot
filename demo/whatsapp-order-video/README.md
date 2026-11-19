# CarTrends AutoFlow — 15-second order demo video

A **simulated** WhatsApp conversation showing the sales bot taking an order:
enquiry → stock and price → customer confirms → order punched → confirmation.
Fictional customer ("Rahul"), mock part `DEMO-BP-2022`, mock order `DEMO-SO-1048`.
Nothing here connects to WhatsApp, the bot, or the Dealer Portal; the banner
"SIMULATED DEMO — NO REAL ORDER PLACED" is on screen the whole time.

## Output

| File | What |
|---|---|
| `../output/cartrends-order-demo-mobile.mp4` | **Phone version** — 1080 × 1920 (vertical), 30 fps, 15 s, H.264 |
| `../output/cartrends-order-demo.mp4` | Desktop version — 1920 × 1080, 30 fps, 15 s (only after running `render.py`) |

## Files

- `mockdata.py` — every message, part, price and order shown (edit the words here)
- `render_mobile.py` — the phone version (WhatsApp on Android)
- `render.py` — the desktop version (WhatsApp Desktop), and the drawing helpers both use

## Render

Needs Python 3.10+ on Windows (it uses the Segoe UI fonts in `C:\Windows\Fonts`).

```bash
cd demo/whatsapp-order-video
python -m venv .venv
.venv/Scripts/python -m pip install pillow numpy imageio-ffmpeg
.venv/Scripts/python render_mobile.py
```

`imageio-ffmpeg` brings its own ffmpeg, so nothing else has to be installed.
The desktop version is `.venv/Scripts/python render.py`.

Check one moment without rendering the whole video (writes a PNG to `../output/`):

```bash
.venv/Scripts/python render_mobile.py --still 9
```

## Timeline (seconds)

| Time | What is on screen |
|---|---|
| 0–2 | Title: CarTrends AutoFlow — WhatsApp AI Sales Bot, Order Punching Demo |
| 2–5 | Customer: "Swift 2022 ke front brake pads chahiye, 2 set." · bot typing · "Ji Rahul ji! Product aur stock check kar raha hoon." · inventory lookup |
| 5–8 | Product card (part, stock, ₹1,850/set, 2 sets, ₹3,700) · "2 sets available hain. Total ₹3,700 hai." |
| 8–10 | Customer: "Okay, order confirm kar do." (highlighted) |
| 10–13 | Order punching: validating → preparing → confirmed · DEMO ORDER CONFIRMED card |
| 13–15 | Closing: CarTrends AutoFlow — Smarter conversations. Faster order processing. |
