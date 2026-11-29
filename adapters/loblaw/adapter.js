// SPDX-License-Identifier: AGPL-3.0-or-later
// The Loblaw banners (PC Express: Loblaws, No Frills, Your Independent
// Grocer, Provigo, Real Canadian Superstore, ...): in-store and online
// receipts, as `ilconto.receipts` version 1 receipts, one source for every
// banner (`pcexpress.ca`; ADR-1004).
//
// It reads the PC Express API (api.pcexpress.ca) with the headers the
// banner's own page sends it (capture_header: its bearer token and API key,
// and the app's own headers), GETs only. Receipts are kept exactly as Loblaw
// gives them: Il Conto flags those that don't add up. The order's `user`
// block and the store's contact and owner are never read into a receipt;
// Loblaw gives no payment details. Nothing here writes to Loblaw.

const API = "api.pcexpress.ca";
const BASE = `https://${API}/pcx-bff/api/v1/ecommerce/v2/loblaw/customers/historical-orders`;
// What the page sends the API, read from its own requests. Not `site-banner`:
// its value is the banner's name, which every receipt's merchant holds, and
// the runtime keeps every captured value out of outputs. The orders of all
// banners come in one list, so the adapter names the group's own.
const CAPTURED = ["authorization", "x-apikey", "business-user-agent", "x-application-type", "x-loblaw-tenant-id"];
const ID_PREFIX = "loblaw_";
const SIGN_IN = "sign in on your banner's site and open your orders page, then run it again";

// Each banner's name and site, by the name Loblaw gives the order (lower case).
const LOBLAWS = ["Loblaws", "www.loblaws.ca"];
const NO_FRILLS = ["No Frills", "www.nofrills.ca"];
const YIG = ["Your Independent Grocer", "www.yourindependentgrocer.ca"];
const RCSS = ["Real Canadian Superstore", "www.realcanadiansuperstore.ca"];
const BANNERS = {
  loblaw: LOBLAWS,
  loblaws: LOBLAWS,
  "no frills": NO_FRILLS,
  nofrills: NO_FRILLS,
  "your independent grocer": YIG,
  independent: YIG,
  provigo: ["Provigo", "www.provigo.ca"],
  "real canadian superstore": RCSS,
  superstore: RCSS,
  rcss: RCSS,
  zehrs: ["Zehrs", "www.zehrs.ca"],
  valumart: ["Valu-mart", "www.valumart.ca"],
  fortinos: ["Fortinos", "www.fortinos.ca"],
  maxi: ["Maxi", "www.maxi.ca"],
  "wholesale club": ["Wholesale Club", "www.wholesaleclub.ca"],
  wholesaleclub: ["Wholesale Club", "www.wholesaleclub.ca"],
  "independent city market": ["Independent City Market", "www.independentcitymarket.ca"],
  "atlantic superstore": ["Atlantic Superstore", "www.atlanticsuperstore.ca"],
  dominion: ["Dominion", "www.dominionstores.ca"],
};

const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (n) => (cents(n) / 100).toFixed(2);
const decimal = (n) => (n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n)) ? String(Number(n)) : null);
const words = (v) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).replace(/\s+/g, " ").trim());
const https = (v) => (typeof v === "string" && /^https:\/\//.test(v) ? v : null);
const GTIN = /^(\d{8}|\d{12,14})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function banner(name) {
  const key = String(name ?? "").toLowerCase().trim();
  return BANNERS[key] ?? [words(name)?.replace(/\b\w/g, (c) => c.toUpperCase()) ?? "Loblaw", null];
}

/** The date and time of instant `iso` in `timeZone` (else the browser's own). */
function localParts(iso, timeZone) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { date: String(iso ?? "").slice(0, 10), time: null };
  const options = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  let format;
  try {
    format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: timeZone ?? undefined });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", options);
  }
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function productUrl(link, site) {
  if (https(link)) return link;
  if (typeof link !== "string" || link === "" || site === null) return null;
  return `https://${site}${link.startsWith("/") ? "" : "/"}${link}`;
}

// Loblaw's units, by the forms its `baseUnit`, `sellingUnit` and
// `formattedDisplayUOM` take ("KG", "/kg", "$/100 g", "ea"): a weight's unit
// as the format has it and what one of Loblaw's makes of it, or a count.
const UNITS = {
  kg: { unit: "kg", per: 1, perUnit: true },
  kgm: { unit: "kg", per: 1, perUnit: true },
  kilogram: { unit: "kg", per: 1, perUnit: true },
  lb: { unit: "lb", per: 1, perUnit: true },
  pound: { unit: "lb", per: 1, perUnit: true },
  g: { unit: "kg", per: 1000, perUnit: false },
  gram: { unit: "kg", per: 1000, perUnit: false },
  "100g": { unit: "kg", per: 1000, perUnit: false },
  ea: { count: true },
  each: { count: true },
  unit: { count: true },
  pc: { count: true },
};
// A unit's name as the log may say it: short, letters, digits and the
// punctuation units have; anything else is "a unit it can't name".
const UNIT_NAME = /^[A-Za-z0-9 /$.%_-]{1,12}$/;

/** What Loblaw's unit `v` is, from UNITS; undefined when not one of its forms, null when none is given. */
function unitOf(v) {
  if (typeof v !== "string" || v.trim() === "") return null;
  const key = v.toLowerCase().replace(/\s+/g, "").replace(/^\$?(\/|per)?/, "").replace(/s$/, "");
  return UNITS[key];
}

/**
 * A weighed line's quantity and unit for weight `w`: in the first of
 * Loblaw's `baseUnit`, `sellingUnit` and `formattedDisplayUOM` that is a
 * weight; kilograms and pounds as they are, grams (or a price per 100 g) as
 * kilograms, without the unit price (whether Loblaw's is then per gram or
 * per 100 g isn't known). Null when none of them is a weight: the line is a
 * count. Units it doesn't know go in `unknown`, by name.
 */
function weighed(w, p, e, unknown) {
  const given = [p.baseUnit, p.sellingUnit, e.formattedDisplayUOM];
  for (const [i, v] of given.entries()) {
    const known = unitOf(v);
    if (known === undefined && i < 2) unknown.add(UNIT_NAME.test(v.trim()) ? v.trim() : "a unit it can't name");
    if (known?.unit) return { quantity: Number((w / known.per).toFixed(6)), unit: known.unit, perUnit: known.perUnit };
  }
  return null;
}

/**
 * A count line's quantity: Loblaw's own when it is a number other than 0;
 * when it is 0 (or none) with an amount, the amount over the unit price when
 * that is within 0.5% of a whole number; else unknown (null), never 0.
 */
function counted(e, full) {
  const given = decimal(e.quantity);
  if (given !== null && given !== "0") return { quantity: given, from: "given" };
  if (cents(full) === 0) return { quantity: null, from: "given" };
  const ratio = Number(full) / Number(e.unitPrice);
  const whole = Math.round(ratio);
  if (Number.isFinite(ratio) && whole !== 0 && Math.abs(ratio - whole) <= Math.abs(whole) * 0.005) return { quantity: String(whole), from: "worked out" };
  return { quantity: null, from: "unknown" };
}

/**
 * What entry `e` is called, from the order's own item data: the product's
 * name, else the entry's, else its brand and size, else its article number;
 * null when Loblaw gives none of them.
 */
function nameOf(e, p) {
  const named = [p.productName, p.name, e.productName, e.name, e.description].map(words).find((w) => w !== null);
  if (named !== undefined) return { name: named, from: "name" };
  const described = words([p.brand, p.productTitleSizeDetail].map(words).filter(Boolean).join(" "));
  if (described !== null) return { name: described, from: "brand" };
  const article = words(p.articleNumber);
  return article === null ? null : { name: `Item ${article}`, from: "article" };
}

/**
 * The lines of one entry: the item, then its discount, deposit and
 * environmental fee. An item Loblaw lists with nothing bought and nothing
 * charged (ordered, not supplied) is `cancelled`, the format's way, so it
 * counts for nothing. What it couldn't say as Loblaw has it goes in `odd`.
 */
function entryLines(e, lines, site, odd, sums) {
  const p = e.product ?? {};
  const weighted = Boolean(p.weighted || p.isWeighted);
  const full = e.totalPriceWithoutDiscount ?? e.totalPrice;
  const weight = weighted && Number(e.weight) ? weighed(Number(e.weight), p, e, odd.units) : null;
  const gtins = Array.isArray(p.upcs) ? p.upcs.map(String).filter((g) => GTIN.test(g)).slice(0, 20) : [];
  const named = nameOf(e, p);
  const name = named?.from === "name" ? named.name : null;
  if (named === null) odd.unnamed++;
  else if (named.from !== "name") odd.described++;
  const cancelled = decimal(e.quantity) === "0" && !weight && cents(e.totalPrice) === 0 && cents(full) === 0;
  if (cancelled) odd.cancelled++;
  const count = cancelled || weight ? null : counted(e, full);
  if (count?.from === "worked out") odd.workedOut++;
  if (count?.from === "unknown") odd.unknown++;
  // Never a quantity of 0 for a line with an amount (a weight too small to write).
  const quantity = cancelled ? null : weight ? decimal(weight.quantity) : count.quantity;
  if (quantity === "0") odd.unknown++;
  const item = lines.length + 1;
  const extra = (kind, amount, what) => ({
    line_no: lines.length + 1,
    kind,
    item_code: kind === "discount" ? words(p.articleNumber) : null,
    description: `${named?.name ?? "item"} ${what}`,
    amount: money(amount / 100),
    tax_codes: [],
    ...(kind === "discount" ? { applies_to: item } : {}),
  });
  lines.push({
    line_no: item,
    kind: cents(e.totalPrice) < 0 ? "return" : "item",
    item_code: words(p.articleNumber),
    gtin: gtins[0] ?? null,
    description: named?.name ?? `Item without a name on ${(site ?? API).replace(/^(www|api)\./, "")}`,
    quantity: quantity === "0" ? null : quantity,
    unit: weight?.unit ?? null,
    unit_price: e.unitPrice === null || e.unitPrice === undefined || weight?.perUnit === false ? null : money(e.unitPrice),
    amount: money(full),
    tax_codes: [],
    ...(cancelled ? { status: "cancelled" } : {}),
    product: {
      name,
      brand: words(p.brand),
      size: words(p.productTitleSizeDetail),
      gtins,
      image_url: https(p.primaryImage),
      url: productUrl(p.link, site),
      weighted,
    },
  });
  const off = cents(e.totalPrice) - cents(full);
  if (off) lines.push(extra("discount", off, "discount"));
  const deposit = cents(e.depositFee1) + cents(e.depositFee2);
  if (deposit) lines.push(extra("deposit", deposit, "deposit"));
  const eco = cents(e.totalEcologyFee || e.ecologyFee);
  if (eco) lines.push(extra("fee", eco, "environmental fee"));
  sums.discount += off;
  sums.deposit += deposit;
  sums.eco += eco;
}

// The order's own amounts outside its entries (ADR-1004, amended 2026-11-29):
// a discount or offer on the whole order, a bag fee, deposits and
// environmental fees counted at order level, service fees, rounding. Each a
// line of its own from the first of its fields the order has with an amount
// (a number, a number's text, or `{ value }`); a discount negative. A total
// over the whole order (`of`) is written less what the entries' own lines
// already hold. Which of these names Loblaw fills is unverified: a receipt
// still short of its subtotal names its order's fields in the log.
const ORDER_LINES = [
  { kind: "discount", of: null, description: "Order discount", fields: ["orderDiscounts", "orderDiscount", "totalOrderDiscount", "orderLevelDiscount"] },
  { kind: "discount", of: null, description: "Multi-buy offers", fields: ["multiBuyDiscount", "multiBuyDiscounts", "multiBuySavings", "totalMultiBuyDiscount"] },
  { kind: "discount", of: null, description: "Promotions", fields: ["promotionDiscount", "promotionDiscounts", "promotionsDiscount", "totalPromotionDiscount"] },
  { kind: "discount", of: "discount", description: "Order discount", fields: ["totalDiscounts", "totalDiscount", "totalSavings"] },
  { kind: "fee", of: null, description: "Bag fee", fields: ["bagFee", "bagFees", "bagCharge", "totalBagFee"] },
  { kind: "deposit", of: "deposit", description: "Deposits", fields: ["totalDepositFee", "totalDepositFees", "totalDeposit", "depositFee"] },
  { kind: "fee", of: "eco", description: "Environmental fees", fields: ["totalEcologyFee", "ecologyFee", "totalEnvironmentalFee", "environmentalFee"] },
  { kind: "fee", of: null, description: "Service fee", fields: ["serviceFee"] },
  { kind: "fee", of: null, description: "Pickup fee", fields: ["pickupFee"] },
  { kind: "fee", of: null, description: "Delivery fee", fields: ["deliveryFee", "deliveryCost"] },
  { kind: "fee", of: null, description: "Rounding", fields: ["roundingAmount", "rounding", "cashRounding"], signed: true },
];

/** An amount as Loblaw may give one: a number, its text, or `{ value }`; null otherwise. */
function amountOf(v) {
  const n = v !== null && typeof v === "object" ? v.value : v;
  if (typeof n === "number") return Number.isFinite(n) ? n : null;
  return typeof n === "string" && n.trim() !== "" && Number.isFinite(Number(n)) ? Number(n) : null;
}

// A field's name as the log may say it; anything else is "a field it can't name".
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const fieldNames = (keys, into) => {
  for (const k of keys) into.add(FIELD_NAME.test(k) ? k : "a field it can't name");
};

/**
 * The order's own lines (ORDER_LINES) after its entries' `lines`, which
 * `sums` adds up by kind. Of the amounts its fields give, those that bring
 * the lines nearest Loblaw's subtotal without passing it (the most of them
 * when several do as well); none when no choice brings them nearer. An
 * amount that would pass it (a field holding what an entry already says, or
 * something else) isn't written. Never a balancing line: what no field
 * holds stays a gap, for Il Conto to show.
 */
function orderLines(d, lines, sums, odd) {
  const subtotal = amountOf(d.subTotal);
  const gap = cents(subtotal) - lines.reduce((sum, l) => sum + cents(l.amount), 0);
  if (subtotal === null || gap === 0) return;
  const found = [];
  for (const o of ORDER_LINES) {
    const field = o.fields.find((f) => cents(amountOf(d[f])) !== 0);
    if (field === undefined) continue;
    const given = cents(amountOf(d[field]));
    const whole = o.kind === "discount" ? -Math.abs(given) : o.signed ? given : Math.abs(given);
    // A total over the order, less the entries' own and the order's other discounts.
    const less = o.of === "discount" ? sums.discount + found.filter((f) => f.kind === "discount").reduce((t, f) => t + f.amount, 0) : sums[o.of] ?? 0;
    if (whole - less !== 0) found.push({ ...o, field, amount: whole - less });
  }
  let best = { left: gap, chosen: [] };
  for (let mask = 1; mask < 2 ** found.length; mask++) {
    const chosen = found.filter((_, i) => mask & (2 ** i));
    const left = gap - chosen.reduce((t, f) => t + f.amount, 0);
    if (left !== 0 && Math.sign(left) !== Math.sign(gap)) continue;
    if (Math.abs(left) >= Math.abs(gap)) continue;
    if (Math.abs(left) < Math.abs(best.left) || (Math.abs(left) === Math.abs(best.left) && chosen.length > best.chosen.length)) best = { left, chosen };
  }
  for (const o of best.chosen) {
    lines.push({ line_no: lines.length + 1, kind: o.kind, item_code: null, description: o.description, amount: money(o.amount / 100), tax_codes: [] });
    odd.orderLines++;
    odd.orderFields.add(o.field);
  }
}

/**
 * The receipt of list item `item` and its details `d`, its entries' lines
 * then the order's own; null without a date or lines, "cancelled" when
 * every item was cancelled and nothing charged. Its odd lines are counted in `odd`.
 */
function receiptOf(item, d, odd) {
  const loc = d.booking?.pickupLocation ?? {};
  const { date, time } = localParts(item.placed, typeof loc.timeZone === "string" ? loc.timeZone : null);
  const [merchant, site] = banner(d.bannerName ?? item.bannerName);
  const lines = [];
  const sums = { discount: 0, deposit: 0, eco: 0 };
  const entries = Array.isArray(d.entries) ? d.entries : [];
  const before = { unnamed: odd.unnamed, described: odd.described, cancelled: odd.cancelled };
  for (const e of entries) entryLines(e, lines, site, odd, sums);
  if (!DATE.test(date) || lines.length === 0) return null;
  const total = d.totalPriceWithTax ?? item.total;
  // Nothing bought: every item cancelled, nothing charged. No receipt, and
  // its lines aren't counted in the log's.
  if (lines.every((l) => l.status === "cancelled") && cents(total) === 0) {
    Object.assign(odd, before);
    return "cancelled";
  }
  orderLines(d, lines, sums, odd);
  if (lines.reduce((sum, l) => sum + cents(l.amount), 0) !== cents(d.subTotal)) {
    odd.gaps++;
    fieldNames(Object.keys(d), odd.gapOrder);
    for (const e of entries) if (e !== null && typeof e === "object") fieldNames(Object.keys(e), odd.gapEntries);
  }
  return {
    // The content script's id (`loblaw_<order id>`), which Il Conto already
    // holds the user's receipts by (ADR-1004, decision 4, amended 2026-11-29).
    id: `${ID_PREFIX}${item.id}`,
    kind: /online/i.test(item.orderType || d.orderType || "") ? "online" : "in_store",
    date,
    time,
    merchant,
    store_id: words(loc.storeId),
    store_name: words(loc.name) ?? words(item.store),
    store_address: words(loc.address?.formattedAddress),
    currency: "CAD",
    lines,
    subtotal: money(d.subTotal),
    taxes: cents(d.totalTax) ? [{ code: null, label: "tax", rate: null, amount: money(d.totalTax) }] : [],
    total: money(total),
    amount_charged: null,
    tenders: [],
    return_of: null,
    url: null,
  };
}

/** Whether `receipt` adds up as the format says (kept as Loblaw gives it either way). */
function addsUp(receipt) {
  const lines = receipt.lines.reduce((sum, l) => sum + cents(l.amount), 0);
  const taxes = receipt.taxes.reduce((sum, t) => sum + cents(t.amount), 0);
  return lines === cents(receipt.subtotal) && cents(receipt.subtotal) + taxes === cents(receipt.total);
}

/** `ymd` moved by `days`. */
function shifted(ymd, days) {
  const at = new Date(`${ymd}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

defineAdapter(async (ctx) => {
  const headers = { accept: "application/json, text/plain, */*", "accept-language": "en", "site-banner": "loblaw" };
  for (const name of CAPTURED) {
    const value = await ctx.headers.captured(name, API);
    if (value !== null) headers[name] = value;
  }
  // Which of its headers the page's requests to the API carried, and which
  // not: by name only, never a value.
  const seen = CAPTURED.filter((name) => headers[name] !== undefined);
  const missing = CAPTURED.filter((name) => headers[name] === undefined);
  if (headers.authorization === undefined) {
    const sent = seen.length === 0 ? `nor any of ${missing.slice(1).join(", ")}` : `only ${seen.join(", ")}`;
    ctx.status("signed_out", { reason: `Loblaw: the page hasn't called its API yet (no authorization header on its requests to ${API}, ${sent}): ${SIGN_IN}` });
    return;
  }
  if (missing.length > 0) ctx.log(`Loblaw: the page's requests to ${API} didn't carry ${missing.join(", ")}: asked without them`);

  /** A GET of the API: `{ json }` (undefined when not JSON), `{ status }` when refused or failed. */
  async function get(url) {
    const response = await ctx.fetch(url, { headers });
    if (!response.ok) return { status: response.status };
    try {
      return { status: response.status, json: response.json() };
    } catch {
      return { status: response.status, json: undefined };
    }
  }
  const refused = (status) => status === 401 || status === 403;

  const list = await get(BASE);
  if (refused(list.status)) {
    ctx.status("signed_out", { reason: `Loblaw refused the session: ${SIGN_IN}` });
    return;
  }
  const orders = list.json?.orderHistory;
  if (!Array.isArray(orders)) {
    ctx.status(list.status === 200 ? "site_changed" : "failed", { reason: `Loblaw's receipts list changed or failed (HTTP ${list.status})` });
    return;
  }
  // The list's date is the instant, the receipt's the store's day: a day either side.
  const after = ctx.since === undefined ? null : shifted(ctx.since, -1);
  const wanted = orders.filter((o) => o && o.id !== undefined && o.id !== null && ID_PREFIX.length + String(o.id).length <= 100
    && (after === null || String(o.placed ?? "").slice(0, 10) >= after));

  const receipts = [];
  let missed = 0;
  let uneven = 0;
  // Lines without a name (described from their brand, size or article
  // number, or said to have none), items not supplied, quantities Loblaw
  // gives as 0 and units it doesn't know, counted (units named) for the log,
  // never a value.
  // Order-level lines written (by their fields' names), orders cancelled
  // whole, and the fields of orders whose lines still don't reach their
  // subtotal (names only).
  const odd = {
    unnamed: 0, described: 0, cancelled: 0, workedOut: 0, unknown: 0, units: new Set(),
    orderLines: 0, orderFields: new Set(), cancelledOrders: 0, gaps: 0, gapOrder: new Set(), gapEntries: new Set(),
  };
  for (const [i, order] of wanted.entries()) {
    ctx.progress({ message: "Loblaw: receipts", done: i, total: wanted.length });
    const detail = await get(`${BASE}/${encodeURIComponent(String(order.id))}`);
    if (refused(detail.status)) {
      ctx.status("signed_out", { reason: `Loblaw refused the session: ${SIGN_IN}` });
      return;
    }
    const d = detail.json?.orderDetails;
    const receipt = d ? receiptOf(order, d, odd) : null;
    if (receipt === null) {
      missed++;
      ctx.log(`Loblaw: receipt ${i + 1} of ${wanted.length} couldn't be read (HTTP ${detail.status}): left out`);
      continue;
    }
    if (receipt === "cancelled") {
      odd.cancelledOrders++;
      continue;
    }
    if (!addsUp(receipt)) uneven++;
    if (ctx.since === undefined || receipt.date >= ctx.since) receipts.push(receipt);
  }
  ctx.progress({ message: "Loblaw: receipts", done: wanted.length, total: wanted.length });
  if (uneven) ctx.log(`Loblaw: ${uneven} of ${wanted.length} receipts don't add up as printed; kept as Loblaw gives them, for Il Conto to flag`);
  if (odd.unnamed) ctx.log(`Loblaw: ${odd.unnamed} lines have no name, code or size in Loblaw's order: described as an item without a name`);
  if (odd.described) ctx.log(`Loblaw: ${odd.described} lines have no name in Loblaw's order: described by their brand and size, or their article number`);
  if (odd.cancelled) ctx.log(`Loblaw: ${odd.cancelled} items were listed with nothing bought and nothing charged: written as cancelled`);
  if (odd.workedOut) ctx.log(`Loblaw: ${odd.workedOut} lines have a quantity of 0 or none in Loblaw's order: their quantity worked out from the amount and unit price`);
  if (odd.unknown) ctx.log(`Loblaw: ${odd.unknown} lines have no quantity Loblaw gives or the amount and unit price give: written without a quantity`);
  if (odd.orderLines) ctx.log(`Loblaw: ${odd.orderLines} order-level discounts and fees written as lines of their own, from ${[...odd.orderFields].sort().join(", ")}`);
  if (odd.gaps) ctx.log(`Loblaw: ${odd.gaps} receipts' lines don't reach Loblaw's subtotal, the gap left for Il Conto to show; their orders' fields: ${[...odd.gapOrder].sort().join(", ")}; their entries' fields: ${[...odd.gapEntries].sort().join(", ")}`);
  if (odd.cancelledOrders) ctx.log(`Loblaw: ${odd.cancelledOrders} orders had every item cancelled and nothing charged: left out`);
  if (odd.units.size) ctx.log(`Loblaw: weighed lines in units the adapter doesn't know (${[...odd.units].sort().join(", ")}): read by their other units, else as counts`);
  receipts.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${wanted.length} Loblaw receipts couldn't be read` });
});
