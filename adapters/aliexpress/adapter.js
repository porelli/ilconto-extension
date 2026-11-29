// SPDX-License-Identifier: AGPL-3.0-or-later
// AliExpress (www.aliexpress.com): online orders as `ilconto.receipts`
// version 1 receipts, one per order (ADR-1004).
//
// The orders page asks for the person's orders through its own app client
// (`lib.mtop`, AliExpress's "mtop" API on acs.aliexpress.com), which signs
// each request and adds the site's own security to it. The adapter asks that
// same client, in the page (`page_script`), for what the page itself asks: the
// list, page after page as its "View orders" button does (its state sent
// back with the next page index), then each order's details, one at a time
// with a pause between. It never signs, nor makes up, a request itself. When
// AliExpress asks to confirm a person is there, the run stops and says so:
// nothing here answers or avoids it. Nothing here writes to AliExpress.
//
// An order number is 16 digits, and so is a product id: Il Conto's check for
// card numbers would take one for a card about once in ten, so ids are
// written in groups of eight joined by "_", and a link that would still read
// as one is left out. The address, the buyer's name and the full card number
// are never read into a receipt; a card is named by its last four digits.

const LIST = "mtop.aliexpress.trade.buyer.order.list";
const DETAIL = "mtop.aliexpress.trade.buyer.order.detail";
const PAGES = 200;
const PAUSE_MS = 400;
const ID_PREFIX = "aliexpress_";
const SIGN_IN = "AliExpress: sign in to aliexpress.com and open My Orders, then run it again";
const CHECK = "AliExpress asked to confirm it's you: open My Orders on aliexpress.com, answer it there, then run it again";
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const CURRENCIES = [["US $", "USD"], ["C$", "CAD"], ["CA$", "CAD"], ["A$", "AUD"], ["AU $", "AUD"], ["€", "EUR"], ["£", "GBP"], ["$", "USD"]];

const pad = (n) => String(n).padStart(2, "0");
const money = (c) => (c / 100).toFixed(2);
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
 * `url` if it is an https address that wouldn't read as a card number. A
 * protocol-relative one ("//ae-pic-a1...") is left out: the runtime takes a
 * long string the page answered for a token, and refuses a receipt holding it.
 */
const safeUrl = (url) => (typeof url === "string" && /^https:\/\//.test(url) && !readsAsCard(url) ? url : null);

/**
 * Page code: asks the page's own client for `api` with `data`, as the page
 * does (`post` as its "View orders" button does), and answers what it said.
 */
async function aliCall(api, data, post) {
  const mtop = globalThis.lib && globalThis.lib.mtop;
  if (!mtop || typeof mtop.request !== "function") return { missing: true };
  const opts = post
    ? { api, v: "1.0", type: "POST", post: true, method: "POST", dataType: "originaljsonp", timeout: 15000, isSec: 1, ecode: "1", AntiFlood: true, needLogin: true, data }
    : { api, v: "1.0", type: "GET", method: "GET", dataType: "originaljsonp", timeout: 15000, data };
  try {
    const res = await mtop.request(opts);
    return { ret: res && res.ret, data: res && res.data };
  } catch (error) {
    return { ret: (error && error.ret) || [String((error && error.message) || error)] };
  }
}

/** Page code: a pause between two requests, as a person reading would leave. */
function aliPause(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** What an answer's `ret` says: ok, the person's check, signed out, or failed. */
function verdict(answer) {
  if (answer.missing) return "missing";
  const ret = (answer.ret || []).join(" ");
  if (/^SUCCESS/.test(ret)) return "ok";
  if (/RGV587|USER_VALIDATE|FAIL_SYS_ILLEGAL_ACCESS|punish|captcha|x5sec|baxia/i.test(ret)) return "check";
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

/** The receipt of list order `o` and its details `answer`; null without a date or items. */
function receiptOf(o, answer, odd) {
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
      quantity: String(qty),
      unit_price: money(price),
      amount: money(price * qty),
      tax_codes: [],
      product: {
        name: uncard(clip(name, 500)),
        brand: null,
        size: uncard(clip(options || null, 100)),
        gtins: [],
        image_url: safeUrl(p.itemImgUrl),
        url: productId === null ? null : safeUrl(`https://www.aliexpress.com/item/${productId}.html`),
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
  for (const row of Array.isArray(prices.priceDetails) ? prices.priceDetails : []) {
    const label = words(row.title) ?? "";
    const c = amountOf(row.value);
    if (c === null || c === 0) continue;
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
  const card = /(visa|master ?card|amex|american express|discover|jcb|union ?pay)\D*(\d{4})\b/i.exec(String(info.paymentMethod ?? ""));
  if (card && total !== null) tenders.push({ method: "card", card_brand: card[1].toUpperCase().replace(/\s/g, ""), card_last4: card[2], amount: money(total) });
  const orderUrl = safeUrl(`https://www.aliexpress.com/p/order/detail.html?orderId=${o.orderId}`);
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

defineAdapter(async (ctx) => {
  const stop = (kind) => {
    if (kind === "check") ctx.status("failed", { reason: CHECK });
    else if (kind === "signed_out" || kind === "missing") ctx.status("signed_out", { reason: SIGN_IN });
    else ctx.status("site_changed", { reason: "AliExpress's orders changed or failed: its answer wasn't one it gives" });
  };
  const base = { clientPlatform: "pc", shipToCountry: "CA", _lang: "en_US", timeZone: "GMT+0000" };
  const first = await ctx.page.run(aliCall, LIST, { statusTab: null, renderType: "init", ...base }, false);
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
    await ctx.page.run(aliPause, PAUSE_MS);
    answer = await ctx.page.run(aliCall, LIST, next, true);
    if (verdict(answer) !== "ok") return stop(verdict(answer));
  }

  const receipts = [];
  const odd = { unread: 0, shared: 0, uneven: 0, noCurrency: 0, untotalled: 0 };
  let missed = 0;
  for (const [i, o] of orders.entries()) {
    ctx.progress({ message: "AliExpress: orders", done: i, total: orders.length });
    await ctx.page.run(aliPause, PAUSE_MS);
    const detail = await ctx.page.run(aliCall, DETAIL, { tradeOrderId: String(o.orderId), ...base }, false);
    const v = verdict(detail);
    if (v === "check" || v === "signed_out") {
      if (receipts.length) await ctx.output.receipts(receipts);
      return stop(v);
    }
    const receipt = v === "ok" ? receiptOf(o, detail, odd) : null;
    if (receipt === null) {
      missed++;
      ctx.log(`AliExpress: order ${i + 1} of ${orders.length} couldn't be read: left out`);
      continue;
    }
    if (!since || receipt.date >= since) receipts.push(receipt);
  }
  ctx.progress({ message: "AliExpress: orders", done: orders.length, total: orders.length });
  if (odd.shared) ctx.log(`AliExpress: ${odd.shared} orders' items, at the prices shown, don't make the order's own subtotal: their lines share it, without a unit price`);
  if (odd.uneven) ctx.log(`AliExpress: ${odd.uneven} orders' total is more than 2 cents from what their lines and taxes make: kept as AliExpress prints it, for Il Conto to flag`);
  if (odd.unread) ctx.log(`AliExpress: ${odd.unread} items had no name or price: left out of their receipt`);
  if (odd.untotalled) ctx.log(`AliExpress: ${odd.untotalled} old orders show no total any more: their receipts hold their items at the prices shown, without what was charged`);
  if (odd.noCurrency) ctx.log(`AliExpress: ${odd.noCurrency} orders say no currency: left out`);
  receipts.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`) || a.id.localeCompare(b.id));
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${orders.length} AliExpress orders couldn't be read` });
});
