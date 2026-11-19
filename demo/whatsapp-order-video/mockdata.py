"""Mock data for the demo — all fictional. No real customer, part or order."""

BOT_NAME = 'CarTrends AutoFlow'
SUBTITLE = 'WhatsApp AI Sales Bot — Order Punching Demo'
TAGLINE = 'Smarter conversations. Faster order processing.'
DISCLAIMER = 'SIMULATED DEMO — NO REAL ORDER PLACED'
TIME = '10:42'

MSG_CUSTOMER_1 = 'Swift 2022 ke front brake pads chahiye, 2 set.'
MSG_BOT_1 = 'Ji Rahul ji! Product aur stock check kar raha hoon.'
MSG_BOT_2 = '2 sets available hain. Total ₹3,700 hai.'
MSG_CUSTOMER_2 = 'Okay, order confirm kar do.'

LOOKUP_STEPS = ['Part matched for Swift 2022', 'Stock checked', 'Price checked']

PRODUCT_NAME = 'Front Brake Pad Set'
PRODUCT_ROWS = [
    ('Part No', 'DEMO-BP-2022'),
    ('Stock', 'Available'),
    ('Price', '₹1,850/set'),
    ('Quantity', '2 sets'),
    ('Total', '₹3,700'),
]

PUNCH_STEPS = ['Validating product and quantity', 'Preparing order', 'Order confirmed']

ORDER_ID = 'DEMO-SO-1048'
CONFIRM_ROWS = [
    ('Order ID', ORDER_ID),
    ('Quantity', '2 sets'),
    ('Total', '₹3,700'),
]

# The sidebar: the demo chat on top, fictional others under it.
CHAT_LIST = [
    (BOT_NAME, 'Tap to chat with the sales bot', '10:42'),
    ('Demo Garage', 'Thank you!', '09:15'),
    ('Sample Motors', 'Kal tak bhej dena', 'Yesterday'),
    ('Test Auto Parts', 'Payment done, thanks', 'Yesterday'),
]
