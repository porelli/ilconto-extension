// Content script — Loblaw banners (PC Express: Loblaws, No Frills, Your
// SPDX-License-Identifier: AGPL-3.0-or-later
// Independent Grocer, Provigo, ...) in-store and online receipts.
// Loaded on the banner sites; the API is api.pcexpress.ca, called with the
// headers the background captured from the app's own requests
// (get-loblaw-auth). Output: ilconto.receipts v1 JSON, kept exactly as
// Loblaw gives it (Il Conto flags receipts that don't add up). The order's
// `user` block and store contact/owner fields are never read into the
// export; Loblaw gives no payment details. Nothing here writes to Loblaw.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const BASE = 'https://api.pcexpress.ca/pcx-bff/api/v1/ecommerce/v2/loblaw/customers/historical-orders';
  const SESSION_ERROR = 'Loblaw: not logged in or session expired. Log in again, open your orders page, then try again.';
  const AUTH_ERROR = 'Loblaw: open your orders page (or reload it) so the extension can join the session, then try again.';
  const RANGE_KEY = 'receipts';
  const BANNERS = { loblaws: 'Loblaws', 'no frills': 'No Frills', nofrills: 'No Frills', 'your independent grocer': 'Your Independent Grocer', provigo: 'Provigo',
    'real canadian superstore': 'Real Canadian Superstore', superstore: 'Real Canadian Superstore', zehrs: 'Zehrs', valumart: 'Valu-mart', fortinos: 'Fortinos', maxi: 'Maxi',
    'wholesale club': 'Wholesale Club', 'independent city market': 'Independent City Market', 'atlantic superstore': 'Atlantic Superstore', dominion: 'Dominion' };

  const cents = (n) => Math.round(Number(n || 0) * 100);
  const money = (n) => (cents(n) / 100).toFixed(2);
  const num = (n) => String(Number(n));
  const merchant = (b) => BANNERS[String(b || '').toLowerCase()] || String(b || 'Loblaw').replace(/\b\w/g, c => c.toUpperCase());

  function localParts(iso, timeZone) {
    const d = new Date(iso);
    if (isNaN(d)) return { date: String(iso || '').slice(0, 10), time: null };
    let parts;
    try { parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d); }
    catch (e) { parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d); }
    const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  }

  function productUrl(link) {
    if (!link) return null;
    if (/^https?:/.test(link)) return link;
    return location.origin + (link.startsWith('/') ? '' : '/') + link;
  }

  function toReceipt(item, d) {
    const loc = (d.booking && d.booking.pickupLocation) || {};
    const tz = typeof loc.timeZone === 'string' ? loc.timeZone : null;
    const { date, time } = localParts(item.placed, tz);
    const lines = [];
    let badMath = 0;
    for (const e of d.entries || []) {
      const p = e.product || {};
      const weighted = !!(p.isWeighted || p.weighted);
      const quantity = weighted && Number(e.weight) ? Number(e.weight) : Number(e.quantity);
      const full = e.totalPriceWithoutDiscount != null ? e.totalPriceWithoutDiscount : e.totalPrice;
      const gtins = Array.isArray(p.upcs) && p.upcs.length ? p.upcs.map(String) : null;
      if (Math.abs(Math.round(quantity * Number(e.unitPrice) * 100) - cents(full)) > 1) badMath++;
      const line_no = lines.length + 1;
      lines.push({
        line_no, kind: cents(e.totalPrice) < 0 ? 'return' : 'item', item_code: p.articleNumber || null, gtin: gtins ? gtins[0] : null, plu: null,
        description: p.productName || null, description_alt: null, quantity: num(quantity), unit: weighted ? String(p.baseUnit || 'kg').toLowerCase() : 'ea',
        unit_price: e.unitPrice == null ? null : money(e.unitPrice), amount: money(full), department: null, tax_codes: [],
        product: { name: p.productName || null, brand: p.brand || null, size: p.productTitleSizeDetail || null, gtins, image_url: p.primaryImage || null, url: productUrl(p.link), weighted },
      });
      const off = cents(e.totalPrice) - cents(full);
      if (off) lines.push({ line_no: line_no + 1, kind: 'discount', item_code: p.articleNumber || null, gtin: null, plu: null, description: `${p.productName || 'item'} discount`,
        description_alt: null, quantity: null, unit: null, unit_price: null, amount: money(off / 100), department: null, tax_codes: [], applies_to: line_no });
      const deposit = cents(e.depositFee1) + cents(e.depositFee2);
      if (deposit) lines.push({ line_no: lines.length + 1, kind: 'deposit', item_code: null, gtin: null, plu: null, description: `${p.productName || 'item'} deposit`,
        description_alt: null, quantity: null, unit: null, unit_price: null, amount: money(deposit / 100), department: null, tax_codes: [], applies_to: line_no });
      const eco = cents(e.totalEcologyFee || e.ecologyFee);
      if (eco) lines.push({ line_no: lines.length + 1, kind: 'fee', item_code: null, gtin: null, plu: null, description: `${p.productName || 'item'} environmental fee`,
        description_alt: null, quantity: null, unit: null, unit_price: null, amount: money(eco / 100), department: null, tax_codes: [], applies_to: line_no });
    }
    const total = d.totalPriceWithTax != null ? d.totalPriceWithTax : item.total;
    const receipt = {
      id: `loblaw_${item.id}`, kind: /online/i.test(item.orderType || d.orderType || '') ? 'online' : 'in_store', date, time,
      merchant: merchant(d.bannerName || item.bannerName), store_id: loc.storeId ? String(loc.storeId) : null, store_name: loc.name || item.store || null,
      store_address: (loc.address && loc.address.formattedAddress) || null, currency: 'CAD', lines, subtotal: money(d.subTotal),
      taxes: cents(d.totalTax) ? [{ code: null, label: 'tax', rate: null, amount: money(d.totalTax) }] : [],
      total: money(total), amount_charged: money(total), tenders: [], return_of: null, url: null,
      _rangeKey: RANGE_KEY,
    };
    const notes = [];
    const gap = cents(d.subTotal) - lines.reduce((t, l) => t + cents(l.amount), 0);
    if (gap) notes.push(`lines total ${money(Math.abs(gap) / 100)} ${gap > 0 ? 'less' : 'more'} than the subtotal`);
    if (badMath) notes.push(`${badMath} line${badMath > 1 ? 's' : ''} where quantity × unit price ≠ amount`);
    const taxGap = cents(total) - cents(d.subTotal) - cents(d.totalTax);
    if (taxGap) notes.push(`subtotal plus tax is ${money(Math.abs(taxGap) / 100)} ${taxGap > 0 ? 'less' : 'more'} than the total`);
    if (notes.length) receipt.source_notes = notes;
    return receipt;
  }

  BE.registerBank('loblaw', {
    name: 'Loblaw (PC Express)',
    csvFormat: 'receipts',
    receiptSource: 'pcexpress.ca',

    getHint() {
      return 'In-store and online receipts export as an Il Conto receipts file (JSON).';
    },

    detectCurrentAccount() {
      return null;
    },

    getAuth() {
      return new Promise((resolve) => chrome.runtime.sendMessage({ action: 'get-loblaw-auth' }, (r) => resolve(r || null)));
    },

    async api(url) {
      const auth = await this.getAuth();
      if (!auth || !auth.headers) throw new Error(AUTH_ERROR);
      const resp = await BE.pageFetch(url, { method: 'GET', credentials: 'include', headers: { ...auth.headers, Accept: 'application/json, text/plain, */*' } });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const body = await resp.text();
      if (!resp.ok) throw new Error(`Loblaw request failed (HTTP ${resp.status})`);
      try { return JSON.parse(body); } catch (e) { throw new Error(SESSION_ERROR); }
    },

    async fetchAccounts(log) {
      log('Fetching Loblaw receipts list...');
      const data = await this.api(BASE);
      this._list = (data && data.orderHistory) || [];
      return [{ id: RANGE_KEY, exportKey: RANGE_KEY, type: 'Receipts', name: 'PC Express receipts (Loblaw banners)', currency: 'CAD' }];
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      const range = BE.rangeFor(ranges, RANGE_KEY);
      const list = this._list || ((await this.api(BASE)).orderHistory || []);
      this._list = null;
      // the list's placed date is close enough to choose what to fetch; the
      // receipt's local date is filtered again below
      const wanted = list.filter(o => BE.inRange(String(o.placed || '').slice(0, 10), { from: range.from ? addDays(range.from, -1) : null, to: range.to ? addDays(range.to, 1) : null }));
      const out = [];
      let partial = false;
      for (const [i, o] of wanted.entries()) {
        setProgress(`Loblaw: receipt ${i + 1}/${wanted.length}`);
        let d;
        try {
          d = ((await this.api(`${BASE}/${encodeURIComponent(o.id)}`)) || {}).orderDetails;
          if (!d) throw new Error('no detail returned');
        } catch (e) {
          if (e.message === SESSION_ERROR || e.message === AUTH_ERROR) throw e;
          log(`Loblaw: receipt ${String(o.placed || '').slice(0, 10)} left out: ${e.message}`);
          partial = true;
          continue;
        }
        const r = toReceipt(o, d);
        if (r.source_notes) log(`Loblaw: receipt ${r.date}: ${r.source_notes.join('; ')} (kept as Loblaw gives it)`);
        out.push(r);
      }
      log(`Loblaw: ${out.length} receipts`);
      const records = BE.filterRange(out, { [RANGE_KEY]: range })
        .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
      return { records, status: { [RANGE_KEY]: partial ? 'partial' : 'complete' } };
    },
  });

  function addDays(ymd, n) {
    const d = new Date(ymd + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
})();
