// Content script — Vanguard AU (Vanguard Online / Personal Investor)
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on www.vanguard.com.au. Accounts, the cash ledger, fund
// transactions and holdings come from the app's JSON endpoints, called
// through content/vanguard-page.js with the app's own sign-in. Output is the
// investment CSV format: cash that isn't an activity as cash_* rows (with the
// day's closing balance) and the fund activity as buys, sells, distributions
// and transfers (Il Conto books their cash), plus a holdings snapshot. Nothing here writes to Vanguard.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const SESSION_ERROR = 'Vanguard: not logged in or session expired. Reload Vanguard Online, log in, then try again.';
  const TOKEN_ERROR = 'Vanguard: open any Vanguard Online page (or click a menu) so the extension can join the session, then try again.';
  const PAGE_ERROR = 'Vanguard: couldn\'t reach the page. Reload the Vanguard tab, then try again.';
  const isFatal = (e) => e && [SESSION_ERROR, TOKEN_ERROR, PAGE_ERROR].includes(e.message);
  const HISTORY_START = '2000-01-01';

  const day = (s) => String(s || '').slice(0, 10);
  const last4 = (n) => String(n || '').replace(/\D/g, '').slice(-4);
  const cents = (n) => Math.round(Number(n) * 100);
  const money = (c) => (c / 100).toFixed(2);
  const apirOf = (code) => String(code || '').replace(/\.AU$/i, '');

  // Cash ledger type → cash_ row type (amounts come signed from Vanguard)
  const CASH_TYPES = {
    DEPOSIT: 'cash_deposit', WITHDRAWAL: 'cash_withdrawal', BUY: 'cash_buy', SELL: 'cash_sell',
    DISTRIBUTION: 'cash_distribution', INTEREST: 'cash_interest', CHARGE: 'cash_fee', FEE: 'cash_fee',
  };

  BE.registerBank('vanguard', {
    name: 'Vanguard',
    csvFormat: 'investment',

    getHint() {
      return 'Vanguard accounts export as one investment CSV: the cash account and the funds, for Il Conto investment accounts.';
    },

    detectCurrentAccount() {
      return null;
    },

    _injectPage() {
      if (this._pageReady) return this._pageReady;
      this._pageReady = new Promise((resolve) => {
        const done = (ok) => { window.removeEventListener('message', onReady); clearTimeout(timer); if (!ok) this._pageReady = null; resolve(ok); };
        const onReady = (e) => { if (e.source === window && e.data && e.data.type === 'be-vg-page-ready') done(true); };
        window.addEventListener('message', onReady);
        const timer = setTimeout(() => done(false), 5000);
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL('content/vanguard-page.js');
        s.onload = () => s.remove();
        s.onerror = () => { s.remove(); done(false); };
        (document.head || document.documentElement).appendChild(s);
      });
      return this._pageReady;
    },

    // One GET through the page script → { status, body } | { error }.
    async pageCall(msg) {
      if (!(await this._injectPage())) return { error: 'no-page' };
      const callId = 'vg-' + Math.random().toString(36).slice(2, 12);
      return new Promise((resolve) => {
        const timer = setTimeout(() => { window.removeEventListener('message', onMsg); resolve({ error: 'network' }); }, 120000);
        const onMsg = (e) => {
          if (e.source !== window || !e.data || e.data.type !== 'be-vg-response' || e.data.callId !== callId) return;
          window.removeEventListener('message', onMsg);
          clearTimeout(timer);
          resolve(e.data);
        };
        window.addEventListener('message', onMsg);
        window.postMessage({ type: 'be-vg-request', callId, ...msg }, '*');
      });
    },

    async get(path) {
      const r = await this.pageCall({ path });
      if (r.error === 'no-token') throw new Error(TOKEN_ERROR);
      if (r.error === 'no-page') throw new Error(PAGE_ERROR);
      if (r.error) throw new Error(`Vanguard request failed (${r.error})`);
      if (r.status === 401 || r.status === 403) throw new Error(SESSION_ERROR);
      if (r.status !== 200) throw new Error(`Vanguard ${path.split('?')[0]} failed (HTTP ${r.status})`);
      try { return JSON.parse(r.body); } catch (e) { throw new Error(SESSION_ERROR); }
    },

    async fetchAccounts(log) {
      log('Fetching Vanguard accounts...');
      const data = await this.get(`/personal/vanguardonline/api/accounts?timestamp=${Date.now()}`);
      return ((data && data.accounts) || []).map(a => {
        const closed = String(a.status).toUpperCase() !== 'ACTIVE';
        const kind = a.offering === 'IDPS' ? 'Personal Investor' : a.offering === 'LEGACY' ? 'Legacy' : (a.accountName || 'Account');
        return {
          id: String(a.accountId),
          exportKey: String(a.accountId),
          type: a.offering || '',
          name: `Vanguard ${kind}${closed ? ' (closed)' : ''} …${last4(a.accountNumber)}`,
          currency: 'AUD',
          closed,
        };
      });
    },

    async fetchAccount(acct, range, log, setProgress) {
      const today = BE.localToday();
      // Always the whole history (a few thousand rows): the running cash
      // balance is rebuilt from zero, and BE.filterRange trims to the range.
      const to = today;
      const q = `fromDate=${HISTORY_START}&toDate=${today}&orderBy=transactionDate&orderDirection=asc`;
      setProgress(`Vanguard: ${acct.name} (cash)`);
      const cashData = await this.get(`/invest/product/api/account-transactions/${acct.id}/cash-transactions?${q}`);
      setProgress(`Vanguard: ${acct.name} (funds)`);
      const orderData = await this.get(`/invest/product/api/account-transactions/${acct.id}/order-transactions?${q}`);
      // the cash endpoint answers with a bare array, the order one with { results }
      const list = (d) => (Array.isArray(d) ? d : (d && d.results) || []);
      // Vanguard's order within a day isn't reliable: sort by date then reference
      const ref = (t) => String(t.referenceNumber || t.transactionId || '').padStart(20, '0');
      const cash = list(cashData).slice()
        .sort((a, b) => day(a.transactionDate).localeCompare(day(b.transactionDate)) || ref(a).localeCompare(ref(b)));
      const orders = list(orderData).slice()
        .sort((a, b) => day(a.transactionDate).localeCompare(day(b.transactionDate)) || String(a.transactionNumber).localeCompare(String(b.transactionNumber)));
      let partial = false;
      const records = [];
      const base = { account_id: acct.id, institution_name: 'Vanguard', registered_type: 'none', symbol: '', isin: '', fee: '', withholding: '', memo: '' };

      // cash ledger: money that isn't an activity (deposits, withdrawals,
      // interest, account fees). Fund settlements and distributions paid to
      // cash are left out: Il Conto books an activity's cash itself. Each
      // day's closing cash (rebuilt from zero over the whole ledger) goes on
      // the day's last remaining row and must be one of the balances Vanguard
      // printed that day.
      const MIRRORS = /^(BUY|SELL|DISTRIBUTION)$/i;
      const closing = new Map();
      let running = 0, badDays = 0;
      for (let i = 0; i < cash.length; i++) {
        running += cents(cash[i].amount);
        const d = day(cash[i].transactionDate);
        if (i === cash.length - 1 || day(cash[i + 1].transactionDate) !== d) {
          closing.set(d, running);
          if (!cash.filter(x => day(x.transactionDate) === d).map(x => cents(x.balance)).includes(running)) badDays++;
        }
      }
      if (badDays) {
        log(`Vanguard: ${acct.name}: the cash balance doesn't match Vanguard's on ${badDays} day(s); some history may be missing`);
        partial = true;
      }
      const kept = cash.filter(t => !MIRRORS.test(String(t.cashTransactionType)));
      for (let i = 0; i < kept.length; i++) {
        const t = kept[i];
        const type = CASH_TYPES[String(t.cashTransactionType).toUpperCase()];
        if (!type) {
          log(`Vanguard: ${acct.name}: unknown cash type "${t.cashTransactionType}" kept as is`);
          partial = true;
        }
        const d = day(t.transactionDate);
        const lastOfDay = i === kept.length - 1 || day(kept[i + 1].transactionDate) !== d;
        records.push({
          ...base,
          canonical_id: `vg_${acct.id}_cash_${t.referenceNumber || t.transactionId}`,
          date: BE.normalizeDate(d),
          activity_type: type || `cash_${String(t.cashTransactionType || 'other').toLowerCase()}`,
          security_name: '',
          quantity: '', price: '',
          amount: money(cents(t.amount)),
          balance: lastOfDay ? money(closing.get(d)) : '',
          currency: t.currency || 'AUD',
        });
      }

      // fund activity
      const net = new Map(), names = new Map();
      const fund = (o, extra) => {
        const qty = Math.abs(Number(o.quantity) || 0);
        const value = Math.abs(cents(o.value && o.value.value));
        const symbol = apirOf(o.apir || o.ticker);
        names.set(symbol, o.productName || symbol);
        return { ...base, symbol, security_name: o.productName || symbol, date: BE.normalizeDate(day(o.transactionDate)), balance: '', currency: (o.value && o.value.currency) || 'AUD', quantity: qty.toFixed(4), price: qty ? (value / 100 / qty).toFixed(4) : '', ...extra(value) };
      };
      // Buys paid straight into a fund (e.g. before the account had a cash
      // account) have no settlement in the cash ledger. Il Conto books every
      // buy's cash, so such a buy gets a funding cash_deposit of its amount.
      // Pair buys and settlements of the same amount in date order (first with
      // first): settlement lags vary (holidays), and nearest-date matching
      // lets one late settlement shift every later match.
      const dayNum = (ymd) => Date.parse(ymd + 'T00:00:00Z') / 864e5;
      const byAmount = (list, key) => {
        const m = new Map();
        for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
        return m;
      };
      const buyOrders = orders.filter(o => String(o.productTransactionType).toUpperCase() === 'MANAGED_FUND_TRANSACTION' && (Number(o.quantity) || 0) >= 0);
      const settledBuys = new Set();
      const sets = byAmount(cash.filter(t => /^BUY$/i.test(String(t.cashTransactionType))), t => Math.abs(cents(t.amount)));
      for (const [v, bs] of byAmount(buyOrders, o => Math.abs(cents(o.value && o.value.value)))) {
        const ss = sets.get(v) || [];
        let i = 0, j = 0;
        while (i < bs.length && j < ss.length) {
          const gap = dayNum(day(ss[j].transactionDate)) - dayNum(day(bs[i].transactionDate));
          if (Math.abs(gap) <= 15) { settledBuys.add(bs[i]); i++; j++; }
          else if (gap < -15) j++; // a settlement with no buy near it
          else i++;                // a buy with no settlement: paid straight into the fund
        }
      }
      let funded = 0;
      for (const o of orders) {
        const symbol = apirOf(o.apir || o.ticker);
        const qty = Number(o.quantity) || 0;
        const ptt = String(o.productTransactionType || '').toUpperCase();
        // transactionId is 0 on every order; transactionNumber is the unique one
        const id = `vg_${acct.id}_${o.transactionNumber || o.transactionId}`;
        if (ptt === 'MANAGED_FUND_TRANSACTION') {
          records.push(fund(o, v => qty >= 0
            ? { canonical_id: id, activity_type: 'buy', amount: money(-v) }
            : { canonical_id: id, activity_type: 'sell', amount: money(v) }));
          const v = Math.abs(cents(o.value && o.value.value));
          if (qty >= 0 && !settledBuys.has(o)) {
            funded++;
            records.push({ ...base, canonical_id: `${id}_cash`, date: BE.normalizeDate(day(o.transactionDate)), activity_type: 'cash_deposit',
              security_name: '', quantity: '', price: '', amount: money(v), balance: '', currency: (o.value && o.value.currency) || 'AUD',
              memo: 'Paid directly into the fund' });
          }
        } else if (ptt === 'DRP') {
          // a reinvested distribution: the income and the units it bought; no cash moves
          records.push(fund(o, v => ({ canonical_id: `${id}_dist`, activity_type: 'distribution', amount: money(v), quantity: '', price: '' })));
          records.push(fund(o, v => ({ canonical_id: `${id}_buy`, activity_type: 'buy', amount: money(-v) })));
        } else if (ptt === 'DIFFERENT_OWNER') {
          records.push(fund(o, v => ({ canonical_id: id, activity_type: qty >= 0 ? 'transfer_in' : 'transfer_out', amount: money(v) })));
        } else {
          log(`Vanguard: ${acct.name}: unknown fund transaction "${o.productTransactionType}" kept as is; check it in Il Conto`);
          partial = true;
          records.push(fund(o, v => ({ canonical_id: id, activity_type: String(o.productTransactionType || 'unknown'), amount: money(v) })));
        }
        net.set(symbol, (net.get(symbol) || 0) + qty);
      }

      // holdings snapshot when the export reaches today
      if (to === today && !(range.to && range.to < today)) {
        const port = await this.get(`/personal/vanguardonline/api/accounts/${acct.id}/portfolio?timestamp=${Date.now()}`);
        const held = new Map();
        for (const h of Object.values((port && port.holdings) || {})) {
          if (!h.productType || /cash/i.test(h.productCode || '')) continue; // the cash account is the ledger above
          const symbol = apirOf(h.productCode);
          held.set(symbol, h);
        }
        const holdingRow = (symbol, qty, price, value, name) => ({
          ...base, canonical_id: '', date: BE.normalizeDate(today), activity_type: 'holding', symbol,
          security_name: names.get(symbol) || name || symbol, quantity: Math.abs(Number(qty) || 0).toFixed(4),
          price: price == null ? '' : Number(price).toFixed(4), amount: money(Math.abs(cents(value || 0))), balance: '', currency: 'AUD',
        });
        for (const [symbol, h] of held) records.push(holdingRow(symbol, h.quantity, h.price && h.price.value && h.price.value.value, h.marketValue && h.marketValue.value, h.productName));
        for (const symbol of net.keys()) if (!held.has(symbol)) records.push(holdingRow(symbol, 0, null, 0));
        {
          for (const [symbol, units] of net) {
            const h = held.get(symbol);
            if (Math.abs(units - (h ? Number(h.quantity) : 0)) > 0.0005) {
              log(`Vanguard: ${acct.name}: units held in a fund don't match its transactions; some history may be missing`);
              partial = true;
              break;
            }
          }
        }
      }
      if (funded) log(`Vanguard: ${acct.name}: ${funded} buy(s) paid directly into a fund (no cash account settlement); added as deposits`);
      log(`Vanguard: ${acct.name}: ${cash.length} cash rows, ${orders.length} fund transactions`);
      return { records, partial };
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let res;
        try {
          res = await this.fetchAccount(acct, range, log, setProgress);
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`Vanguard: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = res.partial ? 'partial' : 'complete';
        all = all.concat(BE.filterRange(res.records, { [acct.id]: range }));
      }
      // oldest first: Il Conto reads running balances in file order (stable sort by date)
      all.sort((a, b) => a.date.localeCompare(b.date));
      return { records: all, status };
    },
  });
})();
