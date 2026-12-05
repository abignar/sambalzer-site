# Stripe integration: what's left to do

This is the one checklist for getting print sales live on sbalzer.com.
The site uses **Stripe Checkout, hosted (full page)**: buyers click **Order**, pay on Stripe's
secure page, and come back to `sbalzer.com/order/thanks`.

## 1. Add your Stripe secret key to Cloudflare (test first)

1. Stripe dashboard → switch **Test mode** on → **Developers → API keys** → reveal the **Secret key** (`sk_test_…`).
2. Cloudflare → **Workers & Pages → sambalzer-site → Settings → Runtime variables and secrets → + Add variable**
   - Type: **Secret**, Name: `STRIPE_SECRET_KEY`, Value: the key → **Save / Deploy**.
3. Never paste the key into chats, emails or code. The publishable key (`pk_…`) isn't needed.

The admin page (**sbalzer.com/admin → Prints**) shows a blue "TEST mode" banner once it's working.

## 2. Set up the webhook (recommended)

Orders are saved when the buyer lands on the thank-you page. The webhook is a backup that
records the order even if they close the tab straight after paying.

1. Stripe → **Developers → Webhooks → Add destination** (do this in test mode first).
2. Endpoint URL: `https://sbalzer.com/api/stripe-webhook`
3. Events to send — only these three are needed:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.expired` (frees up held prints when someone abandons checkout)
   You can skip the `invoice.*`, `customer.subscription.*`, `payment_intent.*` and
   `setup_intent.*` events — those are for subscriptions and invoices, which this shop doesn't use.
4. Copy the **Signing secret** (`whsec_…`) → Cloudflare → add a secret named `STRIPE_WEBHOOK_SECRET`.

## 3. Test an order

1. Admin → **Prints → + New print**: add photos, title, size, price, edition, deadline and shipping. Tick **Show on the website**.
2. On sbalzer.com, click **Order** on the print → **Continue to payment**.
3. Pay with test card **4242 4242 4242 4242**, any future expiry, any CVC, any name/address.
   - Declined card to try: **4000 0000 0000 0002**.
4. Check you land on the thank-you page, and the order shows in **Admin → Orders** (tagged "test").

Test orders never count against a live edition.

## 4. Go live

1. In Stripe, finish account activation (business details, bank account for payouts).
2. Stripe → **Settings → Customer emails** → turn on **Successful payments** (buyers get a receipt).
3. Stripe → **Settings → Team & security → Communication preferences** → turn on emails for successful payments (you get told about each sale).
4. Switch test mode **off** → **Developers → API keys** → copy the live secret key (`sk_live_…`) → in Cloudflare, **Rotate/replace** `STRIPE_SECRET_KEY` with it.
5. Repeat step 2 (webhook) in live mode — live webhooks have their own `whsec_…`, so update `STRIPE_WEBHOOK_SECRET` too.
6. The admin banner turns green: "Stripe LIVE".

## Configured parameters

Set from Checkout Studio, in [shop.js](shop.js) (`/api/checkout`):

| Parameter | Value |
|-----------|-------|
| ui_mode | hosted_page (dropped automatically if the account's API version doesn't support it; hosted is the default) |
| mode | payment |
| billing_address_collection | auto |
| phone_number_collection.enabled | false |
| automatic_tax.enabled | false |
| allow_promotion_codes | false |
| submit_type | auto |
| integration_identifier | hosted_web_0001 (dropped automatically if not supported) |
| origin_context | web (dropped automatically if not supported) |
| success_url | https://sbalzer.com/order/thanks?session_id={CHECKOUT_SESSION_ID} |
| cancel_url | https://sbalzer.com/#available |
| line_items | built per order from the print's price (price_data, NZD), not fixed Stripe Price IDs |

Also set per order: shipping address collection limited to the chosen region, a fixed shipping
rate (from the print's shipping prices), a 30-minute expiry, and metadata (print id, quantity, region).
No placeholder values remain.

## How it works

- **Admin → Prints**: add/edit prints (photos are resized in the browser and stored in Cloudflare KV).
- **Website**: active prints appear in a scrolling "Prints" row at the top of Available work,
  with a live countdown and how many are left.
- **Order**: buyer picks quantity and region → the site creates a Checkout Session → Stripe page.
  While someone is on the Stripe page their prints are held for 30 minutes, so a limited edition can't oversell.
- **After payment**: the order (name, email, shipping address, quantity, totals) is saved and shows in
  **Admin → Orders**, where you can tick "Shipped", add tracking notes, copy addresses, or download a CSV.

Files: [shop.js](shop.js) (server), [admin-shop.js](admin-shop.js) (admin tabs), [index.html](index.html) (Prints row + order dialog), [worker.js](worker.js) (routing).

## Tax

Stripe Tax is off. If you become GST-registered, set prices GST-inclusive; exported prints are zero-rated.

## Help

- Stripe support: https://support.stripe.com
- Stripe MCP / AI tools: https://docs.stripe.com/mcp
