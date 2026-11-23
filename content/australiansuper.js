// Content script — AustralianSuper (member portal)
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on portal.australiansuper.com. The portal reads its data from
// apis-v5.australiansuper.com with a Bearer token and API key that live in the
// app's memory; the background keeps the headers of the app's own requests
// (get-aus-auth) and they are reused here. A super account is a dollar ledger
// (returns are credited as transactions, no units per transaction), so every
// transaction is a cash_ row with a daily closing balance, in the investment
// CSV format. Nothing here writes to AustralianSuper.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const API = 'https://apis-v5.australiansuper.com';
  const HISTORY_START = '2000-01-01';
  const SESSION_ERROR = 'AustralianSuper: not logged in or session expired. Reload the member portal, log in, then try again.';
  const AUTH_ERROR = 'AustralianSuper: open any page of the member portal (or click a menu) so the extension can join the session, then try again.';
  const isFatal = (e) => e && (e.message === SESSION_ERROR || e.message === AUTH_ERROR);

  const day = (s) => String(s || '').slice(0, 10);
  const cents = (n) => Math.round(Number(n) * 100);
  const money = (c) => (c / 100).toFixed(2);
  const last4 = (n) => String(n || '').replace(/\D/g, '').slice(-4);
  const slug = (t) => String(t || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

  // category + title → cash_ row type; null = unknown
  function rowType(t) {
    const cat = String(t.transaction_category || '').toUpperCase();
    const title = String(t.transaction_title || '');
    switch (cat) {
      case 'CONTRIBUTIONS':
        // concessional (employer, salary sacrifice) vs after-tax: Il Conto
        // counts cash_contribution toward the concessional cap
        if (/employer|salary sacrifice|concessional/i.test(title) && !/non-concessional/i.test(title)) return 'cash_contribution';
        if (/personal|after-tax|non-concessional|spouse/i.test(title)) return 'cash_contribution_personal';
        return null;
      case 'GOVERNMENT_TAXES': return 'cash_tax';
      case 'FEES': return /^tax benefit/i.test(title) ? 'cash_fee_rebate' : 'cash_fee';
      case 'INSURANCE': return 'cash_insurance';
      case 'INVESTMENTS': return /return/i.test(title) ? 'cash_return' : /switch/i.test(title) ? 'cash_switch' : null;
      case 'TRANSFERS': return /\bin\b/i.test(title) ? 'cash_rollover_in' : /\bout\b/i.test(title) ? 'cash_rollover_out' : null;
      case 'ADJUSTMENTS': return 'cash_adjustment';
      default: return null;
    }
  }

  // "Balanced 800.00; Socially Aware 200.00"
  function split(t) {
    const parts = [];
    for (const g of t.investments_additional || []) {
      const leaves = (g.investments && g.investments.length) ? g.investments : [g];
      for (const x of leaves) if (x.investment_description && cents(x.investment_amount)) parts.push(`${x.investment_description} ${money(cents(x.investment_amount))}`);
    }
    return parts.join('; ');
  }

  BE.registerBank('australiansuper', {
    name: 'AustralianSuper',
    csvFormat: 'investment',

    getHint() {
      return 'Super exports as a dollar ledger (one investment CSV); map it to an asset account tagged as superannuation in Il Conto.';
    },

    detectCurrentAccount() {
      return null;
    },

    getAuth() {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ action: 'get-aus-auth' }, (resp) => resolve(resp && resp.headers ? resp.headers : null));
      });
    },

    async api(path) {
      const auth = await this.getAuth();
      if (!auth) throw new Error(AUTH_ERROR);
      const resp = await BE.pageFetch(API + path, {
        method: 'GET',
        headers: { ...auth, Accept: 'application/json', 'x-correlation-id': crypto.randomUUID() },
      });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const text = await resp.text();
      if (!resp.ok) throw new Error(`AustralianSuper ${path.split('?')[0]} failed (HTTP ${resp.status})`);
      try { return JSON.parse(text); } catch (e) { throw new Error(SESSION_ERROR); }
    },

    async fetchAccounts(log) {
      log('Fetching AustralianSuper accounts...');
      const data = await this.api('/account/v1/accounts?product_name=Accumulation');
      return ((data && data.data && data.data.accounts) || []).map(a => ({
        id: String(a.account_number),
        exportKey: String(a.account_number),
        type: a.product_name || '',
        name: `AustralianSuper ${a.product_name || 'Account'} …${last4(a.account_number)}`,
        currency: 'AUD',
        product: a.product_name || 'Accumulation',
      }));
    },

    async fetchAccount(acct, log, setProgress) {
      setProgress(`AustralianSuper: ${acct.name}`);
      const product = encodeURIComponent(acct.product || acct.type || 'Accumulation');
      // the whole history (one page): the running balance is rebuilt from zero
      const data = await this.api(`/exp-transaction/v1/view-transactions/${product}/${encodeURIComponent(acct.id)}?from_date=${HISTORY_START}&to_date=${BE.localToday()}`);
      const meta = (data && data.meta) || {};
      if (meta.total_pages > 1) throw new Error('more than one page of transactions; the extension needs updating');
      const list = ((data && data.data && data.data.transactions) || []).map((t, i) => ({ t, i }));
      // oldest first; the API lists newest first, so keep its order reversed within a day
      list.sort((a, b) => day(a.t.transaction_date).localeCompare(day(b.t.transaction_date)) || b.i - a.i);
      let partial = false, running = 0;
      const seen = {};
      const rows = list.map(({ t }) => t).filter(t => cents(t.transaction_total_amount) !== 0); // Il Conto refuses 0 amounts
      const records = rows.map((t, k) => {
        let type = rowType(t);
        if (!type) {
          log(`AustralianSuper: ${acct.name}: unknown transaction "${t.transaction_category} / ${t.transaction_title}" kept as is`);
          partial = true;
          type = `cash_${String(t.transaction_category || 'other').toLowerCase()}`;
        }
        const amt = cents(t.transaction_total_amount);
        running += amt;
        const d = day(t.transaction_date);
        let id = `as_${last4(acct.id)}_${d.replace(/-/g, '')}_${slug(t.transaction_title || t.transaction_category)}_${amt}`;
        seen[id] = (seen[id] || 0) + 1;
        if (seen[id] > 1) id += `_${seen[id]}`;
        const lastOfDay = k === rows.length - 1 || day(rows[k + 1].transaction_date) !== d;
        return {
          canonical_id: id,
          date: BE.normalizeDate(d),
          account_id: acct.id,
          institution_name: 'AustralianSuper',
          registered_type: 'au.super',
          activity_type: type,
          security_name: '', symbol: '', isin: '', quantity: '', price: '', fee: '', withholding: '',
          amount: money(amt),
          balance: lastOfDay ? money(running) : '',
          currency: 'AUD',
          memo: split(t),
        };
      });
      log(`AustralianSuper: ${acct.name}: ${records.length} transactions (${list.length - rows.length} zero-amount left out)`);
      return { records, partial };
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let res;
        try {
          res = await this.fetchAccount(acct, log, setProgress);
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`AustralianSuper: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = res.partial ? 'partial' : 'complete';
        all = all.concat(BE.filterRange(res.records, { [acct.id]: range }));
      }
      all.sort((a, b) => a.date.localeCompare(b.date)); // oldest first, stable within a day
      return { records: all, status };
    },
  });
})();
