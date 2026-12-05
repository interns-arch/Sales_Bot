'use strict';
// HOW WE READ AN ORDER (founder, 5 Dec: "Order Reading Rules — Complete Guide", the team's own rules, given so the
// bot understands dealer slang while it searches). One text, given to the photo reader (core/ai VISION_PROMPT),
// the staff assistant (agent/staff) and the customers' agent (agent/index). The spellings also sit in the word
// table (core/partWords), which the catalogue search uses without a model.
//
// What the rules say to do with stock, sides and assumptions is for the reader and the agents to apply; nothing
// here punches, splits or changes a cart by itself.

const RULES = `HOW CARTRENDS READS AN ORDER (the team's own rules — use them to understand a line before searching):
- A line is qty + item + car + part code or price hint: "3 set Ertiga disc pad" = 3, Ertiga, front disc pad. A struck-out line is not ordered.
- Qty is counted in pieces. pic / pc / pcs = pieces; pair = 2. A SET of a part with sides (arm, mirror, shocker, lamp) = LH + RH. Mirror set = LH + RH. Clutch set = clutch plate + pressure plate. Brake pad set = 1 per set.
- Cases/boxes: Motul 3.5 L = 4, Cartrends 3.5 L = 6, Servo 3.5 L = 4 per case; Milex 5 ml = 50, 10 ml = 30, 40 ml = 12, 50 ml = 12, 200 ml = 36; coolant 1 L = 20; spark plug box = 10; other oil/air filter box = 20.
- Maruti number = item (5 digits) + M + model (3) + vendor (2) + optional suffix: 55810 M72R 01 (55810 front brake pad, M72R Ciaz / Ertiga 2nd Gen / XL6). Spaces, dots, hyphens do not matter. Suffixes (5PK, PER, C48, P31, ZTN, 0PG, ASK, BMB) are part of the number. NEVER change the model code (M72R is not M74L).
- Pressure plate item code is 22100, clutch plate 22400.
- Hyundai number = item (5) + model (2) + variant (3), no M: code 2857 -> clutch plate 4110002857, pressure plate 4130002857. Never change the variant.
- A model code written alone is a Maruti car: 67L = M67L WagonR 2nd Gen / A-Star / Zen Estilo; 69R = M69R WagonR 3rd Gen / Celerio 2nd Gen; 72R = M72R Ciaz / Ertiga 2nd Gen / S-Cross / XL6 (1.5 K15); 74L = M74L Swift 2nd Gen / Dzire 2nd Gen / Ertiga 1st Gen; 68K = M68K A-Star / Celerio / Ritz / WagonR K-series. Any other: M in front, code unchanged.
- Words: dispad / disped = disc pad (front brake pad); chimta = suspension arm; steering with a model code = steering part (tie rod / rack end family) — unclear, show the options; monting / mounting = engine mounting ("3 pic" on a K-series = front RH + front LH + rear, say it is assumed); "Maruti brand" = Maruti genuine; "2199 MRP", "1750 MRP" = the price they expect, NOT a part number.
- Car spellings: Wagnor / Wagon R = WagonR; Brizza = Brezza; Eritga / Eritqa = Ertiga; Alto K-10 / K10 = Alto K10; K Series / K Size = WagonR K-series; Dezire / Dzeir = Dzire.
- Cartrends mirrors are ARVM codes; a customer may write the last digits: "1595" = ARVM001595 (WagonR Type 6 LH), RH ARVM001596. Alto K10 2022 ARVM0017706 LH / ARVM0017707 RH; Alto 800 ordinary ARVM001577 LH / ARVM001578 RH; Eeco Type 2 ARVM001609 LH / ARVM001610 RH; WagonR Type 5 K-series RH ARVM001600.
- Mahindra brake pads with no brand: Hi-Q, and say the brand is assumed. SP4579 rear Scorpio N / Thar 5D; SP4238 front Scorpio N; QP4074 front TUV300.
- Handwriting: read the whole line (car, qty, item together). 0/6, 1/7, 5/2, 2/8 are confused — a code that reads two ways: the one that exists, and say so. Their correction is final. A word you cannot read: never guess, ask.
- Decide when one part clearly fits, and say any assumption. Ask when two parts are equally likely, showing the options with stock. Never silently pick a brand, a generation (Ertiga 1st or 2nd Gen) or a side (LH / RH).`;

module.exports = { RULES };
