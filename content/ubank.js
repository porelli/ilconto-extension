// Content script — ubank (Australia) client
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on www.ubank.com.au. The web app's API takes one session key,
// read from the page's storage: sent as x-xsrf-token on /app/v1/* and as a
// Bearer token on /api/*. Never logged or returned to the panel.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const API_VERSION = '37';
  // History start for every account. Not account.openDate: ubank reports the
  // 2022 platform-migration date there, while the API serves older history.
  const HISTORY_START = '2008-01-01';
  const MAX_PAGES = 200; // × 500 rows: far beyond any real account
  const SESSION_ERROR = 'ubank: not logged in or session expired. Reload the ubank page, log in, then try again.';
  // End of the history window: tomorrow in UTC. ubank works in Australian time,
  // which is ahead of UTC, so 'today in UTC' would drop this morning's rows.
  const dayAfter = (ymd) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const tomorrowUtc = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  // Errors that affect every account: stop the export rather than skip accounts.
  const isFatal = (e) => e && (e.message === SESSION_ERROR || /x-api-version/.test(e.message));

  BE.registerBank('ubank', {
    name: 'ubank',

    getHint() {
      return null;
    },

    detectCurrentAccount() {
      return null;
    },

    getAuth() {
      let key = null;
      try {
        const store = JSON.parse(sessionStorage.getItem('ib-session-store') || 'null');
        key = store && store.key;
      } catch (e) { /* not JSON */ }
      if (!key) throw new Error(SESSION_ERROR);
      return {
        key,
        deviceId: localStorage.getItem('device-id') || '',
        hardwareId: localStorage.getItem('tmp-hardware-id') || '',
      };
    },

    headers(kind, auth) {
      const h = {
        'Accept': 'application/json',
        'x-request-id': crypto.randomUUID(),
        'x-device-id': auth.deviceId,
        'x-hardware-id': auth.hardwareId,
        'x-api-version': API_VERSION,
        'x-request-context': location.pathname,
      };
      if (kind === 'api') h['Authorization'] = 'Bearer ' + auth.key;
      else h['x-xsrf-token'] = auth.key;
      return h;
    },

    async api(path, kind) {
      const auth = this.getAuth();
      const resp = await BE.pageFetch(path, {
        method: 'GET',
        credentials: 'include',
        headers: this.headers(kind, auth),
      });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const text = await resp.text();
      if (!resp.ok) {
        if ([400, 406, 426].includes(resp.status) && /version/i.test(text)) {
          throw new Error(`ubank rejected x-api-version ${API_VERSION} (HTTP ${resp.status}): the extension needs updating for ubank's new API version.`);
        }
        throw new Error(`ubank ${path.split('?')[0]} failed (HTTP ${resp.status})`);
      }
      if (/^\s*</.test(text)) throw new Error(SESSION_ERROR); // HTML login page, not JSON
      return JSON.parse(text);
    },

    async fetchAccounts(log) {
      log('Fetching ubank accounts...');
      const data = await this.api('/app/v1/accounts?externalRefresh=false&refresh=false&type=all', 'app');
      // Only ubank's own accounts: connectedAccounts are other banks that
      // ubank aggregates, whose own modules are the source of truth.
      return (data.linkedBanks || [])
        .filter(b => b.type === 'internal')
        .flatMap(b => b.accounts || [])
        .map(a => ({
          id: a.id,
          exportKey: a.id,
          type: a.type || '',
          name: `${a.nickname || a.type || 'Account'} …${String(a.number || '').slice(-4)}`,
          currency: (a.balance && a.balance.currency) || 'AUD',
          balance: a.balance && typeof a.balance.current === 'number' ? a.balance.current : null,
        }));
    },

    // History for the export range (default: HISTORY_START → today), 500 rows
    // a page. The end date is one day past range.to; BE.filterRange trims.
    async fetchAccountTransactions(account, log, setProgress, range) {
      const from = (range && range.from) || HISTORY_START;
      const to = range && range.to ? dayAfter(range.to) : tomorrowUtc();
      const base = `/api/transactions/accounts/${encodeURIComponent(account.id)}/transactions` +
        `?fromDate=${from}&toDate=${to}&limit=500`;
      const rows = [];
      const seen = new Set();
      const seenIds = new Set();
      let token = '', runningBalance = '', page = 0;
      do {
        page++;
        setProgress(`ubank: ${account.name} (page ${page})`);
        const url = base + (token
          ? `&paginationToken=${encodeURIComponent(token)}&nextPageRunningBalance=${encodeURIComponent(runningBalance)}`
          : '');
        const data = await this.api(url, 'api');
        for (const t of data.transactions || []) {
          if (seenIds.has(t.id)) continue;
          seenIds.add(t.id);
          rows.push(t);
        }
        if (token) seen.add(token);
        token = data.nextPageId || '';
        runningBalance = data.nextPageRunningBalance != null ? String(data.nextPageRunningBalance) : '';
        if (seen.has(token)) {
          log(`ubank: ${account.name}: pagination repeated a page token, stopping`);
          break;
        }
      } while (token && page < MAX_PAGES);
      if (token && page >= MAX_PAGES) {
        log(`ubank: ${account.name}: stopped at the ${MAX_PAGES}-page limit (${rows.length} rows); older history not fetched`);
      }
      log(`ubank: ${rows.length} transactions for ${account.name} since ${from}`);
      return rows;
    },

    rowToRecord(row, account) {
      const value = row.value || {};
      return BE.makeRecord({
        canonical_id: 'ubank_' + row.id,
        date: BE.normalizeDate(row.posted || ''),
        account_id: account.id,
        activity_type: row.type || '',
        sub_type: row.debitOrCredit || '',
        amount: BE.formatAmount(parseFloat(value.amount) || 0),
        currency: value.currency || 'AUD',
        status: row.completed ? 'posted' : 'pending',
        description: row.longDescription || row.description || row.shortDescription || '',
        source: 'ubank',
      });
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let records;
        try {
          const rows = await this.fetchAccountTransactions(acct, log, setProgress, range);
          records = [];
          for (const r of rows) {
            const amount = r.value && r.value.amount;
            if (amount === undefined || amount === null || amount === '' || isNaN(parseFloat(amount))) {
              log(`ubank: ${acct.name}: transaction ${r.id} has no amount, skipped`);
              continue;
            }
            records.push(this.rowToRecord(r, acct));
          }
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`ubank: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        records = BE.filterRange(records, { [acct.id]: range });
        status[acct.id] = 'complete';

        // Reconcile in cents against ubank's balance. Pending rows stay in the
        // export but aren't part of the current balance.
        if (!BE.isFullRange(range)) {
          log(`ubank: ${acct.name}: balance check skipped (partial export)`);
        } else if (typeof acct.balance !== 'number') {
          log(`ubank: ${acct.name}: balance check skipped (ubank returned no balance)`);
        } else {
          const sum = records.filter(r => r.status === 'posted')
            .reduce((t, r) => t + Math.round(parseFloat(r.amount) * 100), 0);
          const diff = Math.round(acct.balance * 100) - sum;
          if (diff === 0) {
            log(`ubank: ${acct.name} reconciles with its balance (${acct.currency} ${acct.balance.toFixed(2)})`);
          } else {
            const oldest = records.map(r => r.date).filter(Boolean).sort()[0] || BE.normalizeDate(BE.todayStr());
            records.push(BE.makeRecord({
              canonical_id: `ubank_balance_adjustment_${acct.id}`,
              date: oldest,
              account_id: acct.id,
              activity_type: 'BALANCE_ADJUSTMENT',
              amount: BE.formatAmount(diff / 100),
              currency: acct.currency || 'AUD',
              status: 'posted',
              description: 'Difference between ubank balance and transaction history',
              source: 'reconciliation',
            }));
            log(`ubank: ${acct.name}: transactions ${(sum / 100).toFixed(2)}, balance ${acct.balance.toFixed(2)}, adjustment ${diff > 0 ? '+' : ''}${(diff / 100).toFixed(2)}`);
          }
        }
        all = all.concat(records);
      }
      all.sort((a, b) => b.date.localeCompare(a.date));
      return { records: all, status };
    },
  });
})();
