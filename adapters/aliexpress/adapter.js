// SPDX-License-Identifier: AGPL-3.0-or-later
// AliExpress (www.aliexpress.com): online orders as `ilconto.receipts`
// receipts (format 1.1), one per order (ADR-1004).
//
// The orders page asks for the person's orders through its own app client
// (`lib.mtop`, AliExpress's "mtop" API on acs.aliexpress.com), which signs
// each request and adds the site's own security to it. The adapter asks that
// same client, in the page (`page_script`), for what the page itself asks: the
// list, page after page as its "View orders" button does (its state sent
// back with the next page index), then each order's details, one at a time
// with a pause between. It never signs, nor makes up, a request itself.
// The page's app defines that client once its scripts ran, which can be
// after the page loaded (the run's tab is a fresh load of the person's
// page): the run waits for it first, as long as a page load may take, and a
// page whose client never came ends the run failed, saying so (a page that
// isn't My Orders, the site changed), never as signed out. When
// AliExpress asks to confirm a person is there, the run stops and says so:
// nothing here answers or avoids it. Nothing here writes to AliExpress.
//
// AliExpress splits one checkout into an order per seller, each with its
// own number, all paid at once: one charge on the card or PayPal. Their
// payment references (`paymentOutId`) share their first 22 digits (orders of
// other checkouts, 16 at most), so the orders of a checkout make one
// receipt, every seller's items with their own shipping, discounts and
// taxes; an order without one (old orders) is a receipt of its own.
//
// An order number is 16 digits, and so is a product id: Il Conto's check for
// card numbers would take one for a card about once in ten, so ids are
// written in groups of eight joined by "_", and a link that would still read
// as one is left out. The address, the buyer's name and the full card number
// are never read into a receipt; a card is named by its last four digits,
// a wallet (PayPal, Apple Pay...) by its name, an "other" tender, with the
// day it was charged when that isn't the day the order was placed
// (`paid_on`), and what it was charged when AliExpress says so in another
// currency than the order's (`charged`).

const LIST = "mtop.aliexpress.trade.buyer.order.list";
const DETAIL = "mtop.aliexpress.trade.buyer.order.detail";
const PAGES = 200;
// Paced as a person reading: a pause between orders, a longer one between pages.
const PAUSE_MS = 1500;
const PAGE_PAUSE_MS = 1000;
// When the API says it's busy, one wait, then the run stops.
const BUSY_WAIT_MS = 30000;
const CALL_TIMEOUT_MS = 20000;
// The page's own client, looked for every tenth of a second for as long as a page load may take (30 s).
const CLIENT_STEP_MS = 100;
const CLIENT_TRIES = 300;
const NO_CLIENT = "AliExpress's page didn't load its own client (lib.mtop)";
const ID_PREFIX = "aliexpress_";
const CHECKOUT_DIGITS = 22;
const SIGN_IN = "AliExpress: sign in to aliexpress.com and open My Orders, then run it again";
const CHECK = "AliExpress asked to confirm it's you: open My Orders on aliexpress.com, answer it there, then run it again";
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// The wallets AliExpress may name as the payment method, as a tender names them.
const WALLETS = [
  [/paypal/i, "PAYPAL"], [/apple\s*pay/i, "APPLE PAY"], [/google\s*pay/i, "GOOGLE PAY"], [/samsung\s*pay/i, "SAMSUNG PAY"],
  [/klarna/i, "KLARNA"], [/afterpay/i, "AFTERPAY"], [/alipay/i, "ALIPAY"],
];
const CURRENCIES = [["US $", "USD"], ["C$", "CAD"], ["CA$", "CAD"], ["A$", "AUD"], ["AU $", "AUD"], ["€", "EUR"], ["£", "GBP"], ["$", "USD"]];
// What the card or wallet was charged, when AliExpress says it in another
// currency than the order's: a field of the price block shaped as its total
// (`{ value, currencyCode }`), or a row of its details titled as a payment.
const PAID_FIELDS = ["paidPrice", "payPrice", "actualPayPrice", "paymentPrice"];
const PAID_ROW = /^(total )?(paid|amount paid|payment( amount| total)?|charged)$/i;
// The currencies without cents (ISO 4217), and those with three decimals, which amountOf doesn't read.
const NO_CENTS = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const MILLS = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
// The furthest a tender's `paid_on` may be from its receipt's `date`, in days (the format's).
const PAID_ON_DAYS = 366;

const pad = (n) => String(n).padStart(2, "0");
const money = (c) => (c / 100).toFixed(2);
const cents = (v) => Math.round(Number(v) * 100);
/** Cents `c` in currency `code`'s decimals. */
const inCurrency = (c, code) => (NO_CENTS.has(code) ? String(c / 100) : money(c));
const words = (v) => (v === null || v === undefined || String(v).replace(/\s+/g, " ").trim() === "" ? null : String(v).replace(/\s+/g, " ").trim());
const clip = (text, max) => (text === null || [...text].length <= max ? text : `${[...text].slice(0, max - 1).join("")}…`);

/** Cents of a price as AliExpress prints it ("C$12.34", "US $1,234.56", "-C$2.00"), or null. */
function amountOf(text) {
  const t = String(text ?? "");
  const m = /(-|−)?\D*?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?(?!\d)/.exec(t);
  if (!m) return null;
  const c = Number(m[2].replace(/,/g, "")) * 100 + (m[3] ? Number(m[3].padEnd(2, "0")) : 0);
  return m[1] || /^\s*-/.test(t) ? -c : c;
}

/** The currency a price is printed in, from its sign; null if none is known. */
function currencyOf(text) {
  const t = String(text ?? "").trim();
  const hit = CURRENCIES.find(([sign]) => t.startsWith(sign) || t.startsWith(`-${sign}`));
  return hit ? hit[1] : null;
}

/** "Nov 3, 2025" (or "Nov 3, 2025 10:22:05") as its date and time. */
function dateOf(text) {
  const m = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})(?:,? (\d{1,2}):(\d{2}))?/.exec(String(text ?? ""));
  const month = m && MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  return { date: `${m[3]}-${pad(month)}-${pad(m[2])}`, time: m[4] ? `${pad(m[4])}:${m[5]}` : null };
}

/** Whether `text` holds 13 to 19 digits (in groups split by spaces or dashes) passing the Luhn check. */
function readsAsCard(text) {
  for (const run of String(text ?? "").match(/\d+(?:[ -]\d+)*/g) || []) {
    const groups = run.split(/[ -]/);
    for (let i = 0; i < groups.length; i++) {
      let digits = "";
      for (let j = i; j < groups.length && digits.length <= 19; j++) {
        digits += groups[j];
        for (let a = 0; a + 13 <= digits.length; a++) {
          for (let b = a + 13; b <= Math.min(digits.length, a + 19); b++) {
            const d = digits.slice(a, b);
            let sum = 0;
            for (let k = 0; k < d.length; k++) {
              let n = Number(d[d.length - 1 - k]);
              if (k % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
              sum += n;
            }
            if (sum % 10 === 0) return true;
          }
        }
      }
    }
  }
  return false;
}

/** A long number in groups of eight joined by "_", so it never reads as a card. */
const grouped = (id) => String(id).replace(/(\d{8})(?=\d)/g, "$1_");

/**
 * `text` with its digits that would read as a card number parted, so Il
 * Conto's check doesn't refuse the file: groups (a title listing compatible
 * models: "1234 5678 9012 3456") by commas, a run of 13 digits or more (a
 * model number) in groups of eight joined by "_"; any other text as it is.
 */
function uncard(text) {
  if (text === null || !readsAsCard(text)) return text;
  return text.replace(/(\d)[ -](?=\d)/g, "$1, ").replace(/\d{13,}/g, grouped);
}
/**
 * What Il Conto's runtime takes for a token among what the page answers
 * (its `TOKENISH`): one word of 16 characters or more of letters, digits
 * and `._~+/=-`, with a letter and a digit. A protocol-relative address
 * ("//ae-pic-a1.aliexpress-media.com/kf/S...jpg") is one, and the runtime
 * refuses a receipt whose text holds one (`secret_in_output`).
 */
const TOKENISH = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9._~+/=-]{16,}$/;
/** The words of a key that make the runtime keep its value whole as a credential (its `credentialKey`). */
const CREDENTIAL_WORDS = new Set(["token", "secret", "jwt", "password", "passwd", "sid", "session", "auth", "authorization", "bearer", "credential", "credentials", "cookie"]);
const CREDENTIAL_PAIRS = new Set(["api", "access", "secret", "session", "private"]);
function credentialKey(key) {
  const parts = String(key).split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean).map((w) => w.toLowerCase());
  const last = parts.at(-1) ?? "";
  return CREDENTIAL_WORDS.has(last) || ((last === "key" || last === "id") && CREDENTIAL_PAIRS.has(parts.at(-2) ?? ""));
}

/**
 * Adds to `tokens` (lowercase) what in `value`, an answer of the page, the
 * runtime keeps as a token: as it reads one (a JSON text read as its value, a
 * value under a credential's key whole), so an address that holds one is
 * known before it goes in a receipt.
 */
function noteTokens(value, tokens, credential = false) {
  if (typeof value === "string") {
    let json;
    try {
      json = JSON.parse(value);
    } catch {
      json = undefined;
    }
    if (typeof json === "object" && json !== null) noteTokens(json, tokens);
    else if ((credential && value.length >= 8) || TOKENISH.test(value)) tokens.add(value.toLowerCase());
  } else if (Array.isArray(value)) {
    for (const item of value) noteTokens(item, tokens, credential);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) noteTokens(item, tokens, credentialKey(key));
  }
}

/**
 * `url` for a receipt, or null: an https address (a protocol-relative one
 * made https) that wouldn't read as a card number and holds nothing the
 * runtime took for a token in the page's answers (`read.tokens`; one that
 * does is left out and counted, `read.left`, so one link never fails the
 * run). An image's address is the picture itself: without its query and
 * fragment, and without the size AliExpress's image host makes of it
 * ("S...jpg_220x220q75.jpg_.avif" is "S...jpg"), so the page's own copies of
 * it, which hold that size, aren't in it.
 */
function safeUrl(url, read, image = false) {
  const m = typeof url === "string" ? /^(?:https:)?\/\/([A-Za-z0-9.-]+)(\/[^?#\s]*)?([?#].*)?$/.exec(url.trim()) : null;
  if (!m) return null;
  const [, host, path = "/", rest = ""] = m;
  const shown = image ? `https://${host.toLowerCase()}${path.replace(/(\.(?:jpe?g|png|webp|gif|avif))_[^/]*$/i, "$1")}` : `https://${host.toLowerCase()}${path}${rest}`;
  if (readsAsCard(shown)) return null;
  const lower = shown.toLowerCase();
  for (const token of read.tokens) {
    if (lower.includes(token)) {
      read.left++;
      return null;
    }
  }
  return shown;
}

/**
 * Page code: asks the page's own client for `api` with `data`, as the page
 * does (`post` as its "View orders" button does), and answers what it said.
 */
async function aliCall(api, data, post, ms) {
  const mtop = globalThis.lib && globalThis.lib.mtop;
  if (!mtop || typeof mtop.request !== "function") return { missing: true };
  const opts = post
    ? { api, v: "1.0", type: "POST", post: true, method: "POST", dataType: "originaljsonp", timeout: 15000, isSec: 1, ecode: "1", AntiFlood: true, needLogin: true, data }
    : { api, v: "1.0", type: "GET", method: "GET", dataType: "originaljsonp", timeout: 15000, data };
  // The site's check holds a call open while it shows its slider: no answer in time is that check.
  const slider = () => Boolean(globalThis.document && globalThis.document.querySelector("#nc_1_n1z, .baxia-dialog, iframe[src*='punish']"));
  if (slider()) return { ret: ["SLIDER_SHOWN"] };
  try {
    const res = await Promise.race([mtop.request(opts), new Promise((resolve) => globalThis.setTimeout(() => resolve({ ret: ["CALL_TIMEOUT"] }), ms))]);
    if (slider()) return { ret: ["SLIDER_SHOWN"] };
    return { ret: res && res.ret, data: res && res.data };
  } catch (error) {
    return { ret: (error && error.ret) || [String((error && error.message) || error)] };
  }
}

/**
 * Page code: waits for the page's own client (`lib.mtop.request`), which the
 * page's app defines once its scripts ran, looking every `step` ms, `tries`
 * times at most. Answers whether it came, after how many looks, what of it
 * the page has, how far the page loaded and where it is.
 */
function aliClient(tries, step) {
  const { document, location } = globalThis;
  const seen = () => {
    const lib = globalThis.lib;
    const mtop = Boolean(lib && lib.mtop);
    return { lib: Boolean(lib), mtop, client: mtop && typeof lib.mtop.request === "function" };
  };
  return new Promise((resolve) => {
    let looks = 0;
    const look = () => {
      const now = seen();
      if (now.client || looks >= tries) resolve({ ...now, looks, ready: document ? document.readyState : null, host: location ? location.hostname : null, path: location ? location.pathname : null });
      else {
        looks += 1;
        globalThis.setTimeout(look, step);
      }
    };
    look();
  });
}

/** Whether the page is AliExpress's My Orders, as `aliClient` answered where it is. */
const onOrders = (page) => /(^|\.)aliexpress\.com$/.test(String(page.host)) && /^\/p\/order\//.test(String(page.path));

/** Page code: a pause between two requests, as a person reading would leave. */
function aliPause(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** What an answer's `ret` says: ok, the person's check, signed out, or failed. */
function verdict(answer) {
  if (answer.missing) return "missing";
  const ret = (answer.ret || []).join(" ");
  if (/^SUCCESS/.test(ret)) return "ok";
  if (/RGV587|USER_VALIDATE|FAIL_SYS_ILLEGAL_ACCESS|punish|captcha|x5sec|baxia|SLIDER_SHOWN|CALL_TIMEOUT/i.test(ret)) return "check";
  if (/FLOWLIMIT|FLOW_LIMIT|ANTI_FLOOD|TRAFFIC_LIMIT|SERVICE_BUSY|TOO_FAST/i.test(ret)) return "busy";
  if (/SESSION_EXPIRED|NOT_LOGIN|TOKEN_EMPTY|TOKEN_EXOIRED|TOKEN_EXPIRED|login/i.test(ret)) return "signed_out";
  return "failed";
}

const componentsOf = (answer) => Object.entries(answer?.data?.data ?? {});
const ofType = (answer, type) => componentsOf(answer).find(([, v]) => v && v.type === type);

/** The next page's request, as the page's "View orders" button makes it from `answer`. */
function nextPage(answer, base) {
  const body = ofType(answer, "pc_om_list_body");
  const header = ofType(answer, "pc_om_list_header_action");
  const d = answer?.data;
  if (!body || !body[1].fields?.hasMore || !d?.linkage || !d?.hierarchy) return null;
  const [bodyKey, bodyValue] = body;
  const data = { [bodyKey]: { ...bodyValue, fields: { ...bodyValue.fields, pageIndex: Number(bodyValue.fields.pageIndex || 1) + 1 } } };
  if (header) data[header[0]] = header[1];
  return {
    params: JSON.stringify({
      data: JSON.stringify(data),
      linkage: JSON.stringify({ common: d.linkage.common, signature: d.linkage.signature }),
      hierarchy: JSON.stringify({ structure: d.hierarchy.structure }),
      endpoint: JSON.stringify(d.endpoint),
      operator: bodyKey,
    }),
    shipToCountry: base.shipToCountry,
    _lang: base._lang,
  };
}

/**
 * What the order was charged in another currency than its `currency`, from
 * its price block `prices` and its details' `rows`: `{ amount, currency }`;
 * undefined when it says none, or one in the order's own currency; null when
 * it says one it can't read (no currency known, three decimals, cents a
 * currency doesn't have, nothing).
 */
function chargedOf(prices, rows, currency) {
  const field = PAID_FIELDS.map((key) => prices[key]).find((f) => f && typeof f === "object");
  const row = rows.find((r) => PAID_ROW.test(words(r.title) ?? ""));
  const paid = field ? { value: field.value, code: field.currencyCode ?? currencyOf(field.value) } : row ? { value: row.value, code: currencyOf(row.value) } : null;
  if (paid === null || paid.code === currency) return undefined;
  const c = amountOf(paid.value);
  if (!paid.code || MILLS.has(paid.code) || c === null || c <= 0 || (NO_CENTS.has(paid.code) && c % 100 !== 0)) return null;
  return { amount: inCurrency(c, paid.code), currency: paid.code };
}

/** Whether day `paid` (YYYY-MM-DD) is close enough to day `date` to be a tender's `paid_on`. */
const near = (paid, date) => Math.abs(Date.parse(paid) - Date.parse(date)) <= PAID_ON_DAYS * 86_400_000;

/** The receipt of list order `o` and its details `answer`; null without a date or items. */
function receiptOf(o, answer, odd, read) {
  const comps = componentsOf(answer).map(([, v]) => v);
  const info = comps.find((v) => v.type === "detail_simple_order_info_component")?.fields ?? {};
  const products = comps.find((v) => v.type === "detail_product_block")?.fields ?? {};
  const prices = comps.find((v) => v.type === "detail_order_price_block")?.fields ?? {};
  const when = dateOf(info.orderCreatTime) ?? dateOf(o.orderDateText);
  if (when === null) return null;
  const items = [];
  for (const p of Array.isArray(products.productVOList) ? products.productVOList : Array.isArray(o.orderLines) ? o.orderLines : []) {
    const price = amountOf(p.itemPriceText ?? p.formatPriceInfo?.split("|")[0]);
    const name = words(p.itemTitle);
    if (price === null || name === null) {
      odd.unread++;
      continue;
    }
    const qty = Number(p.quantity) > 0 ? Number(p.quantity) : 1;
    const options = (Array.isArray(p.skuAttrs) ? p.skuAttrs : []).map((a) => words(a.text)).filter(Boolean).join(" · ");
    const shown = uncard(clip(options ? `${name} (${options})` : name, 500));
    const productId = /^\d+$/.test(String(p.productId ?? "")) ? String(p.productId) : null;
    items.push({
      line_no: items.length + 1,
      kind: "item",
      item_code: productId === null ? null : grouped(productId),
      description: shown,
      department: uncard(clip(words(products.sellerVO?.storeName ?? o.storeName), 50)),
      quantity: String(qty),
      unit_price: money(price),
      amount: money(price * qty),
      tax_codes: [],
      product: {
        name: uncard(clip(name, 500)),
        brand: null,
        size: uncard(clip(options || null, 100)),
        gtins: [],
        image_url: safeUrl(p.itemImgUrl, read, true),
        url: productId === null ? null : safeUrl(`https://www.aliexpress.com/item/${productId}.html`, read),
        weighted: false,
      },
    });
  }
  if (items.length === 0) return null;
  const totalText = prices.totalPrice?.value ?? o.totalPriceText;
  // An old order shows no total any more, nor what it cost beyond its items: its receipt is its items.
  const total = amountOf(totalText);
  if (total === null) odd.untotalled++;
  const itemPrice = (Array.isArray(products.productVOList) ? products.productVOList : o.orderLines || []).map((p) => p.itemPriceText).find(Boolean);
  const currency = prices.totalPrice?.currencyCode ?? o.currencyCode ?? currencyOf(totalText) ?? currencyOf(itemPrice);
  if (!currency) {
    odd.noCurrency++;
    return null;
  }
  const lines = [...items];
  const taxes = [];
  let itemSubtotal = null;
  const rows = Array.isArray(prices.priceDetails) ? prices.priceDetails : [];
  for (const row of rows) {
    const label = words(row.title) ?? "";
    const c = amountOf(row.value);
    // What was paid is no charge on top (chargedOf reads it).
    if (c === null || c === 0 || PAID_ROW.test(label)) continue;
    if (/^(subtotal|items? subtotal|item\(s\) subtotal)$/i.test(label)) itemSubtotal = c;
    else if (/(tax|gst|hst|pst|qst|vat)/i.test(label)) taxes.push({ code: null, label: label.slice(0, 100), rate: null, amount: money(c) });
    else {
      // Discounts print as amounts off ("-C$2.00", or under a label saying so).
      const off = c < 0 || /(discount|coupon|saving|promo|off\b|credit|bonus|reward)/i.test(label) ? -Math.abs(c) : c;
      // A row without its label still counts: named for what it is, as the format needs a description.
      const kind = off < 0 ? "discount" : "fee";
      lines.push({ line_no: lines.length + 1, kind, item_code: null, description: clip(label || (kind === "discount" ? "Discount" : "Charge"), 200), quantity: null, unit_price: null, amount: money(off), tax_codes: [] });
    }
  }
  const itemSum = items.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0);
  if (itemSubtotal !== null && itemSubtotal !== itemSum) {
    share(items, itemSubtotal);
    odd.shared++;
  }
  const taxSum = taxes.reduce((s, t) => s + Math.round(Number(t.amount) * 100), 0);
  const lineSum = lines.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0);
  // Il Conto takes 2 cents either way: AliExpress converts each price from dollars on its own.
  if (total !== null && Math.abs(lineSum + taxSum - total) > 2) odd.uneven++;
  const tenders = [];
  const method = String(info.paymentMethod ?? "");
  const card = /(visa|master ?card|amex|american express|discover|jcb|union ?pay)\D*(\d{4})\b/i.exec(method);
  const wallet = WALLETS.find(([re]) => re.test(method))?.[1];
  if (card && total !== null) tenders.push({ method: "card", card_brand: card[1].toUpperCase().replace(/\s/g, ""), card_last4: card[2], amount: money(total) });
  else if (wallet && total !== null) tenders.push({ method: "other", card_brand: wallet, card_last4: null, amount: money(total) });
  // Its one tender, the card's or the wallet's, carries the day it was charged
  // when that isn't the day it was placed, and its charge in another currency.
  const [tender] = tenders;
  const paid = dateOf(info.payTime);
  if (paid !== null && paid.date !== when.date) {
    if (tender && near(paid.date, when.date)) tender.paid_on = paid.date;
    else odd.paidLater++;
  }
  const charged = chargedOf(prices, rows, currency);
  if (tender && charged) {
    tender.charged = charged;
    odd.converted++;
  } else if (charged !== undefined) {
    odd.unconverted++;
  }
  const orderUrl = safeUrl(`https://www.aliexpress.com/p/order/detail.html?orderId=${o.orderId}`, read);
  return {
    id: `${ID_PREFIX}${grouped(o.orderId)}`,
    kind: "online",
    date: when.date,
    time: when.time,
    merchant: "AliExpress",
    store_id: null,
    store_name: uncard(clip(words(products.sellerVO?.storeName ?? o.storeName), 500)),
    store_address: null,
    currency,
    lines,
    subtotal: money(lineSum),
    taxes,
    total: money(lineSum + taxSum),
    amount_charged: total === null ? null : money(total),
    tenders,
    return_of: null,
    url: orderUrl,
  };
}

/** `lines` given their share of `target` cents in proportion, by largest remainder, without unit prices. */
function share(lines, target) {
  const sum = lines.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0);
  if (sum === 0) return;
  const parts = lines.map((l) => (Math.round(Number(l.amount) * 100) * target) / sum);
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
 * `tenders` with those of one method (and card) summed into one: a checkout
 * is one charge. Its charge in another currency is the sum of theirs when each
 * says one in the same currency; its day, theirs when they say the same.
 */
function merged(tenders) {
  const by = new Map();
  for (const t of tenders) {
    const key = `${t.method} ${t.card_brand} ${t.card_last4}`;
    const seen = by.get(key);
    if (!seen) {
      by.set(key, t);
      continue;
    }
    const { charged, paid_on: day, ...rest } = seen;
    const same = charged && t.charged && charged.currency === t.charged.currency;
    by.set(key, {
      ...rest,
      amount: money(cents(seen.amount) + cents(t.amount)),
      ...(same ? { charged: { amount: inCurrency(cents(charged.amount) + cents(t.charged.amount), charged.currency), currency: charged.currency } } : {}),
      ...(day && day === t.paid_on ? { paid_on: day } : {}),
    });
  }
  return [...by.values()];
}

/**
 * One receipt of a checkout's order receipts `parts` (oldest first): their
 * lines in order, renumbered (a discount's item kept), their taxes, totals and
 * tenders added up (one per method), the id that of the checkout's payment reference.
 */
function checkout(key, parts) {
  if (parts.length === 1) return parts[0];
  const lines = [];
  for (const part of parts) {
    const offset = lines.length;
    for (const l of part.lines) lines.push({ ...l, line_no: l.line_no + offset, ...(l.applies_to ? { applies_to: l.applies_to + offset } : {}) });
  }
  const sum = (values) => values.reduce((s, v) => s + Math.round(Number(v) * 100), 0);
  const charged = parts.every((p) => p.amount_charged !== null) ? money(sum(parts.map((p) => p.amount_charged))) : null;
  // Each order may be a cent off what it charged (AliExpress converts each price on its own):
  // together, a cent an order at most, written as the checkout's rounding.
  const gap = charged === null ? 0 : sum([charged]) - sum(parts.map((p) => p.subtotal)) - sum(parts.flatMap((p) => p.taxes.map((t) => t.amount)));
  if (gap !== 0 && Math.abs(gap) <= parts.length) {
    lines.push({ line_no: lines.length + 1, kind: gap < 0 ? "discount" : "fee", item_code: null, description: "Currency rounding", quantity: null, unit_price: null, amount: money(gap), tax_codes: [] });
  }
  const stores = [...new Set(parts.map((p) => p.store_name).filter(Boolean))];
  const first = parts[0];
  return {
    ...first,
    id: `${ID_PREFIX}checkout_${grouped(key)}`,
    store_name: stores.length === 1 ? stores[0] : null,
    lines,
    subtotal: money(sum(lines.map((l) => l.amount))),
    taxes: parts.flatMap((p) => p.taxes),
    total: money(sum(lines.map((l) => l.amount)) + sum(parts.flatMap((p) => p.taxes.map((t) => t.amount)))),
    amount_charged: charged,
    tenders: merged(parts.flatMap((p) => p.tenders)),
    url: null,
  };
}

defineAdapter(async (ctx) => {
  const stop = (kind) => {
    if (kind === "check") ctx.status("failed", { reason: CHECK });
    else if (kind === "busy") ctx.status("failed", { reason: "AliExpress is busy and asked to slow down: run it again later" });
    else if (kind === "signed_out") ctx.status("signed_out", { reason: SIGN_IN });
    // The client gone partway (the page loaded again): not a sign-in, nor an answer of AliExpress's.
    else if (kind === "missing") ctx.status("failed", { reason: NO_CLIENT });
    else ctx.status("site_changed", { reason: "AliExpress's orders changed or failed: its answer wasn't one it gives" });
  };
  const base = { clientPlatform: "pc", shipToCountry: "CA", _lang: "en_US", timeZone: "GMT+0000" };
  // What the runtime took for a token in the page's answers, and the links left out for holding one.
  const read = { tokens: new Set(), left: 0 };
  /** One call, waiting once when the API is busy; its verdict and answer. */
  const call = async (api, data, post) => {
    let answer = await ctx.page.run(aliCall, api, data, post, CALL_TIMEOUT_MS);
    noteTokens(answer, read.tokens);
    if (verdict(answer) === "busy") {
      ctx.log("AliExpress said it's busy: waiting before asking again");
      await ctx.page.run(aliPause, BUSY_WAIT_MS);
      answer = await ctx.page.run(aliCall, api, data, post, CALL_TIMEOUT_MS);
      noteTokens(answer, read.tokens);
    }
    return answer;
  };
  // The page's own client first: its app may define it after the page loaded.
  const loaded = await ctx.page.run(aliClient, CLIENT_TRIES, CLIENT_STEP_MS);
  if (!loaded.client) {
    const has = loaded.mtop ? "lib.mtop without its request" : loaded.lib ? "lib without lib.mtop" : "no lib";
    ctx.log(`AliExpress: after ${(loaded.looks * CLIENT_STEP_MS) / 1000} s the page (${loaded.ready}) has ${has}`);
    return ctx.status(onOrders(loaded) ? "failed" : "site_changed", { reason: onOrders(loaded) ? NO_CLIENT : `${NO_CLIENT}: the run's page isn't My Orders` });
  }
  if (loaded.looks > 0) ctx.log(`AliExpress: the page's own client came ${(loaded.looks * CLIENT_STEP_MS) / 1000} s after the run began`);
  const first = await call(LIST, { statusTab: null, renderType: "init", ...base }, false);
  if (verdict(first) !== "ok") return stop(verdict(first));
  const since = ctx.since;
  const orders = [];
  let answer = first;
  for (let page = 0; page < PAGES; page++) {
    const listed = componentsOf(answer).map(([, v]) => v).filter((v) => v.type === "pc_om_list_order" && v.fields?.orderId);
    let older = false;
    for (const { fields } of listed) {
      if (orders.some((o) => o.orderId === fields.orderId)) continue;
      const when = dateOf(fields.orderDateText);
      // Newest first: the first order placed before `since` ends the list.
      if (since && when && when.date < since) older = true;
      else orders.push(fields);
    }
    ctx.progress({ message: `AliExpress: ${orders.length} orders` });
    const next = older ? null : nextPage(answer, base);
    if (next === null) break;
    await ctx.page.run(aliPause, PAGE_PAUSE_MS);
    answer = await call(LIST, next, true);
    if (verdict(answer) !== "ok") return stop(verdict(answer));
  }

  const receipts = [];
  const parts = [];
  let joined = 0;
  /** The checkouts of the orders read so far, each one receipt (an order without a reference, its own). */
  const group = () => {
    const checkouts = new Map();
    for (const [o, receipt] of parts) {
      const ref = /^\d{22,}$/.test(String(o.paymentOutId ?? "")) ? String(o.paymentOutId).slice(0, CHECKOUT_DIGITS) : null;
      const key = ref ?? `order:${o.orderId}`;
      if (!checkouts.has(key)) checkouts.set(key, { ref, receipts: [] });
      checkouts.get(key).receipts.push(receipt);
    }
    for (const { ref, receipts: of } of checkouts.values()) {
      of.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`) || a.id.localeCompare(b.id));
      receipts.push(ref === null ? of[0] : checkout(ref, of));
      if (ref !== null && of.length > 1) joined += of.length;
    }
    receipts.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`) || a.id.localeCompare(b.id));
  };
  const odd = { unread: 0, shared: 0, uneven: 0, noCurrency: 0, untotalled: 0, paidLater: 0, converted: 0, unconverted: 0 };
  let missed = 0;
  for (const [i, o] of orders.entries()) {
    ctx.progress({ message: "AliExpress: orders", done: i, total: orders.length });
    await ctx.page.run(aliPause, PAUSE_MS);
    const detail = await call(DETAIL, { tradeOrderId: String(o.orderId), ...base }, false);
    const v = verdict(detail);
    if (v === "check" || v === "signed_out" || v === "busy") {
      group();
      if (receipts.length) await ctx.output.receipts(receipts);
      return stop(v);
    }
    const receipt = v === "ok" ? receiptOf(o, detail, odd, read) : null;
    if (receipt === null) {
      missed++;
      ctx.log(`AliExpress: order ${i + 1} of ${orders.length} couldn't be read: left out`);
      continue;
    }
    if (!since || receipt.date >= since) parts.push([o, receipt]);
  }
  ctx.progress({ message: "AliExpress: orders", done: orders.length, total: orders.length });
  group();
  if (joined) ctx.log(`AliExpress: ${joined} orders were paid together, a checkout split by seller: each checkout is one receipt`);
  if (odd.shared) ctx.log(`AliExpress: ${odd.shared} orders' items, at the prices shown, don't make the order's own subtotal: their lines share it, without a unit price`);
  if (odd.uneven) ctx.log(`AliExpress: ${odd.uneven} orders' total is more than 2 cents from what their lines and taxes make: kept as AliExpress prints it, for Il Conto to flag`);
  if (odd.unread) ctx.log(`AliExpress: ${odd.unread} items had no name or price: left out of their receipt`);
  if (odd.untotalled) ctx.log(`AliExpress: ${odd.untotalled} old orders show no total any more: their receipts hold their items at the prices shown, without what was charged`);
  if (odd.paidLater) ctx.log(`AliExpress: ${odd.paidLater} orders were paid on another day than they were placed, without a tender to say it (a method it doesn't name, or a year apart): each receipt keeps the day it was placed`);
  if (odd.converted) ctx.log(`AliExpress: ${odd.converted} orders were charged in another currency than theirs: each receipt is in its own, its tender with what it was charged`);
  if (odd.unconverted) ctx.log(`AliExpress: ${odd.unconverted} orders were charged in another currency the receipt can't hold (without a tender, or in an amount or currency it couldn't read): left out`);
  if (odd.noCurrency) ctx.log(`AliExpress: ${odd.noCurrency} orders say no currency: left out`);
  if (read.left) ctx.log(`AliExpress: ${read.left} image or product links left out: AliExpress's answers hold them in a form the runtime takes for a token`);
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${orders.length} AliExpress orders couldn't be read` });
});
