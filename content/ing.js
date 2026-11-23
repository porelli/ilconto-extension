// Content script — ING Australia client
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on www.ing.com.au. Accounts come from ING's signed JSON API,
// called through content/ing-page.js (the signing key lives in the page);
// transactions come from the site's own CSV export (unsigned form POST),
// which serves a rolling ~7 years of history. Nothing here writes to ING.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const DASHBOARD = '/api/Dashboard/Service/DashboardService.svc/json/Dashboard/loaddashboard';
  const EXPORT = '/api/ExportTransactions/Service/ExportTransactionsService.svc/json/ExportTransactions/ExportTransactions';
  const CSV_HEADER = 'Date,Description,Credit,Debit,Balance';
  const SESSION_ERROR = 'ING: not logged in or session expired. Reload ING, log in, then try again.';
  const NETWORK_ERROR = 'ING: request failed (network error or the session ended). Reload ING, log in, then try again.';
  const PAGE_ERROR = "ING: couldn't reach the ING page. Reload the ING tab, then try again.";
  const isFatal = (e) => e && (e.message === SESSION_ERROR || e.message === NETWORK_ERROR || e.message === PAGE_ERROR || /ING changed/.test(e.message));
  const toCents = (s) => Math.round(parseFloat(String(s).replace(/[,$\s]/g, '')) * 100);
  const last4 = (n) => String(n || '').replace(/\D/g, '').slice(-4);

  // Quote-aware CSV split into records of fields.
  function splitCsv(text) {
    const records = [];
    let rec = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { rec.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        rec.push(cur); cur = '';
        if (rec.some(f => f !== '')) records.push(rec);
        rec = [];
      } else cur += ch;
    }
    rec.push(cur);
    if (rec.some(f => f !== '')) records.push(rec);
    return records;
  }

  // ING CSV (newest first) → rows oldest first.
  function parseCsv(text) {
    const recs = splitCsv(String(text));
    if (!recs.length) return [];
    if (recs[0].map(s => s.trim()).join(',') !== CSV_HEADER) {
      throw new Error('ING changed: unexpected CSV header in the transaction export');
    }
    const rows = recs.slice(1).map(([date, description, credit, debit, balance]) => {
      const m = String(date).trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) throw new Error('ING changed: unexpected date in the transaction export');
      const cr = String(credit || '').trim(), db = String(debit || '').trim();
      const amountCents = (cr ? Math.abs(toCents(cr)) : 0) - (db ? Math.abs(toCents(db)) : 0);
      const balanceCents = String(balance || '').trim() === '' ? null : toCents(balance);
      if (Number.isNaN(amountCents) || Number.isNaN(balanceCents) || (!cr && !db)) {
        throw new Error('ING changed: unexpected amount in the transaction export');
      }
      return { date: `${m[3]}-${m[2]}-${m[1]}`, description: (description || '').replace(/\s+/g, ' ').trim(), amountCents, balanceCents };
    });
    return rows.reverse();
  }

  BE.registerBank('ing', {
    name: 'ING',

    getHint() {
      return 'ING publishes about 7 years of transactions; anything older becomes one labelled adjustment row.';
    },

    detectCurrentAccount() {
      return null;
    },

    parseCsv,

    _readyTimeoutMs: 3000,

    // Injects content/ing-page.js and resolves true once it signals ready,
    // false if it doesn't within _readyTimeoutMs (blocked, or the page is
    // gone). A miss isn't cached: the next call injects again, and an already
    // running page script answers with a fresh ready signal.
    _injectPage() {
      if (this._pageReady) return this._pageReady;
      const p = new Promise((resolve) => {
        const done = (ok) => { window.removeEventListener('message', onReady); clearTimeout(timer); resolve(ok); };
        const onReady = (e) => { if (e.source === window && e.data && e.data.type === 'be-ing-page-ready') done(true); };
        window.addEventListener('message', onReady);
        const timer = setTimeout(() => done(false), this._readyTimeoutMs);
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL('content/ing-page.js');
        s.onload = () => s.remove();
        s.onerror = () => { s.remove(); done(false); };
        (document.head || document.documentElement).appendChild(s);
      });
      this._pageReady = p;
      p.then((ok) => { if (!ok && this._pageReady === p) this._pageReady = null; });
      return p;
    },

    // One request through the page script → { status, body } or { error }.
    async pageCall(msg) {
      if (!(await this._injectPage())) return { error: 'page-unreachable' };
      const callId = 'ing-' + Math.random().toString(36).slice(2, 12);
      return new Promise((resolve) => {
        const timer = setTimeout(() => { window.removeEventListener('message', onMsg); resolve({ error: 'timeout' }); }, 120000);
        const onMsg = (e) => {
          if (e.source !== window || !e.data || e.data.type !== 'be-ing-response' || e.data.callId !== callId) return;
          window.removeEventListener('message', onMsg);
          clearTimeout(timer);
          resolve(e.data);
        };
        window.addEventListener('message', onMsg);
        window.postMessage({ type: 'be-ing-request', callId, ...msg }, '*');
      });
    },

    async call(msg) {
      const r = await this.pageCall(msg);
      if (r.error || r.status !== 200) console.log('[BankExtract] ING call', msg.kind, 'returned', r.error || `HTTP ${r.status}`);
      if (r.error === 'page-unreachable') throw new Error(PAGE_ERROR);
      if (r.error === 'no-session') throw new Error(SESSION_ERROR);
      if (r.error) throw new Error(NETWORK_ERROR);
      if (r.status === 401 || r.status === 403) throw new Error(SESSION_ERROR);
      return r;
    },

    async signed(path, obj) {
      const r = await this.call({ kind: 'signed', path, body: JSON.stringify(obj) });
      let json = null;
      try { json = JSON.parse(r.body); } catch (e) { /* XML / HTML error page */ }
      if (!json) {
        console.log('[BankExtract] ING signed call returned a non-JSON body', `HTTP ${r.status}`);
        throw new Error(SESSION_ERROR);
      }
      if (json.Result !== true) throw new Error(`ING ${path.split('/')[2]} failed`);
      return json;
    },

    async fetchAccounts(log) {
      log('Fetching ING accounts...');
      const data = await this.signed(DASHBOARD, {});
      const cats = (data.Response && data.Response.Categories) || [];
      return cats.flatMap(c => c.Accounts || [])
        .filter(a => !/closed/i.test((a.AccountStatus && a.AccountStatus.Label) || ''))
        .map(a => ({
          id: String(a.AccountNumber),
          exportKey: String(a.AccountNumber),
          type: a.ProductName || '',
          name: `${a.AccountName || a.ProductName || 'Account'} …${last4(a.AccountNumber)}`,
          currency: 'AUD',
          balance: typeof a.CurrentBalance === 'number' ? a.CurrentBalance : null,
        }));
    },

    // Always the whole export: ING's server fails (WCF "Request Error", HTTP
    // 400) on a date filter that matches no transactions, so the range is
    // applied locally with BE.filterRange. Returns null for that error page
    // (the caller marks the account partial).
    async fetchCsvRows(acct) {
      const r = await this.call({
        kind: 'form',
        path: EXPORT,
        fields: {
          AccountNumber: acct.id,
          Format: 'csv',
          FilterStartDate: '',
          FilterEndDate: '',
          FilterMinValue: '',
          FilterMaxValue: '',
          FilterProductTransactionTypeId: '',
          SearchQuery: '',
          ReturnPersonalTransactions: 'true',
          ReturnBusinessTransactions: 'true',
          IsSpecific: 'false',
        },
      });
      if (/The server encountered an error processing the request/.test(r.body)) return null;
      if (/^\s*</.test(r.body)) throw new Error(SESSION_ERROR);
      if (r.status !== 200) throw new Error(`export failed (HTTP ${r.status})`);
      return parseCsv(r.body);
    },

    toRecords(acct, rows) {
      const seen = {};
      return rows.map(r => {
        // Id format is frozen: the ledger dedups on canonical_id, so changing it (e.g. full account number) would duplicate imported rows.
        let id = `ing_${last4(acct.id)}_${r.date.replace(/-/g, '')}_${r.amountCents}_${r.balanceCents === null ? 'x' : r.balanceCents}`;
        seen[id] = (seen[id] || 0) + 1;
        if (seen[id] > 1) id += `_${seen[id]}`;
        return BE.makeRecord({
          canonical_id: id,
          date: BE.normalizeDate(r.date),
          account_id: acct.id,
          activity_type: r.amountCents < 0 ? 'DEBIT' : 'CREDIT',
          amount: BE.formatAmount(r.amountCents / 100),
          currency: acct.currency || 'AUD',
          status: 'posted',
          description: r.description,
          source: 'ing',
        });
      });
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        setProgress(`ING: ${acct.name}`);
        let rows;
        try {
          rows = await this.fetchCsvRows(acct);
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`ING: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = 'complete';
        if (rows === null) {
          // ING's generic error page: what it sends for a range without
          // transactions, but also for server faults. Never trust it as "empty"
          // (a complete status would move the last download/check date).
          log(`ING: ${acct.name}: ING returned its error page instead of transactions; try again later`);
          status[acct.id] = 'partial';
          continue;
        }
        let breaks = 0;
        for (let i = 1; i < rows.length; i++) {
          const p = rows[i - 1], r = rows[i];
          if (p.balanceCents !== null && r.balanceCents !== null && p.balanceCents + r.amountCents !== r.balanceCents) breaks++;
        }
        if (breaks) {
          log(`ING: ${acct.name}: ${breaks} row(s) don't follow the running balance; some history may be missing`);
          status[acct.id] = 'partial';
        }
        let records = BE.filterRange(this.toRecords(acct, rows), { [acct.id]: range });
        log(`ING: ${records.length} transactions for ${acct.name}`);

        if (!BE.isFullRange(range)) {
          log(`ING: ${acct.name}: balance check skipped (partial export)`);
        } else if (typeof acct.balance !== 'number') {
          log(`ING: ${acct.name}: balance check skipped (ING returned no balance)`);
        } else {
          const sum = records.reduce((t, r) => t + Math.round(parseFloat(r.amount) * 100), 0);
          const diff = Math.round(acct.balance * 100) - sum;
          const o = rows[0];
          const opening = o && o.balanceCents !== null ? o.balanceCents - o.amountCents : null;
          // The only legitimate difference is the balance before the oldest row.
          if (opening !== null && diff !== opening) {
            log(`ING: ${acct.name}: transactions don't add up to the balance; some history is missing`);
            status[acct.id] = 'partial';
          }
          if (diff === 0) {
            log(`ING: ${acct.name} reconciles with its balance`);
          } else {
            records.push(BE.makeRecord({
              canonical_id: `ing_balance_adjustment_${acct.id}`,
              date: records.map(r => r.date).sort()[0] || BE.normalizeDate(BE.localToday()),
              account_id: acct.id,
              activity_type: 'BALANCE_ADJUSTMENT',
              amount: BE.formatAmount(diff / 100),
              currency: acct.currency || 'AUD',
              status: 'posted',
              description: 'Balance before the earliest transaction ING publishes online (7-year limit)',
              source: 'reconciliation',
            }));
            log(`ING: ${acct.name}: adjustment ${diff > 0 ? '+' : ''}${(diff / 100).toFixed(2)} for history ING doesn't publish online`);
          }
        }
        all = all.concat(records);
      }
      all.sort((a, b) => b.date.localeCompare(a.date));
      return { records: all, status };
    },
  });
})();
