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

    async fetchAccounts(log) {
      log('Fetching ubank accounts...');
      const auth = this.getAuth();
      const resp = await BE.pageFetch('/app/v1/accounts?externalRefresh=false&refresh=false&type=all', {
        method: 'GET',
        credentials: 'include',
        headers: this.headers('app', auth),
      });
      if (!resp.ok) throw new Error(`ubank accounts failed (HTTP ${resp.status})`);
      const data = await resp.json();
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
  });
})();
