// Content script — ubank (Australia) client
// Loaded only on www.ubank.com.au. The web app's API takes one session key,
// read from the page's storage: sent as x-xsrf-token on /app/v1/* and as a
// Bearer token on /api/*. Never logged or returned to the panel.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const API_VERSION = '37';
  const SESSION_ERROR = 'ubank: not logged in or session expired. Reload the ubank page, log in, then try again.';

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
          type: a.type || '',
          name: `${a.nickname || a.type || 'Account'} …${String(a.number || '').slice(-4)}`,
          currency: (a.balance && a.balance.currency) || 'AUD',
          balance: a.balance && typeof a.balance.current === 'number' ? a.balance.current : null,
          openDate: a.openDate || null,
        }));
    },

    // Full history: from the account's open date to today, 500 rows a page.
    async fetchAccountTransactions(account, log, setProgress) {
      const from = String(account.openDate || '2015-01-01').slice(0, 10);
      const base = `/api/transactions/accounts/${encodeURIComponent(account.id)}/transactions` +
        `?fromDate=${from}&toDate=${BE.todayStr()}&limit=500`;
      const rows = [];
      const seen = new Set();
      let token = '', runningBalance = '', page = 0;
      do {
        page++;
        setProgress(`ubank: ${account.name} (page ${page})`);
        const url = base + (token
          ? `&paginationToken=${encodeURIComponent(token)}&nextPageRunningBalance=${encodeURIComponent(runningBalance)}`
          : '');
        const data = await this.api(url, 'api');
        rows.push(...(data.transactions || []));
        if (token) seen.add(token);
        token = data.nextPageId || '';
        runningBalance = data.nextPageRunningBalance != null ? String(data.nextPageRunningBalance) : '';
        if (seen.has(token)) {
          log(`ubank: ${account.name}: pagination repeated a page token, stopping`);
          break;
        }
      } while (token && page < 200);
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
  });
})();
