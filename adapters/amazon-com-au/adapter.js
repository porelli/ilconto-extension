// SPDX-License-Identifier: AGPL-3.0-or-later
// Amazon's stores (Amazon.ca, .com, .com.au, .it, .de, .fr): online orders
// as `ilconto.receipts` receipts (format 1.3), one per order (ADR-1004). The
// same code serves each store, as its own adapter with its own manifest:
// the store is the manifest's institution (so its receipts are that
// store's), and its currency and words follow from it (`SITES`).
//
// It reads the pages the person's own "Your Orders" shows, with their
// session, GETs only: each year's order list (following its pages), then
// each order's details, but for an order its list shows placed before the
// day before the day asked, which isn't fetched. Since 2026-11-30 Amazon
// answers a fetch of an order list with cards that have no order link and
// no order number anywhere, while the tab's navigation to the same address
// gets them (live, Amazon.ca, 2026-12-01): so each order list is opened in
// the run's own tab, one page after the other as a person opens them
// (`ctx.page.navigate`, the `navigate` capability, Il Conto's ADR-1228),
// and read once it loaded. An order's details page is still complete when
// fetched, so it is fetched; one that comes without its date, items or
// summary is opened in the tab too, and so is every one after it. Every
// item keeps its ASIN as the store's item code, with its name, picture and
// product page, so Il Conto can link the product without asking, and, when
// its order list says until when it can be returned ("Return or replace
// items: Eligible through December 31, 2026", by item, matched to its line by
// its ASIN), that day as its `return_by` (format 1.2, Il Conto's ADR-1261).
// An item's department is Amazon's own category for it, from its product
// page's breadcrumb ("Home & Kitchen › Small Appliances › …"): the first
// level as `department`, the whole as `department_path`; its seller ("Sold
// by …") is its `seller`, never its department (format 1.3). The product
// pages are fetched last, after Your Payments, once per ASIN of the run's
// receipts (the newest first), at most PRODUCT_PAGES a run: one that's busy
// or asks for the robot check stops them there, the run's receipts kept,
// those left without a department (said); an item whose page has no
// breadcrumb (digital, gone) has none. What Il Conto already has of the
// store (the manifest's `known`, Il Conto's ADR-1283, told to a run that
// sends to it alone, ADR-1329) is skipped: an order whose receipt it has
// complete isn't fetched or sent again, and an item whose department it has
// keeps its product page unread (its line then comes without it: the
// earlier receipt's has it), so the PRODUCT_PAGES go to new items only.
// The order
// summary's shipping, discounts and fees are lines of their own; its taxes
// (GST/HST, PST/RST/QST) are the receipt's taxes, and in Europe its VAT,
// already in the prices, is a tax `included`; a gift card or points balance
// is a tender, so what was charged is what the card shows. After the orders
// it fetches "Your Payments" (newest first, back to the day asked; its next
// page is the page's own form, POSTed as the page posts it, a read): every
// page of Your Orders is read before the first of those POSTs, as an order
// list read after them came back from Amazon.ca with its year filter but
// without an order (live, 2026-12-01), and a run whose lists show no order
// while Your Payments names some fails, saying the lists' shape. An order
// list opened in the tab whose cards have no order link is a changed site,
// its shape said (counts only). An error box is no sign of a busy site
// (Amazon.ca shows "Action is required on one or more of your orders." on
// every visit while an order needs the person): its headings are said in
// the log, and the page read as usual. A list, details page or page of
// Your Payments Amazon answers HTTP 429 or 503 (a rate limit's answers,
// ADR-1185 decision 4; its Retry-After said in the log, never waited on)
// stops the run at once, failed as busy, with nothing kept and no further
// request: a run that can't read every order never ends complete or as a
// changed site. Each order's charges are its receipt's tenders, one per
// charge (Amazon charges each shipment), by the card's brand and last four
// digits only, each with the day it was charged (`paid_on`), and, for an
// order charged in another currency (Amazon.com to a card in AUD), with what
// the card was charged in it (`charged`); a refund there is no tender of the order as paid, and a
// pending charge waits until it completes. A digital or subscription order
// (its number a letter and two digits first, `D01-…`: Amazon.com.au's Prime
// membership, live 2026-12-22) has its details on another page
// (`/gp/css/order-details`), whose shape isn't known, so it isn't fetched:
// its receipt is what Your Payments shows of it, its charges as an order's
// tenders, dated the first one's day, its one line Amazon's label for it
// ("AmznPrimeAU Membership", the line's block after its order's link), and
// each of its refunds a refund receipt of its own (`return_of` the order's),
// without items or taxes, which that page doesn't show. A payment method
// Amazon names by its card holder ("<name> ****4444") rather than a brand is
// "other", by its last four digits only: no name is ever sent. Without that page (signed out
// there, or an answer that isn't a rate limit's) the receipts still come,
// without their cards. Your Payments shows recent activity only: a page that
// is Your Payments (its title or heading in the store's words, or its form)
// and lists no charge says so, the receipts without their cards (accounts
// whose last orders are years old, live on .de, .it and .com, 2026-12-01);
// only a page that isn't recognisably Your Payments says it changed. The shipping address and the buyer's
// name are never read into a receipt, but in the store's own document, which
// holds them as Amazon prints them (1.7.0, Il Conto's ADR-1431): for a run
// whose Il Conto keeps such documents (`ctx.extension.takes` lists
// `receipts.store_document`, ADR-1002 decision 41; never for files alone or
// an older Il Conto, nor in Il Conto's harness), each order's "Invoice" menu
// is fetched (`/your-orders/invoice/popover`, the operator's check of
// 2026-12-27, its link taken from the details page): an order with one
// seller's invoice there, a PDF on the store's own host, sends it; any other
// sends the menu's "Printable Order Summary" as a saved page, its scripts,
// forms, links, remote pictures and style sheets taken out (`savedPage`), as
// Il Conto shows it in a sandbox that loads nothing. At most DOCUMENTS
// orders a run, the newest first, after the product pages; one that's busy or
// asks for the robot check stops them, the receipts kept. The orders sent
// with their document are kept (`ctx.extension.keep`, once Il Conto took the
// run), so a later run never fetches it again. A seller's invoice is fetched
// with `ctx.extension.stay` (1.7.1): redirected to a host the manifest doesn't
// declare, the guard blocks it as any, but only that fetch fails, its host
// named (never its path or query) and the order's printable summary sent
// instead; the run goes on. An order Il Conto has complete but without its
// document (an Il Conto that says so, `import.known.documents`) is read again
// for it (1.7.2): within the run's days and the same limits, the newest first,
// sent again as it was with its document, or not at all. Older ones, outside
// the run's days (1.7.3), get theirs from an Il Conto that takes a receipt's
// document alone (`receipts.document_only`, Il Conto's ADR-1454): a few a run
// (OLDER_DOCUMENTS, the newest first, within the run's limits), each read
// from its "Invoice" menu by its number, and sent as the document alone, the
// receipt as Il Conto has it: never sent again. An order number (`111-2345678-9012345`) is
// 17 digits in dash-separated groups, which Il Conto's check for card
// numbers would take for one about once in ten: the receipt's id writes it
// with underscores, its link with the dashes encoded. When Amazon asks to confirm a person is
// there (its robot check), the run stops and says so: nothing here answers
// or avoids it. Nothing here writes to Amazon.

const FIRST_YEAR = 2010;
// Each store by its domain: its name on a receipt, its currency, and whether
// its prices include the VAT (`vat`: Europe's), so a tax its summary prints
// beside prices that include it is a tax `included` in them.
// `payments`: the words of Your Payments' title or heading in its languages
// (English on every store, which each can show).
const SITES = {
  "amazon.ca": { merchant: "Amazon.ca", currency: "CAD", payments: ["your payments", "transactions", "vos paiements"] },
  "amazon.com": { merchant: "Amazon.com", currency: "USD", payments: ["your payments", "transactions", "tus pagos", "transacciones"] },
  "amazon.com.au": { merchant: "Amazon.com.au", currency: "AUD", payments: ["your payments", "transactions"] },
  "amazon.it": { merchant: "Amazon.it", currency: "EUR", vat: true, payments: ["i miei pagamenti", "transazioni", "your payments", "transactions"] },
  "amazon.de": { merchant: "Amazon.de", currency: "EUR", vat: true, payments: ["meine zahlungen", "ihre zahlungen", "transaktionen", "your payments", "transactions"] },
  "amazon.fr": { merchant: "Amazon.fr", currency: "EUR", vat: true, payments: ["vos paiements", "mes paiements", "transactions", "your payments"] },
};
const ID_PREFIX = "amazon_";
/** An order's receipt id: its number with underscores (a dashed one would read as a card number). */
const receiptId = (order) => `${ID_PREFIX}${order.replaceAll("-", "_")}`;
// An order number: three digits, or a letter and two digits for a digital or subscription order
// (`D01-…`, Amazon.com.au's Prime membership on Your Payments, live 2026-12-22), then 7 and 7.
const ORDER = "[A-Z0-9]\\d{2}-\\d{7}-\\d{7}";
const ORDER_LINK = new RegExp(`orderI[Dd]=(${ORDER})`, "g");
const ORDER_ID = new RegExp(`(?<![A-Za-z0-9])(${ORDER})`);
/** Whether order `id` is a digital or subscription order (its number starts with a letter). */
const digital = (id) => /^[A-Z]/.test(id);
const PAGES = 50;
// Your Payments, 20 charges a page: at most this many pages a run.
const PAYMENTS = "/cpe/yourpayments/transactions";
const PAYMENT_PAGES = 100;
// The format's most tenders on one receipt.
const MAX_TENDERS = 50;
const CARDS = ".order-card, .js-order-card";
// An order card's link to its order (`orderID=`, any order number, a digital one's too).
const CARD_LINK = "a[href*='orderID='], a[href*='orderId=']";
// An order list's items: each in its card's item box, or in its carousel (an order of several items).
const LIST_ITEMS = ".item-box, .yo-enhanced-item-carousel__card";
const PRODUCT_LINK = "a[href*='/dp/'], a[href*='/gp/product/']";
// The day an item can be returned until, as an order list says it (Amazon.ca, live, 2026-12-03:
// "Return or replace items: Eligible through December 31, 2026", "Return items: Eligible through ...");
// an item whose window closed, or that can't be returned, says nothing like it. In English only: the
// other stores' words for it aren't known yet, so none is read there.
const RETURN_BY = /\breturn(?: or replace)? items?\s*:\s*eligible through\s+(.+)$/i;
// The most days after its order an item's return day may be (the format's).
const RETURN_DAYS = 3650;
// The product pages a run fetches at most, for its items' departments.
const PRODUCT_PAGES = 50;
// A product page's breadcrumb: its levels' links, top to bottom (Amazon.ca, live, 2026-12-04).
const BREADCRUMB = "#wayfinding-breadcrumbs_feature_div li:not(.a-breadcrumb-divider) a";
// The format's limits: a department's characters, a path's levels.
const DEPARTMENT = 50;
const LEVELS = 8;
// A seller's characters (the format's).
const SELLER = 200;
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

/**
 * The day each item of an order card can be returned until, by its ASIN, as
 * the list says it (`RETURN_BY`): a Map of ASIN to YYYY-MM-DD, without the
 * items that say no such day.
 */
function returnsOf(card) {
  const out = new Map();
  for (const item of card.querySelectorAll(LIST_ITEMS)) {
    const asin = asinOf(item.querySelector(PRODUCT_LINK)?.getAttribute("href"));
    if (asin === null || out.has(asin)) continue;
    for (const el of item.querySelectorAll("span, div")) {
      const m = RETURN_BY.exec(textOf(el) ?? "");
      const day = m ? dateOf(m[1]) : null;
      if (day !== null) {
        out.set(asin, day);
        break;
      }
    }
  }
  return out;
}

/**
 * `receipt`'s item lines, each with the day its order list said it can be
 * returned until (`returns`, by ASIN) as its `return_by`: only a line not
 * cancelled, and only a day on or after the order's and at most
 * `RETURN_DAYS` after it (Il Conto holds a receipt back otherwise), the
 * others counted in `odd.returnOff`.
 */
function withReturns(receipt, returns, odd) {
  if (!returns || returns.size === 0) return;
  const start = Date.parse(`${receipt.date}T00:00:00Z`);
  for (const line of receipt.lines) {
    const day = line.kind === "item" && line.status !== "cancelled" && line.item_code ? returns.get(line.item_code) : undefined;
    if (day === undefined) continue;
    const days = (Date.parse(`${day}T00:00:00Z`) - start) / 86400000;
    if (!(days >= 0 && days <= RETURN_DAYS)) {
      odd.returnOff++;
      continue;
    }
    line.return_by = day;
    odd.returnable++;
  }
}

/** A product page's breadcrumb, top to bottom, each level cut to the format's limit; empty without one. */
function breadcrumbOf(doc) {
  return [...doc.querySelectorAll(BREADCRUMB)].map((a) => clip(textOf(a), DEPARTMENT)).filter((l) => l !== null).slice(0, LEVELS);
}

/**
 * Each item line of `receipts` with its department, from its product page
 * (`get`, a fetch of `/dp/<ASIN>`): once per ASIN, the newest receipts'
 * first, at most PRODUCT_PAGES. A busy page or the robot check stops them
 * (said, the receipts kept). Counted in `odd`: `departments` (lines),
 * `departmentless` (pages without a breadcrumb), `departmentsLeft`
 * (ASINs not fetched), `departmentsStopped` (why they stopped).
 */
async function withDepartments(receipts, get, odd, known) {
  const newest = [...receipts].sort((a, b) => b.date.localeCompare(a.date));
  const all = [...new Set(newest.flatMap((r) => r.lines.filter((l) => l.kind === "item" && l.item_code).map((l) => l.item_code)))];
  // An item whose department Il Conto already has (its `known`): its page isn't read again.
  const asins = all.filter((asin) => known.get(asin)?.department !== true);
  odd.departmentsKnown = all.length - asins.length;
  const paths = new Map();
  for (const [i, asin] of asins.entries()) {
    if (i === PRODUCT_PAGES) {
      odd.departmentsLeft = asins.length - i;
      break;
    }
    const answer = await get(`/dp/${asin}`);
    if (answer.stop || answer.busy) {
      odd.departmentsStopped = answer.busy ?? "the robot check or a sign-in";
      odd.departmentsLeft = asins.length - i;
      break;
    }
    const path = answer.doc ? breadcrumbOf(answer.doc) : [];
    if (path.length > 0) paths.set(asin, path);
    else odd.departmentless++;
  }
  for (const r of receipts) {
    for (const line of r.lines) {
      const path = line.kind === "item" ? paths.get(line.item_code) : undefined;
      if (path === undefined) continue;
      line.department = path[0];
      line.department_path = path;
      odd.departments++;
    }
  }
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
 * An item's line (quantity, unit price, seller, product), from what its
 * page says of it: `{ name, price, qty, asin, seller, image,
 * cancelled }`; null without a name or a price.
 */
function lineOf(item, lineNo, odd, origin) {
  const { name, price, asin, cancelled } = item;
  if (name === null || price === null) {
    odd.unread++;
    return null;
  }
  const qty = item.qty && /^\d+$/.test(item.qty) && Number(item.qty) > 0 ? Number(item.qty) : 1;
  const seller = clip(item.seller?.replace(/^(Sold by|Vendu par|Venduto da|Verkauf durch|Verkauft von)\s*:?\s*/i, "") ?? null, SELLER);
  const shown = clip(name, 500);
  if (cancelled) odd.cancelled++;
  return {
    line_no: lineNo,
    kind: "item",
    item_code: asin,
    description: shown,
    description_alt: null,
    department: null,
    ...(seller ? { seller } : {}),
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

// Your Payments' own form: its widget's state, or posted back to its address.
const PAYMENTS_FORM = "input[name='ppw-widgetState'], form[action*='/cpe/yourpayments']";
// A Your Payments page's charges (its sleeves' headers and days), or its next page.
const SLEEVES = ".apx-transactions-sleeve-header-container, .apx-transaction-date-container";

/**
 * Whether `doc` is recognisably Your Payments of `site`: its title or a
 * heading in the store's words, or its own form.
 */
function isPayments(doc, site) {
  const named = (el) => site.payments.some((w) => (textOf(el) ?? "").toLowerCase().includes(w));
  return named(doc.querySelector("title")) || [...doc.querySelectorAll("h1, h2")].some(named) || doc.querySelector(PAYMENTS_FORM) !== null;
}

const PENDING = /^(pending|en attente|en cours|in sospeso|in attesa|in elaborazione|ausstehend|in bearbeitung)/i;
const NEXT_PAGE = "input[name^='ppw-widgetEvent:DefaultNextPageNavigationEvent']";
// Each a whole word: a name that holds one ("Visakh") is no brand.
const BRANDS = [
  [/\bvisa\b/i, "VISA"], [/\bmaster\s*card\b/i, "MASTERCARD"], [/\bamerican express\b|\bamex\b/i, "AMEX"], [/\bdiscover\b/i, "DISCOVER"],
  [/\bjcb\b/i, "JCB"], [/\bdiners\b/i, "DINERS"], [/\binterac\b/i, "INTERAC"], [/\bunion\s*pay\b/i, "UNIONPAY"],
];

/**
 * How a charge of Your Payments paid, from its method ("Visa ****4444",
 * "Amazon.ca Gift Card"): a card by its brand and last four digits; a gift
 * card or points; else another method, by its last four digits only. The
 * label of a card Amazon names by its holder ("<name> ****4444", live on
 * Amazon.com.au, 2026-12-22) is no brand: no word of it is ever sent.
 */
function methodOf(text) {
  if (TENDER.test(text)) return { method: "gift_card", card_brand: null, card_last4: null };
  const last4 = /\*+\s*(\d{4})(?!\d)/.exec(text)?.[1] ?? null;
  const brand = BRANDS.find(([re]) => re.test(text))?.[1];
  if (brand) return { method: "card", card_brand: brand, card_last4: last4 };
  return { method: "other", card_brand: null, card_last4: last4 };
}

/**
 * The completed charges of one Your Payments page `doc`, newest first, added
 * to `charges` (by order number: `{ date, how, cents, refund, label }`).
 * A digital or subscription order's charge has a block of its own after its
 * order's link, Amazon's label for what it is ("AmznPrimeAU Membership"):
 * its `label` (null for any other order). Answers whether the page reached a
 * day before `since`, where the reading stops.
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
      const id = ORDER_ID.exec(`${link?.getAttribute("href") ?? ""} ${textOf(link) ?? ""}`)?.[1];
      if (date === null || how === null || amount === null || !id) {
        tally.unread++;
        continue;
      }
      // The label's block: the line's first block after its method and amount without a link.
      const label = digital(id) ? textOf([...el.children].find((block) => block.matches(".a-section") && !block.querySelector("a[href]"))) : null;
      if (!charges.has(id)) charges.set(id, []);
      charges.get(id).push({ date, how: methodOf(how), cents: Math.abs(amount), refund: amount > 0 || /^\W*(refund|rembours|rimborso|erstattung)/i.test(textOf(link)), label });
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

// A digital or subscription order's line when Your Payments shows no label for it.
const UNLABELLED = "Digital or subscription order";

/**
 * The receipts of digital or subscription order `id` from its `charges` in
 * Your Payments (newest first), as that page shows them: its details page
 * (`/gp/css/order-details`, whose shape isn't known) isn't read. Its charges
 * are one receipt, dated the oldest one's day, its one line Amazon's label
 * for it, each charge a tender as an order's (`withCharges`); each refund a
 * receipt of its own on its day, `return_of` the order's, its one line a
 * return. No item code, tax or detail: Your Payments shows none. Counted in
 * `odd`: `digital` (charges and refunds), `digitalRefunds`, `unlabelled`.
 */
function digitalReceipts(id, charges, site, odd) {
  const label = charges.find((c) => c.label !== null)?.label ?? null;
  if (label === null) odd.unlabelled++;
  const description = clip(label ?? UNLABELLED, 500);
  const url = `${site.origin}/gp/css/order-details?orderID=${id.replaceAll("-", "%2D")}`;
  const of = (rid, date, sign, total, charged, returnOf) => ({
    id: rid,
    kind: "online",
    date,
    time: null,
    merchant: site.merchant,
    store_id: null,
    store_name: null,
    store_address: null,
    currency: site.currency,
    lines: [{ line_no: 1, kind: sign > 0 ? "item" : "return", item_code: null, description, quantity: null, unit_price: null, amount: money(sign * total), tax_codes: [] }],
    subtotal: money(sign * total),
    taxes: [],
    total: money(sign * total),
    amount_charged: money(sign * charged),
    tenders: [],
    return_of: returnOf,
    url,
  });
  const onCard = (list) => list.filter((c) => c.how.method !== "gift_card").reduce((s, c) => s + c.cents, 0);
  const out = [];
  const paid = charges.filter((c) => !c.refund);
  if (paid.length > 0) {
    const receipt = of(receiptId(id), paid[paid.length - 1].date, 1, paid.reduce((s, c) => s + c.cents, 0), onCard(paid), null);
    withCharges(receipt, paid, odd, undefined);
    out.push(receipt);
  }
  // Each refund on its day, oldest first: a second one that day is `_2`, and so on.
  const days = new Map();
  for (const c of charges.filter((x) => x.refund).reverse()) {
    const n = (days.get(c.date) ?? 0) + 1;
    days.set(c.date, n);
    const refund = of(`${receiptId(id)}_refund_${c.date.replaceAll("-", "")}${n > 1 ? `_${n}` : ""}`, c.date, -1, c.cents, onCard([c]), receiptId(id));
    refund.tenders.push({ ...c.how, amount: money(-c.cents), ...(CHARGED_ON.has(c.how.method) ? { paid_on: c.date } : {}) });
    out.push(refund);
    odd.digitalRefunds++;
  }
  odd.digital += charges.length;
  return out;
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
 * Answers `{ receipt, converted }`.
 */
function receiptOf(id, doc, odd, site) {
  const date = dateOf(textOf(component(doc, "orderDate")));
  if (date === null) return null;
  const found = [...doc.querySelectorAll("[data-component='itemTitle']")].map((t) => itemOf(t.closest(".a-fixed-left-grid") ?? t.parentElement));
  const items = [];
  for (const item of found) {
    const line = lineOf(item, items.length + 1, odd, site.origin);
    if (line) items.push(line);
  }
  if (items.length === 0) return null;
  const rows = summaryRows(doc);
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
    id: receiptId(id),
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
  return { receipt, converted };
}

// The store's own document of an order (1.7.0, Il Conto's ADR-1431), for an Il Conto that keeps it.
const STORE_DOCUMENT = "receipts.store_document";
// The orders a run fetches a document for at most, the newest first.
const DOCUMENTS = 30;
// The most a document holds (the format's, decoded), and the most a run's documents hold together.
const DOCUMENT_BYTES = 10 * 1024 * 1024;
const RUN_DOCUMENT_BYTES = 24 * 1024 * 1024;
// The order numbers kept as sent with their document, the newest first (under the extension's 16 KiB).
const KEPT_DOCUMENTS = 600;
// An Il Conto that takes a receipt sent before as its document alone (Il Conto's ADR-1454, format 1.4).
const DOCUMENT_ONLY = "receipts.document_only";
// The older orders (outside the run's days) whose document a run reads at most, the newest first: a few
// pages more a run, as a person opens them, until none is owed.
const OLDER_DOCUMENTS = 10;
// The older orders tried without getting their document, kept so the others go first next run.
const KEPT_TRIED = 50;
// An order's "Invoice" menu, linked from its details page (the operator's check, 2026-12-27).
const INVOICE_MENU = "/your-orders/invoice/popover";
// The menu's "Printable Order Summary" (and its older address), and a seller's own invoice, a PDF.
const PRINTABLE = /^\/(?:your-orders\/order-details\/printable|gp\/css\/summary\/print\.html)$/;
const SELLER_INVOICE = /^\/documents\/download\/|\.pdf$/i;
// What a saved page loses: what runs, loads, embeds or submits anything.
const UNSAVED = "script, noscript, iframe, frame, frameset, object, embed, applet, link, base, meta, template, input, button, select, textarea, option, video, audio, source, track, canvas, map, area, dialog, portal";
// The attributes that name an address (each removed, but an `href` to the page itself and a `src` of a `data:` picture).
const ADDRESSES = new Set(["href", "src", "srcset", "imagesrcset", "srcdoc", "action", "formaction", "poster", "background", "data", "ping", "cite", "longdesc", "usemap", "manifest", "lowsrc", "dynsrc", "codebase", "archive", "profile", "xlink:href"]);
// A saved page's own few styles (its own style sheets are on another host, not fetched), and the policy it declares.
const PAGE_STYLE = "body{font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111;margin:16px}table{border-collapse:collapse}td,th{padding:2px 4px;vertical-align:top}h1{font-size:20px}.a-offscreen{position:absolute;left:-9999px}";
const PAGE_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'";
const DATA_PICTURE = /^\s*data:image\//i;

/** CSS `text` without what loads anything: its `@import`s, and each `url(...)` but a `data:` one. */
const inert = (text) => String(text).replace(/@import[^;]*;?/gi, "").replace(/url\(\s*(?!['"]?\s*data:)[^)]*\)/gi, "none");

/**
 * Order page `doc` as a saved page that runs, loads and submits nothing, as
 * Il Conto shows it (ADR-1431: served with `default-src 'none'` and
 * `sandbox`): its scripts, frames, embeds, style sheets, `<base>`, `<meta>`,
 * form fields, media, what it hides, comments and remote pictures removed;
 * its forms' contents kept, without the forms; every event handler, `data-`
 * attribute and address dropped (a link keeps its words); its own styles
 * kept without what they load. Its head declares UTF-8, the same policy and
 * a few styles of its own. Answers the page as text.
 */
function savedPage(doc) {
  for (const el of [...doc.querySelectorAll(`${UNSAVED}, ${HIDDEN}`)]) el.remove();
  for (const form of [...doc.querySelectorAll("form")]) form.replaceWith(...form.childNodes);
  for (const img of [...doc.querySelectorAll("img")]) if (!DATA_PICTURE.test(img.getAttribute("src") ?? "")) img.remove();
  for (const style of doc.querySelectorAll("style")) style.textContent = inert(style.textContent);
  for (const el of doc.querySelectorAll("*")) {
    for (const name of el.getAttributeNames()) {
      const n = name.toLowerCase();
      const value = el.getAttribute(name);
      if (n === "style") el.setAttribute(name, inert(value));
      else if (n.startsWith("on") || n.startsWith("data-")) el.removeAttribute(name);
      else if ((ADDRESSES.has(n) || n.endsWith(":href")) && !(n === "href" && value.startsWith("#")) && !(n === "src" && DATA_PICTURE.test(value))) el.removeAttribute(name);
    }
  }
  const comments = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 8) child.remove();
      else comments(child);
    }
  };
  comments(doc);
  const meta = (attributes) => {
    const el = doc.createElement("meta");
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    return el;
  };
  const style = doc.createElement("style");
  style.textContent = PAGE_STYLE;
  doc.head.prepend(meta({ charset: "utf-8" }), meta({ "http-equiv": "Content-Security-Policy", content: PAGE_POLICY }), style);
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

/** Where `href` (relative or not) leads from the store at `origin`: `{ own, host, path, pathname }`, or null (none, not https, no address). */
function placeOf(href, origin) {
  if (typeof href !== "string" || href.trim() === "") return null;
  let url;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  return { own: url.origin === origin, host: url.hostname, path: `${url.pathname}${url.search}`, pathname: url.pathname };
}

/**
 * Order `id`'s "Invoice" menu, as its details page `doc` links it (an
 * anchor, or a popover's `url`) on the store at `origin`; else its address
 * by the order's number.
 */
function invoiceMenuOf(doc, id, origin) {
  for (const el of doc.querySelectorAll("a[href*='/invoice/popover'], [data-a-popover*='/invoice/popover']")) {
    let href = el.getAttribute("href");
    if (href === null) {
      try {
        href = JSON.parse(el.getAttribute("data-a-popover")).url;
      } catch {
        href = null;
      }
    }
    const at = placeOf(href, origin);
    if (at !== null && at.own && at.pathname === INVOICE_MENU) return at.path;
  }
  return `${INVOICE_MENU}?orderId=${encodeURIComponent(id)}`;
}

/**
 * What an order's "Invoice" menu `doc` offers on the store at `origin`: its
 * printable summary's path (the first, on the store's host), the seller's
 * invoices there (paths, each once), and the hosts of those elsewhere.
 */
function menuOf(doc, origin) {
  const menu = { printable: null, invoices: [], away: [] };
  for (const a of doc.querySelectorAll("a[href]")) {
    const at = placeOf(a.getAttribute("href"), origin);
    if (at === null) continue;
    if (PRINTABLE.test(at.pathname)) {
      if (at.own && menu.printable === null) menu.printable = at.path;
    } else if (SELLER_INVOICE.test(at.pathname)) {
      const list = at.own ? menu.invoices : menu.away;
      const key = at.own ? at.path : at.host;
      if (!list.includes(key)) list.push(key);
    }
  }
  return menu;
}

// SHA-256 (FIPS 180-4): an adapter's scope has no `crypto` (runner/scope.js), and a document names its bytes' hash.
const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const ror = (x, n) => (x >>> n) | (x << (32 - n));

/** The SHA-256 of `bytes` (a Uint8Array), as 64 lower-case hex digits. */
function sha256(bytes) {
  const size = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(size);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(size - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(size - 4, (bytes.length * 8) >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  for (let at = 0; at < size; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
      const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [k, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    [a, b, c, d, e, f, g, k].forEach((v, i) => {
      h[i] = (h[i] + v) | 0;
    });
  }
  return h.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** `bytes` (a Uint8Array) in base64, with its padding and no line breaks (RFC 4648). */
function base64(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    parts.push(`${BASE64[n >>> 18]}${BASE64[(n >>> 12) & 63]}${i + 1 < bytes.length ? BASE64[(n >>> 6) & 63] : "="}${i + 2 < bytes.length ? BASE64[n & 63] : "="}`);
  }
  return parts.join("");
}

/** A receipt's `document` of `bytes` (format 1's, Il Conto's ADR-1431). */
const documentOf = (bytes, mediaType, fileName) => ({ media_type: mediaType, file_name: fileName, sha256: sha256(bytes), data: base64(bytes) });

/** Why an answer stops the documents (a rate limit's, the robot check or a sign-in), or null. */
const stopOf = (answer) => (answer.stop || answer.busy ? answer.busy ?? "the robot check or a sign-in" : null);

/**
 * Order `o`'s document (`{ document, size }`, `{ stop }`, or `{}` for none):
 * its "Invoice" menu (`get`), then its one seller's invoice when the menu
 * offers one on the store's host (`bytesAt`, a PDF, at most `room` bytes),
 * else its printable summary as a saved page (`savedPage`), one that names
 * the order. Counted in `odd`.
 */
async function storeDocument(o, get, bytesAt, odd, site, room) {
  const menu = await get(o.menu);
  if (stopOf(menu) !== null) return { stop: stopOf(menu) };
  if (!menu.doc) {
    odd.menuless++;
    return {};
  }
  const { printable, invoices, away } = menuOf(menu.doc, site.origin);
  const offHost = (host) => {
    if (!odd.invoiceHosts.includes(host)) odd.invoiceHosts.push(host);
  };
  away.forEach(offHost);
  const most = Math.min(DOCUMENT_BYTES, room);
  if (invoices.length === 1 && away.length === 0) {
    const pdf = await bytesAt(invoices[0]);
    if (stopOf(pdf) !== null) return { stop: stopOf(pdf) };
    if (pdf.away !== undefined) offHost(pdf.away);
    else if (pdf.bytes && pdf.bytes.length <= most) {
      odd.invoices++;
      return { document: documentOf(pdf.bytes, "application/pdf", `${receiptId(o.id)}_invoice.pdf`), size: pdf.bytes.length };
    }
    if (pdf.bytes) odd.largeInvoices++;
    else odd.unreadInvoices++;
  } else if (invoices.length + away.length > 1) {
    odd.severalInvoices++;
  }
  if (printable === null) {
    odd.summaryless++;
    return {};
  }
  const page = await get(printable);
  if (stopOf(page) !== null) return { stop: stopOf(page) };
  if (!page.doc || !(textOf(page.doc.body) ?? "").includes(o.id)) {
    odd.summaryUnread++;
    return {};
  }
  const bytes = new TextEncoder().encode(savedPage(page.doc));
  if (bytes.length > most) {
    odd.tooLarge++;
    return {};
  }
  odd.summaries++;
  return { document: documentOf(bytes, "text/html", `${receiptId(o.id)}_order_summary.html`), size: bytes.length };
}

/** An order's number as the orders sent with their document are kept: its digits. */
const compact = (id) => id.replaceAll("-", "");

/** The orders a run before sent with their document (`ctx.extension.kept`), by their digits, the newest first. */
const keptOf = (extension) => (extension.kept?.v === 1 ? String(extension.kept.documents ?? "").split(" ").filter((n) => /^\d{17}$/.test(n)) : []);

/** The older orders a run before read without getting their document (`ctx.extension.kept`'s `tried`), by their digits. */
const triedOf = (extension) => (extension.kept?.v === 1 ? String(extension.kept.tried ?? "").split(" ").filter((n) => /^\d{17}$/.test(n)) : []);

/**
 * Each of `orders`' receipts with its store's document (`storeDocument`),
 * the newest first, at most DOCUMENTS and RUN_DOCUMENT_BYTES a run, but an
 * order `kept` (`keptOf`) says was sent with one; a busy page or the robot
 * check stops them (`stopped`, the product pages' own stop: none fetched).
 * Answers the orders sent with one (by their digits), how many were asked
 * for theirs and the bytes they hold, for what the run reads after them.
 * Counted in `odd`.
 */
async function withDocuments(orders, get, bytesAt, odd, site, kept, stopped) {
  const before = new Set(kept);
  const wanted = [...orders].sort((a, b) => b.receipt.date.localeCompare(a.receipt.date)).filter((o) => !before.has(compact(o.id)));
  odd.documentsKnown = orders.length - wanted.length;
  const sent = [];
  let bytes = 0;
  let asked = 0;
  for (const [i, o] of wanted.entries()) {
    const got = stopped ?? (i === DOCUMENTS || bytes >= RUN_DOCUMENT_BYTES ? null : await storeDocument(o, get, bytesAt, odd, site, RUN_DOCUMENT_BYTES - bytes));
    if (got === null || typeof got === "string" || got.stop) {
      odd.documentsStopped = typeof got === "string" ? got : got?.stop ?? null;
      odd.documentsLeft = wanted.length - i;
      break;
    }
    asked++;
    if (got.document === undefined) continue;
    o.receipt.document = got.document;
    bytes += got.size;
    sent.push(compact(o.id));
  }
  return { sent, asked, bytes };
}

/**
 * The documents of `older` (orders Il Conto has without theirs, outside the
 * run's days, the newest first: `{ id }`), each as the document alone of its
 * receipt (Il Conto's ADR-1454: `{ id, document_only, document }`), read from
 * its "Invoice" menu by its number (`storeDocument`), at most `most` orders
 * and `room` bytes; a busy page or the robot check stops them. Answers the
 * entries, the orders read (`read`) and those sent (`sent`, by their
 * digits), and why they stopped (`stopped`, or null). Counted in `tally`.
 */
async function olderDocuments(older, get, bytesAt, tally, site, most, room) {
  const out = { entries: [], read: [], sent: [], stopped: null };
  for (const { id } of older.slice(0, Math.max(0, most))) {
    if (room <= 0) break;
    const got = await storeDocument({ id, menu: `${INVOICE_MENU}?orderId=${encodeURIComponent(id)}` }, get, bytesAt, tally, site, room);
    if (got.stop) {
      out.stopped = got.stop;
      break;
    }
    out.read.push(compact(id));
    if (got.document === undefined) continue;
    out.entries.push({ id: receiptId(id), document_only: true, document: got.document });
    out.sent.push(compact(id));
    room -= got.size;
  }
  return out;
}

// Amazon's alert boxes, by kind, and the words of an order list's title in each store's language.
const ALERTS = ["error", "warning", "info"];
const ORDERS_TITLE = /order|commande|ordini|bestellung/i;
// A box the page hides (a template its scripts show when needed) isn't one it shows.
const HIDDEN = ".aok-hidden, .a-hidden, [hidden], [style*='display:none'], [style*='display: none']";
// The error headings said, each at most this long, and at most this many.
const HEADING = 60;
const HEADINGS = 3;

const ALERT_BOXES = ALERTS.map((k) => `.a-alert-${k}`).join(", ");

/**
 * The alert boxes of `kind` in `doc`, each once: an element of that kind
 * inside another alert box is part of it, not a box of its own (Amazon.com.au
 * nests them: a page's boxes counted 4, 8 and 4 times over, live 2026-12-22).
 */
const boxesOf = (doc, kind) => [...doc.querySelectorAll(`.a-alert-${kind}`)].filter((box) => !box.parentElement?.closest(ALERT_BOXES));

/**
 * The alert boxes `doc` shows (not hidden), by kind, each once (`boxesOf`),
 * and the headings of its error boxes in Amazon's own words, each once,
 * digits dropped and cut short (they say what went wrong, never whose),
 * added to `headings`.
 */
function alertsOf(doc, headings = []) {
  const shown = { error: 0, warning: 0, info: 0 };
  for (const kind of ALERTS) {
    for (const box of boxesOf(doc, kind)) {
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
 * boxes (all, and those it shows, with its error boxes' headings), the
 * cards' slot ids and popovers, and of the first one where it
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
  for (const kind of ALERTS) shape.alerts[kind] += boxesOf(doc, kind).length;
  const { shown } = alertsOf(doc, shape.headings);
  for (const kind of ALERTS) shape.shown[kind] += shown[kind];
  shape.slots += cards.filter((card) => card.hasAttribute("data-csa-c-slot-id")).length;
  shape.popovers += doc.querySelectorAll("span[data-a-popover]").length;
  if (shape.first === null) {
    const title = textOf(doc.querySelector("title"));
    shape.first = {
      at: (/^https:\/\/[^/?#]+(\/[^?#]*)/.exec(answer.url)?.[1] ?? "an address it didn't say").replace(/\d+/g, "n"),
      title: title === null ? "none" : ORDERS_TITLE.test(title) ? "the order list's" : "another page's",
      kb: Math.ceil(html.length / 1024),
    };
  }
}

/** What `tallyList` counted, in words. */
const describeList = (s) => `${s.pages} pages (the first at ${s.first?.at}, its title ${s.first?.title}, ${s.first?.kb} KB): ${s.cards} order cards (${s.unlinked} without an order link), ${s.orderLinks} order links, ${s.links} links, the year filter on ${s.filter} of them, alert boxes: ${ALERTS.map((k) => `${s.alerts[k]} ${k}`).join(", ")}; shown: ${describeAlerts({ shown: s.shown, headings: s.headings })}; cards with a slot id: ${s.slots}, popovers: ${s.popovers}`;

defineAdapter(async (ctx) => {
  const domain = String(ctx.manifest?.institutions?.[0]?.domain ?? "").toLowerCase();
  if (!SITES[domain]) {
    ctx.status("failed", { reason: `Amazon: no store is known for ${domain || "this adapter"}` });
    return;
  }
  const site = { ...SITES[domain], domain, origin: `https://www.${domain}` };
  /** What Amazon answered (a fetch's, or a page the tab opened): `{ doc, html }`, or `{ stop }` with the run's status. */
  function answerOf(response, html) {
    const kind = pageKind(response, html);
    if (kind === "check") return { stop: ["failed", check(domain)] };
    if (kind === "signed_out" || response.status === 401 || response.status === 403) return { stop: ["signed_out", `${site.merchant}: ${signIn(domain)}`] };
    // A rate limit's answers (ADR-1185 decision 4): on any of these pages, the run stops as busy.
    if (response.status === 429 || response.status === 503) return { status: response.status, busy: limited(response) };
    if (!response.ok) return { status: response.status };
    return { status: response.status, url: String(response.url ?? ""), html, doc: new DOMParser().parseFromString(html, "text/html") };
  }
  /** A GET (or `init`'s POST) of one of Amazon's pages, fetched. */
  async function get(path, init = {}) {
    const response = await ctx.fetch(`${site.origin}${path}`, { ...init, headers: { accept: "text/html", ...init.headers } });
    return answerOf(response, response.text());
  }
  /**
   * A seller's invoice, fetched: `{ bytes }` when it is a PDF, `{ away }`
   * (the host) when it was redirected off the hosts this adapter may reach,
   * else what Amazon answered (answerOf's).
   */
  async function bytesAt(path) {
    const url = `${site.origin}${path}`;
    ctx.extension.stay(url);
    let response;
    try {
      response = await ctx.fetch(url, { headers: { accept: "application/pdf" } });
    } catch (error) {
      if (error?.code === "redirected_away") return { away: String(error.host) };
      throw error;
    }
    const bytes = response.bytes();
    if (response.ok && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-") return { bytes };
    return answerOf(response, new TextDecoder().decode(bytes));
  }
  /** One of Amazon's pages, opened in the run's tab as a person opens it, once it loaded (ADR-1228). */
  async function open(path) {
    const page = await ctx.page.navigate(`${site.origin}${path}`);
    return answerOf(page, page.html);
  }

  const today = new Date();
  const thisYear = today.getFullYear();
  const since = ctx.since;
  const fromYear = since ? Number(since.slice(0, 4)) : FIRST_YEAR;

  // Each year's order list, every page back to `since`, opened in the tab one
  // after the other (a fetch of one has no order links since 2026-11-30),
  // before any POST of Your Payments: an order list read after them came back
  // with its year filter and no order (Amazon.ca, live, 2026-12-01).
  const ids = [];
  // The day each order was placed, as its list shows it (when it does).
  const listed = new Map();
  // The day each order's items can be returned until, by ASIN, as its list says it.
  const returnable = new Map();
  // What the lists answered, counted, never their words: said when they show no order.
  const shape = { pages: 0, cards: 0, unlinked: 0, orderLinks: 0, links: 0, filter: 0, alerts: { error: 0, warning: 0, info: 0 }, shown: { error: 0, warning: 0, info: 0 }, headings: [], slots: 0, popovers: 0, first: null };
  // The order cards, among cards with their links, that had none.
  let unlinked = 0;
  for (let year = thisYear; year >= fromYear; year--) {
    ctx.progress({ message: `${site.merchant}: the orders of ${year}` });
    let path = `/your-orders/orders?timeFilter=year-${year}`;
    for (let page = 0; page < PAGES && path; page++) {
      const answer = await open(path);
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
      // Opened in the tab, the cards have their orders' links: a page whose cards have none is a changed
      // page, never guessed; a card without one among others is an order left out, and said.
      const linkless = cards.filter((card) => card.querySelector(CARD_LINK) === null).length;
      unlinked += linkless;
      if (cards.length > 0 && linkless === cards.length) {
        ctx.log(`${site.merchant}: the order lists answered ${describeList(shape)}`);
        ctx.status("site_changed", { reason: `${site.merchant}'s order list changed: its order cards have no order link` });
        return;
      }
      for (const card of cards) {
        const placed = listedDate(card);
        const returns = returnsOf(card);
        for (const link of card.querySelectorAll(CARD_LINK)) {
          for (const m of link.getAttribute("href").matchAll(ORDER_LINK)) {
            if (!ids.includes(m[1])) ids.push(m[1]);
            if (placed !== null && !listed.has(m[1])) listed.set(m[1], placed);
            if (returns.size > 0 && !returnable.has(m[1])) returnable.set(m[1], returns);
          }
        }
      }
      // The page's other links to an order.
      for (const link of answer.doc.querySelectorAll("a[href]")) {
        for (const m of link.getAttribute("href").matchAll(ORDER_LINK)) if (!ids.includes(m[1])) ids.push(m[1]);
      }
      const next = answer.doc.querySelector(".a-pagination .a-last a")?.getAttribute("href");
      path = next && next.startsWith("/") ? next : null;
    }
  }

  // Each order's details, fetched, still before Your Payments' POSTs; its charges come after.
  const orders = [];
  let missed = 0;
  let early = 0;
  // The details pages that showed an error box, and its headings.
  const noticed = { pages: 0, headings: [] };
  const odd = { digital: 0, digitalRefunds: 0, unlabelled: 0, unread: 0, cancelled: 0, refunded: 0, converted: 0, unconverted: 0, shared: 0, uneven: 0, unplaced: 0, refunds: 0, offCharged: 0, chargeless: 0, summed: 0, returnable: 0, returnOff: 0, departments: 0, departmentless: 0, departmentsLeft: 0, departmentsStopped: null, departmentsKnown: 0, documentsKnown: 0, documentsLeft: 0, documentsStopped: null, invoices: 0, summaries: 0, menuless: 0, invoiceHosts: [], unreadInvoices: 0, severalInvoices: 0, summaryless: 0, summaryUnread: 0, tooLarge: 0, largeInvoices: 0 };
  // What Il Conto already has of this store (the manifest's `known`, Il Conto's ADR-1283): an order whose
  // receipt it has complete isn't read again, nor the product page of an item whose department it has.
  // A run for files, or without an Il Conto, knows nothing: every page is read.
  const knownReceipts = ctx.known ? await ctx.known.receipts(domain) : new Map();
  const knownItems = ctx.known ? await ctx.known.items(domain) : new Map();
  // The orders skipped so, by their number.
  const had = new Set();
  // An order its list shows placed before the day before `since` (a day's slack for the
  // list's time zone) isn't fetched: its details page would only be left out.
  const cutoff = since ? dayBefore(since) : null;
  const beforeCutoff = (id) => Boolean(cutoff && listed.has(id) && listed.get(id) < cutoff);
  // For an Il Conto that keeps each order's own document (ADR-1431).
  const extension = ctx.extension ?? {};
  const takesDocuments = Array.isArray(extension.takes) && extension.takes.includes(STORE_DOCUMENT) && typeof extension.stay === "function";
  // The backfill (1.7.2): a complete order Il Conto has without the store's own document, from an Il Conto
  // that says whether it keeps one (`document`, its `import.known.documents`; an older one never says, and
  // nothing is backfilled), is read again for its document alone, unless a run sent it with one before. Only
  // orders of the days this run reads (their charges are in this run's Your Payments, so the receipt goes
  // again as it was), at most DOCUMENTS, the newest first; one that gets no document isn't sent again.
  const sentBefore = new Set(takesDocuments ? keptOf(extension) : []);
  const owes = (id) => {
    const known = knownReceipts.get(receiptId(id));
    return known?.complete === true && known.document === false && !sentBefore.has(compact(id));
  };
  // How many such orders Il Conto has of this store, of any day (a digital order's receipt is none: it has no document).
  const owed = takesDocuments ? [...knownReceipts].filter(([, r]) => r.complete === true && r.document === false).map(([rid]) => rid.slice(ID_PREFIX.length).replaceAll("_", "")).filter((n) => /^\d{17}$/.test(n) && !sentBefore.has(n)).length : 0;
  const backfill = new Set(takesDocuments ? ids.filter((id) => !digital(id) && !beforeCutoff(id) && owes(id)).slice(0, DOCUMENTS) : []);
  // The older ones (1.7.3), outside the run's days, for an Il Conto that takes a receipt's document alone
  // (`receipts.document_only`, Il Conto's ADR-1454; an older one reads none): the newest first by the day
  // Il Conto has, those a run before tried without getting it last, at most OLDER_DOCUMENTS a run.
  const takesAlone = takesDocuments && extension.takes.includes(DOCUMENT_ONLY);
  const runDays = new Set(ids.filter((id) => !beforeCutoff(id)));
  const tried = new Set(takesAlone ? triedOf(extension) : []);
  const older = takesAlone
    ? [...knownReceipts]
        .filter(([rid, r]) => rid.startsWith(ID_PREFIX) && r.complete === true && r.document === false)
        .map(([rid, r]) => ({ id: rid.slice(ID_PREFIX.length).replaceAll("_", "-"), date: typeof r.date === "string" ? r.date : "" }))
        .filter(({ id }) => /^\d{3}-\d{7}-\d{7}$/.test(id) && !sentBefore.has(compact(id)) && !runDays.has(id))
        .sort((a, b) => Number(tried.has(compact(a.id))) - Number(tried.has(compact(b.id))) || b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
    : [];
  // A fetched details page that came without its date, items or summary: it, and every one after it, opened in the tab.
  let opening = false;
  let opened = 0;
  // A digital or subscription order's details are another page (`/gp/css/order-details`, whose shape
  // isn't known): never fetched, its receipt is what Your Payments shows of it.
  const listedDigital = ids.filter(digital);
  const retail = ids.filter((id) => !digital(id));
  for (const [i, id] of retail.entries()) {
    ctx.progress({ message: `${site.merchant}: orders`, done: i, total: retail.length });
    if (beforeCutoff(id)) {
      early++;
      continue;
    }
    if (knownReceipts.get(receiptId(id))?.complete === true && !backfill.has(id)) {
      had.add(id);
      continue;
    }
    const at = `/your-orders/order-details?orderID=${encodeURIComponent(id)}`;
    let answer = opening ? await open(at) : await get(at);
    if (!opening && answer.doc && receiptOf(id, answer.doc, { ...odd }, site) === null) {
      opening = true;
      answer = await open(at);
    }
    if (opening) opened++;
    if (answer.stop) {
      ctx.status(answer.stop[0], { reason: answer.stop[1] });
      if (orders.length) {
        ctx.log(`${site.merchant}: the ${orders.length} orders read before it come without their cards (Your Payments is read after the orders)`);
        for (const o of orders) withReturns(o.receipt, returnable.get(o.id), odd);
        await ctx.output.receipts(orders.map((o) => o.receipt));
      }
      return;
    }
    if (answer.busy) {
      ctx.log(`${site.merchant}: order ${i + 1} of ${retail.length}'s details answered ${answer.busy}: the ${orders.length} orders read before it are left out`);
      ctx.status("failed", { reason: busy(site) });
      return;
    }
    // An error box is Amazon's notice (an order needing the person), no sign of limiting: said, the page read.
    if (answer.doc && alertsOf(answer.doc, noticed.headings).shown.error > 0) noticed.pages++;
    const order = answer.doc ? receiptOf(id, answer.doc, odd, site) : null;
    if (order === null) {
      missed++;
      ctx.log(`${site.merchant}: order ${i + 1} of ${retail.length} couldn't be read (HTTP ${answer.status}): left out`);
      continue;
    }
    if (since && order.receipt.date < since) {
      early++;
      continue;
    }
    orders.push({ id, receipt: order.receipt, converted: order.converted, menu: invoiceMenuOf(answer.doc, id, site.origin) });
  }
  ctx.progress({ message: `${site.merchant}: orders`, done: retail.length, total: retail.length });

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
    if (page === 1 && !answer.doc.querySelector(`${SLEEVES}, ${NEXT_PAGE}`)) {
      // Your Payments shows recent activity only: on an account without any, its page lists none.
      ctx.log(isPayments(answer.doc, site)
        ? `${site.merchant}: Your Payments lists no charges for this period`
        : `${site.merchant}: Your Payments changed: its charges weren't found, the receipts come without their cards`);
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
  // A digital or subscription order's charges are no sign of either: such orders may not be on the lists.
  const charged = [...charges].filter(([id]) => !digital(id));
  if (retail.length === 0 && charged.length > 0) {
    ctx.log(`${site.merchant}: the order lists answered ${describeList(shape)}`);
    ctx.status("site_changed", { reason: `${site.merchant}'s order list showed no order, while Your Payments has ${charged.reduce((s, [, l]) => s + l.length, 0)} charges of ${charged.length} orders since the day asked: the list changed, or Amazon answered it without its orders` });
    return;
  }

  const receipts = [];
  for (const { id, receipt, converted } of orders) {
    // A charge in another currency it couldn't read, or without Your Payments' cards to carry it, is said.
    if (payments) withCharges(receipt, charges.get(id) ?? [], odd, converted);
    if (converted === null || (converted && !payments)) odd.unconverted++;
    withReturns(receipt, returnable.get(id), odd);
    receipts.push(receipt);
  }
  // The digital or subscription orders' charges, as Your Payments shows them.
  for (const [id, list] of charges) if (digital(id)) receipts.push(...digitalReceipts(id, list, site, odd));
  const unpaid = listedDigital.filter((id) => !charges.has(id)).length;
  // Last, each item's department from its product page: a limit here costs only departments.
  if (receipts.length) {
    ctx.progress({ message: `${site.merchant}: product pages` });
    await withDepartments(receipts, get, odd, knownItems);
  }
  // Then each order's own document, for an Il Conto that keeps it (ADR-1431): a limit here costs only documents.
  const documents = orders.length > 0 && takesDocuments;
  const kept = takesDocuments ? keptOf(extension) : [];
  let done = { sent: [], asked: 0, bytes: 0 };
  if (documents) {
    ctx.progress({ message: `${site.merchant}: the orders' own documents` });
    done = await withDocuments(orders, get, bytesAt, odd, site, kept, odd.departmentsStopped ?? undefined);
  }
  // Then a few older orders' documents alone, within what the run's own left (1.7.3, Il Conto's ADR-1454).
  const stoppedBefore = odd.departmentsStopped ?? odd.documentsStopped ?? null;
  const backfilled = { entries: [], read: [], sent: [], stopped: null };
  const olderOdd = { ...odd, invoices: 0, summaries: 0, menuless: 0, invoiceHosts: [], unreadInvoices: 0, severalInvoices: 0, summaryless: 0, summaryUnread: 0, tooLarge: 0, largeInvoices: 0 };
  if (older.length > 0 && stoppedBefore === null) {
    ctx.progress({ message: `${site.merchant}: the older orders' own documents` });
    Object.assign(backfilled, await olderDocuments(older, get, bytesAt, olderOdd, site, Math.min(OLDER_DOCUMENTS, DOCUMENTS - done.asked), RUN_DOCUMENT_BYTES - done.bytes));
  }
  // The orders sent with their document, kept once Il Conto took the run, so a later run never fetches them
  // again; and the older ones tried without it, last in line next run.
  if (takesDocuments && (documents || older.length > 0) && typeof extension.keep === "function") {
    const sent = new Set([...backfilled.sent, ...done.sent]);
    const triedNow = backfilled.read.filter((n) => !sent.has(n));
    const again = [...new Set([...triedNow, ...tried])].filter((n) => !sent.has(n)).slice(0, KEPT_TRIED);
    await extension.keep({ v: 1, documents: [...new Set([...sent, ...kept])].slice(0, KEPT_DOCUMENTS).join(" "), ...(again.length ? { tried: again.join(" ") } : {}) });
  }
  // A backfilled order goes again only with its document: as it was, Il Conto has it already.
  const refetched = orders.filter((o) => backfill.has(o.id));
  const filled = refetched.filter((o) => o.receipt.document !== undefined).length;
  for (const o of refetched) if (o.receipt.document === undefined) receipts.splice(receipts.indexOf(o.receipt), 1);
  if (had.size) ctx.log(`${site.merchant}: ${had.size} orders Il Conto already has, complete, were not read again`);
  if (refetched.length) ctx.log(`${site.merchant}: ${refetched.length} orders Il Conto has without the store's own document were read again for it: ${filled} sent again with it`);
  if (backfilled.read.length) ctx.log(`${site.merchant}: ${backfilled.read.length} older orders Il Conto has without the store's own document were read for it, the newest first: ${backfilled.sent.length} sent with it alone, their receipts as Il Conto has them`);
  if (backfilled.stopped) ctx.log(`${site.merchant}: the older orders' documents stopped (${backfilled.stopped}): a later run reads them`);
  const still = owed - filled - backfilled.sent.length;
  if (still > 0 && takesAlone) ctx.log(`${site.merchant}: ${still} orders Il Conto has still lack the store's own document: each run reads it for up to ${OLDER_DOCUMENTS} older ones, the newest first, beside those of its own days`);
  else if (still > 0) ctx.log(`${site.merchant}: ${still} orders Il Conto has still lack the store's own document: at most ${DOCUMENTS} a run are read again for it, the newest first, of the days the run reads`);
  if (odd.departmentsKnown) ctx.log(`${site.merchant}: ${odd.departmentsKnown} items' departments Il Conto already has: their product pages were not read again`);
  if (odd.departments) ctx.log(`${site.merchant}: ${odd.departments} items have their department from their product page`);
  if (odd.departmentless) ctx.log(`${site.merchant}: ${odd.departmentless} product pages showed no department: their items have none`);
  if (odd.departmentsStopped) ctx.log(`${site.merchant}: the product pages stopped (${odd.departmentsStopped}): ${odd.departmentsLeft} items have no department`);
  else if (odd.departmentsLeft) ctx.log(`${site.merchant}: ${odd.departmentsLeft} items have no department: at most ${PRODUCT_PAGES} product pages are read a run, the newest orders' first`);
  if (documents) {
    const sent = odd.invoices + odd.summaries;
    if (sent) ctx.log(`${site.merchant}: ${sent} orders have the store's own document: ${odd.invoices} the seller's invoice (a PDF), ${odd.summaries} Amazon's printable order summary (saved without its scripts, forms, links, remote pictures and style sheets)`);
    if (odd.documentsKnown) ctx.log(`${site.merchant}: ${odd.documentsKnown} orders were sent with their document before: not fetched again`);
    if (odd.severalInvoices) ctx.log(`${site.merchant}: ${odd.severalInvoices} orders have several seller's invoices: their printable order summary, the whole order's, sent instead`);
    if (odd.invoiceHosts.length) ctx.log(`${site.merchant}: a seller's invoice was on or led to ${odd.invoiceHosts.join(", ")}, which this adapter may not reach: its order's printable summary sent instead`);
    if (odd.largeInvoices) ctx.log(`${site.merchant}: ${odd.largeInvoices} seller's invoices were larger than a receipt or the run holds (10 MiB each, 24 MiB a run): their order's printable summary sent instead`);
    if (odd.unreadInvoices) ctx.log(`${site.merchant}: ${odd.unreadInvoices} seller's invoices weren't a PDF when fetched: their order's printable summary sent instead`);
    if (odd.menuless) ctx.log(`${site.merchant}: ${odd.menuless} orders' invoice menu didn't open: they come without their document`);
    if (odd.summaryless) ctx.log(`${site.merchant}: ${odd.summaryless} orders' invoice menu offered no printable summary: they come without their document`);
    if (odd.summaryUnread) ctx.log(`${site.merchant}: ${odd.summaryUnread} printable order summaries didn't open or didn't name their order: those orders come without their document`);
    if (odd.tooLarge) ctx.log(`${site.merchant}: ${odd.tooLarge} documents were larger than a receipt or the run holds (10 MiB each, 24 MiB a run): left out`);
    if (odd.documentsStopped) ctx.log(`${site.merchant}: the documents stopped (${odd.documentsStopped}): ${odd.documentsLeft} orders come without theirs`);
    else if (odd.documentsLeft) ctx.log(`${site.merchant}: ${odd.documentsLeft} orders come without their document: at most ${DOCUMENTS} a run (24 MiB), the newest first`);
  }
  if (shape.shown.error) ctx.log(`${site.merchant}: the order lists showed alert boxes (${describeAlerts({ shown: shape.shown, headings: shape.headings })}): Amazon's notices, read as usual`);
  if (noticed.pages) ctx.log(`${site.merchant}: ${noticed.pages} orders' details showed an error box (${noticed.headings.length ? `error headings: ${noticed.headings.map((h) => `"${h}"`).join(", ")}` : "no error heading"}): Amazon's notices, read as usual`);
  if (opened) ctx.log(`${site.merchant}: an order's details page came without its date, items or summary when fetched: it and the ${opened - 1} after it were opened in the tab`);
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
  if (odd.returnable) ctx.log(`${site.merchant}: ${odd.returnable} items can still be returned: each with the day its order list says`);
  if (odd.returnOff) ctx.log(`${site.merchant}: ${odd.returnOff} items' return day, as their order list says it, is before their order or years after it: left out`);
  if (odd.summed) ctx.log(`${site.merchant}: ${odd.summed} orders had more charges than a receipt holds: each card's charges are summed into one tender`);
  const read = new Set(receipts.map((r) => r.id));
  const others = charged.filter(([id]) => !read.has(receiptId(id)) && !had.has(id) && !backfill.has(id)).reduce((s, [, list]) => s + list.length, 0);
  if (others) ctx.log(`${site.merchant}: ${others} charges in Your Payments are of orders not read here: left out`);
  if (tally.pending) ctx.log(`${site.merchant}: ${tally.pending} charges in Your Payments are pending: left out until they complete`);
  if (tally.unread) ctx.log(`${site.merchant}: ${tally.unread} charges in Your Payments couldn't be read: left out`);
  if (odd.digital) ctx.log(`${site.merchant}: ${odd.digital} digital/subscription charges sent from Your Payments (${odd.digitalRefunds} of them refunds, each a refund receipt of its order): their order's details page isn't read, so each receipt is Amazon's label for it as its one line, without its items or taxes`);
  if (odd.unlabelled) ctx.log(`${site.merchant}: ${odd.unlabelled} digital/subscription orders had no label in Your Payments: their line says "${UNLABELLED}"`);
  if (unpaid) ctx.log(`${site.merchant}: ${unpaid} digital/subscription orders in the order lists had no charge in Your Payments: left out (their details page isn't read)`);
  if (early) ctx.log(`${site.merchant}: ${early} orders were placed before the day asked: left out`);
  receipts.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  // The older orders' documents alone after the receipts: each names a receipt Il Conto has.
  receipts.push(...backfilled.entries);
  if (receipts.length) await ctx.output.receipts(receipts);
  if (unlinked) ctx.log(`${site.merchant}: ${unlinked} order cards had no order link: their orders are left out`);
  if (missed || unlinked) ctx.status("partial", { reason: `${missed + unlinked} of ${retail.length + unlinked} ${site.merchant} orders couldn't be read` });
});
