// SPDX-License-Identifier: AGPL-3.0-or-later
// The Loblaw banners (PC Express: Loblaws, No Frills, Your Independent
// Grocer, Provigo, Real Canadian Superstore, ...): in-store and online
// receipts, as `ilconto.receipts` version 1 receipts, one source for every
// banner (`pcexpress.ca`; ADR-1004).
//
// It reads the PC Express API (api.pcexpress.ca) with the headers the
// banner's own page sends it (capture_header: its bearer token and API key,
// and the app's own headers), GETs only: its orders, and its products for
// their barcodes, which the orders lack (1.0.12, `barcodes` below). Receipts are kept exactly as Loblaw
// gives them: Il Conto flags those that don't add up. The order's `user`
// block, its payment and gift card details and the store's contact and owner
// are never read into a receipt; of how it was paid, only the PC Optimum
// points and gift cards' amounts. Nothing here writes to Loblaw.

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

/** An amount as Loblaw may give one: a number, its text, or `{ value }`; null otherwise. */
function amountOf(v) {
  const n = v !== null && typeof v === "object" ? v.value : v;
  if (typeof n === "number") return Number.isFinite(n) ? n : null;
  return typeof n === "string" && n.trim() !== "" && Number.isFinite(Number(n)) ? Number(n) : null;
}

/** Text Loblaw gives as a string (or a number), cut to `max` characters; null otherwise. */
function text(v, max) {
  return typeof v === "string" || typeof v === "number" ? words(v)?.slice(0, max) ?? null : null;
}

// An entry's fees beside its item's amount, each a line of its own (the
// run log of 2026-11-29 names them): deposits, the environmental fee (the
// entry's total, else its fee), and the carbon, electronic, hazardous and
// sugar fees.
const ENTRY_FEES = [
  { kind: "deposit", what: "deposit", amount: (e) => cents(amountOf(e.depositFee1)) + cents(amountOf(e.depositFee2)) },
  { kind: "fee", what: "environmental fee", amount: (e) => cents(amountOf(e.totalEcologyFee)) || cents(amountOf(e.ecologyFee)) },
  { kind: "fee", what: "carbon fee", amount: (e) => cents(amountOf(e.carbonFee)) },
  { kind: "fee", what: "electronic fee", amount: (e) => cents(amountOf(e.electronicFee)) },
  { kind: "fee", what: "hazardous fee", amount: (e) => cents(amountOf(e.hazardousFee)) },
  { kind: "fee", what: "sugar fee", amount: (e) => cents(amountOf(e.sugarFee)) },
];

/**
 * What entry `e` came to before its price was reduced, in cents, and how
 * Loblaw says so: its `totalPriceWithoutDiscount` when that differs from
 * its `totalPrice` (a discount on the entry); else its `originalTotalPrice`
 * when further from 0 than `totalPrice` (a reduced price); else, for a
 * count Loblaw gives, its quantity times `unitPrice` when the price it was
 * sold at each (`activePrice`, else `dynamicPrice`) is below `unitPrice`
 * and the quantity times that is what it was charged. Else `totalPrice`,
 * not reduced.
 */
function before(e, weighted) {
  const paid = cents(amountOf(e.totalPrice));
  const without = amountOf(e.totalPriceWithoutDiscount);
  if (without !== null && cents(without) !== paid) return { full: cents(without), how: "discount" };
  const original = cents(amountOf(e.originalTotalPrice));
  if (paid !== 0 && Math.sign(original) === Math.sign(paid) && Math.abs(original) > Math.abs(paid)) return { full: original, how: "price reduction" };
  const quantity = amountOf(e.quantity);
  const unit = amountOf(e.unitPrice);
  const sold = [amountOf(e.activePrice), amountOf(e.dynamicPrice)].find((p) => p !== null && p > 0 && unit !== null && p < unit);
  if (!weighted && quantity && sold !== undefined && Math.abs(cents(quantity * sold) - paid) <= 1) return { full: cents(quantity * unit), how: "price reduction" };
  return { full: paid, how: null };
}

/**
 * The lines of one entry: the item (at what it came to before its price was
 * reduced, its department Loblaw's aisle), then its discount or price
 * reduction, deposit and fees (ENTRY_FEES). An item Loblaw lists with
 * nothing bought and nothing charged (ordered, not supplied) is
 * `cancelled`, the format's way, so it counts for nothing. What it couldn't
 * say as Loblaw has it goes in `odd`; `sums` adds up its discounts.
 */
function entryLines(e, lines, site, odd, sums) {
  const p = e.product ?? {};
  const weighted = Boolean(p.weighted || p.isWeighted);
  const listed = e.totalPriceWithoutDiscount ?? e.totalPrice;
  const { full, how } = before(e, weighted);
  const weight = weighted && Number(e.weight) ? weighed(Number(e.weight), p, e, odd.units) : null;
  // A store's own number (restricted circulation) is no product's barcode: never sent as one.
  const gtins = Array.isArray(p.upcs) ? p.upcs.map(String).filter((g) => GTIN.test(g) && !restricted(g.padStart(14, "0"))).slice(0, 20) : [];
  const named = nameOf(e, p);
  const name = named?.from === "name" ? named.name : null;
  if (named === null) odd.unnamed++;
  else if (named.from !== "name") odd.described++;
  const cancelled = decimal(e.quantity) === "0" && !weight && cents(e.totalPrice) === 0 && full === 0;
  if (cancelled) odd.cancelled++;
  const count = cancelled || weight ? null : counted(e, listed);
  if (count?.from === "worked out") odd.workedOut++;
  if (count?.from === "unknown") odd.unknown++;
  // Never a quantity of 0 for a line with an amount (a weight too small to write).
  const quantity = cancelled ? null : weight ? decimal(weight.quantity) : count.quantity;
  if (quantity === "0") odd.unknown++;
  const item = lines.length + 1;
  const department = text(e.aisleName, 50) ?? text(e.aisleCategoryCode, 50);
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
    amount: money(full / 100),
    ...(department === null ? {} : { department }),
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
  const off = cents(e.totalPrice) - full;
  if (off) {
    lines.push(extra("discount", off, how));
    odd.reduced[how]++;
  }
  sums.discount += off;
  if (how === "discount") sums.promotions += off;
  for (const fee of ENTRY_FEES) {
    const amount = fee.amount(e);
    if (amount) lines.push(extra(fee.kind, amount, fee.what));
  }
}

// The order's own amounts outside its entries (ADR-1004, "Loblaw's
// order-level amounts", the names verified from the run log of 2026-11-29):
// `totalDiscounts`, every discount on the order, the entries' own among
// them, written less what the entries' lines already hold; and each of
// `appliedVouchers`, a discount line by its name. Loblaw's order has no bag,
// deposit, service or delivery fee, nor rounding, of its own.
const MOST_VOUCHERS = 8;

/**
 * The order's vouchers (`appliedVouchers`), each `{ description, amount }`
 * in cents, negative: the amount the voucher took off (`appliedValue`), else
 * its value when that is an amount (`absolute` not false: SAP Commerce's
 * vouchers, which Loblaw's platform is, give a percentage's as its value).
 * Never its code.
 */
function vouchersOf(d) {
  const vouchers = Array.isArray(d.appliedVouchers) ? d.appliedVouchers.slice(0, MOST_VOUCHERS) : [];
  const found = [];
  for (const v of vouchers) {
    const object = v !== null && typeof v === "object";
    const given = object ? amountOf(v.appliedValue) ?? (v.absolute === false ? null : amountOf(v.value)) : amountOf(v);
    const name = object ? text(v.name, 400) ?? text(v.description, 400) : null;
    if (cents(given)) found.push({ description: name === null ? "Voucher" : `Voucher: ${name}`, amount: -Math.abs(cents(given)), field: "appliedVouchers" });
  }
  return found;
}

// A field's name as the log may say it; anything else is "a field it can't name".
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const fieldNames = (keys, into) => {
  for (const k of keys) into.add(FIELD_NAME.test(k) ? k : "a field it can't name");
};

// What the log may say of an order's shapes (gapShape): names of letters
// only, so the line holds no digit but its ratio and percentage.
const SHAPE_NAME = /^[A-Za-z][A-Za-z_]{0,40}$/;
const shapeName = (k) => (SHAPE_NAME.test(k) ? k : "a field it can't name");
const keysOf = (v) => [...new Set(Object.keys(v).map(shapeName))].sort().join(", ");

/**
 * What `v` is, never its value: absent, null, its type, an object and its
 * keys, an array (and, unless `inner`, its first element's shape).
 */
function shapeOf(v, inner = false) {
  if (v === undefined) return "absent";
  if (v === null) return "null";
  if (Array.isArray(v)) return inner ? "array" : v.length === 0 ? "empty array" : `array of ${shapeOf(v[0], true)}`;
  if (typeof v === "object") return `object {${keysOf(v)}}`;
  return typeof v;
}

const SHAPE_FEES = ["carbonFee", "electronicFee", "hazardousFee", "sugarFee"];
const SHAPE_ENTRY_FIELDS = ["promoSavingsBadgesForCartEntry", "originalTotalPrice", "activePrice", "dynamicPrice"];
const near = (a, b) => (Math.abs(a - b) <= 1 ? "yes" : Math.abs(a + b) <= 1 ? "yes (negated)" : "no");

/**
 * What the run's log says of order `d` whose `lines` don't reach its subtotal
 * (the run of 1.0.6: 8 of 307): its gap as a share of the subtotal, and its
 * shape, types, keys, yes or no and a ratio to 2 decimals, never a value,
 * name, code or id. gapSummary puts every such order in one line.
 */
function gapShape(d, entries, lines) {
  const subtotal = cents(amountOf(d.subTotal));
  const gap = subtotal - lines.reduce((sum, l) => sum + cents(l.amount), 0);
  const side = gap > 0 ? "short" : "over";
  const share = subtotal === 0 ? "against a subtotal of zero" : `${side} ${Math.round((Math.abs(gap) / Math.abs(subtotal)) * 100)}%`;
  const points = amountOf(d.totalPointsToRedeem);
  const total = amountOf(d.totalPriceWithTax);
  const ratio = points === null || total === null || total === 0 ? "no ratio to totalPriceWithTax" : `${(points / total).toFixed(2)} times totalPriceWithTax`;
  const voucher = (Array.isArray(d.appliedVouchers) ? d.appliedVouchers : []).find((v) => v !== null && typeof v === "object" && !Array.isArray(v));
  const vouchers = voucher === undefined
    ? `appliedVouchers ${shapeOf(d.appliedVouchers)}`
    : `a voucher's fields: ${[...new Set(Object.keys(voucher).map((k) => `${shapeName(k)} ${shapeOf(voucher[k], true)}`))].sort().join(", ") || "none"}`;
  const objects = entries.filter((e) => e !== null && typeof e === "object");
  const fees = [];
  for (const e of objects) {
    const quantity = amountOf(e.quantity);
    for (const name of SHAPE_FEES) {
      const fee = cents(amountOf(e[name]));
      if (!fee) continue;
      const whole = !(quantity > 0 && Number.isInteger(quantity)) ? "no quantity" : fee % quantity !== 0 ? "no" : quantity === 1 ? "yes (one item)" : "yes";
      fees.push(`${name} ${whole}`);
    }
  }
  const off = subtotal - objects.reduce((t, e) => t + cents(amountOf(e.totalPrice)), 0);
  const entryFees = objects.reduce((t, e) => t + ENTRY_FEES.reduce((f, fee) => f + fee.amount(e), 0), 0);
  const discounts = objects.reduce((t, e) => {
    const without = amountOf(e.totalPriceWithoutDiscount);
    return without === null ? t : t + cents(without) - cents(amountOf(e.totalPrice));
  }, 0);
  const checks = [["totalDiscounts", cents(amountOf(d.totalDiscounts))], ["the entries' fees", entryFees], ["their totalPriceWithoutDiscount less totalPrice", discounts]].map(([what, v]) => [what, near(off, v)]);
  const sums = `${checks.map(([what, is]) => `${what} ${is}`).join(", ")}${checks.every(([, is]) => is === "no") ? " (none of them)" : ""}`;
  const entryShapes = SHAPE_ENTRY_FIELDS.map((f) => `${f} ${[...new Set(objects.map((e) => shapeOf(e[f])))].sort().join(" or ") || "absent"}`);
  const shape = [
    `totalPointsToRedeem ${shapeOf(d.totalPointsToRedeem)}, ${ratio}`,
    vouchers,
    `fees over their entry's quantity in whole cents: ${fees.join(", ") || "no carbon, electronic, hazardous or sugar fee"}`,
    `subTotal less the entries' totalPrice, within a cent, is ${sums}`,
    `order fields: ${["totalDiscounts", "taxSavings", "taxEntries"].map((f) => `${f} ${shapeOf(d[f])}`).join(", ")}`,
    `entry fields: ${entryShapes.join(", ")}`,
  ].join("; ");
  return { share, shape };
}

/**
 * One log line for the run's `gaps` (gapShape): how many, their shares as a
 * list, the shape most of them have (the first seen of a tie), and the
 * others' only where they differ from it.
 */
function gapSummary(gaps) {
  const counts = new Map();
  for (const { shape } of gaps) counts.set(shape, (counts.get(shape) ?? 0) + 1);
  const [common, most] = [...counts].reduce((best, kv) => (kv[1] > best[1] ? kv : best));
  const n = gaps.length;
  const others = [...counts].filter(([shape]) => shape !== common).map(([shape, k]) => `; ${k} of ${n} instead: [${shape}]`);
  return `Loblaw: the ${n} receipts short of or over their subtotal, by shares of it: ${gaps.map((g) => g.share).join(", ")}; their shape${others.length ? ` (${most} of ${n})` : ""}: [${common}]${others.join("")}`;
}

/**
 * The order's own discount lines after its entries' `lines`, whose
 * discounts `sums` adds up. The order discount is `totalDiscounts` less the
 * entries' own discounts (all of them, or only those Loblaw gives as
 * `totalPriceWithoutDiscount`: whether its total counts a reduced price
 * isn't known), and less the vouchers written beside it when it counts them
 * too. Of those choices, the one that brings the lines nearest Loblaw's
 * subtotal without passing it (the most lines when several do as well);
 * none when no choice brings them nearer. Never a balancing line: what no
 * field holds stays a gap, for Il Conto to show.
 */
function orderLines(d, lines, sums, odd) {
  const subtotal = amountOf(d.subTotal);
  const gap = cents(subtotal) - lines.reduce((sum, l) => sum + cents(l.amount), 0);
  if (subtotal === null || gap === 0) return;
  const vouchers = vouchersOf(d);
  const total = -Math.abs(cents(amountOf(d.totalDiscounts)));
  const bases = total === 0 ? [] : [...new Set([total - sums.discount, total - sums.promotions])];
  let best = { left: gap, chosen: [] };
  for (let mask = 0; mask < 2 ** vouchers.length; mask++) {
    const these = vouchers.filter((_, i) => mask & (2 ** i));
    const counted = these.reduce((t, v) => t + v.amount, 0);
    const options = [null, ...bases, ...(these.length ? bases.map((b) => b - counted) : [])].filter((o) => o === null || o < 0);
    for (const o of options) {
      const chosen = [...(o === null ? [] : [{ description: "Order discount", amount: o, field: "totalDiscounts" }]), ...these];
      const left = gap - chosen.reduce((t, f) => t + f.amount, 0);
      if (left !== 0 && Math.sign(left) !== Math.sign(gap)) continue;
      if (Math.abs(left) >= Math.abs(gap)) continue;
      if (Math.abs(left) < Math.abs(best.left) || (Math.abs(left) === Math.abs(best.left) && chosen.length > best.chosen.length)) best = { left, chosen };
    }
  }
  for (const o of best.chosen) {
    lines.push({ line_no: lines.length + 1, kind: "discount", item_code: null, description: o.description, amount: money(o.amount / 100), tax_codes: [] });
    odd.orderLines++;
    odd.orderFields.add(o.field);
  }
}

// PC Optimum points redeem in steps of 10,000 points for $10 (1,000 points a dollar).
const POINTS_STEP = 10000;
const POINTS_PER_DOLLAR = 1000;

/**
 * How the order of total `total` (cents) was paid, as far as Loblaw says:
 * its PC Optimum points (`totalPointsToRedeem`) and gift cards
 * (`totalGiftCardAmount`), each a tender of the format (points a voucher,
 * Il Conto taking both off what the card was charged); `amount_charged`
 * the rest. Points are read as points when a whole number of Loblaw's
 * steps, else as dollars when a whole number of $10 within the total, else
 * not at all (counted in `odd`); a tender that would pass what is left of
 * the total isn't written either. None for a total of 0 or a refund.
 * Loblaw's `taxSavings` is no tender: its `totalTax` is what was charged.
 */
function tendersOf(d, total, odd) {
  let left = total;
  const tenders = [];
  if (left <= 0) return { tenders, charged: null };
  const points = amountOf(d.totalPointsToRedeem);
  if (points !== null && points > 0) {
    const dollars = Number.isInteger(points / POINTS_STEP) ? cents(points / POINTS_PER_DOLLAR) : cents(points) % 1000 === 0 ? cents(points) : null;
    if (dollars !== null && dollars <= left) {
      tenders.push({ method: "voucher", card_brand: "PC Optimum points", card_last4: null, amount: money(dollars / 100) });
      left -= dollars;
    } else odd.unreadTenders++;
  }
  const gift = cents(amountOf(d.totalGiftCardAmount));
  if (gift > 0 && gift <= left) {
    tenders.push({ method: "gift_card", card_brand: null, card_last4: null, amount: money(gift / 100) });
    left -= gift;
  } else if (gift > 0) odd.unreadTenders++;
  if (tenders.length) odd.tendered++;
  return { tenders, charged: tenders.length ? money(left / 100) : null };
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
  const sums = { discount: 0, promotions: 0 };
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
    for (const v of Array.isArray(d.appliedVouchers) ? d.appliedVouchers : []) if (v !== null && typeof v === "object") fieldNames(Object.keys(v), odd.gapVouchers);
    odd.gapShapes.push(gapShape(d, entries, lines));
  }
  const { tenders, charged } = tendersOf(d, cents(total), odd);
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
    amount_charged: charged,
    tenders,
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

// Barcodes (1.0.12, ADR-1003 "Loblaw's barcodes"). The orders hold none, but
// the product API does: `GET /pcx-bff/api/v1/products/<article>_<unit>`, with
// the order calls' headers and the query the page sends (the day as DDMMYYYY,
// the order's store and banner; without it the API answers 400), answers its
// top-level `gtin`, a GTIN-14; 404 for a product no longer sold. The article
// number takes its unit: the order's own when it gives one, else `_EA`,
// then `_KG` (the operator's checks of 2026-12-27). A produce code comes as nine zeros, its 4-digit PLU and a last
// digit (00000000040113: not GS1's check digit, which would be 2), sent as
// the line's `plu`; any other code only with a right check digit. Only a
// PLU Il Conto takes (3000 to 4999, its item-codes crate's range) is sent:
// one outside it would hold the whole receipt as `not_a_plu`. A code GS1
// keeps for restricted circulation (a store's own, a coupon's: `restricted`)
// is none either (1.0.14): PC Express gives some in-store items an EAN-8
// from 0 or 2 (`00000000706865`), which Il Conto keeps out of product
// barcodes (its ADR-0965) and Open Food Facts matches to unrelated products.
const PLU_RANGE = /^[34]\d{3}$/;
const PRODUCTS = `https://${API}/pcx-bff/api/v1/products`;
const SUFFIXES = ["_EA", "_KG"];
// At most 100 products asked a run, each request 1.5 s after the one before
// (the extension's pause, `ctx.extension.wait`; none in Il Conto's harness).
const MOST_LOOKUPS = 100;
const LOOKUP_PAUSE_MS = 1500;
// A product with no barcode (404, or none given) is asked again after 90
// days: one back on the shelves gets its barcode within a season.
const GONE_DAYS = 90;
// Three failures in a row (an answer other than 200, 404 or a refusal) stop the lookups.
const MOST_FAILURES = 3;
// At most 100 receipts Il Conto already has read again a run, for their barcodes.
const MOST_AGAIN = 100;
// What the adapter caches, under the extension's 16 KiB (KEPT_CHARS).
const KEPT_MOST = 15000;
const DAY_MS = 86_400_000;
const ARTICLE = /^([1-9]\d{0,14})(_[A-Z]{1,3})?$/;
// The product API's banner, by the banner's name (Loblaw's own site's
// `site-banner` for the others).
const PCX_BANNERS = {
  Loblaws: "loblaw",
  "No Frills": "nofrills",
  "Your Independent Grocer": "independent",
  Provigo: "provigo",
  "Real Canadian Superstore": "superstore",
  Zehrs: "zehrs",
  "Valu-mart": "valumart",
  Fortinos: "fortinos",
  Maxi: "maxi",
  "Wholesale Club": "wholesaleclub",
  "Independent City Market": "independentcitymarket",
  "Atlantic Superstore": "rass",
  Dominion: "dominion",
};

/** The GS1 check digit of `body`, the digits before it. */
function checkDigit(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

/**
 * Whether GTIN-14 `g` is one of GS1's restricted-circulation numbers, no
 * trade item's barcode, as Il Conto's `Gtin::restricted` has it
 * (crates/item-codes, ADR-0965): after the indicator digit, an EAN-8 (five
 * zeros first) from 0 or 2, or the prefixes 02, 04, 05, 20 to 29, 980 to
 * 984 and 99.
 */
function restricted(g) {
  const prefix = g.slice(1);
  if (prefix.startsWith("00000")) return prefix[5] === "0" || prefix[5] === "2";
  return ["02", "04", "05", "2", "99", "980", "981", "982", "983", "984"].some((p) => prefix.startsWith(p));
}

/**
 * What the product API's `gtin` is: `{ gtin }` (14 digits, its check digit
 * right, not restricted), `{ plu }` (a produce code), or null.
 */
function barcodeOf(v) {
  if (typeof v !== "string" || !GTIN.test(v)) return null;
  const g = v.padStart(14, "0");
  const plu = /^0{9}(\d{4})\d$/.exec(g);
  if (plu !== null) return PLU_RANGE.test(plu[1]) ? { plu: plu[1] } : null;
  return checkDigit(g.slice(0, 13)) === g[13] && !restricted(g) ? { gtin: g } : null;
}

/** An item code's article number and unit suffix, when the product API takes it; else null. */
function articleOf(code) {
  const m = ARTICLE.exec(String(code ?? ""));
  return m === null ? null : { base: m[1], suffix: m[2] ?? null };
}

const b36 = (digits) => Number(digits).toString(36);
const from36 = (text) => String(parseInt(text, 36));
/** Whether list item `o` is an order with an id a receipt's id can hold. */
const listed = (o) => o && o.id !== undefined && o.id !== null && ID_PREFIX.length + String(o.id).length <= 100;
const keyOf = (o) => [String(o.placed ?? ""), String(o.id)];
/** Whether order key `a` is newer than `b`. */
const newer = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/**
 * What the adapter remembers (1.0.13). What it cached of PC Express'
 * answers (`ctx.extension.cached`, version 1, kept whatever became of the
 * run's export: Loblaw's data, not Il Conto's): `found`, each product's
 * barcode, most recently seen first, as `<article>:<GTIN without its check
 * digit>` or `<article>/<PLU>`; `gone`, the products without one,
 * `<article>:<day asked>` (days since 1970); numbers in base 36, entries
 * apart by spaces. What it kept once Il Conto took a complete run
 * (`ctx.extension.kept`, version 1): `owed`, the newest order (its `placed`
 * and id) from which every older order may still lack barcodes Il Conto
 * doesn't have: null when none does, undefined (every order) when nothing
 * was kept. Entries that don't read, and products gone 90 days ago, are
 * dropped.
 */
function memoryOf(cached, kept, today) {
  const found = new Map();
  const gone = new Map();
  const reads = (x) => x !== null && typeof x === "object" && x.v === 1;
  const owed = !reads(kept) ? undefined
    : Array.isArray(kept.owed) && kept.owed.length === 2 && kept.owed.every((x) => typeof x === "string") ? kept.owed : null;
  if (!reads(cached)) return { found, gone, owed };
  for (const e of String(cached.found ?? "").split(" ")) {
    const m = /^([0-9a-z]{1,10})(?::([0-9a-z]{1,9})|\/(\d{4}))$/.exec(e);
    if (m === null) continue;
    const body = m[2] === undefined ? null : from36(m[2]).padStart(13, "0");
    // A restricted number 1.0.13 cached as a barcode: dropped, its product asked again.
    if (body !== null && restricted(body + checkDigit(body))) continue;
    found.set(from36(m[1]), body === null ? { plu: m[3] } : { gtin: body + checkDigit(body) });
  }
  for (const e of String(cached.gone ?? "").split(" ")) {
    const m = /^([0-9a-z]{1,10}):([0-9a-z]{1,6})$/.exec(e);
    if (m !== null && today - parseInt(m[2], 36) < GONE_DAYS) gone.set(from36(m[1]), parseInt(m[2], 36));
  }
  return { found, gone, owed };
}

/**
 * What to cache of `memory` (memoryOf's form), `used` (this run's products)
 * first, then the rest as they were; past KEPT_MOST characters, the
 * products gone longest ago are dropped first, then those seen longest ago
 * (asked again when seen again).
 */
function cachedOf(memory, used) {
  const order = [...new Set([...used, ...memory.found.keys()])].filter((a) => memory.found.has(a));
  const found = order.map((a) => {
    const b = memory.found.get(a);
    return b.plu === undefined ? `${b36(a)}:${b36(b.gtin.slice(0, 13))}` : `${b36(a)}/${b.plu}`;
  });
  const gone = [...memory.gone].sort((x, y) => y[1] - x[1]).map(([a, day]) => `${b36(a)}:${day.toString(36)}`);
  let size = JSON.stringify({ v: 1, found: "", gone: "" }).length + [...found, ...gone].reduce((t, e) => t + e.length + 1, 0);
  while (size > KEPT_MOST) size -= (gone.length ? gone.pop() : found.pop()).length + 1;
  return { v: 1, found: found.join(" "), gone: gone.join(" ") };
}

/** What a fresh count of a run's odd lines starts from (receiptOf's `odd`). */
function freshOdd() {
  return {
    unnamed: 0, described: 0, cancelled: 0, workedOut: 0, unknown: 0, units: new Set(),
    orderLines: 0, orderFields: new Set(), cancelledOrders: 0, gaps: 0, gapOrder: new Set(), gapEntries: new Set(), gapVouchers: new Set(), gapShapes: [],
    reduced: { discount: 0, "price reduction": 0 }, tendered: 0, unreadTenders: 0,
  };
}

/** `receipt`'s item lines without a barcode whose article the product API takes, each with it. */
function unmarked(receipt) {
  return receipt.lines.flatMap((l) => {
    const a = l.gtin === null && l.plu === undefined && (l.kind === "item" || l.kind === "return") ? articleOf(l.item_code) : null;
    return a === null ? [] : [[l, a]];
  });
}

/**
 * The barcodes of the run's receipts and of those Il Conto already has.
 * `orders` is Loblaw's list, `read` this run's receipts by order id (null
 * for one that didn't read), `sent` the ids of those it sends. Walks the
 * orders newest first: each of this run's, and each older one still owed
 * its barcodes (memoryOf's `owed`, read again, at most MOST_AGAIN), has its
 * products looked up (lookups' rules above), the barcodes put on its lines;
 * an older one that took one is sent again (`receipts`), the rest of it as
 * before, for Il Conto to add the barcodes to the receipt it has. The walk
 * of older orders stops at the first one still lacking one, which is where
 * the next run starts (`owed`). On 401, 403 or 429, a page in place of data
 * or failures in a row, the lookups stop and the run goes on. The answers
 * are cached with `ctx.extension.cache` however the run's export ends;
 * `owed` kept with `ctx.extension.keep`, once Il Conto took the run, so a
 * failed send sends the same receipts again next run without asking for
 * what is known. Without both no older order is read.
 */
async function barcodes(ctx, get, orders, read, sent, receipts) {
  const extension = ctx.extension ?? {};
  const pause = typeof extension.wait === "function" ? (ms) => extension.wait(ms) : async () => {};
  const keeps = typeof extension.keep === "function" && typeof extension.cache === "function";
  const now = new Date();
  const today = Math.floor(now.getTime() / DAY_MS);
  const day = localParts(now.toISOString(), "America/Toronto").date;
  const date = `${day.slice(8, 10)}${day.slice(5, 7)}${day.slice(0, 4)}`;
  const memory = memoryOf(extension.cached, extension.kept, today);
  const start = memory.owed;
  const counts = { asked: 0, requests: 0, failures: 0, found: 0, plu: 0, none: 0, again: 0, left: 0 };
  let stop = null;
  let owed = null;
  const used = new Set();
  const unread = new Set();

  /** The product API's answer for `article`, at `store` of `bannerId`: `{ barcode }` (null: none), `{ stop }` or `{ failed }`. */
  async function ask(article, store, bannerId) {
    for (const suffix of article.suffix === null ? SUFFIXES : [article.suffix]) {
      if (counts.requests++ > 0) await pause(LOOKUP_PAUSE_MS);
      const query = new URLSearchParams({ lang: "en", date, pickupType: "STORE", storeId: store, banner: bannerId });
      const r = await get(`${PRODUCTS}/${encodeURIComponent(article.base + suffix)}?${query}`);
      if (r.status === 404) continue;
      if (r.status === 401 || r.status === 403 || r.status === 429) return { stop: `HTTP ${r.status}` };
      if (r.status !== 200) return { failed: r.status };
      if (r.json === undefined) return { stop: "a page in place of data, a bot check maybe" };
      return { barcode: barcodeOf(r.json?.gtin) };
    }
    return { barcode: null };
  }

  /** Looks up what `receipt`'s lines lack; whether every one is now known. */
  async function resolve(receipt) {
    let all = true;
    for (const [, a] of unmarked(receipt)) {
      used.add(a.base);
      if (memory.found.has(a.base) || memory.gone.has(a.base)) continue;
      if (stop === null && counts.asked < MOST_LOOKUPS && receipt.store_id !== null) {
        counts.asked++;
        const got = await ask(a, receipt.store_id, PCX_BANNERS[receipt.merchant] ?? "loblaw");
        if (got.barcode === null) {
          memory.gone.set(a.base, today);
          counts.none++;
        } else if (got.barcode !== undefined) {
          memory.found.set(a.base, got.barcode);
          counts[got.barcode.plu === undefined ? "found" : "plu"]++;
        }
        counts.failures = got.failed === undefined ? 0 : counts.failures + 1;
        if (got.stop !== undefined) stop = got.stop;
        else if (counts.failures >= MOST_FAILURES) stop = `${MOST_FAILURES} failures in a row, the last HTTP ${got.failed}`;
        if (got.barcode !== undefined) continue;
      }
      unread.add(a.base);
      all = false;
    }
    return all;
  }

  /** Puts the barcodes found on `receipt`'s lines; whether any took one. */
  function mark(receipt) {
    let any = false;
    for (const [l, a] of unmarked(receipt)) {
      const b = memory.found.get(a.base);
      if (b === undefined) continue;
      if (b.plu === undefined) {
        l.gtin = b.gtin;
        l.product.gtins.push(b.gtin);
      } else l.plu = b.plu;
      any = true;
    }
    return any;
  }

  const all = orders.filter(listed).sort((a, b) => (newer(keyOf(a), keyOf(b)) ? -1 : 1));
  if (all.length) ctx.progress({ message: "Loblaw: barcodes" });
  let again = 0;
  for (const [i, o] of all.entries()) {
    const key = keyOf(o);
    const id = String(o.id);
    // Owed its barcodes: only when what is found can be cached and kept.
    const owing = keeps && (start === undefined || (start !== null && !newer(key, start)));
    let receipt = read.get(id);
    if (!read.has(id)) {
      if (!owing) continue;
      // Older orders only while nothing newer still lacks one.
      if (owed !== null || again >= MOST_AGAIN) {
        counts.left = all.slice(i).filter((x) => !read.has(String(x.id))).length;
        owed ??= key;
        break;
      }
      again++;
      const detail = await get(`${BASE}/${encodeURIComponent(id)}`);
      if (detail.status !== 200) {
        ctx.log(`Loblaw: a receipt Il Conto already has couldn't be read again for its barcodes (HTTP ${detail.status}): left for the next run`);
        counts.left = all.slice(i).filter((x) => !read.has(String(x.id))).length;
        owed = key;
        break;
      }
      const d = detail.json?.orderDetails;
      receipt = d ? receiptOf(o, d, freshOdd()) : null;
    }
    if (receipt === null || receipt === "cancelled") continue;
    if (!(await resolve(receipt))) owed ??= key;
    if (mark(receipt) && owing && !sent.has(id)) {
      receipts.push(receipt);
      counts.again++;
    }
  }
  if (counts.asked) ctx.log(`Loblaw: asked Loblaw's product API for ${counts.asked} products' barcodes: ${counts.found} found, ${counts.plu} produce codes (PLU), ${counts.none} not sold any more or without one`);
  if (counts.again) ctx.log(`Loblaw: ${counts.again} receipts Il Conto already has sent again, their lines with the barcodes found since`);
  if (stop !== null) ctx.log(`Loblaw: the product API stopped answering (${stop}): no more barcodes asked for this run, the receipts sent as they are`);
  // Of this run's receipts only (those it read, and the older ones read again): the receipts left are counted below.
  if (unread.size) ctx.log(`Loblaw: ${unread.size} products on the receipts read this run still lack a barcode`);
  if (counts.left) ctx.log(`Loblaw: ${counts.left} receipts Il Conto already has still to read again for their barcodes, next run`);
  if (keeps) {
    await extension.cache(cachedOf(memory, used));
    await extension.keep({ v: 1, owed });
  }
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
  const wanted = orders.filter((o) => listed(o) && (after === null || String(o.placed ?? "").slice(0, 10) >= after));

  const receipts = [];
  let missed = 0;
  let uneven = 0;
  // Lines without a name (described from their brand, size or article
  // number, or said to have none), items not supplied, quantities Loblaw
  // gives as 0 and units it doesn't know, counted (units named) for the log,
  // never a value.
  // Order-level lines written (by their fields' names), orders cancelled
  // whole, and the fields of orders (their entries' and vouchers') whose
  // lines still don't reach their subtotal (names only). Lines sold below
  // their price, receipts with tenders, and tenders it couldn't write.
  const odd = freshOdd();
  // This run's receipts by order id (null: not read), and the ids of those it sends.
  const read = new Map();
  const sent = new Set();
  for (const [i, order] of wanted.entries()) {
    ctx.progress({ message: "Loblaw: receipts", done: i, total: wanted.length });
    const detail = await get(`${BASE}/${encodeURIComponent(String(order.id))}`);
    if (refused(detail.status)) {
      ctx.status("signed_out", { reason: `Loblaw refused the session: ${SIGN_IN}` });
      return;
    }
    const d = detail.json?.orderDetails;
    const receipt = d ? receiptOf(order, d, odd) : null;
    read.set(String(order.id), receipt);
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
    if (ctx.since === undefined || receipt.date >= ctx.since) {
      receipts.push(receipt);
      sent.add(String(order.id));
    }
  }
  ctx.progress({ message: "Loblaw: receipts", done: wanted.length, total: wanted.length });
  if (uneven) ctx.log(`Loblaw: ${uneven} of ${wanted.length} receipts don't add up as printed; kept as Loblaw gives them, for Il Conto to flag`);
  if (odd.unnamed) ctx.log(`Loblaw: ${odd.unnamed} lines have no name, code or size in Loblaw's order: described as an item without a name`);
  if (odd.described) ctx.log(`Loblaw: ${odd.described} lines have no name in Loblaw's order: described by their brand and size, or their article number`);
  if (odd.cancelled) ctx.log(`Loblaw: ${odd.cancelled} items were listed with nothing bought and nothing charged: written as cancelled`);
  if (odd.workedOut) ctx.log(`Loblaw: ${odd.workedOut} lines have a quantity of 0 or none in Loblaw's order: their quantity worked out from the amount and unit price`);
  if (odd.unknown) ctx.log(`Loblaw: ${odd.unknown} lines have no quantity Loblaw gives or the amount and unit price give: written without a quantity`);
  if (odd.reduced["price reduction"]) ctx.log(`Loblaw: ${odd.reduced["price reduction"]} lines were sold below their price (originalTotalPrice, activePrice or dynamicPrice): the reduction a line of its own`);
  if (odd.orderLines) ctx.log(`Loblaw: ${odd.orderLines} order-level discounts written as lines of their own, from ${[...odd.orderFields].sort().join(", ")}`);
  if (odd.tendered) ctx.log(`Loblaw: ${odd.tendered} receipts paid in part with PC Optimum points or a gift card: written as tenders, what was charged the rest`);
  if (odd.unreadTenders) ctx.log(`Loblaw: ${odd.unreadTenders} PC Optimum points or gift card amounts read as neither a whole number of points nor an amount within the receipt's total: not written`);
  if (odd.gaps) ctx.log(`Loblaw: ${odd.gaps} receipts' lines don't reach Loblaw's subtotal, the gap left for Il Conto to show; their orders' fields: ${[...odd.gapOrder].sort().join(", ")}; their entries' fields: ${[...odd.gapEntries].sort().join(", ")}${odd.gapVouchers.size ? `; their vouchers' fields: ${[...odd.gapVouchers].sort().join(", ")}` : ""}`);
  // Their shares and shapes, in one line (gapSummary).
  if (odd.gapShapes.length) ctx.log(gapSummary(odd.gapShapes));
  if (odd.cancelledOrders) ctx.log(`Loblaw: ${odd.cancelledOrders} orders had every item cancelled and nothing charged: left out`);
  if (odd.units.size) ctx.log(`Loblaw: weighed lines in units the adapter doesn't know (${[...odd.units].sort().join(", ")}): read by their other units, else as counts`);
  await barcodes(ctx, get, orders, read, sent, receipts);
  receipts.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${wanted.length} Loblaw receipts couldn't be read` });
});
