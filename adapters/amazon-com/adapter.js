// SPDX-License-Identifier: AGPL-3.0-or-later
// Amazon's stores (Amazon.ca, .com, .com.au, .it, .de, .fr): online orders
// as `ilconto.receipts` version 1 receipts, one per order (ADR-1004). The
// same code serves each store, as its own adapter with its own manifest:
// the store is the manifest's institution (so its receipts are that
// store's), and its currency and words follow from it (`SITES`).
//
// It reads the pages the person's own "Your Orders" shows, with their
// session, GETs only: each year's order list (following its pages), then
// each order's details. Every item keeps its ASIN as the store's item code,
// with its name, picture and product page, so Il Conto can link the product
// without asking. The order summary's shipping, discounts and fees are lines
// of their own; its taxes (GST/HST, PST/RST/QST) are the receipt's taxes; a
// gift card or points balance is a tender, so what was charged is what the
// card shows. The shipping address, the buyer's name and the payment card
// are never read into a receipt. An order number (`111-2345678-9012345`) is
// 17 digits in dash-separated groups, which Il Conto's check for card
// numbers would take for one about once in ten: the receipt's id writes it
// with underscores, its link with the dashes encoded. When Amazon asks to confirm a person is
// there (its robot check), the run stops and says so: nothing here answers
// or avoids it. Nothing here writes to Amazon.

const FIRST_YEAR = 2010;
// Each store by its domain: its name on a receipt and its currency.
const SITES = {
  "amazon.ca": { merchant: "Amazon.ca", currency: "CAD" },
  "amazon.com": { merchant: "Amazon.com", currency: "USD" },
  "amazon.com.au": { merchant: "Amazon.com.au", currency: "AUD" },
  "amazon.it": { merchant: "Amazon.it", currency: "EUR" },
  "amazon.de": { merchant: "Amazon.de", currency: "EUR" },
  "amazon.fr": { merchant: "Amazon.fr", currency: "EUR" },
};
const ID_PREFIX = "amazon_";
const ORDER_ID = /^\d{3}-\d{7}-\d{7}$/;
const ORDER_LINK = /orderI[Dd]=(\d{3}-\d{7}-\d{7})/g;
const PAGES = 50;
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

/**
 * The lines of one item block: the item, as the details page lists it
 * (quantity, unit price, seller); null without a name or a price.
 */
function itemLine(block, lineNo, odd, origin) {
  const title = component(block, "itemTitle");
  const link = title?.querySelector("a");
  const name = textOf(link) ?? textOf(title);
  const price = amountOf(component(block, "unitPrice")?.querySelector(".a-offscreen")?.textContent ?? textOf(component(block, "unitPrice")));
  if (name === null || price === null) {
    odd.unread++;
    return null;
  }
  const qtyText = textOf(block.querySelector(".od-item-view-qty")) ?? textOf(component(block, "quantity"))?.replace(/^\D+/, "");
  const qty = qtyText && /^\d+$/.test(qtyText) && Number(qtyText) > 0 ? Number(qtyText) : 1;
  const asin = asinOf(link?.getAttribute("href")) ?? asinOf(block.querySelector("a[href*='/dp/'], a[href*='/gp/product/']")?.getAttribute("href"));
  const seller = clip(textOf(component(block, "orderedMerchant"))?.replace(/^(Sold by|Vendu par|Venduto da|Verkauf durch|Verkauft von)\s*:?\s*/i, "") ?? null, 50);
  const shown = clip(name, 500);
  const image = block.querySelector("img");
  const cancelled = component(block, "cancelled") !== null && textOf(component(block, "cancelled")) !== null;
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
      image_url: [...(https(image?.getAttribute("src")) ?? "")].length <= 2048 ? https(image?.getAttribute("src")) : null,
      url: asin ? `${origin}/dp/${asin}` : null,
      weighted: false,
    },
  };
}

/** The order summary's rows, in order: `{ label, cents }`. */
function summaryRows(doc) {
  const summary = component(doc, "chargeSummary") ?? doc;
  return [...summary.querySelectorAll(".od-line-item-row")].map((row) => {
    const cols = row.querySelectorAll(".a-column");
    const label = textOf(cols[0])?.replace(/:\s*$/, "") ?? "";
    return { label, cents: amountOf(textOf(cols[cols.length - 1])) };
  }).filter((r) => r.label !== "" && r.cents !== null);
}

const SUBTOTAL = /^(item\(s\) subtotal|sous-total|subtotale|zwischensumme)/i;
// "Total before VAT" and Italy's "Totale IVA esclusa": the VAT is what the total adds to it.
const BEFORE_TAX = /^(total before (tax|vat|gst)|total avant (les )?(taxes|tva)|total hors tva|totale iva esclusa|gesamt(betrag|summe)? ohne mwst|summe ohne mwst)/i;
const GRAND = /^(grand total|total for this order|total|totale|montant total|total de la commande|gesamtbetrag|gesamtsumme|summe)$/i;
const TAX = /(gst|hst|pst|rst|qst|tps|tvh|tvp|tvq|vat|tva|iva|mwst|ust\b|\btax|\btaxe)/i;
const TENDER = /(gift card|carte[- ]cadeau|buono regalo|geschenkgutschein|reward|points|récompense|punti)/i;
const REFUND = /(refund|rembours|rimborso|erstattung)/i;
// What a card was charged in its own currency (Amazon.com to a card in AUD):
// v1 has no field for a charge in another currency, so it is left out.
const CONVERTED = /^payment (grand )?total/i;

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
 *   tax; else the prices include the tax (v1 has no tax included in them),
 *   and a promotion after the total is a line;
 * - a gift card or points, a tender; the last total, what was charged;
 *   refunds after it, left out.
 */
function receiptOf(id, doc, odd, site) {
  const date = dateOf(textOf(component(doc, "orderDate")));
  if (date === null) return null;
  const items = [];
  const blocks = [...doc.querySelectorAll("[data-component='itemTitle']")].map((t) => t.closest(".a-fixed-left-grid") ?? t.parentElement);
  for (const block of blocks) {
    const item = itemLine(block, items.length + 1, odd, site.origin);
    if (item) items.push(item);
  }
  if (items.length === 0) return null;
  let itemSubtotal = null;
  let beforeTax = null;
  const before = [];
  const taxRows = [];
  const after = [];
  const tenders = [];
  const totals = [];
  for (const row of summaryRows(doc)) {
    if (totals.length > 0 && REFUND.test(row.label)) {
      if (row.cents !== 0) odd.refunded++;
    } else if (CONVERTED.test(row.label)) {
      odd.converted++;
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
  }
  const total = subtotal + taxes.reduce((s, t) => s + cents(t.amount), 0);
  const paidOther = tenders.reduce((s, t) => s + cents(t.amount), 0);
  const charged = totals.length > 0 ? totals[totals.length - 1] : total - paidOther;
  if (total - paidOther !== charged) odd.uneven++;
  return {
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
}

defineAdapter(async (ctx) => {
  const domain = String(ctx.manifest?.institutions?.[0]?.domain ?? "").toLowerCase();
  if (!SITES[domain]) {
    ctx.status("failed", { reason: `Amazon: no store is known for ${domain || "this adapter"}` });
    return;
  }
  const site = { ...SITES[domain], domain, origin: `https://www.${domain}` };
  /** A GET of one of Amazon's pages: `{ doc, html }`, or `{ stop }` with the run's status. */
  async function get(path) {
    const response = await ctx.fetch(`${site.origin}${path}`, { headers: { accept: "text/html" } });
    const html = response.text();
    const kind = pageKind(response, html);
    if (kind === "check") return { stop: ["failed", check(domain)] };
    if (kind === "signed_out" || response.status === 401 || response.status === 403) return { stop: ["signed_out", `${site.merchant}: ${signIn(domain)}`] };
    if (!response.ok) return { status: response.status };
    return { status: response.status, html, doc: new DOMParser().parseFromString(html, "text/html") };
  }

  const today = new Date();
  const thisYear = today.getFullYear();
  const since = ctx.since;
  const fromYear = since ? Number(since.slice(0, 4)) : FIRST_YEAR;

  const ids = [];
  for (let year = thisYear; year >= fromYear; year--) {
    ctx.progress({ message: `${site.merchant}: the orders of ${year}` });
    let path = `/your-orders/orders?timeFilter=year-${year}`;
    for (let page = 0; page < PAGES && path; page++) {
      const answer = await get(path);
      if (answer.stop) {
        ctx.status(answer.stop[0], { reason: answer.stop[1] });
        return;
      }
      if (!answer.doc) {
        ctx.status("site_changed", { reason: `${site.merchant}'s order list of ${year} didn't open (HTTP ${answer.status})` });
        return;
      }
      if (page === 0 && year === thisYear && !answer.doc.querySelector("select[name='timeFilter'], #time-filter, .order-card, .js-order-card")) {
        ctx.status("site_changed", { reason: `${site.merchant}'s order list changed: its year filter and orders weren't found` });
        return;
      }
      for (const m of answer.html.matchAll(ORDER_LINK)) if (ORDER_ID.test(m[1]) && !ids.includes(m[1])) ids.push(m[1]);
      const next = answer.doc.querySelector(".a-pagination .a-last a")?.getAttribute("href");
      path = next && next.startsWith("/") ? next : null;
    }
  }

  const receipts = [];
  let missed = 0;
  let early = 0;
  const odd = { unread: 0, cancelled: 0, refunded: 0, converted: 0, shared: 0, uneven: 0, unplaced: 0 };
  for (const [i, id] of ids.entries()) {
    ctx.progress({ message: `${site.merchant}: orders`, done: i, total: ids.length });
    const answer = await get(`/your-orders/order-details?orderID=${encodeURIComponent(id)}`);
    if (answer.stop) {
      ctx.status(answer.stop[0], { reason: answer.stop[1] });
      if (receipts.length) await ctx.output.receipts(receipts);
      return;
    }
    const receipt = answer.doc ? receiptOf(id, answer.doc, odd, site) : null;
    if (receipt === null) {
      missed++;
      ctx.log(`${site.merchant}: order ${i + 1} of ${ids.length} couldn't be read (HTTP ${answer.status}): left out`);
      continue;
    }
    if (since && receipt.date < since) {
      early++;
      continue;
    }
    receipts.push(receipt);
  }
  ctx.progress({ message: `${site.merchant}: orders`, done: ids.length, total: ids.length });
  if (odd.uneven) ctx.log(`${site.merchant}: ${odd.uneven} orders' summary charged other than its lines, taxes and gift cards make: kept as Amazon prints it, for Il Conto to flag`);
  if (odd.shared) ctx.log(`${site.merchant}: ${odd.shared} orders' items, at the prices their page shows, don't make the order's own item subtotal (today's prices, another country's tax, or before tax): their lines share that subtotal, without a unit price`);
  if (odd.unplaced) ctx.log(`${site.merchant}: ${odd.unplaced} charges after an order's total had no place on its receipt: left out`);
  if (odd.unread) ctx.log(`${site.merchant}: ${odd.unread} items had no name or price on their order's page: left out of their receipt`);
  if (odd.cancelled) ctx.log(`${site.merchant}: ${odd.cancelled} items were cancelled: written as cancelled`);
  if (odd.refunded) ctx.log(`${site.merchant}: ${odd.refunded} orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction`);
  if (odd.converted) ctx.log(`${site.merchant}: ${odd.converted} orders were charged in another currency: each receipt is in ${site.currency}, as the order is`);
  if (early) ctx.log(`${site.merchant}: ${early} orders were placed before the day asked: left out`);
  receipts.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${ids.length} ${site.merchant} orders couldn't be read` });
});
