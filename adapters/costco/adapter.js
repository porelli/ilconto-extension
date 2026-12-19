// SPDX-License-Identifier: AGPL-3.0-or-later
// Costco Canada (costco.ca): warehouse and gas station receipts, as
// `ilconto.receipts` version 1 receipts (ADR-1004).
//
// It reads the orders GraphQL API the "Orders & Purchases" page calls
// (queries only, the one declared write), with the page's own sign-in
// token: `idToken` in the page's storage, sent in Costco's own header
// (`costco-x-authorization`), with the static headers the page sends. The
// token lives about 15 minutes and the page renews it through Costco's
// token endpoint (the declared refresh), so it is read again for every
// call, and a call refused once is tried again with a renewed token. A
// token already expired when the run starts ends it at once (ADR-1004).
//
// The membership number, card numbers, approval and authorization codes
// are never asked for nor read into a receipt; a card is named by its last
// four digits only. Nothing here writes to Costco.
//
// It runs in the person's own costco.ca tab (extension.json, ADR-1002
// decision 32), where the token is: in a copy of the tab, Costco's app sent
// the copy to its home page and its token was gone at once (the operator's
// report of 2026-12-19, 1.0.3: signed out within a second, the person's
// tab then holding a newly issued token). Nothing is loaded again there.

const GQL = "https://ecom-api.costco.com/ebusiness/order/v1/orders/graphql";
// The orders API's id for costco.ca's web app (the page sends it to every call).
const CLIENT_IDENTIFIER = "481b1aec-aa3b-454b-b81b-48187e28f205";
const FIRST_YEAR = 2015;
const SIGN_IN = "sign in to costco.ca and open Orders & Purchases, then run it again";
const RENEW = "open or reload costco.ca so it renews your sign-in, then run it again";
const ID_PREFIX = "costco_";

const LIST_QUERY =
  "query receiptsWithCounts($startDate: String!, $endDate: String!,$documentType:String!,$documentSubType:String!) { receiptsWithCounts(startDate: $startDate, endDate: $endDate,documentType:$documentType,documentSubType:$documentSubType) { inWarehouse gasStation carWash gasAndCarWash receipts{ warehouseName receiptType documentType transactionDateTime transactionBarcode transactionType total totalItemCount } } }";
// The page's detail query without the fields a receipt never holds
// (membership number, approval and authorization codes, wallet ids).
const DETAIL_QUERY =
  "query receiptsWithCounts($barcode: String!,$documentType:String!) { receiptsWithCounts(barcode: $barcode,documentType:$documentType) { receipts{ warehouseName receiptType documentType transactionDateTime transactionDate warehouseNumber warehouseShortName transactionType transactionBarcode total warehouseAddress1 warehouseAddress2 warehouseCity warehouseState warehouseCountry warehousePostalCode totalItemCount subTotal taxes invoiceNumber itemArray { itemNumber itemDescription01 frenchItemDescription1 itemDescription02 frenchItemDescription2 itemIdentifier itemDepartmentNumber unit amount taxFlag fuelUnitQuantity fuelGradeCode itemUnitPriceAmount fuelUomCode fuelUomDescription fuelGradeDescription } tenderArray { tenderTypeCode tenderSubTypeCode tenderDescription amountTender displayAccountNumber tenderTypeName } subTaxes { aTaxPercent aTaxLegend aTaxAmount bTaxPercent bTaxLegend bTaxAmount cTaxPercent cTaxLegend cTaxAmount dTaxPercent dTaxLegend dTaxAmount } instantSavings } } }";

// A line's tax flag as the letters of the receipt's taxes (A, B, ...). N, 2
// and B were checked to the cent on BC receipts (PST is A, GST is B); "1"
// (A only) is a guess. Other flags pass through as they are.
const TAX_FLAGS = { N: [], 1: ["A"], 2: ["B"], B: ["A", "B"] };
const taxCodes = (flag) =>
  flag === null || flag === undefined || flag === ""
    ? []
    : (TAX_FLAGS[flag] ?? [String(flag).slice(0, 20)]);

const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (n) => (cents(n) / 100).toFixed(2);
const words = (...parts) =>
  parts
    .filter((p) => p !== null && p !== undefined && String(p).trim() !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim() || null;
const quantity = (n) => (Number.isFinite(Number(n)) ? String(Math.abs(Number(n))) : null);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// Costco's dates are M/DD/YYYY.
const usDate = (iso) => `${Number(iso.slice(5, 7))}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const code = (v) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim());

function tender(t) {
  const name = `${t.tenderTypeName ?? ""} ${t.tenderDescription ?? ""}`;
  let method = "other";
  let brand = null;
  if (/cash|change/i.test(name)) method = "cash";
  else if (/master/i.test(name)) [method, brand] = ["card", "MASTERCARD"];
  else if (/visa/i.test(name)) [method, brand] = ["card", "VISA"];
  else if (/amex|american/i.test(name)) [method, brand] = ["card", "AMEX"];
  else if (/debit|interac/i.test(name)) [method, brand] = ["card", "INTERAC"];
  else if (/gift|shop card/i.test(name)) method = "gift_card";
  else if (/credit|card/i.test(name)) method = "card";
  // The last four digits only, whatever Costco shows of the number.
  const digits = String(t.displayAccountNumber ?? "").replace(/\D/g, "");
  const last4 = method === "card" && digits.length >= 4 ? digits.slice(-4) : null;
  return { method, card_brand: brand, card_last4: last4, amount: money(t.amountTender) };
}

/**
 * Whether `quantity` × `unitPrice` gives `amount` (in magnitude: a return's
 * amount is negative, its price not), within Il Conto's 2 cents.
 */
function multiplies(quantity, unitPrice, amount) {
  return Math.abs(Math.round(Number(quantity) * Number(unitPrice) * 100) - Math.abs(cents(amount))) <= 2;
}

/**
 * The line of Costco's item `it`. An item whose amount isn't its quantity
 * times its unit price (a per-item charge such as an eco fee or a deposit
 * folded into the amount, or a weighed item priced per kilogram) keeps the
 * amount Costco charged and leaves the unit price out: Costco's item gives no
 * split, so none is made up, and Il Conto doesn't flag arithmetic Costco never
 * printed. Each such line is counted in `odd.unpriced`.
 */
function line(it, lines, fuel, odd) {
  const line_no = lines.length + 1;
  const base = {
    line_no,
    item_code: code(it.itemNumber),
    description: words(it.itemDescription01, it.itemDescription02) ?? code(it.itemNumber) ?? "item",
    description_alt: words(it.frenchItemDescription1, it.frenchItemDescription2),
    department: code(it.itemDepartmentNumber),
  };
  // Instant savings: "/ <item number>" (or "TPD/<item number>") on its own line.
  const saving = /^\s*(?:TPD)?\s*\/\s*(\d+)/.exec(String(it.itemDescription01 ?? ""));
  if (saving) {
    const item = [...lines].reverse().find((l) => l.kind !== "discount" && l.item_code === saving[1]);
    return {
      ...base,
      kind: "discount",
      amount: money(it.amount),
      tax_codes: item ? [...item.tax_codes] : taxCodes(it.taxFlag),
      applies_to: item ? item.line_no : null,
    };
  }
  const kind = Number(it.amount) < 0 ? "return" : "item";
  if (fuel && it.fuelUnitQuantity) {
    // The format has no unit for a volume: the litres stay in the description.
    const volume = words(quantity(it.fuelUnitQuantity), it.fuelUomCode);
    return { ...base, description: words(base.description, volume), kind, amount: money(it.amount), tax_codes: taxCodes(it.taxFlag) };
  }
  const count = quantity(it.unit);
  let price = Number(it.itemUnitPriceAmount) ? money(it.itemUnitPriceAmount) : null;
  if (price !== null && count !== null && !multiplies(count, price, it.amount)) {
    odd.unpriced++;
    price = null;
  }
  return {
    ...base,
    kind,
    quantity: count,
    unit_price: price,
    amount: money(it.amount),
    tax_codes: taxCodes(it.taxFlag),
  };
}

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * When the sign-in token `token` (a JWT) expires, in milliseconds, or null
 * when it doesn't say. Its payload is decoded here (not with `atob`, which
 * not every runner has); nothing of it but `exp` is kept.
 */
function expiresAt(token) {
  const payload = String(token).split(".")[1] ?? "";
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  let bits = 0;
  let value = 0;
  let text = "";
  for (const c of payload) {
    value = ((value << 6) | BASE64URL.indexOf(c)) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      text += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  let exp;
  try {
    exp = JSON.parse(text)?.exp;
  } catch {
    return null;
  }
  return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : null;
}

/** The receipt of Costco's detail `r`, with its transaction barcode `barcode`; or null when it has no date or lines. Its odd lines are counted in `odd`. */
function receiptOf(barcode, r, odd) {
  const fuel = /gas|fuel/i.test(r.receiptType ?? "");
  const lines = [];
  for (const it of Array.isArray(r.itemArray) ? r.itemArray : []) lines.push(line(it, lines, fuel, odd));
  const date = String(r.transactionDate || r.transactionDateTime || "").slice(0, 10);
  if (!DATE.test(date) || lines.length === 0) return null;
  const time = String(r.transactionDateTime ?? "").slice(11, 16);
  const st = r.subTaxes ?? {};
  const taxes = ["a", "b", "c", "d"]
    .filter((l) => st[`${l}TaxLegend`] && st[`${l}TaxAmount`] !== null && st[`${l}TaxAmount`] !== undefined)
    .map((l) => ({
      code: l.toUpperCase(),
      label: String(st[`${l}TaxLegend`]).slice(0, 100),
      rate: Number.isFinite(Number(st[`${l}TaxPercent`])) && st[`${l}TaxPercent`] !== null ? String(Number(st[`${l}TaxPercent`])) : null,
      amount: money(st[`${l}TaxAmount`]),
    }));
  const tenders = (Array.isArray(r.tenderArray) ? r.tenderArray : []).map(tender);
  const address = [
    words(r.warehouseAddress1, r.warehouseAddress2),
    words(r.warehouseCity),
    words(r.warehouseState, r.warehousePostalCode),
  ].filter(Boolean).join(", ");
  return {
    // The content script's id (`costco_<transaction barcode>`), which Il Conto
    // already holds the user's receipts by (ADR-1004, decision 4, amended 2026-11-29).
    id: `${ID_PREFIX}${barcode}`,
    kind: fuel ? "fuel" : "in_store",
    date,
    time: TIME.test(time) ? time : null,
    merchant: "Costco Wholesale",
    store_id: code(r.warehouseNumber),
    store_name: words(r.warehouseName),
    store_address: address || null,
    currency: "CAD",
    lines,
    subtotal: money(r.subTotal),
    taxes,
    total: money(r.total),
    amount_charged: tenders.length ? money(tenders.reduce((sum, t) => sum + cents(t.amount), 0) / 100) : null,
    tenders,
    return_of: null,
    url: null,
  };
}

/** Whether `receipt` adds up as the format says (kept as Costco gives it either way). */
function addsUp(receipt) {
  const lines = receipt.lines.reduce((sum, l) => sum + cents(l.amount), 0);
  const taxes = receipt.taxes.reduce((sum, t) => sum + cents(t.amount), 0);
  return lines === cents(receipt.subtotal) && cents(receipt.subtotal) + taxes === cents(receipt.total);
}

defineAdapter(async (ctx) => {
  // The headers of one call, the token read again each time; null when signed out.
  async function headers() {
    const token = await ctx.storage.get("idToken");
    if (!token) return null;
    return {
      "costco-x-authorization": `Bearer ${token}`,
      "costco-x-wcs-clientid": (await ctx.storage.get("clientID")) ?? "",
      "client-identifier": CLIENT_IDENTIFIER,
      "costco.service": "restOrders",
      "costco.env": "ecom",
      "content-type": "application/json-patch+json",
    };
  }

  /**
   * One GraphQL read: `{ data }` (Costco's `receiptsWithCounts`, or
   * undefined when the answer isn't one), or `{ signedOut: true }`. Refused
   * once, it is sent again only if the token was renewed in the meantime.
   */
  async function read(query, variables) {
    let sent = null;
    for (;;) {
      const h = await headers();
      if (h === null || h["costco-x-authorization"] === sent) return { signedOut: true };
      const response = await ctx.fetch(GQL, { method: "POST", headers: h, body: JSON.stringify({ query, variables }) });
      if (response.status === 401 || response.status === 403) {
        if (sent !== null) return { signedOut: true };
        sent = h["costco-x-authorization"];
        continue;
      }
      let json;
      try {
        json = response.json();
      } catch {
        json = undefined;
      }
      return { status: response.status, data: json?.data?.receiptsWithCounts ?? undefined };
    }
  }

  const token = await ctx.storage.get("idToken");
  if (!token) {
    ctx.status("signed_out", { reason: `Costco: ${SIGN_IN}` });
    return;
  }
  // A token already past its life (the page's storage keeps the last visit's
  // until the page renews it) would be refused, and read again unchanged.
  const expires = expiresAt(token);
  if (expires !== null && expires <= Date.now()) {
    ctx.status("signed_out", { reason: `Costco: your sign-in has expired: ${RENEW}` });
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const from = ctx.since ?? `${FIRST_YEAR}-01-01`;

  // The list, a year at a time (as the page asks), each barcode once.
  const barcodes = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(today.slice(0, 4)); year++) {
    const start = from > `${year}-01-01` ? from : `${year}-01-01`;
    const end = today < `${year}-12-31` ? today : `${year}-12-31`;
    if (start > end) break;
    ctx.progress({ message: `Costco: the receipts of ${year}` });
    const list = await read(LIST_QUERY, { startDate: usDate(start), endDate: usDate(end), documentType: "all", documentSubType: "all" });
    if (list.signedOut) {
      ctx.status("signed_out", { reason: `Costco refused the session: ${SIGN_IN}` });
      return;
    }
    if (!Array.isArray(list.data?.receipts)) {
      ctx.status("site_changed", { reason: `Costco's receipts list changed (HTTP ${list.status})` });
      return;
    }
    for (const x of list.data.receipts) {
      const barcode = code(x?.transactionBarcode);
      if (barcode !== null && ID_PREFIX.length + barcode.length <= 100 && !barcodes.includes(barcode)) barcodes.push(barcode);
    }
  }

  const receipts = [];
  let missed = 0;
  let uneven = 0;
  // Lines whose unit price was left out, counted for the log: the format has
  // no field for an exporter's note (`source_notes` isn't in ilconto.receipts
  // v1 yet, and the runtime refuses it).
  const odd = { unpriced: 0 };
  for (const [i, barcode] of barcodes.entries()) {
    ctx.progress({ message: "Costco: receipts", done: i, total: barcodes.length });
    const detail = await read(DETAIL_QUERY, { barcode, documentType: "warehouse" });
    if (detail.signedOut) {
      ctx.status("signed_out", { reason: `Costco refused the session: ${SIGN_IN}` });
      return;
    }
    const r = Array.isArray(detail.data?.receipts) ? detail.data.receipts[0] : undefined;
    const receipt = r ? receiptOf(barcode, r, odd) : null;
    if (receipt === null) {
      missed++;
      ctx.log(`Costco: receipt ${i + 1} of ${barcodes.length} couldn't be read (HTTP ${detail.status}): left out`);
      continue;
    }
    if (!addsUp(receipt)) uneven++;
    if (receipt.date >= from) receipts.push(receipt);
  }
  ctx.progress({ message: "Costco: receipts", done: barcodes.length, total: barcodes.length });
  if (uneven) ctx.log(`Costco: ${uneven} of ${barcodes.length} receipts don't add up as printed; kept as Costco gives them, for Il Conto to flag`);
  if (odd.unpriced) ctx.log(`Costco: ${odd.unpriced} lines' amounts aren't their quantity times their unit price (a charge folded in, or a weight): kept with Costco's amount, without the unit price`);
  receipts.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
  if (receipts.length) await ctx.output.receipts(receipts);
  if (missed) ctx.status("partial", { reason: `${missed} of ${barcodes.length} Costco receipts couldn't be read` });
});
