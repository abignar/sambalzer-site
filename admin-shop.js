/* Admin: Prints + Orders tabs. Loaded by /admin; uses api(), $, el() from the admin page. */
(() => {
  let SHOP = { prints: [], regions: {}, stripe: "", webhook: false };
  let ORDERS = [], OFILTER = "toship", EDIT = null;

  const nz = (c) => "$" + (c / 100).toLocaleString("en-NZ", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const dollars = (c) => (c ? String(c / 100) : "");
  const when = (iso) => iso ? new Date(iso).toLocaleString("en-NZ", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  const localInput = (iso) => { if (!iso) return ""; const d = new Date(iso); const off = d.getTimezoneOffset() * 60000; return new Date(d - off).toISOString().slice(0, 16); };
  function left(iso) {
    const ms = Date.parse(iso) - Date.now();
    if (ms <= 0) return "Closed";
    const d = Math.floor(ms / 864e5), h = Math.floor(ms / 36e5) % 24, m = Math.floor(ms / 6e4) % 60;
    return "Closes in " + (d ? d + "d " : "") + (d || h ? h + "h " : "") + m + "m";
  }

  /* ---------- layout ---------- */
  const style = document.createElement("style");
  style.textContent = `
  .banner{padding:10px 14px;border-radius:6px;font-size:14px;margin-bottom:16px;background:#fbe7bd;color:#6e4a00}
  .banner.ok{background:#d9ecd9;color:#2d5a2d}.banner.test{background:#dde7f3;color:#24476b}
  .pcard{display:flex;gap:14px;align-items:center}
  .pcard img,.pcard .ph{width:64px;height:64px;object-fit:cover;border-radius:4px;background:#ece9e2;flex:none}
  .pcard .grow{flex:1;min-width:0}
  .imgs{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
  .imgs figure{margin:0;position:relative;width:96px}
  .imgs img{width:96px;height:96px;object-fit:cover;border-radius:4px;display:block}
  .imgs figure div{display:flex;justify-content:space-between;margin-top:3px}
  .imgs figure button{padding:2px 7px;font-size:12px;background:#fff;color:#141414;border-color:#c9c6bf}
  .imgs .first{position:absolute;top:4px;left:4px;font-size:11px;background:#141414;color:#fff;padding:1px 6px;border-radius:3px}
  .three{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
  .chk{display:flex;gap:8px;align-items:center;margin-top:16px;font-size:15px;color:#141414}
  .chk input{width:auto!important}
  .hint{font-size:12px;color:#8a867e;margin-top:4px}
  .order{cursor:default}
  .order .addr{font-size:14px;color:#3a3833;margin-top:6px;white-space:pre-line}
  .order .row{margin-top:10px}
  .order input[type=text]{flex:1;min-width:0;padding:7px 10px;font-size:14px}
  .tm{font-size:11px;padding:1px 7px;border-radius:999px;background:#dde7f3;color:#24476b;margin-left:6px}
  @media(max-width:620px){.three{grid-template-columns:1fr 1fr}}`;
  document.head.appendChild(style);

  const tabs = document.querySelector(".tabs");
  const sp = tabs.querySelector(".sp");
  for (const [t, label] of [["prints", "Prints"], ["orders", "Orders"]]) {
    const b = el("button", "", label); b.dataset.t = t; tabs.insertBefore(b, sp);
    b.onclick = () => tab(t);
    const s = el("section"); s.id = "t-" + t; s.hidden = true; $("app").appendChild(s);
  }
  window.onTab = (name) => { if (name === "prints") loadShop(); if (name === "orders") loadOrders(); };

  /* ---------- Prints ---------- */
  async function loadShop() {
    const s = $("t-prints");
    try { SHOP = await api("/api/admin/shop"); } catch (e) { s.textContent = "Couldn't load prints (" + e.message + ")."; return; }
    renderPrints();
  }

  function banner() {
    const b = el("div", "banner");
    if (!SHOP.stripe) b.textContent = "Payments aren't connected yet: add STRIPE_SECRET_KEY in Cloudflare. You can still set up prints.";
    else if (SHOP.stripe === "test") { b.className = "banner test"; b.textContent = "Stripe TEST mode: orders use fake cards and no real money. " + (SHOP.webhook ? "Webhook connected." : "Webhook not set up yet (orders are still saved when buyers land on the thank-you page)."); }
    else { b.className = "banner ok"; b.textContent = "Stripe LIVE: real payments. " + (SHOP.webhook ? "Webhook connected." : "Webhook not set up yet, see STRIPE_INTEGRATION_TODO.md."); }
    return b;
  }

  function renderPrints() {
    const s = $("t-prints"); s.innerHTML = ""; EDIT = null;
    s.appendChild(banner());
    const nb = el("button", "", "+ New print"); nb.onclick = () => editPrint(null); s.appendChild(nb);
    const list = el("div"); list.style.marginTop = "16px"; s.appendChild(list);
    if (!SHOP.prints.length) list.appendChild(el("p", "", "No prints yet."));
    SHOP.prints.forEach((p) => {
      const c = el("div", "card pcard");
      if (p.images[0]) { const im = el("img"); im.src = "/api/print-img/" + p.images[0]; im.alt = ""; c.appendChild(im); } else c.appendChild(el("div", "ph"));
      const g = el("div", "grow");
      const top = el("div", "ct"); top.appendChild(el("b", "", p.title));
      const closed = p.deadline && Date.parse(p.deadline) <= Date.now();
      const soldOut = p.edition && p.sold >= p.edition;
      top.appendChild(el("span", "pill " + (!p.active ? "" : closed || soldOut ? "s-todo" : "s-done"), !p.active ? "Hidden" : soldOut ? "Sold out" : closed ? "Closed" : "On sale"));
      g.appendChild(top);
      const bits = [nz(p.price), p.size, p.edition ? `${p.sold} / ${p.edition} sold` : `${p.sold} sold (${p.deadline ? "timed" : "open"} edition)`];
      if (p.held) bits.push(`${p.held} at checkout now`);
      if (p.deadline) bits.push(left(p.deadline));
      g.appendChild(el("div", "meta", bits.filter(Boolean).join(" · ")));
      c.appendChild(g);
      c.onclick = () => editPrint(p);
      list.appendChild(c);
    });
  }

  function field(parent, label, input, hint) {
    const w = el("div"); const l = el("label", "", label); l.htmlFor = input.id; w.appendChild(l); w.appendChild(input);
    if (hint) w.appendChild(el("div", "hint", hint));
    parent.appendChild(w); return input;
  }
  function inp(id, value, attrs = {}) { const i = el("input"); i.id = id; i.value = value ?? ""; Object.assign(i, attrs); return i; }

  function editPrint(p) {
    const s = $("t-prints"); s.innerHTML = "";
    EDIT = p ? JSON.parse(JSON.stringify(p)) : { title: "", desc: "", size: "", paper: "", price: 0, edition: 0, deadline: "", ship: { nz: 0, au: 0, world: 0, extra: 0 }, noShip: {}, images: [], active: true, sort: 0 };
    const f = el("form", "f"); s.appendChild(f);
    f.appendChild(el("h2", "", p ? "Edit print" : "New print"));

    // Photos
    f.appendChild(el("label", "", "Photos (the first one is the main image)"));
    const imgs = el("div", "imgs"); f.appendChild(imgs);
    const up = el("input"); up.type = "file"; up.accept = "image/*"; up.multiple = true; up.style.marginTop = "8px"; f.appendChild(up);
    const upMsg = el("div", "hint", "JPG or PNG straight off your phone is fine, it gets resized automatically."); f.appendChild(upMsg);
    const drawImgs = () => {
      imgs.innerHTML = "";
      EDIT.images.forEach((id, i) => {
        const fig = el("figure"); const im = el("img"); im.src = "/api/print-img/" + id; im.alt = ""; fig.appendChild(im);
        if (i === 0) fig.appendChild(el("span", "first", "Main"));
        const row = el("div");
        const l = el("button", "", "←"); l.type = "button"; l.disabled = i === 0; l.onclick = () => { EDIT.images.splice(i - 1, 0, EDIT.images.splice(i, 1)[0]); drawImgs(); };
        const x = el("button", "", "Remove"); x.type = "button"; x.onclick = () => { EDIT.images.splice(i, 1); drawImgs(); };
        row.append(l, x); fig.appendChild(row); imgs.appendChild(fig);
      });
    };
    drawImgs();
    up.onchange = async () => {
      const files = [...up.files]; up.value = "";
      for (let n = 0; n < files.length; n++) {
        upMsg.textContent = `Uploading ${n + 1} of ${files.length}…`;
        try {
          const blob = await shrink(files[n]);
          const r = await fetch("/api/admin/print-img", { method: "POST", headers: { "x-admin-key": KEY, "content-type": blob.type }, body: blob });
          const d = await r.json(); if (!d.ok) throw new Error(d.error || r.status);
          EDIT.images.push(d.id); drawImgs();
        } catch (e) { upMsg.textContent = "Couldn't upload " + files[n].name + " (" + e.message + ")."; return; }
      }
      upMsg.textContent = "Uploaded. Remember to Save.";
    };

    const title = field(f, "Title", inp("p-title", EDIT.title, { required: true, maxLength: 200, placeholder: "e.g. A Bone to Pick" }));
    const desc = el("textarea"); desc.id = "p-desc"; desc.rows = 3; desc.maxLength = 2000; desc.value = EDIT.desc; desc.placeholder = "A line or two about the print (optional)";
    field(f, "Description", desc);
    const two = el("div", "two"); f.appendChild(two);
    const size = field(two, "Print size", inp("p-size", EDIT.size, { maxLength: 120, placeholder: "e.g. A3 (297 × 420 mm)" }));
    const paper = field(two, "Paper / details", inp("p-paper", EDIT.paper, { maxLength: 200, placeholder: "e.g. Giclée on Hahnemühle cotton rag, signed & numbered" }));
    const two2 = el("div", "two"); f.appendChild(two2);
    const price = field(two2, "Price (NZD, each)", inp("p-price", dollars(EDIT.price), { inputMode: "decimal", placeholder: "e.g. 120", required: true }));
    const edition = field(two2, "Edition size", inp("p-edition", EDIT.edition || "", { inputMode: "numeric", placeholder: "e.g. 50" }), "Leave blank for no cap. With a deadline it shows as a limited timed edition.");
    const deadline = field(f, "Orders close (NZ time)", inp("p-deadline", localInput(EDIT.deadline), { type: "datetime-local" }), "Leave blank for no deadline. The website shows a countdown and stops orders at this time.");

    f.appendChild(el("label", "", "Shipping (NZD, per order)"));
    const three = el("div", "three"); f.appendChild(three);
    const ship = {};
    for (const [r, lab] of Object.entries(SHOP.regions)) {
      if (r === "pickup") continue;
      const w = el("div");
      ship[r] = inp("s-" + r, dollars(EDIT.ship[r]), { inputMode: "decimal", placeholder: "0" });
      const cb = el("input"); cb.type = "checkbox"; cb.checked = !EDIT.noShip?.[r]; cb.id = "sx-" + r;
      const l = el("label", "chk"); l.style.marginTop = "0"; l.append(cb, document.createTextNode(lab));
      cb.onchange = () => { ship[r].disabled = !cb.checked; }; ship[r].disabled = !cb.checked; ship[r].dataset.cb = cb.id;
      w.append(l, ship[r]); three.appendChild(w);
    }
    const extraW = el("div"); const el2 = el("label", "chk", "Each extra print"); el2.style.marginTop = "0"; extraW.appendChild(el2);
    const extra = inp("s-extra", dollars(EDIT.ship.extra), { inputMode: "decimal", placeholder: "0" }); extraW.appendChild(extra); three.appendChild(extraW);
    f.appendChild(el("div", "hint", "Untick a region to not ship there. “Each extra print” is added when someone orders more than one."));
    const puW = el("label", "chk"); const pu = el("input"); pu.type = "checkbox"; pu.id = "sx-pickup"; pu.checked = p ? !EDIT.noShip?.pickup : false;
    puW.append(pu, document.createTextNode("Offer free pickup in Wellington")); f.appendChild(puW);

    const actW = el("label", "chk"); const act = el("input"); act.type = "checkbox"; act.checked = EDIT.active; actW.append(act, document.createTextNode("Show on the website")); f.appendChild(actW);

    const btns = el("div", "row"); btns.style.marginTop = "20px";
    const save = el("button", "", "Save"); const cancel = el("button", "ghost", "Cancel"); cancel.type = "button";
    const sp2 = el("span", "sp"); const del = el("button", "ghost danger", "Delete"); del.type = "button"; del.hidden = !p;
    btns.append(save, cancel, sp2, del); f.appendChild(btns);
    const msg = el("div", "msg"); f.appendChild(msg);

    cancel.onclick = () => renderPrints();
    del.onclick = async () => {
      if (p.sold && !confirm(`${p.title} has ${p.sold} order(s). Orders are kept, but the listing and its photos will be deleted. Continue?`)) return;
      if (!p.sold && !confirm("Delete " + p.title + "?")) return;
      await api("/api/admin/prints/delete", { id: p.id }).catch(() => {}); loadShop();
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!price.value || !(Number(price.value) > 0)) { msg.textContent = "Please enter a price."; return; }
      if (act.checked && !EDIT.images.length && !confirm("This print has no photo yet. Show it on the website anyway?")) return;
      const body = {
        id: p?.id, title: title.value, desc: desc.value, size: size.value, paper: paper.value,
        price: price.value, edition: edition.value, deadline: deadline.value ? new Date(deadline.value).toISOString() : "",
        ship: Object.fromEntries([...Object.keys(ship).map((r) => [r, ship[r].value]), ["extra", extra.value]]),
        noShip: Object.fromEntries([...Object.keys(ship), "pickup"].map((r) => [r, !$("sx-" + r).checked])),
        images: EDIT.images, active: act.checked, sort: EDIT.sort,
      };
      save.disabled = true; msg.textContent = "Saving…";
      try { await api("/api/admin/prints/save", body); loadShop(); }
      catch (err) { msg.textContent = "Couldn't save (" + err.message + ")."; save.disabled = false; }
    };
  }

  // Resize photos in the browser before upload: max 2000px, WebP.
  async function shrink(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    let blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.85));
    if (!blob || blob.type !== "image/webp") blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.88));
    return blob;
  }

  /* ---------- Orders ---------- */
  async function loadOrders() {
    const s = $("t-orders");
    try { if (!Object.keys(SHOP.regions).length) SHOP = await api("/api/admin/shop"); ORDERS = (await api("/api/admin/orders")).orders; } catch (e) { s.textContent = "Couldn't load orders (" + e.message + ")."; return; }
    renderOrders();
  }

  const addrText = (o) => { if (o.region === "pickup") return [o.name, "Pickup in Wellington"].filter(Boolean).join("\n"); const a = o.address || {}; return [o.name, a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(" "), a.country].filter(Boolean).join("\n"); };

  function renderOrders() {
    const s = $("t-orders"); s.innerHTML = "";
    const toShip = ORDERS.filter((o) => !o.shipped);
    const totalLive = ORDERS.filter((o) => o.live).reduce((t, o) => t + (o.total || 0), 0);
    s.appendChild(el("p", "", `${ORDERS.length} order${ORDERS.length === 1 ? "" : "s"} · ${toShip.length} to ship` + (totalLive ? ` · ${nz(totalLive)} NZD taken` : "")));
    const chips = el("div", "chips");
    for (const [k, lab] of [["toship", "To ship"], ["shipped", "Shipped"], ["all", "All"]]) {
      const b = el("button", OFILTER === k ? "on" : "", lab); b.type = "button"; b.onclick = () => { OFILTER = k; renderOrders(); }; chips.appendChild(b);
    }
    s.appendChild(chips);
    const csv = el("button", "ghost", "Download CSV (for labels)"); csv.onclick = downloadCsv; s.appendChild(csv);
    const list = el("div"); list.style.marginTop = "16px"; s.appendChild(list);
    const shown = ORDERS.filter((o) => OFILTER === "all" || (OFILTER === "shipped" ? o.shipped : !o.shipped));
    if (!shown.length) list.appendChild(el("p", "", OFILTER === "toship" ? "Nothing waiting to ship." : "No orders here yet."));
    shown.forEach((o) => {
      const c = el("div", "card order");
      const top = el("div", "ct");
      const t = el("b", "", `${o.title || "Print"}${o.size ? " (" + o.size + ")" : ""} × ${o.qty}`);
      if (!o.live) t.appendChild(el("span", "tm", "test"));
      top.append(t, el("span", "", o.total != null ? nz(o.total) : ""));
      c.appendChild(top);
      c.appendChild(el("div", "meta", `${when(o.created)} · ${o.email}${o.phone ? " · " + o.phone : ""} · ${SHOP.regions[o.region] || o.region || ""}`));
      c.appendChild(el("div", "addr", addrText(o)));
      const row = el("div", "row");
      const lab = el("label", "chk"); lab.style.margin = "0"; const cb = el("input"); cb.type = "checkbox"; cb.checked = o.shipped; lab.append(cb, document.createTextNode("Shipped"));
      const note = el("input"); note.type = "text"; note.placeholder = "Note / tracking number"; note.value = o.note || "";
      const copy = el("button", "ghost", "Copy address"); copy.type = "button";
      copy.onclick = async () => { try { await navigator.clipboard.writeText(addrText(o)); copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy address"), 1500); } catch (_) { prompt("Address:", addrText(o)); } };
      cb.onchange = async () => { o.shipped = cb.checked; await api("/api/admin/orders/update", { id: o.id, shipped: cb.checked }).catch(() => {}); };
      note.onchange = async () => { o.note = note.value; await api("/api/admin/orders/update", { id: o.id, note: note.value }).catch(() => {}); };
      row.append(lab, note, copy); c.appendChild(row);
      list.appendChild(c);
    });
  }

  function downloadCsv() {
    const q = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const head = ["date", "name", "email", "phone", "print", "size", "qty", "total_nzd", "line1", "line2", "city", "region", "postcode", "country", "shipped", "note", "test"];
    const rows = ORDERS.map((o) => { const a = o.address || {}; return [o.created, o.name, o.email, o.phone, o.title, o.size, o.qty, o.total != null ? (o.total / 100).toFixed(2) : "", a.line1, a.line2, a.city, a.state, a.postal_code, a.country, o.shipped ? "yes" : "no", o.note, o.live ? "" : "test"].map(q).join(","); });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([head.join(",") + "\n" + rows.join("\n")], { type: "text/csv" }));
    a.download = "sbalzer-print-orders.csv"; a.click();
  }
})();
