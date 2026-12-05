// Sam Balzer website: print shop.
// Prints, photos and orders live in the same KV namespace as the mailing list
// (SUBSCRIBERS), under their own prefixes:
//   print:<id>      one print listing (JSON)
//   pimg:<id>       one uploaded photo (binary, content type in metadata)
//   order:<sid>     one paid order, keyed by Stripe Checkout Session id (JSON)
//   hold:<sid>      a short-lived reservation while someone is on the Stripe page
//
// Payments go through Stripe Checkout (Stripe-hosted page). Secrets, set in
// Cloudflare > sambalzer-site > Settings > Runtime variables and secrets:
//   STRIPE_SECRET_KEY      sk_test_... while testing, sk_live_... when live
//   STRIPE_WEBHOOK_SECRET  whsec_... (optional but recommended, see STRIPE_INTEGRATION_TODO.md)

const SITE = "https://sbalzer.com";
const CURRENCY = "nzd";
const MAX_QTY = 5;
const HOLD_SECONDS = 31 * 60; // checkout sessions expire after 30 minutes
const MAX_IMG_BYTES = 4 * 1024 * 1024;

export const REGIONS = {
  pickup: { label: "Pickup in Wellington", countries: null },
  nz: { label: "New Zealand", countries: ["NZ"] },
  au: { label: "Australia", countries: ["AU"] },
  world: {
    label: "Rest of the world",
    countries: [
      "US", "CA", "GB", "IE", "FR", "DE", "NL", "BE", "LU", "ES", "PT", "IT", "AT", "CH",
      "DK", "SE", "NO", "FI", "IS", "PL", "CZ", "GR", "HU", "EE", "LV", "LT", "SI", "SK", "HR",
      "JP", "KR", "SG", "HK", "TW", "MY", "TH", "PH", "ID", "VN", "IN",
      "AE", "IL", "ZA", "MX", "BR", "AR", "CL", "FJ", "WS", "TO", "CK", "NC", "PF",
    ],
  },
};

/* ---------------- helpers ---------------- */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const money = (cents) =>
  "$" + (cents / 100).toLocaleString("en-NZ", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });

const cents = (v) => {
  const n = Math.round(Number(String(v ?? "").replace(/[^0-9.]/g, "")) * 100);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const str = (v, max) => String(v ?? "").trim().slice(0, max);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function listKeys(env, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await env.SUBSCRIBERS.list({ prefix, cursor });
    out.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

async function allPrints(env) {
  const keys = await listKeys(env, "print:");
  const prints = await Promise.all(keys.map((k) => env.SUBSCRIBERS.get(k.name, "json")));
  return prints.filter(Boolean).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || (b.created || "").localeCompare(a.created || ""));
}

async function allOrders(env) {
  const keys = await listKeys(env, "order:");
  const orders = await Promise.all(keys.map((k) => env.SUBSCRIBERS.get(k.name, "json")));
  return orders.filter(Boolean).sort((a, b) => (b.created || "").localeCompare(a.created || ""));
}

// How many of each print are sold (paid) and on hold (someone's on the Stripe page).
// Test-mode orders only count while using the test key, live orders only with the live key.
const isLive = (env) => /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || "");

async function counts(env) {
  const sold = {}, held = {};
  const live = isLive(env) ? 1 : 0;
  for (const k of await listKeys(env, "order:")) {
    const m = k.metadata || {};
    if (m.p && (m.l ?? 0) === live) sold[m.p] = (sold[m.p] || 0) + (m.q || 0);
  }
  for (const k of await listKeys(env, "hold:")) {
    const m = k.metadata || {};
    if (m.p && (!m.e || m.e > Date.now())) held[m.p] = (held[m.p] || 0) + (m.q || 0);
  }
  return { sold, held };
}

function isClosed(p, now = Date.now()) {
  return Boolean(p.deadline && Date.parse(p.deadline) <= now);
}

function cleanPrint(input, existing) {
  const p = existing ? { ...existing } : { id: newId(), created: new Date().toISOString() };
  p.title = str(input.title, 200) || "Untitled";
  p.desc = str(input.desc, 2000);
  p.size = str(input.size, 120);
  p.paper = str(input.paper, 200);
  p.price = cents(input.price);
  p.edition = Math.max(0, Math.min(100000, parseInt(input.edition, 10) || 0)); // 0 = open edition
  p.deadline = input.deadline && !Number.isNaN(Date.parse(input.deadline)) ? new Date(input.deadline).toISOString() : "";
  p.ship = {
    pickup: 0,
    nz: cents(input.ship?.nz),
    au: cents(input.ship?.au),
    world: cents(input.ship?.world),
    extra: cents(input.ship?.extra),
  };
  // Pickup is off unless ticked; posting regions are on unless unticked.
  p.noShip = Object.fromEntries(Object.keys(REGIONS).map((r) => [r, r === "pickup" ? input.noShip?.[r] !== false : Boolean(input.noShip?.[r])]));
  p.ship.pickup = 0;
  p.images = Array.isArray(input.images) ? input.images.filter((x) => /^[a-z0-9]{6,20}$/.test(x)).slice(0, 12) : [];
  p.active = Boolean(input.active);
  p.sort = Number.isFinite(+input.sort) ? +input.sort : 0;
  p.updated = new Date().toISOString();
  return p;
}

function publicPrint(p, c) {
  const sold = c.sold[p.id] || 0;
  const held = c.held[p.id] || 0;
  return {
    id: p.id, title: p.title, desc: p.desc, size: p.size, paper: p.paper, price: p.price,
    edition: p.edition, remaining: p.edition ? Math.max(0, p.edition - sold - held) : null,
    soldOut: p.edition ? sold >= p.edition : false,
    deadline: p.deadline, closed: isClosed(p),
    ship: Object.fromEntries(Object.keys(REGIONS).filter((r) => !p.noShip?.[r]).map((r) => [r, p.ship[r]])),
    shipExtra: p.ship.extra || 0,
    images: p.images.map((i) => "/api/print-img/" + i),
  };
}

function shippingFor(p, region, qty) {
  return (p.ship[region] || 0) + (p.ship.extra || 0) * Math.max(0, qty - 1);
}

/* ---------------- Stripe ---------------- */

function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out); // arrays become key[0], key[1]...
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, params) {
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method,
    headers: {
      authorization: "Bearer " + env.STRIPE_SECRET_KEY,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: params ? form(params).toString() : undefined,
  });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

// Some Checkout Studio parameters only exist on newer Stripe API versions.
// If the account's API version doesn't know one, drop it and try again.
const OPTIONAL_PARAMS = ["integration_identifier", "origin_context", "ui_mode"];

async function createSession(env, params) {
  let p = { ...params };
  for (let i = 0; i <= OPTIONAL_PARAMS.length; i++) {
    const res = await stripe(env, "POST", "checkout/sessions", p);
    if (res.ok) return res;
    const bad = res.data?.error?.param || "";
    const drop = OPTIONAL_PARAMS.find((k) => k in p && (bad === k || bad.startsWith(k + "[") ||
      (res.data?.error?.message || "").includes(k)));
    if (!drop) return res;
    delete p[drop];
  }
  return { ok: false, data: { error: { message: "Could not create checkout" } } };
}

async function verifyWebhook(request, secret) {
  const body = await request.text();
  const header = request.headers.get("stripe-signature") || "";
  const parts = Object.fromEntries(header.split(",").map((x) => x.split("=").map((s) => s.trim())).filter((x) => x.length === 2 && x[0] !== "v1"));
  const sigs = header.split(",").map((x) => x.trim()).filter((x) => x.startsWith("v1=")).map((x) => x.slice(3));
  const t = parts.t;
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const match = sigs.some((s) => s.length === hex.length && timingSafeEqual(s, hex));
  return match ? JSON.parse(body) : null;
}

function timingSafeEqual(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Save a paid Checkout Session as an order. Safe to call more than once.
async function recordOrder(env, s) {
  if (!s || s.mode !== "payment" || !["paid", "no_payment_required"].includes(s.payment_status)) return null;
  const key = "order:" + s.id;
  const existing = await env.SUBSCRIBERS.get(key, "json");
  if (existing) return existing;
  const ship = s.collected_information?.shipping_details || s.shipping_details || {};
  const cust = s.customer_details || {};
  const md = s.metadata || {};
  const qty = parseInt(md.qty, 10) || 1;
  const order = {
    id: s.id,
    created: new Date((s.created || Date.now() / 1000) * 1000).toISOString(),
    printId: md.print_id || "",
    title: md.title || "",
    size: md.size || "",
    qty,
    region: md.region || "",
    subtotal: s.amount_subtotal ?? null,
    shipping: s.total_details?.amount_shipping ?? s.shipping_cost?.amount_total ?? null,
    total: s.amount_total ?? null,
    currency: s.currency || CURRENCY,
    email: cust.email || "",
    phone: cust.phone || "",
    name: ship.name || cust.name || "",
    address: ship.address || cust.address || {},
    payment: s.payment_intent || "",
    live: s.livemode === true,
    shipped: false,
    note: "",
  };
  await env.SUBSCRIBERS.put(key, JSON.stringify(order), { metadata: { p: order.printId, q: qty, l: order.live ? 1 : 0 } });
  await env.SUBSCRIBERS.delete("hold:" + s.id);
  return order;
}

/* ---------------- pages ---------------- */

const page = (title, body) =>
  new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<link rel="icon" href="/images/logo.png"><title>${esc(title)} · Sam Balzer</title><style>
@font-face{font-family:Supreme;src:url(/fonts/supreme-400.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:Supreme;src:url(/fonts/supreme-500.woff2) format("woff2");font-weight:500;font-display:swap}
body{margin:0;background:#f2f0eb;color:#141414;font-family:Supreme,system-ui,sans-serif;font-size:16px;line-height:1.55}
main{max-width:560px;margin:0 auto;padding:40px 20px 60px}
.logo{display:block;width:64px;margin-bottom:56px}.logo img{width:100%;height:auto;display:block}
h1{font-weight:500;font-size:30px;margin:0 0 12px}p{color:#5f5c56}
.box{background:#fff;border:1px solid #e2e0da;padding:18px 20px;margin:24px 0;font-size:15px}
.box div{display:flex;justify-content:space-between;gap:16px;padding:4px 0}.box b{font-weight:500}
a{color:inherit}a.btn{display:inline-block;margin-top:24px;padding:13px 24px;background:#141414;color:#f2f0eb;text-decoration:none;letter-spacing:.12em;font-size:12px;font-weight:500;text-transform:uppercase}
</style></head><body><main><a class="logo" href="/"><img src="/images/logo.png" alt="Sam Balzer"></a>${body}</main></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });

async function thanksPage(env, sid) {
  let order = null;
  if (sid && /^cs_[A-Za-z0-9_]+$/.test(sid) && env.STRIPE_SECRET_KEY) {
    order = await env.SUBSCRIBERS.get("order:" + sid, "json");
    if (!order) {
      const res = await stripe(env, "GET", "checkout/sessions/" + sid);
      if (res.ok) order = await recordOrder(env, res.data);
    }
  }
  if (!order) {
    return page("Order", `<h1>Thanks!</h1><p>If your payment went through you'll get a receipt by email from Stripe shortly. If anything looks wrong, email <a href="mailto:sam@sbalzer.com">sam@sbalzer.com</a>.</p><a class="btn" href="/">Back to sbalzer.com</a>`);
  }
  const a = order.address || {};
  const addr = [a.line1, a.line2, a.city, a.state, a.postal_code, a.country].filter(Boolean).map(esc).join(", ");
  return page("Thank you", `<h1>Thank you, your order's in.</h1>
<p>A receipt is on its way to ${esc(order.email)}. Sam will be in touch when your print ships.</p>
<div class="box">
<div><span>${esc(order.title)}${order.size ? " — " + esc(order.size) : ""} × ${order.qty}</span><b>${order.subtotal != null ? money(order.subtotal) : ""}</b></div>
<div><span>${order.region === "pickup" ? "Pickup in Wellington" : "Shipping"}</span><b>${order.region === "pickup" ? "Free" : order.shipping != null ? money(order.shipping) : ""}</b></div>
<div><span>Total</span><b>${order.total != null ? money(order.total) + " NZD" : ""}</b></div>
${order.region === "pickup" ? `<div style="display:block;margin-top:10px;color:#5f5c56">Sam will email you to arrange pickup once the edition closes.</div>` : addr ? `<div style="display:block;margin-top:10px;color:#5f5c56">Shipping to ${esc(order.name)}, ${addr}</div>` : ""}
</div>
<p>Questions? Email <a href="mailto:sam@sbalzer.com">sam@sbalzer.com</a>.</p>
<a class="btn" href="/">Back to sbalzer.com</a>`);
}

/* ---------------- /print share page ---------------- */

// sbalzer.com/print (or /print?p=<id>): the home page, with link-preview tags
// for the current print, which the page then opens full screen.
export async function printPage(request, env) {
  const url = new URL(request.url);
  const home = await env.ASSETS.fetch(new Request(url.origin + "/", request));
  if (!env.SUBSCRIBERS) return home;
  const prints = (await allPrints(env)).filter((p) => p.active);
  const want = url.searchParams.get("p");
  const p = prints.find((x) => x.id === want) || prints[0];
  if (!p) return home;
  const title = `${p.title} · Sam Balzer`;
  const desc = [p.size, p.price ? money(p.price) + " NZD" : "", p.deadline ? "Orders close " + new Date(p.deadline).toLocaleDateString("en-NZ", { day: "numeric", month: "long", timeZone: "Pacific/Auckland" }) : ""].filter(Boolean).join(" · ") + (p.desc ? ". " + p.desc : "");
  const img = p.images[0] ? SITE + "/api/print-img/" + p.images[0] : "";
  const link = SITE + "/print" + (want && want === p.id ? "?p=" + p.id : "");
  const set = (v) => ({ element(e) { e.setAttribute("content", v); } });
  let rw = new HTMLRewriter()
    .on("title", { element(e) { e.setInnerContent(title); } })
    .on('meta[name="description"]', set(desc.slice(0, 300)))
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc.slice(0, 300)))
    .on('meta[property="og:url"]', set(link))
    .on('link[rel="canonical"]', { element(e) { e.setAttribute("href", link); } });
  if (img) rw = rw.on('meta[property="og:image"]', set(img));
  const res = rw.transform(home);
  const h = new Headers(res.headers); h.set("cache-control", "no-store");
  return new Response(res.body, { status: 200, headers: h });
}

/* ---------------- routes ---------------- */

// Returns a Response for shop routes, or null if the path isn't a shop route.
export async function handleShop(request, env, path, isAdmin, denied) {
  const method = request.method;

  if (path === "/order/thanks") {
    return thanksPage(env, new URL(request.url).searchParams.get("session_id"));
  }
  if (!path.startsWith("/api/")) return null;

  // Public: list of prints for the website
  if (path === "/api/prints" && method === "GET") {
    const c = await counts(env);
    const prints = (await allPrints(env)).filter((p) => p.active).map((p) => publicPrint(p, c));
    return json({ ok: true, prints, regions: Object.fromEntries(Object.entries(REGIONS).map(([k, v]) => [k, v.label])), shopOpen: Boolean(env.STRIPE_SECRET_KEY) });
  }

  // Public: print photos
  if (path.startsWith("/api/print-img/") && method === "GET") {
    const id = path.slice("/api/print-img/".length);
    if (!/^[a-z0-9]{6,20}$/.test(id)) return new Response("Not found", { status: 404 });
    const { value, metadata } = await env.SUBSCRIBERS.getWithMetadata("pimg:" + id, "arrayBuffer");
    if (!value) return new Response("Not found", { status: 404 });
    return new Response(value, {
      headers: { "content-type": metadata?.type || "image/webp", "cache-control": "public, max-age=31536000, immutable" },
    });
  }

  // Public: start a checkout
  if (path === "/api/checkout" && method === "POST") {
    if (!env.STRIPE_SECRET_KEY) return json({ ok: false, error: "shop_not_ready" }, 503);
    const body = await request.json().catch(() => ({}));
    const p = await env.SUBSCRIBERS.get("print:" + str(body.printId, 40), "json");
    if (!p || !p.active) return json({ ok: false, error: "not_found" }, 404);
    if (isClosed(p)) return json({ ok: false, error: "closed" }, 409);
    const region = REGIONS[body.region] && !p.noShip?.[body.region] ? body.region : null;
    if (!region) return json({ ok: false, error: "region" }, 400);
    const qty = Math.max(1, Math.min(MAX_QTY, parseInt(body.qty, 10) || 1));
    if (p.edition) {
      const c = await counts(env);
      const left = p.edition - (c.sold[p.id] || 0) - (c.held[p.id] || 0);
      if (left < qty) return json({ ok: false, error: left > 0 ? "not_enough" : "sold_out", remaining: Math.max(0, left) }, 409);
    }
    if (!p.price) return json({ ok: false, error: "no_price" }, 400);

    const shipCents = shippingFor(p, region, qty);
    const closes = p.deadline
      ? new Date(p.deadline).toLocaleDateString("en-NZ", { day: "numeric", month: "long", year: "numeric", timeZone: "Pacific/Auckland" })
      : "";
    const notes = [];
    if (region === "pickup") notes.push(`Pickup in Wellington${closes ? " once the edition closes on " + closes : ""}. Sam will email you to arrange a time.`);
    else if (closes) notes.push(`Prints are numbered after the edition closes on ${closes}, then posted.`);
    if (region === "world" || region === "au") notes.push("Any import duties or taxes in your country are paid by you on delivery.");
    const expires = Math.floor(Date.now() / 1000) + 30 * 60 + 30;

    const params = {
      // Checkout Studio settings (fixed)
      ui_mode: "hosted_page",
      billing_address_collection: "auto",
      phone_number_collection: { enabled: false },
      automatic_tax: { enabled: false },
      allow_promotion_codes: false,
      submit_type: "auto",
      integration_identifier: "hosted_web_0001",
      origin_context: "web",
      // This order
      mode: "payment",
      success_url: SITE + "/order/thanks?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: SITE + "/#available",
      expires_at: expires,
      line_items: [{
        quantity: qty,
        price_data: {
          currency: CURRENCY,
          unit_amount: p.price,
          product_data: {
            name: `${p.title} (print)`,
            description: [p.size, p.paper, p.edition ? `Limited edition of ${p.edition}` : p.deadline ? "Timed limited edition, numbered" : "Open edition"].filter(Boolean).join(" · ").slice(0, 500) || undefined,
            images: p.images[0] ? [SITE + "/api/print-img/" + p.images[0]] : undefined,
          },
        },
      }],
      shipping_address_collection: REGIONS[region].countries ? { allowed_countries: REGIONS[region].countries } : undefined,
      shipping_options: region === "pickup" ? undefined : [{
        shipping_rate_data: {
          type: "fixed_amount",
          display_name: region === "pickup" ? "Pickup in Wellington" : `Tracked post: ${REGIONS[region].label}`,
          fixed_amount: { amount: shipCents, currency: CURRENCY },
        },
      }],
      custom_text: notes.length ? { submit: { message: notes.join(" ").slice(0, 1200) } } : undefined,
      metadata: { print_id: p.id, title: p.title.slice(0, 450), size: p.size.slice(0, 450), qty: String(qty), region },
      payment_intent_data: { description: `${p.title} print × ${qty}`.slice(0, 1000), metadata: { print_id: p.id, qty: String(qty) } },
    };
    const res = await createSession(env, params);
    if (!res.ok) {
      console.log("stripe checkout error", JSON.stringify(res.data?.error || {}));
      return json({ ok: false, error: "stripe", message: res.data?.error?.message || "" }, 502);
    }
    const s = res.data;
    await env.SUBSCRIBERS.put("hold:" + s.id, "1", {
      expirationTtl: HOLD_SECONDS,
      metadata: { p: p.id, q: qty, e: (expires + 60) * 1000 },
    });
    return json({ ok: true, url: s.url });
  }

  // Stripe webhook (Stripe calls this when a payment completes or a checkout expires)
  if (path === "/api/stripe-webhook" && method === "POST") {
    if (!env.STRIPE_WEBHOOK_SECRET) return json({ ok: false, error: "no_webhook_secret" }, 503);
    const event = await verifyWebhook(request, env.STRIPE_WEBHOOK_SECRET);
    if (!event) return json({ ok: false, error: "bad_signature" }, 400);
    // "Snapshot" events carry the whole Checkout Session; "thin" events only point to it.
    let s = event.data?.object;
    const ref = event.related_object;
    if (!s && ref?.id && /^cs_/.test(ref.id)) s = { id: ref.id, thin: true };
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      if (s?.thin) {
        const res = await stripe(env, "GET", "checkout/sessions/" + s.id);
        s = res.ok ? res.data : null;
      }
      await recordOrder(env, s);
    } else if (event.type === "checkout.session.expired" && s?.id) {
      await env.SUBSCRIBERS.delete("hold:" + s.id);
    }
    return json({ received: true });
  }

  /* ---- admin ---- */
  if (path.startsWith("/api/admin/")) {
    if (!isAdmin) return denied();

    if (path === "/api/admin/shop" && method === "GET") {
      const c = await counts(env);
      const prints = (await allPrints(env)).map((p) => ({ ...p, sold: c.sold[p.id] || 0, held: c.held[p.id] || 0 }));
      const key = env.STRIPE_SECRET_KEY || "";
      return json({
        ok: true, prints, regions: Object.fromEntries(Object.entries(REGIONS).map(([k, v]) => [k, v.label])),
        stripe: key ? (isLive(env) ? "live" : "test") : "",
        webhook: Boolean(env.STRIPE_WEBHOOK_SECRET),
      });
    }
    if (path === "/api/admin/prints/save" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const existing = body.id ? await env.SUBSCRIBERS.get("print:" + str(body.id, 40), "json") : null;
      const p = cleanPrint(body, existing);
      await env.SUBSCRIBERS.put("print:" + p.id, JSON.stringify(p));
      return json({ ok: true, print: p });
    }
    if (path === "/api/admin/prints/delete" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const p = await env.SUBSCRIBERS.get("print:" + str(body.id, 40), "json");
      if (p) {
        for (const i of p.images || []) await env.SUBSCRIBERS.delete("pimg:" + i);
        await env.SUBSCRIBERS.delete("print:" + p.id);
      }
      return json({ ok: true });
    }
    if (path === "/api/admin/print-img" && method === "POST") {
      const type = (request.headers.get("content-type") || "").split(";")[0];
      if (!/^image\/(webp|jpeg|png)$/.test(type)) return json({ ok: false, error: "type" }, 400);
      const buf = await request.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > MAX_IMG_BYTES) return json({ ok: false, error: "size" }, 400);
      const id = newId();
      await env.SUBSCRIBERS.put("pimg:" + id, buf, { metadata: { type } });
      return json({ ok: true, id });
    }
    if (path === "/api/admin/orders" && method === "GET") {
      return json({ ok: true, orders: await allOrders(env) });
    }
    if (path === "/api/admin/orders/update" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const key = "order:" + str(body.id, 200);
      const { value, metadata } = await env.SUBSCRIBERS.getWithMetadata(key, "json");
      if (!value) return json({ ok: false, error: "not_found" }, 404);
      if ("shipped" in body) value.shipped = Boolean(body.shipped);
      if ("note" in body) value.note = str(body.note, 2000);
      await env.SUBSCRIBERS.put(key, JSON.stringify(value), { metadata });
      return json({ ok: true, order: value });
    }
    return json({ ok: false, error: "not_found" }, 404);
  }

  return null;
}
