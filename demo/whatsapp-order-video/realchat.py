"""The conversation in the phone demo — a real customer order, word for word.

Taken from the bot's chat log (M/S Car Place, 20 Oct 2026, 11:28 IST): the
customer sent two part numbers, the bot showed the cart, sent the draft SO,
the customer said "Haa", and the order was punched. Every bot message is
exactly what the bot sent; the confirmation uses the bot's current wording
("Order … · SO …", 23 Oct). Changed for the video only: the customer's firm
name on the two PDFs and the order / SO numbers (demo values).
"""

BOT_NAME = 'CarTrends Sales'
DISCLAIMER = 'DEMO — NO REAL ORDER PLACED'
CUSTOMER_FIRM = 'Demo Auto Parts'
ORDER_NO, SO_NO = '2851', '237521'

# (who, seconds, kind, content). kind: text | file
CHAT = [
    ('customer', 1.7, 'text', '57410m67l00 5\n57420m67l00 5'),
    ('bot', 3.3, 'text',
     '• *57410M67L00*\n'
     '  Name: Bonnet Hinge| Right Side | WagonR 2nd Gen / A-Star / Zen Estilo | Petrol / CNG\n'
     '  MRP: ₹180/pc\n'
     '  Discount: 15% → Rate: ₹153/pc\n'
     '  Stock: ✅ In stock (5).\n'
     '  Qty 5 = ₹765\n'
     '\n'
     '• *57420M67L00*\n'
     '  Name: Bonnet Hinge| Left Side | WagonR 2nd Gen / A-Star / Zen Estilo | Petrol / CNG\n'
     '  MRP: ₹180/pc\n'
     '  Discount: 15% → Rate: ₹153/pc\n'
     '  Stock: ✅ In stock (5).\n'
     '  Qty 5 = ₹765'),
    ('bot', 4.2, 'text', 'Order punch kar doon ji?'),
    ('customer', 5.5, 'text', 'Bill ker do'),
    ('bot', 6.7, 'file', f'Draft SO - {CUSTOMER_FIRM}.pdf'),
    ('bot', 7.2, 'text', '📝 Draft SO bhej diya — abhi order punch nahi hua.\nCheck kar lijiye. Sahi hai? (haan / nahi)'),
    ('customer', 8.5, 'text', 'Haa'),
    ('bot', 9.3, 'text', 'Ek minute ji, check kar raha hoon.'),
    ('bot', 10.9, 'text', f'✅ Aapka order punch aur confirm ho gaya — Order {ORDER_NO} · SO {SO_NO}. Allocation shuru, dispatch jaldi.'),
    ('bot', 11.7, 'file', f'SO {SO_NO} - {CUSTOMER_FIRM}.pdf'),
]
# The bot "typing…" before its replies, as WhatsApp shows it.
TYPING = [(2.5, 3.3), (6.0, 6.7), (10.0, 10.9)]
# When the customer's message turns to blue ticks (the bot read it).
READ_AFTER = 0.5
CLOCK = ['11:28', '11:28', '11:28', '11:29', '11:29', '11:29', '11:29', '11:29', '11:30', '11:30']
