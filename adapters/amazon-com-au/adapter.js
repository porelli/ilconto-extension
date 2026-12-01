// SPDX-License-Identifier: AGPL-3.0-or-later
// Amazon's stores (Amazon.ca, .com, .com.au, .it, .de, .fr): online orders
// as `ilconto.receipts` receipts (format 1.1), one per order (ADR-1004). The
// same code serves each store, as its own adapter with its own manifest:
// the store is the manifest's institution (so its receipts are that
// store's), and its currency and words follow from it (`SITES`).
//
// It reads the pages the person's own "Your Orders" shows, with their
// session, GETs only: each year's order list (following its pages), then
// each order's details, but for an order its list shows placed before the
// day before the day asked, which isn't fetched. Every item keeps its ASIN
// as the store's item code, with its name, picture and product page, so Il
// Conto can link the product without asking. The order summary's shipping, discounts and fees are lines
// of their own; its taxes (GST/HST, PST/RST/QST) are the receipt's taxes,
// and in Europe its VAT, already in the prices, is a tax `included`; a
// gift card or points balance is a tender, so what was charged is what the
// card shows. After the orders it reads "Your Payments" (newest first, back
// to the day asked; its next page is the page's own form, POSTed as the page
// posts it, a read): every page of Your Orders is read before the first of
// those POSTs, as an order list fetched after them came back from Amazon.ca
// with its year filter but without an order (live, 2026-12-01), and a run
// whose lists show no order while Your Payments names some fails, saying
// the lists' shape. Since 2026-11-30 the order list Amazon serves builds
// its cards' links in the browser, from data in the page's inline scripts
// (live, Amazon.ca, 2026-12-01: 10 cards, no order link, the order numbers
// only in 3 scripts): when a card has no order link, its order number (and
// the day it was placed, when the data has it) is read from that data, the
// JSON the scripts hold, as the list of orders whose length is the cards'
// and that agrees with what each card shows (its link, its order number,
// its date), each a valid order number, each once (`cardOrders`); a page
// whose cards have neither is a changed site, its shape said (counts
// only). An order's details page read the same way where its markup lacks
// the order's date, items or summary (`receiptOf`). An error box is no
// sign of a busy site (Amazon.ca shows "Action is required on one or more
// of your orders." on every visit while an order needs the person): its
// headings are said in the log, and the page read as usual. A list,
// details page or page of Your Payments Amazon answers HTTP 429 or 503 (a
// rate limit's answers, ADR-1185 decision 4; its Retry-After said in the
// log, never waited on) stops the run at once,
// failed as busy, with nothing kept and no further request: a run that can't
// read every order never ends complete or as a changed site. Each order's charges are its receipt's tenders, one per
// charge (Amazon charges each shipment), by the card's brand and last four
// digits only, each with the day it was charged (`paid_on`), and, for an
// order charged in another currency (Amazon.com to a card in AUD), with what
// the card was charged in it (`charged`); a refund there is no tender of the order as paid, and a
// pending charge waits until it completes. Without that page (signed out
// there, or an answer that isn't a rate limit's) the receipts still come,
// without their cards. The shipping address and the buyer's
// name are never read into a receipt. An order number (`111-2345678-9012345`) is
// 17 digits in dash-separated groups, which Il Conto's check for card
// numbers would take for one about once in ten: the receipt's id writes it
// with underscores, its link with the dashes encoded. When Amazon asks to confirm a person is
// there (its robot check), the run stops and says so: nothing here answers
// or avoids it. Nothing here writes to Amazon.

const FIRST_YEAR = 2010;
// Each store by its domain: its name on a receipt, its currency, and whether
// its prices include the VAT (`vat`: Europe's), so a tax its summary prints
// beside prices that include it is a tax `included` in them.
const SITES = {
  "amazon.ca": { merchant: "Amazon.ca", currency: "CAD" },
  "amazon.com": { merchant: "Amazon.com", currency: "USD" },
  "amazon.com.au": { merchant: "Amazon.com.au", currency: "AUD" },
  "amazon.it": { merchant: "Amazon.it", currency: "EUR", vat: true },
  "amazon.de": { merchant: "Amazon.de", currency: "EUR", vat: true },
  "amazon.fr": { merchant: "Amazon.fr", currency: "EUR", vat: true },
};
const ID_PREFIX = "amazon_";
const ORDER_ID = /^\d{3}-\d{7}-\d{7}$/;
const ORDER_LINK = /orderI[Dd]=(\d{3}-\d{7}-\d{7})/g;
const PAGES = 50;
// Your Payments, 20 charges a page: at most this many pages a run.
const PAYMENTS = "/cpe/yourpayments/transactions";
const PAYMENT_PAGES = 100;
// The format's most tenders on one receipt.
const MAX_TENDERS = 50;
const CARDS = ".order-card, .js-order-card";
// An order card's link to its order (`orderID=`, any order number, a digital one's too).
const CARD_LINK = "a[href*='orderID='], a[href*='orderId=']";
const busy = (site) => `${site.merchant} is busy or limiting requests: try later`;
// What a rate limit's answer said, for the log: its status and Retry-After (cut, printable only).
const limited = (response) => {
  const wait = String(response.headers?.["retry-after"] ?? "").replace(/[^\x20-\x7e]/g, "").trim().slice(0, 40);
  return `HTTP ${response.status}${wait ? `, Retry-After ${wait}` : ""}`;
};
const signIn = (domain) => `sign in to ${domain} and open Your Orders, then run it again`;
const check = (domain) => `Amazon asked to confirm it's you (its robot check): open ${domain}, answer it there, then run it again`;

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6, luglio: 7, agosto: 8, settembre: 9, ottobre: 10, dicembre: 12,
  januar: 1, februar: 2, "märz": 3, maerz: 3, juni: 6, juli: 7, oktober: 10, dezember: 12,
  janvier: 1, "février": 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, "août": 8, aout: 8, septembre: 9, octobre: 10, novembre: 11, "décembre": 12, decembre: 12,
};

const words = (v) => (v === null || v === undefined || String(v).replace(/\s+/g, " ").trim() === "" ? null : String(v).replace(/\s+/g, " ").trim());
const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (c) => (c / 100).toFixed(2);
const pad = (n) => String(n).padStart(2, "0");
/** `text` cut to `max` characters (the format's limits), ending with "…" when cut. */
const clip = (text, max) => (text === null || [...text].length <= max ? text : `${[...text].slice(0, max - 1).join("")}…`);

/**
 * Cents of an amount as Amazon prints it ("$1,234.56", "-$9.99",
 * "1 234,56 $", "CDN$ 5.00"), or null when it isn't one.
 */
function amountOf(text) {
  const t = String(text ?? "").replace(/[\u00a0\u202f]/g, " ").trim();
  const m = /(-|−)?\s*(?:[A-Z]{0,3}\$|€|£|[A-Z]{3}\b)?\s*(-|−)?\s*(\d{1,3}(?:[ ,.]\d{3})*|\d+)(?:([.,])(\d{2}))?(?!\d)/.exec(t);
  if (!m || !/\d/.test(t)) return null;
  const whole = m[3].replace(/[ ,.]/g, "");
  const c = Number(whole) * 100 + (m[5] ? Number(m[5]) : 0);
  return m[1] || m[2] ? -c : c;
}

/** The date of "November 3, 2025" or "3 novembre 2025", as YYYY-MM-DD; null if neither. */
function dateOf(text) {
  const t = String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  let m = /([a-zéûä]+)\.? (\d{1,2}),? (\d{4})/.exec(t);
  if (m && MONTHS[m[1]]) return `${m[3]}-${pad(MONTHS[m[1]])}-${pad(m[2])}`;
  m = /(\d{1,2})\.? ([a-zéûä]+)\.? (\d{4})/.exec(t);
  if (m && MONTHS[m[2]]) return `${m[3]}-${pad(MONTHS[m[2]])}-${pad(m[1])}`;
  return null;
}

/** The day before `day` (YYYY-MM-DD), as YYYY-MM-DD. */
function dayBefore(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** The day an order card of the order list says it was placed (its header's first date), or null. */
function listedDate(card) {
  for (const el of card.querySelectorAll(".order-header span")) {
    const date = dateOf(el.textContent);
    if (date !== null) return date;
  }
  return null;
}

/** The ASIN of a product link (`/dp/<ASIN>`, `/gp/product/<ASIN>`), or null. */
function asinOf(href) {
  const m = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?]|$)/.exec(String(href ?? ""));
  return m ? m[1] : null;
}

const https = (v) => (typeof v === "string" && /^https:\/\//.test(v) ? v : null);
const component = (root, name) => root.querySelector(`[data-component="${name}"]`);
const textOf = (el) => words(el?.textContent);

/** What a fetched page is: the robot check, the sign-in, or the page itself. */
function pageKind(response, html) {
  const url = String(response.url ?? "");
  if (/\/errors\/validateCaptcha|captchacharacters|opfcaptcha/i.test(url + html.slice(0, 20000))) return "check";
  if (/\/ap\/signin|\/ap\/mfa/.test(url) || /name="signIn"|id="ap_email"/.test(html.slice(0, 50000))) return "signed_out";
  return "page";
}

// An order number anywhere in a text: a script without one holds no order.
const ORDER_NUMBER = /\d{3}-\d{7}-\d{7}/g;
const ASIN = /^[A-Z0-9]{10}$/;
// The most of a page's data walked: its values, and how deep.
const DATA_NODES = 200000;
const DATA_DEPTH = 40;
// How far into an order's object its number and date are looked for (its objects' objects).
const ORDER_LEVELS = 3;
// A field of an order with the day it was placed, and those that hold another day.
const DATE_KEY = /date|time|placed/i;
const PLACED_KEY = /order|placed|purchase/i;
const OTHER_DAY = /deliver|ship|arriv|return|refund|expect|estimat|updat|modif|cancel|expir|server|render|now/i;
const holds = (text) => new RegExp(ORDER_NUMBER.source).test(text);

/** `text` as JSON, or undefined when it isn't. */
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Where the bracket at `start` of `text` closes (strings skipped), or -1. */
function closing(text, start) {
  const open = [];
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
    } else if (c === "{" || c === "[") {
      open.push(c === "{" ? "}" : "]");
    } else if (c === "}" || c === "]") {
      if (open.pop() !== c) return -1;
      if (open.length === 0) return i;
    }
  }
  return -1;
}

/** The objects and arrays a script's code writes as JSON (`P.declare("x", {...})`, `var d = [...]`), each parsed. */
function literals(text) {
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{" && text[i] !== "[") continue;
    const end = closing(text, i);
    const value = end < 0 ? undefined : json(text.slice(i, end + 1));
    if (value === undefined || value === null || typeof value !== "object") continue;
    found.push(value);
    i = end;
  }
  return found;
}

/**
 * The data of `doc`'s inline scripts that hold an order number: a JSON
 * script whole (`type="a-state"`, `application/json`), else the JSON its
 * code writes. Never their code run, never a place in them by its offset.
 */
function scriptData(doc) {
  const values = [];
  for (const script of doc.querySelectorAll("script")) {
    const text = script.hasAttribute("src") ? "" : script.textContent ?? "";
    if (!holds(text)) continue;
    const whole = json(text.trim());
    if (whole !== null && typeof whole === "object") values.push(whole);
    else values.push(...literals(text));
  }
  return values;
}

/** Each object and array of `values`, outermost first, given to `visit` (a string holding JSON with an order number, parsed). */
function walk(values, visit) {
  let nodes = 0;
  const go = (v, depth) => {
    if (++nodes > DATA_NODES || depth > DATA_DEPTH) return;
    if (typeof v === "string") {
      const inner = /^\s*[{[]/.test(v) && holds(v) ? json(v) : undefined;
      if (inner !== null && typeof inner === "object") go(inner, depth + 1);
      return;
    }
    if (v === null || typeof v !== "object") return;
    visit(v);
    for (const child of Array.isArray(v) ? v : Object.values(v)) go(child, depth + 1);
  };
  for (const v of values) go(v, 0);
}

/**
 * The fields of `obj` and of its objects, level by level (`ORDER_LEVELS`),
 * as `[path, value]` (a nested field's path its keys joined by dots), to
 * `pick`, which answers what it found at a level or undefined to go deeper.
 */
function levels(obj, pick) {
  let level = [["", obj]];
  for (let depth = 0; depth < ORDER_LEVELS && level.length; depth++) {
    const fields = level.flatMap(([at, o]) => Object.entries(o).map(([k, v]) => [at ? `${at}.${k}` : k, v]));
    const found = pick(fields);
    if (found !== undefined) return found;
    level = fields.filter(([, v]) => v !== null && typeof v === "object" && !Array.isArray(v));
  }
  return null;
}

// A field named for the order's own number, and one named for an order (a parent order's too).
const ORDER_KEY = /(^|\.)(order_?id|order_?number|purchase_?id)$/i;
const ORDER_NAMED = /order/i;

/** The order number `obj` holds (one in a field named for its number first, then for an order); null with none, or several alike at its level. */
function orderIdOf(obj) {
  return levels(obj, (fields) => {
    const found = fields.filter(([, v]) => typeof v === "string" && ORDER_ID.test(v));
    const named = [ORDER_KEY, ORDER_NAMED].map((key) => found.filter(([k]) => key.test(k))).find((f) => f.length > 0) ?? found;
    const ids = new Set(named.map(([, v]) => v));
    if (ids.size === 0) return undefined;
    return ids.size === 1 ? [...ids][0] : null;
  });
}

/** The day `v` says (`2026-10-14...`, a time in seconds or milliseconds, or as the page writes it), as YYYY-MM-DD; null if none. */
function dayOf(v) {
  if (typeof v === "number" && v > 1e8) return new Date(v > 1e11 ? v : v * 1000).toISOString().slice(0, 10);
  if (typeof v !== "string") return null;
  return /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(v)?.[1] ?? dateOf(v);
}

/** The day an order's object `obj` says it was placed (a field named for the order first), or null. */
function dateIn(obj) {
  return levels(obj, (fields) => {
    const days = fields.filter(([k]) => DATE_KEY.test(k) && !OTHER_DAY.test(k)).map(([k, v]) => [k, dayOf(v)]).filter(([, d]) => d !== null);
    if (days.length === 0) return undefined;
    return (days.find(([k]) => PLACED_KEY.test(k)) ?? days[0])[1];
  });
}

/** An order of a list in the data: an order number, or an object holding one; null otherwise. */
function orderOf(v) {
  if (typeof v === "string") return ORDER_ID.test(v) ? { id: v, date: null } : null;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const id = orderIdOf(v);
  return id === null ? null : { id, date: dateIn(v) };
}

/**
 * The lists of orders in the data `values`: each array whose every element
 * is an order (`orderOf`), and each object whose every key is an order
 * number, as `[{ id, date }]`, each order once in it.
 */
function dataOrders(values) {
  const lists = [];
  walk(values, (v) => {
    const keys = Array.isArray(v) ? [] : Object.keys(v);
    const list = Array.isArray(v) ? v.map(orderOf)
      : keys.length > 0 && keys.every((k) => ORDER_ID.test(k)) ? keys.map((k) => ({ id: k, date: v[k] !== null && typeof v[k] === "object" ? dateIn(v[k]) : null })) : [];
    if (list.length > 0 && list.every(Boolean) && new Set(list.map((o) => o.id)).size === list.length) lists.push(list);
  });
  return lists;
}

/** The order numbers an order card shows: in its links, and in its words. */
function cardIds(card) {
  const ids = new Set();
  for (const link of card.querySelectorAll("a[href]")) for (const m of link.getAttribute("href").matchAll(ORDER_LINK)) ids.add(m[1]);
  for (const m of String(card.textContent ?? "").matchAll(ORDER_NUMBER)) ids.add(m[0]);
  return ids;
}

/** Whether order `o` of the data may be the one of order card `card`: its number one the card shows (if it shows one), its day the card's (a day apart at most, the time zones'). */
function agrees(card, o) {
  const ids = cardIds(card);
  if (ids.size > 0 && !ids.has(o.id)) return false;
  const shown = listedDate(card);
  return shown === null || o.date === null || Math.abs(Date.parse(shown) - Date.parse(o.date)) <= 86_400_000;
}

/**
 * The orders of `cards`, in order, from the lists of the page's data
 * `lists`: the one list as long as the cards, each order agreeing with its
 * card (`agrees`), the day each was placed from the first list that has it.
 * Lists that fit but disagree: the one whose every order has the day it was
 * placed (the cards' own data; a list of other things, such as items to buy
 * again, has none). Null when no list fits, or still several disagree.
 */
function cardOrders(cards, lists) {
  const kinds = (ls) => new Set(ls.map((l) => l.map((o) => o.id).join(" "))).size;
  let fits = lists.filter((l) => l.length === cards.length && l.every((o, i) => agrees(cards[i], o)));
  if (kinds(fits) > 1) fits = fits.filter((l) => l.every((o) => o.date !== null));
  if (kinds(fits) !== 1) return null;
  return fits[0].map((o, i) => ({ id: o.id, date: fits.map((l) => l[i].date).find((d) => d !== null) ?? null }));
}

/**
 * An item's line (quantity, unit price, seller, product), from what its
 * page (or its data) says of it: `{ name, price, qty, asin, seller, image,
 * cancelled }`; null without a name or a price.
 */
function lineOf(item, lineNo, odd, origin) {
  const { name, price, asin, cancelled } = item;
  if (name === null || price === null) {
    odd.unread++;
    return null;
  }
  const qty = item.qty && /^\d+$/.test(item.qty) && Number(item.qty) > 0 ? Number(item.qty) : 1;
  const seller = clip(item.seller?.replace(/^(Sold by|Vendu par|Venduto da|Verkauf durch|Verkauft von)\s*:?\s*/i, "") ?? null, 50);
  const shown = clip(name, 500);
  if (cancelled) odd.cancelled++;
  return {
    line_no: lineNo,
    kind: "item",
    item_code: asin,
    description: shown,
    description_alt: null,
    department: seller,
    quantity: String(qty),
    unit_price: money(price),
    amount: money(price * qty),
    tax_codes: [],
    ...(cancelled ? { status: "cancelled" } : {}),
    product: {
      name: shown,
      brand: null,
      size: null,
      gtins: [],
      image_url: [...(https(item.image) ?? "")].length <= 2048 ? https(item.image) : null,
      url: asin ? `${origin}/dp/${asin}` : null,
      weighted: false,
    },
  };
}

/** What an item block of the details page says of its item, for `lineOf`. */
function itemOf(block) {
  const title = component(block, "itemTitle");
  const link = title?.querySelector("a");
  return {
    name: textOf(link) ?? textOf(title),
    price: amountOf(component(block, "unitPrice")?.querySelector(".a-offscreen")?.textContent ?? textOf(component(block, "unitPrice"))),
    qty: textOf(block.querySelector(".od-item-view-qty")) ?? textOf(component(block, "quantity"))?.replace(/^\D+/, ""),
    asin: asinOf(link?.getAttribute("href")) ?? asinOf(block.querySelector("a[href*='/dp/'], a[href*='/gp/product/']")?.getAttribute("href")),
    seller: textOf(component(block, "orderedMerchant")),
    image: block.querySelector("img")?.getAttribute("src"),
    cancelled: component(block, "cancelled") !== null && textOf(component(block, "cancelled")) !== null,
  };
}

/** The first of `obj`'s own fields whose key matches `key` and whose value `read` reads (not null), or null. */
function field(obj, key, read) {
  for (const [k, v] of Object.entries(obj)) {
    if (!key.test(k)) continue;
    const got = read(v);
    if (got !== null && got !== undefined) return got;
  }
  return null;
}

const text = (v) => (typeof v === "string" ? words(v) : null);
/** An amount as the data writes it, as text amountOf reads: "$26.69", 26.69, or `{ amount, currencyCode }` / `{ displayString }`. */
function amountText(v) {
  if (typeof v === "number") return v.toFixed(2);
  if (typeof v === "string") return v;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const shown = field(v, /display|formatted|text/i, text);
  if (shown !== null) return shown;
  const amount = field(v, /^(amount|value)$/i, (x) => (typeof x === "number" ? x.toFixed(2) : text(x)));
  const code = field(v, /currency/i, text);
  return amount === null ? null : `${code ?? ""} ${amount}`.trim();
}
const amountIn = (v) => amountOf(amountText(v));

/**
 * The order's own object in the page's data: the first that has order
 * number `id` as a field of its own; null when none has.
 */
function orderData(values, id) {
  let found = null;
  walk(values, (v) => {
    if (found === null && !Array.isArray(v) && Object.values(v).includes(id)) found = v;
  });
  return found;
}

/** The items the order's data `order` lists: its first array whose every element has an ASIN, each for `lineOf`. */
function dataItems(order) {
  let items = null;
  walk([order], (v) => {
    if (items !== null || !Array.isArray(v) || v.length === 0) return;
    const asins = v.map((o) => (o !== null && typeof o === "object" ? field(o, /asin/i, (x) => (typeof x === "string" && ASIN.test(x) ? x : null)) : null));
    if (!asins.every(Boolean)) return;
    items = v.map((o, i) => ({
      name: field(o, /title|name/i, text),
      price: field(o, /price/i, amountIn),
      qty: field(o, /quantity|qty/i, (x) => (typeof x === "number" || typeof x === "string" ? String(x) : null)),
      asin: asins[i],
      seller: field(o, /seller|merchant|sold/i, text),
      image: field(o, /image|img/i, https),
      cancelled: false,
    }));
  });
  return items ?? [];
}

/** The summary rows the order's data `order` lists: its first array of `{ label, amount }`s with its subtotal or total, as `summaryRows` gives them. */
function dataRows(order) {
  let rows = null;
  walk([order], (v) => {
    if (rows !== null || !Array.isArray(v) || v.length === 0) return;
    const read = v.map((o) => {
      if (o === null || typeof o !== "object") return null;
      const label = field(o, /label|title|name|description|type/i, text)?.replace(/:\s*$/, "");
      const shown = field(o, /amount|value|price|total|display/i, amountText);
      return label && amountOf(shown) !== null ? { label, cents: amountOf(shown), text: shown } : null;
    });
    if (read.every(Boolean) && read.some((r) => SUBTOTAL.test(r.label) || GRAND.test(r.label))) rows = read;
  });
  return rows ?? [];
}

/** The order summary's rows, in order: `{ label, cents, text }` (`text`, the amount as printed). */
function summaryRows(doc) {
  const summary = component(doc, "chargeSummary") ?? doc;
  return [...summary.querySelectorAll(".od-line-item-row")].map((row) => {
    const cols = row.querySelectorAll(".a-column");
    const label = textOf(cols[0])?.replace(/:\s*$/, "") ?? "";
    const text = textOf(cols[cols.length - 1]);
    return { label, cents: amountOf(text), text };
  }).filter((r) => r.label !== "" && r.cents !== null);
}

/**
 * What a card was charged in another currency than the order's `currency`,
 * from the summary's "Payment Grand Total" row ("AUD 41.20"): `{ amount,
 * currency }` in that currency's decimals; undefined in the order's own
 * currency (nothing converted); null when the row names no currency code,
 * has three decimals, or isn't more than nothing.
 */
function convertedOf(row, currency) {
  const code = /(?:^|[^A-Z])([A-Z]{3})(?![A-Z])/.exec(row.text)?.[1];
  const named = CURRENCY_NAMES[code] ?? code;
  if (named === currency) return undefined;
  if (!named || MILLS.has(named) || row.cents <= 0) return null;
  if (!NO_CENTS.has(named)) return { amount: money(row.cents), currency: named };
  return row.cents % 100 === 0 ? { amount: String(row.cents / 100), currency: named } : null;
}

/** Whether day `paid` (YYYY-MM-DD) is close enough to day `date` to be a tender's `paid_on`. */
const near = (paid, date) => Math.abs(Date.parse(paid) - Date.parse(date)) <= PAID_ON_DAYS * 86_400_000;

const SUBTOTAL = /^(item\(s\) subtotal|sous-total|subtotale|zwischensumme)/i;
// "Total before VAT" and Italy's "Totale IVA esclusa": the VAT is what the total adds to it.
const BEFORE_TAX = /^(total before (tax|vat|gst)|total avant (les )?(taxes|tva)|total hors tva|totale iva esclusa|gesamt(betrag|summe)? ohne mwst|summe ohne mwst)/i;
const GRAND = /^(grand total|total for this order|total|totale|montant total|total de la commande|gesamtbetrag|gesamtsumme|summe)$/i;
const TAX = /(gst|hst|pst|rst|qst|tps|tvh|tvp|tvq|vat|tva|iva|mwst|ust\b|\btax|\btaxe)/i;
const TENDER = /(gift card|carte[- ]cadeau|buono regalo|geschenkgutschein|reward|points|récompense|punti)/i;
const REFUND = /(refund|rembours|rimborso|erstattung)/i;
// What a card was charged in its own currency (Amazon.com to a card in AUD):
// the card tender's `charged`.
const CONVERTED = /^payment (grand )?total/i;
// The currencies without cents (ISO 4217): their amounts have no decimals.
const NO_CENTS = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
// With three decimals, which amountOf doesn't read: a charge in one is left out.
const MILLS = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
// Amazon's own names of a currency ("CDN$").
const CURRENCY_NAMES = { CDN: "CAD" };
// The tenders a pay day means something on (the format's: a card, or a wallet such as PayPal).
const CHARGED_ON = new Set(["card", "other"]);
// The furthest a tender's `paid_on` may be from its receipt's `date`, in days (the format's).
const PAID_ON_DAYS = 366;

const PENDING = /^(pending|en attente|en cours|in sospeso|in attesa|in elaborazione|ausstehend|in bearbeitung)/i;
const NEXT_PAGE = "input[name^='ppw-widgetEvent:DefaultNextPageNavigationEvent']";
const BRANDS = [
  [/visa/i, "VISA"], [/master\s*card/i, "MASTERCARD"], [/american express|amex/i, "AMEX"], [/discover/i, "DISCOVER"],
  [/jcb/i, "JCB"], [/diners/i, "DINERS"], [/interac/i, "INTERAC"], [/union\s*pay/i, "UNIONPAY"],
];

/**
 * How a charge of Your Payments paid, from its method ("Visa ****4444",
 * "Amazon.ca Gift Card"): a card by its brand and last four digits; a gift
 * card or points; else another method, by its name.
 */
function methodOf(text) {
  if (TENDER.test(text)) return { method: "gift_card", card_brand: null, card_last4: null };
  const last4 = /\*+\s*(\d{4})(?!\d)/.exec(text)?.[1] ?? null;
  const brand = BRANDS.find(([re]) => re.test(text))?.[1];
  if (brand) return { method: "card", card_brand: brand, card_last4: last4 };
  return { method: "other", card_brand: clip(words(text.replace(/\*+\s*\d{4}(?!\d)/, ""))?.toUpperCase() ?? null, 50), card_last4: last4 };
}

/**
 * The completed charges of one Your Payments page `doc`, newest first, added
 * to `charges` (by order number: `{ date, how, cents, refund }`). Answers
 * whether the page reached a day before `since`, where the reading stops.
 */
function readCharges(doc, since, charges, tally) {
  let pending = false;
  let date = null;
  for (const el of doc.querySelectorAll(".apx-transactions-sleeve-header-container, .apx-transaction-date-container, .apx-transactions-line-item-component-container")) {
    if (el.matches(".apx-transactions-sleeve-header-container")) {
      pending = PENDING.test(textOf(el) ?? "");
    } else if (el.matches(".apx-transaction-date-container")) {
      date = dateOf(textOf(el));
      if (!pending && since && date !== null && date < since) return true;
    } else if (pending) {
      tally.pending++;
    } else {
      const cols = el.querySelector(".a-row")?.querySelectorAll(".a-column") ?? [];
      const how = textOf(cols[0]);
      const amount = cols.length > 1 ? amountOf(textOf(cols[cols.length - 1])) : null;
      const link = el.querySelector("a[href]");
      const id = /(\d{3}-\d{7}-\d{7})/.exec(`${link?.getAttribute("href") ?? ""} ${textOf(link) ?? ""}`)?.[1];
      if (date === null || how === null || amount === null || !id) {
        tally.unread++;
        continue;
      }
      if (!charges.has(id)) charges.set(id, []);
      charges.get(id).push({ date, how: methodOf(how), cents: Math.abs(amount), refund: amount > 0 || /^\W*(refund|rembours|rimborso|erstattung)/i.test(textOf(link)) });
    }
  }
  return false;
}

/**
 * `receipt`'s tenders given its order's `charges` from Your Payments (newest
 * first): each charge, oldest first, after the summary's gift cards and
 * vouchers, a card's (or a wallet's) with the day it was charged; a gift card
 * the summary already has, not again; refunds counted, not tenders. More
 * charges than the format takes: each card's summed, without a day. What the
 * order was charged in another currency (`converted`) goes on its one card
 * charge; over several (its shipments), the summary doesn't say each one's,
 * so it is left out.
 */
function withCharges(receipt, charges, odd, converted) {
  const paid = charges.filter((c) => !c.refund).reverse();
  odd.refunds += charges.length - paid.length;
  const gift = receipt.tenders.some((t) => t.method === "gift_card");
  let added = paid.filter((c) => !(gift && c.how.method === "gift_card")).map((c) => ({
    ...c.how,
    amount: money(c.cents),
    ...(CHARGED_ON.has(c.how.method) && near(c.date, receipt.date) ? { paid_on: c.date } : {}),
  }));
  if (receipt.tenders.length + added.length > MAX_TENDERS) {
    const byCard = new Map();
    for (const t of added) {
      const key = `${t.method} ${t.card_brand} ${t.card_last4}`;
      const sum = byCard.get(key);
      if (!sum) {
        byCard.set(key, t);
        continue;
      }
      const { paid_on: _day, ...rest } = sum;
      byCard.set(key, { ...rest, amount: money(cents(sum.amount) + cents(t.amount)) });
    }
    added = [...byCard.values()];
    odd.summed++;
  }
  const cards = added.filter((t) => CHARGED_ON.has(t.method));
  if (converted && cards.length === 1) {
    cards[0].charged = converted;
    odd.converted++;
  } else if (converted) {
    odd.unconverted++;
  }
  receipt.tenders.push(...added);
  const onCards = paid.filter((c) => c.how.method !== "gift_card");
  if (onCards.length === 0) {
    if (cents(receipt.amount_charged) !== 0) odd.chargeless++;
  } else if (onCards.reduce((s, c) => s + c.cents, 0) !== cents(receipt.amount_charged)) {
    odd.offCharged++;
  }
}

/**
 * Each of `lines` (items) given its share of `target` cents, in proportion
 * to its amount, by largest remainder; its unit price left out, since its
 * amount is no longer its quantity times the price shown.
 */
function share(lines, target) {
  const sum = lines.reduce((s, l) => s + cents(l.amount), 0);
  if (sum === 0) return;
  const parts = lines.map((l) => (cents(l.amount) * target) / sum);
  const floors = parts.map(Math.floor);
  let left = target - floors.reduce((s, v) => s + v, 0);
  const order = parts.map((p, i) => [p - floors[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i]++;
    left--;
  }
  lines.forEach((l, i) => {
    l.amount = money(floors[i]);
    l.unit_price = null;
  });
}

/**
 * The receipt of order `id`'s details page `doc` at store `site`; null when
 * it isn't an order's page. The order's own summary is what Amazon charged,
 * so it is what the receipt holds:
 * - the items, at the prices the page shows them; when those don't make the
 *   summary's own item subtotal (an old order shown at today's prices, an EU
 *   order charged the destination country's VAT, Amazon.com.au's subtotal
 *   before GST), they share that subtotal in proportion (`share`);
 * - its discounts and fees before "total before tax", as lines;
 * - when the lines make "total before tax", the summary is before tax: its
 *   taxes are the receipt's (or, with none printed, what the total adds to
 *   it), and a promotion after the total is a voucher, as it is paid after
 *   tax; else the prices include the tax, and a promotion after the total is
 *   a line: in Europe (`site.vat`) its taxes (or, with none printed beside a
 *   total before it, what the total adds to that) are the receipt's, each
 *   `included`, the total what the lines make; elsewhere they are left out,
 *   as there they don't add up to its prices;
 * - a gift card or points, a tender; the last total, what was charged;
 *   refunds after it, left out; what the card was charged in another
 *   currency, `converted`, for its card charge (`withCharges`).
 * Where the page's markup lacks the order's date, items or summary rows,
 * they are read from its data (`orderData`), said in `fromData`.
 * Answers `{ receipt, converted, fromData }`.
 */
function receiptOf(id, doc, odd, site) {
  // The order's own object in the page's data, looked for only where the markup lacks what it reads.
  let order;
  const data = () => (order === undefined ? (order = orderData(scriptData(doc), id)) : order);
  let fromData = false;
  let date = dateOf(textOf(component(doc, "orderDate")));
  if (date === null && data() !== null) {
    date = dateIn(data());
    fromData = date !== null;
  }
  if (date === null) return null;
  let found = [...doc.querySelectorAll("[data-component='itemTitle']")].map((t) => itemOf(t.closest(".a-fixed-left-grid") ?? t.parentElement));
  if (found.length === 0 && data() !== null) {
    found = dataItems(data());
    fromData ||= found.length > 0;
  }
  const items = [];
  for (const item of found) {
    const line = lineOf(item, items.length + 1, odd, site.origin);
    if (line) items.push(line);
  }
  if (items.length === 0) return null;
  let rows = summaryRows(doc);
  if (rows.length === 0 && data() !== null) {
    rows = dataRows(data());
    fromData ||= rows.length > 0;
  }
  let itemSubtotal = null;
  let beforeTax = null;
  const before = [];
  const taxRows = [];
  const after = [];
  const tenders = [];
  const totals = [];
  // Undefined without a "Payment Grand Total" row; null with one it can't read.
  let converted;
  for (const row of rows) {
    if (totals.length > 0 && REFUND.test(row.label)) {
      if (row.cents !== 0) odd.refunded++;
    } else if (CONVERTED.test(row.label)) {
      converted = convertedOf(row, site.currency);
    } else if (SUBTOTAL.test(row.label)) {
      itemSubtotal = row.cents;
    } else if (GRAND.test(row.label)) {
      totals.push(row.cents);
    } else if (TENDER.test(row.label)) {
      tenders.push({ method: "gift_card", card_brand: null, card_last4: null, amount: money(Math.abs(row.cents)) });
    } else if (BEFORE_TAX.test(row.label)) {
      beforeTax = row.cents;
    } else if (row.cents === 0) {
      continue;
    } else if (totals.length > 0) {
      after.push(row);
    } else if (beforeTax !== null || TAX.test(row.label)) {
      taxRows.push(row);
    } else {
      before.push(row);
    }
  }
  const live = items.filter((l) => l.status !== "cancelled");
  const itemSum = live.reduce((s, l) => s + cents(l.amount), 0);
  if (itemSubtotal !== null && itemSubtotal !== itemSum) {
    share(live, itemSubtotal);
    odd.shared++;
  }
  const lines = [...items];
  const line = (row) => lines.push({
    line_no: lines.length + 1,
    kind: row.cents < 0 ? "discount" : "fee",
    item_code: null,
    description: row.label.slice(0, 200),
    quantity: null,
    unit_price: null,
    amount: money(row.cents),
    tax_codes: [],
  });
  before.forEach(line);
  const sum = () => lines.filter((l) => l.status !== "cancelled").reduce((s, l) => s + cents(l.amount), 0);
  const taxes = [];
  let subtotal;
  if (beforeTax !== null && sum() === beforeTax) {
    subtotal = beforeTax;
    for (const row of taxRows) taxes.push({ code: null, label: row.label.slice(0, 100), rate: null, amount: money(row.cents) });
    if (taxRows.length === 0 && totals.length > 0 && totals[0] - tenders.reduce((s, t) => s + cents(t.amount), 0) !== beforeTax) {
      // A total before VAT and no VAT row: the VAT is what the total adds to it.
      const paidBefore = totals.length > 1 ? 0 : tenders.reduce((s, t) => s + cents(t.amount), 0);
      taxes.push({ code: null, label: "VAT", rate: null, amount: money(totals[0] + paidBefore - beforeTax) });
    }
    for (const row of after) {
      if (row.cents < 0) tenders.push({ method: "voucher", card_brand: null, card_last4: null, amount: money(-row.cents) });
      else odd.unplaced++;
    }
  } else {
    after.forEach(line);
    subtotal = sum();
    // Europe's VAT in the prices: each tax printed, else what the first total adds to the total before it.
    const paidBefore = totals.length > 1 ? 0 : tenders.reduce((s, t) => s + cents(t.amount), 0);
    const vat = site.vat && totals.length > 0 && beforeTax !== null ? totals[0] + paidBefore - beforeTax : 0;
    for (const row of site.vat ? taxRows : []) taxes.push({ code: null, label: row.label.slice(0, 100), rate: null, amount: money(row.cents), included: true });
    if (taxRows.length === 0 && vat > 0) taxes.push({ code: null, label: "VAT", rate: null, amount: money(vat), included: true });
  }
  const total = subtotal + taxes.filter((t) => !t.included).reduce((s, t) => s + cents(t.amount), 0);
  const paidOther = tenders.reduce((s, t) => s + cents(t.amount), 0);
  const charged = totals.length > 0 ? totals[totals.length - 1] : total - paidOther;
  if (total - paidOther !== charged) odd.uneven++;
  const receipt = {
    id: `${ID_PREFIX}${id.replaceAll("-", "_")}`,
    kind: "online",
    date,
    time: null,
    merchant: site.merchant,
    store_id: null,
    store_name: null,
    store_address: null,
    currency: site.currency,
    lines,
    subtotal: money(subtotal),
    taxes,
    total: money(total),
    amount_charged: money(charged),
    tenders,
    return_of: null,
    url: `${site.origin}/your-orders/order-details?orderID=${id.replaceAll("-", "%2D")}`,
  };
  return { receipt, converted, fromData };
}

// Amazon's alert boxes, by kind, and the words of an order list's title in each store's language.
const ALERTS = ["error", "warning", "info"];
const ORDERS_TITLE = /order|commande|ordini|bestellung/i;
// A box the page hides (a template its scripts show when needed) isn't one it shows.
const HIDDEN = ".aok-hidden, .a-hidden, [hidden], [style*='display:none'], [style*='display: none']";
// The error headings said, each at most this long, and at most this many.
const HEADING = 60;
const HEADINGS = 3;

/**
 * The alert boxes `doc` shows (not hidden), by kind, and the headings of
 * its error boxes in Amazon's own words, each once, digits dropped and cut
 * short (they say what went wrong, never whose), added to `headings`.
 */
function alertsOf(doc, headings = []) {
  const shown = { error: 0, warning: 0, info: 0 };
  for (const kind of ALERTS) {
    for (const box of doc.querySelectorAll(`.a-alert-${kind}`)) {
      if (box.closest(HIDDEN)) continue;
      shown[kind]++;
      const heading = kind === "error" ? clip(words(textOf(box.querySelector(".a-alert-heading"))?.replace(/\d/g, "")), HEADING) : null;
      if (heading !== null && !headings.includes(heading) && headings.length < HEADINGS) headings.push(heading);
    }
  }
  return { shown, headings };
}

/** What `alertsOf` found, in words. */
const describeAlerts = (a) => `${ALERTS.map((k) => `${a.shown[k]} ${k}`).join(", ")}, ${a.headings.length ? `error headings: ${a.headings.map((h) => `"${h}"`).join(", ")}` : "no error heading"}`;

/**
 * One order list's answer `answer`, counted into `shape`: its order cards
 * (and those without an order link), order links, links, year filter, alert
 * boxes (all, and those it shows, with its error boxes' headings), inline
 * scripts (and those holding an order number), and of the first one where it
 * landed (its path, digits as `n`), what its title is and its size. Counts,
 * kinds and Amazon's error headings only: nothing else the page says.
 */
function tallyList(shape, answer) {
  const { doc, html } = answer;
  shape.pages++;
  const cards = [...doc.querySelectorAll(CARDS)];
  shape.cards += cards.length;
  shape.unlinked += cards.filter((card) => card.querySelector(CARD_LINK) === null).length;
  shape.orderLinks += [...html.matchAll(ORDER_LINK)].length;
  shape.links += doc.querySelectorAll("a[href]").length;
  if (doc.querySelector("select[name='timeFilter'], #time-filter")) shape.filter++;
  for (const kind of ALERTS) shape.alerts[kind] += doc.querySelectorAll(`.a-alert-${kind}`).length;
  const { shown } = alertsOf(doc, shape.headings);
  for (const kind of ALERTS) shape.shown[kind] += shown[kind];
  const scripts = [...doc.querySelectorAll("script")].filter((script) => !script.hasAttribute("src"));
  shape.scripts += scripts.length;
  shape.numbered += scripts.filter((script) => holds(script.textContent ?? "")).length;
  if (shape.first === null) {
    const title = textOf(doc.querySelector("title"));
    shape.first = {
      at: (/^https:\/\/[^/?#]+(\/[^?#]*)/.exec(answer.url)?.[1] ?? "an address it didn't say").replace(/\d+/g, "n"),
      title: title === null ? "none" : ORDERS_TITLE.test(title) ? "the order list's" : "another page's",
      kb: Math.ceil(html.length / 1024),
    };
  }
}

/** What `tallyList` counted, in words, with the lengths of the order lists the pages' data held (`shape.lists`). */
const describeList = (s) => `${s.pages} pages (the first at ${s.first?.at}, its title ${s.first?.title}, ${s.first?.kb} KB): ${s.cards} order cards (${s.unlinked} without an order link), ${s.orderLinks} order links, ${s.links} links, the year filter on ${s.filter} of them, alert boxes: ${ALERTS.map((k) => `${s.alerts[k]} ${k}`).join(", ")}; shown: ${describeAlerts({ shown: s.shown, headings: s.headings })}; inline scripts: ${s.scripts} (${s.numbered} with an order number), the order lists in their data: ${s.lists.length ? `of ${s.lists.join(", ")} orders` : "none"}`;

defineAdapter(async (ctx) => {
  const domain = String(ctx.manifest?.institutions?.[0]?.domain ?? "").toLowerCase();
  if (!SITES[domain]) {
    ctx.status("failed", { reason: `Amazon: no store is known for ${domain || "this adapter"}` });
    return;
  }
  const site = { ...SITES[domain], domain, origin: `https://www.${domain}` };
  /** A GET (or `init`'s POST) of one of Amazon's pages: `{ doc, html }`, or `{ stop }` with the run's status. */
  async function get(path, init = {}) {
    const response = await ctx.fetch(`${site.origin}${path}`, { ...init, headers: { accept: "text/html", ...init.headers } });
    const html = response.text();
    const kind = pageKind(response, html);
    if (kind === "check") return { stop: ["failed", check(domain)] };
    if (kind === "signed_out" || response.status === 401 || response.status === 403) return { stop: ["signed_out", `${site.merchant}: ${signIn(domain)}`] };
    // A rate limit's answers (ADR-1185 decision 4): on any of these pages, the run stops as busy.
    if (response.status === 429 || response.status === 503) return { status: response.status, busy: limited(response) };
    if (!response.ok) return { status: response.status };
    return { status: response.status, url: String(response.url ?? ""), html, doc: new DOMParser().parseFromString(html, "text/html") };
  }

  const today = new Date();
  const thisYear = today.getFullYear();
  const since = ctx.since;
  const fromYear = since ? Number(since.slice(0, 4)) : FIRST_YEAR;

  // Each year's order list, every page back to `since`, before any POST of
  // Your Payments: an order list fetched after them came back with its year
  // filter and no order (Amazon.ca, live, 2026-12-01).
  const ids = [];
  // The day each order was placed, as its list shows it (when it does).
  const listed = new Map();
  // What the lists answered, counted, never their words: said when they show no order.
  const shape = { pages: 0, cards: 0, unlinked: 0, orderLinks: 0, links: 0, filter: 0, alerts: { error: 0, warning: 0, info: 0 }, shown: { error: 0, warning: 0, info: 0 }, headings: [], scripts: 0, numbered: 0, lists: [], first: null };
  // The order cards without an order link whose order numbers came from their page's data.
  let fromData = 0;
  for (let year = thisYear; year >= fromYear; year--) {
    ctx.progress({ message: `${site.merchant}: the orders of ${year}` });
    let path = `/your-orders/orders?timeFilter=year-${year}`;
    for (let page = 0; page < PAGES && path; page++) {
      const answer = await get(path);
      if (answer.stop) {
        ctx.status(answer.stop[0], { reason: answer.stop[1] });
        return;
      }
      if (answer.busy) {
        ctx.log(`${site.merchant}: the order list of ${year} answered ${answer.busy}`);
        ctx.status("failed", { reason: busy(site) });
        return;
      }
      if (!answer.doc) {
        ctx.status("site_changed", { reason: `${site.merchant}'s order list of ${year} didn't open (HTTP ${answer.status})` });
        return;
      }
      tallyList(shape, answer);
      if (page === 0 && year === thisYear && !answer.doc.querySelector(`select[name='timeFilter'], #time-filter, ${CARDS}`)) {
        ctx.log(`${site.merchant}: the order lists answered ${describeList(shape)}`);
        ctx.status("site_changed", { reason: `${site.merchant}'s order list changed: its year filter and orders weren't found` });
        return;
      }
      const cards = [...answer.doc.querySelectorAll(CARDS)];
      // Cards without their order links (Amazon builds them in the browser since 2026-11-30, from
      // the page's data): their orders from that data, matched to the cards, never guessed.
      let fromPage = null;
      if (cards.some((card) => card.querySelector(CARD_LINK) === null)) {
        const lists = dataOrders(scriptData(answer.doc));
        shape.lists.push(...lists.map((l) => l.length));
        fromPage = cardOrders(cards, lists);
        if (fromPage === null) {
          ctx.log(`${site.merchant}: the order lists answered ${describeList(shape)}`);
          ctx.status("site_changed", { reason: `${site.merchant}'s order list changed: its order cards have no order link, and no list of orders in the page's data matches them` });
          return;
        }
        fromData += cards.filter((card) => card.querySelector(CARD_LINK) === null).length;
      }
      for (const [i, card] of cards.entries()) {
        const own = [...card.querySelectorAll(CARD_LINK)].flatMap((link) => [...link.getAttribute("href").matchAll(ORDER_LINK)].map((m) => m[1]));
        const placed = listedDate(card) ?? fromPage?.[i].date ?? null;
        for (const id of own.length ? own : fromPage ? [fromPage[i].id] : []) {
          if (!ids.includes(id)) ids.push(id);
          if (placed !== null && !listed.has(id)) listed.set(id, placed);
        }
      }
      // The page's other links to an order, as before (never its scripts' words).
      for (const link of answer.doc.querySelectorAll("a[href]")) {
        for (const m of link.getAttribute("href").matchAll(ORDER_LINK)) if (!ids.includes(m[1])) ids.push(m[1]);
      }
      const next = answer.doc.querySelector(".a-pagination .a-last a")?.getAttribute("href");
      path = next && next.startsWith("/") ? next : null;
    }
  }

  // Each order's details, still before Your Payments' POSTs; its charges come after.
  const orders = [];
  let missed = 0;
  let early = 0;
  // The details pages that showed an error box, and its headings.
  const noticed = { pages: 0, headings: [] };
  const odd = { data: 0, unread: 0, cancelled: 0, refunded: 0, converted: 0, unconverted: 0, shared: 0, uneven: 0, unplaced: 0, refunds: 0, offCharged: 0, chargeless: 0, summed: 0 };
  // An order its list shows placed before the day before `since` (a day's slack for the
  // list's time zone) isn't fetched: its details page would only be left out.
  const cutoff = since ? dayBefore(since) : null;
  for (const [i, id] of ids.entries()) {
    ctx.progress({ message: `${site.merchant}: orders`, done: i, total: ids.length });
    if (cutoff && listed.has(id) && listed.get(id) < cutoff) {
      early++;
      continue;
    }
    const answer = await get(`/your-orders/order-details?orderID=${encodeURIComponent(id)}`);
    if (answer.stop) {
      ctx.status(answer.stop[0], { reason: answer.stop[1] });
      if (orders.length) {
        ctx.log(`${site.merchant}: the ${orders.length} orders read before it come without their cards (Your Payments is read after the orders)`);
        await ctx.output.receipts(orders.map((o) => o.receipt));
      }
      return;
    }
    if (answer.busy) {
      ctx.log(`${site.merchant}: order ${i + 1} of ${ids.length}'s details answered ${answer.busy}: the ${orders.length} orders read before it are left out`);
      ctx.status("failed", { reason: busy(site) });
      return;
    }
    // An error box is Amazon's notice (an order needing the person), no sign of limiting: said, the page read.
    if (answer.doc && alertsOf(answer.doc, noticed.headings).shown.error > 0) noticed.pages++;
    const order = answer.doc ? receiptOf(id, answer.doc, odd, site) : null;
    if (order === null) {
      missed++;
      ctx.log(`${site.merchant}: order ${i + 1} of ${ids.length} couldn't be read (HTTP ${answer.status}): left out`);
      continue;
    }
    if (since && order.receipt.date < since) {
      early++;
      continue;
    }
    if (order.fromData) odd.data++;
    orders.push({ id, receipt: order.receipt, converted: order.converted });
  }
  ctx.progress({ message: `${site.merchant}: orders`, done: ids.length, total: ids.length });

  // Your Payments, newest first, until a day before `since`: each order's charges.
  const charges = new Map();
  const tally = { pending: 0, unread: 0 };
  let payments = false;
  let answer = await get(PAYMENTS);
  for (let page = 1; ; page++) {
    ctx.progress({ message: `${site.merchant}: your payments, page ${page}` });
    if (answer.stop?.[0] === "failed") {
      ctx.status(answer.stop[0], { reason: answer.stop[1] });
      return;
    }
    // A rate limit's answer: never a complete run whose receipts quietly lack their cards.
    if (answer.busy) {
      ctx.log(`${site.merchant}: Your Payments answered ${answer.busy} at its page ${page}: the ${orders.length} orders read are left out`);
      ctx.status("failed", { reason: busy(site) });
      return;
    }
    if (answer.stop || !answer.doc) {
      ctx.log(`${site.merchant}: Your Payments ${answer.stop ? "asked to sign in again" : `didn't open (HTTP ${answer.status})`} at its page ${page}: ${page === 1 ? "the receipts come without their cards" : "the charges before it are left out"}`);
      break;
    }
    if (page === 1 && !answer.doc.querySelector(`.apx-transactions-sleeve-header-container, .apx-transaction-date-container, ${NEXT_PAGE}`)) {
      ctx.log(`${site.merchant}: Your Payments changed: its charges weren't found, the receipts come without their cards`);
      break;
    }
    payments = true;
    if (readCharges(answer.doc, since, charges, tally)) break;
    const next = answer.doc.querySelector(NEXT_PAGE);
    if (!next) break;
    if (page === PAYMENT_PAGES) {
      ctx.log(`${site.merchant}: Your Payments has more than ${PAYMENT_PAGES} pages: the charges before them are left out`);
      break;
    }
    // The page's own form, as the page posts it: its hidden fields and the next page's button.
    const body = new URLSearchParams();
    for (const input of (next.closest("form") ?? answer.doc).querySelectorAll("input[type='hidden'][name]")) body.append(input.getAttribute("name"), input.getAttribute("value") ?? "");
    body.append(next.getAttribute("name"), "");
    answer = await get(PAYMENTS, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  }

  // Lists with no order while Your Payments charged some since the day asked: the lists aren't
  // what they were (another page, an error box), never an empty run.
  if (ids.length === 0 && charges.size > 0) {
    ctx.log(`${site.merchant}: the order lists answered ${describeList(shape)}`);
    ctx.status("site_changed", { reason: `${site.merchant}'s order list showed no order, while Your Payments has ${[...charges.values()].reduce((s, l) => s + l.length, 0)} charges of ${charges.size} orders since the day asked: the list changed, or Amazon answered it without its orders` });
    return;
  }

  const receipts = [];
  for (const { id, receipt, converted } of orders) {
    // A charge in another currency it couldn't read, or without Your Payments' cards to carry it, is said.
    if (payments) withCharges(receipt, charges.get(id) ?? [], odd, converted);
    if (converted === null || (converted && !payments)) odd.unconverted++;
    receipts.push(receipt);
  }
  if (shape.shown.error) ctx.log(`${site.merchant}: the order lists showed alert boxes (${describeAlerts({ shown: shape.shown, headings: shape.headings })}): Amazon's notices, read as usual`);
  if (fromData) ctx.log(`${site.merchant}: ${fromData} order cards had no order link: their orders were read from their page's data (its inline scripts)`);
  if (noticed.pages) ctx.log(`${site.merchant}: ${noticed.pages} orders' details showed an error box (${noticed.headings.length ? `error headings: ${noticed.headings.map((h) => `"${h}"`).join(", ")}` : "no error heading"}): Amazon's notices, read as usual`);
  if (odd.data) ctx.log(`${site.merchant}: ${odd.data} orders' details pages lacked their date, items or summary: those were read from the page's data (its inline scripts)`);
  if (odd.uneven) ctx.log(`${site.merchant}: ${odd.uneven} orders' summary charged other than its lines, taxes and gift cards make: kept as Amazon prints it, for Il Conto to flag`);
  if (odd.shared) ctx.log(`${site.merchant}: ${odd.shared} orders' items, at the prices their page shows, don't make the order's own item subtotal (today's prices, another country's tax, or before tax): their lines share that subtotal, without a unit price`);
  if (odd.unplaced) ctx.log(`${site.merchant}: ${odd.unplaced} charges after an order's total had no place on its receipt: left out`);
  if (odd.unread) ctx.log(`${site.merchant}: ${odd.unread} items had no name or price on their order's page: left out of their receipt`);
  if (odd.cancelled) ctx.log(`${site.merchant}: ${odd.cancelled} items were cancelled: written as cancelled`);
  if (odd.refunded) ctx.log(`${site.merchant}: ${odd.refunded} orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction`);
  if (odd.converted) ctx.log(`${site.merchant}: ${odd.converted} orders were charged in another currency: each receipt is in ${site.currency}, as the order is, its card's tender with what it was charged in its own`);
  if (odd.unconverted) ctx.log(`${site.merchant}: ${odd.unconverted} orders were charged in another currency the receipt can't hold (over several charges, without a card charge, or in an amount it couldn't read): each receipt is in ${site.currency}, as the order is, without it`);
  if (odd.refunds) ctx.log(`${site.merchant}: ${odd.refunds} refunds in Your Payments are of these orders: no tenders of their receipts, each the order as paid`);
  if (odd.offCharged) ctx.log(`${site.merchant}: ${odd.offCharged} orders' charges in Your Payments don't make what their summary says was charged: both kept, for Il Conto to flag`);
  if (odd.chargeless) ctx.log(`${site.merchant}: ${odd.chargeless} orders had no charge in Your Payments: their receipts come without their cards`);
  if (odd.summed) ctx.log(`${site.merchant}: ${odd.summed} orders had more charges than a receipt holds: each card's charges are summed into one tender`);
  const read = new Set(receipts.map((r) => r.id));
  const others = [...charges].filter(([id]) => !read.has(`${ID_PREFIX}${id.replaceAll("-", "_")}`)).reduce((s, [, list]) => s + list.length, 0);
  if (others) ctx.log(`${site.merchant}: ${others} charges in Your Payments are of orders not read here: left out`);
  if (tally.pending) ctx.log(`${site.merchant}: ${tally.pending} charges in Your Payments are pending: left out until they complete`);
  if (tally.unread) ctx.log(`${site.merchant}: ${tally.unread} charges in Your Payments couldn't be read: left out`);
  if (early) ctx.log(`${site.merchant}: ${early} orders were placed before the day asked: left out`);
  receipts.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${ids.length} ${site.merchant} orders couldn't be read` });
});
