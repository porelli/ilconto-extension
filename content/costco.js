// Content script — Costco Canada (costco.ca) warehouse receipts
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on www.costco.ca. Uses the orders GraphQL API the "Orders &
// Purchases" page calls, with the page's own idToken (read fresh for every
// call; it lives ~15 minutes). Output: ilconto.receipts v1 JSON. The
// membership number, approval and authorization codes are never read into
// the export. Nothing here writes to Costco.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const GQL = 'https://ecom-api.costco.com/ebusiness/order/v1/orders/graphql';
  const CLIENT_IDENTIFIER = '481b1aec-aa3b-454b-b81b-48187e28f205';
  const SESSION_ERROR = 'Costco: not logged in or session expired. Log in to costco.ca, open Orders & Purchases, then try again.';
  const FIRST_YEAR = 2015;
  const RANGE_KEY = 'receipts';

  const LIST_QUERY = 'query receiptsWithCounts($startDate: String!, $endDate: String!,$documentType:String!,$documentSubType:String!) { receiptsWithCounts(startDate: $startDate, endDate: $endDate,documentType:$documentType,documentSubType:$documentSubType) { inWarehouse gasStation carWash gasAndCarWash receipts{ warehouseName receiptType documentType transactionDateTime transactionBarcode transactionType total totalItemCount } } }';
  // The detail query, minus the fields the export never uses (membership
  // number, approval/authorization codes, wallet ids).
  const DETAIL_QUERY = 'query receiptsWithCounts($barcode: String!,$documentType:String!) { receiptsWithCounts(barcode: $barcode,documentType:$documentType) { receipts{ warehouseName receiptType documentType transactionDateTime transactionDate warehouseNumber warehouseShortName transactionType transactionBarcode total warehouseAddress1 warehouseAddress2 warehouseCity warehouseState warehouseCountry warehousePostalCode totalItemCount subTotal taxes invoiceNumber itemArray { itemNumber itemDescription01 frenchItemDescription1 itemDescription02 frenchItemDescription2 itemIdentifier itemDepartmentNumber unit amount taxFlag fuelUnitQuantity fuelGradeCode itemUnitPriceAmount fuelUomCode fuelUomDescription fuelGradeDescription } tenderArray { tenderTypeCode tenderSubTypeCode tenderDescription amountTender displayAccountNumber tenderTypeName } subTaxes { aTaxPercent aTaxLegend aTaxAmount bTaxPercent bTaxLegend bTaxAmount cTaxPercent cTaxLegend cTaxAmount dTaxPercent dTaxLegend dTaxAmount } instantSavings } } }';

  // Per-line tax flags → subTaxes letters. N/2/B verified to the cent on BC
  // receipts (PST = A, GST = B); "1" (A only) is a guess. Unknown flags pass
  // through raw.
  const TAX_FLAGS = { N: [], '1': ['A'], '2': ['B'], B: ['A', 'B'] };
  const taxCodes = (flag) => (flag == null || flag === '' ? [] : (TAX_FLAGS[flag] || [String(flag)]));

  const cents = (n) => Math.round(Number(n || 0) * 100);
  const money = (n) => (cents(n) / 100).toFixed(2);
  const text = (...parts) => parts.filter(p => p != null && String(p).trim()).map(p => String(p)).join(' ').replace(/\s+/g, ' ').trim() || null;
  const qty = (n) => String(Math.abs(Number(n)));
  const ymd = (s) => String(s || '').slice(0, 10);
  // Costco wants M/DD/YYYY
  const usDate = (iso) => `${Number(iso.slice(5, 7))}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

  function tender(t) {
    const name = `${t.tenderTypeName || ''} ${t.tenderDescription || ''}`;
    let method = 'other', brand = null;
    if (/cash|change/i.test(name)) method = 'cash';
    else if (/master/i.test(name)) { method = 'card'; brand = 'mastercard'; }
    else if (/visa/i.test(name)) { method = 'card'; brand = 'visa'; }
    else if (/amex|american/i.test(name)) { method = 'card'; brand = 'amex'; }
    else if (/debit|interac/i.test(name)) { method = 'card'; brand = 'interac'; }
    else if (/credit|card/i.test(name)) method = 'card';
    const digits = String(t.displayAccountNumber || '').replace(/\D/g, '');
    return { method, card_brand: brand, card_last4: method === 'card' && digits.length >= 4 ? digits.slice(-4) : null, amount: money(t.amountTender) };
  }

  // Whether quantity × unit price gives the amount (in magnitude: a return's
  // amount is negative, its price not), within Il Conto's 2 cents.
  const multiplies = (q, p, amount) => Math.abs(Math.round(Number(q) * Number(p) * 100) - Math.abs(cents(amount))) <= 2;

  function toReceipt(r) {
    const fuel = /gas|fuel/i.test(r.receiptType || '');
    const lines = [];
    const unpriced = [];
    for (const it of r.itemArray || []) {
      const line_no = lines.length + 1;
      // The description is required: the item number when Costco gives no text.
      const desc = text(it.itemDescription01, it.itemDescription02) || (it.itemNumber == null ? null : String(it.itemNumber)) || 'item';
      const disc = String(it.itemDescription01 || '').match(/^\s*(?:TPD)?\s*\/\s*(\d+)/);
      const base = { line_no, item_code: it.itemNumber == null ? null : String(it.itemNumber), gtin: null, plu: null, description: desc,
        description_alt: text(it.frenchItemDescription1, it.frenchItemDescription2), department: it.itemDepartmentNumber == null ? null : String(it.itemDepartmentNumber) };
      if (disc) {
        const target = [...lines].reverse().find(l => l.kind !== 'discount' && l.item_code === disc[1]);
        lines.push({ ...base, kind: 'discount', quantity: null, unit: null, unit_price: null, amount: money(it.amount),
          tax_codes: target ? [...target.tax_codes] : taxCodes(it.taxFlag), applies_to: target ? target.line_no : null });
        continue;
      }
      const kind = Number(it.amount) < 0 ? 'return' : 'item';
      if (fuel && it.fuelUnitQuantity) {
        // The format has no unit for a volume (only kg and lb, for a weight):
        // the litres stay in the description, the quantity and price empty.
        lines.push({ ...base, kind, description: text(desc, qty(it.fuelUnitQuantity), it.fuelUomCode), quantity: null, unit: null, unit_price: null, amount: money(it.amount), tax_codes: taxCodes(it.taxFlag) });
        continue;
      }
      const quantity = Number.isFinite(Number(it.unit)) && it.unit !== null && it.unit !== '' ? qty(it.unit) : null;
      let unitPrice = Number(it.itemUnitPriceAmount) ? money(it.itemUnitPriceAmount) : null;
      // An amount that isn't quantity × unit price (a per-item charge such as
      // an eco fee or a deposit folded in, or a weighed item priced per kg):
      // Costco gives no split, so the amount stays and the unit price goes.
      if (unitPrice !== null && quantity !== null && !multiplies(quantity, unitPrice, it.amount)) {
        unpriced.push(line_no);
        unitPrice = null;
      }
      lines.push({ ...base, kind, quantity, unit: null, unit_price: unitPrice, amount: money(it.amount), tax_codes: taxCodes(it.taxFlag) });
    }
    const st = r.subTaxes || {};
    const taxes = ['a', 'b', 'c', 'd'].filter(l => st[l + 'TaxLegend'] && st[l + 'TaxAmount'] != null)
      .map(l => ({ code: l.toUpperCase(), label: st[l + 'TaxLegend'], rate: st[l + 'TaxPercent'] == null ? null : String(st[l + 'TaxPercent']), amount: money(st[l + 'TaxAmount']) }));
    const tenders = (r.tenderArray || []).map(tender);
    const address = [text(r.warehouseAddress1, r.warehouseAddress2), r.warehouseCity, text(r.warehouseState, r.warehousePostalCode)].filter(Boolean).join(', ');
    const receipt = {
      id: `costco_${r.transactionBarcode}`, kind: fuel ? 'fuel' : 'in_store', date: ymd(r.transactionDate || r.transactionDateTime),
      time: String(r.transactionDateTime || '').slice(11, 16) || null, merchant: 'Costco',
      store_id: r.warehouseNumber == null ? null : String(r.warehouseNumber), store_name: r.warehouseName || null, store_address: address || null,
      currency: 'CAD', lines, subtotal: money(r.subTotal), taxes, total: money(r.total),
      amount_charged: money(tenders.reduce((t, x) => t + cents(x.amount), 0) / 100), tenders, return_of: null, url: null,
      _rangeKey: RANGE_KEY,
    };
    // keep what Costco gives; say so when it doesn't add up
    const notes = [];
    if (unpriced.length) notes.push(`${unpriced.length > 1 ? 'lines' : 'line'} ${unpriced.slice(0, 20).join(', ')}${unpriced.length > 20 ? ` and ${unpriced.length - 20} more` : ''}: the amount isn't quantity × unit price (a charge folded in, or a weight); Costco gives no split, so the unit price is left out`);
    const gap = cents(r.subTotal) - lines.reduce((t, l) => t + cents(l.amount), 0);
    if (gap) notes.push(`lines total ${money(Math.abs(gap) / 100)} ${gap > 0 ? 'less' : 'more'} than the subtotal`);
    const taxGap = cents(r.total) - cents(r.subTotal) - taxes.reduce((t, x) => t + cents(x.amount), 0);
    if (taxGap) notes.push(`subtotal plus taxes is ${money(Math.abs(taxGap) / 100)} ${taxGap > 0 ? 'less' : 'more'} than the total`);
    if (notes.length) receipt.source_notes = notes;
    return receipt;
  }

  BE.registerBank('costco', {
    name: 'Costco',
    csvFormat: 'receipts',
    receiptSource: 'costco.ca',

    getHint() {
      return 'Warehouse receipts export as an Il Conto receipts file (JSON).';
    },

    detectCurrentAccount() {
      return null;
    },

    headers() {
      const token = localStorage.getItem('idToken');
      if (!token) throw new Error(SESSION_ERROR);
      return {
        'costco-x-authorization': 'Bearer ' + token,
        'costco-x-wcs-clientid': localStorage.getItem('clientID') || '',
        'client-identifier': CLIENT_IDENTIFIER,
        'costco.service': 'restOrders',
        'costco.env': 'ecom',
        'content-type': 'application/json-patch+json',
      };
    },

    async gql(query, variables) {
      const resp = await BE.pageFetch(GQL, { method: 'POST', headers: this.headers(), body: JSON.stringify({ query, variables }) });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const body = await resp.text();
      let j;
      try { j = JSON.parse(body); } catch (e) { throw new Error(SESSION_ERROR); }
      const data = j && j.data && j.data.receiptsWithCounts;
      if (!data) {
        const msg = (j && j.errors && j.errors[0] && j.errors[0].message) || `HTTP ${resp.status}`;
        throw new Error(`Costco receipts request failed: ${String(msg).slice(0, 160)}`);
      }
      return data;
    },

    async fetchAccounts(log) {
      log('Checking the Costco session...');
      this.headers();
      return [{ id: RANGE_KEY, exportKey: RANGE_KEY, type: 'Receipts', name: 'Costco warehouse receipts', currency: 'CAD' }];
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      const status = {};
      const range = BE.rangeFor(ranges, RANGE_KEY);
      const today = BE.localToday();
      const from = range.from || `${FIRST_YEAR}-01-01`;
      const to = range.to && range.to < today ? range.to : today;
      const seen = new Map();
      for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
        setProgress(`Costco: receipts for ${y}`);
        const start = from > `${y}-01-01` ? from : `${y}-01-01`;
        const end = to < `${y}-12-31` ? to : `${y}-12-31`;
        const data = await this.gql(LIST_QUERY, { startDate: usDate(start), endDate: usDate(end), documentType: 'all', documentSubType: 'all' });
        for (const x of data.receipts || []) if (x.transactionBarcode && !seen.has(x.transactionBarcode)) seen.set(x.transactionBarcode, x);
      }
      const out = [];
      let partial = false, i = 0;
      for (const x of seen.values()) {
        setProgress(`Costco: receipt ${++i}/${seen.size}`);
        let r;
        try {
          const d = await this.gql(DETAIL_QUERY, { barcode: x.transactionBarcode, documentType: 'warehouse' });
          r = d.receipts && d.receipts[0];
          if (!r) throw new Error('no detail returned');
        } catch (e) {
          if (e.message === SESSION_ERROR) throw e;
          log(`Costco: receipt ${ymd(x.transactionDateTime)} (${x.receiptType || 'receipt'}) left out: ${e.message}`);
          partial = true;
          continue;
        }
        const receipt = toReceipt(r);
        if (receipt.source_notes) {
          // Costco's own figures; the file says so and Il Conto flags it
          log(`Costco: receipt ${receipt.date}: ${receipt.source_notes.join('; ')} (kept as Costco gives it)`);
        }
        out.push(receipt);
      }
      status[RANGE_KEY] = partial ? 'partial' : 'complete';
      log(`Costco: ${out.length} receipts`);
      const records = BE.filterRange(out, { [RANGE_KEY]: range })
        .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
      return { records, status };
    },
  });
})();
