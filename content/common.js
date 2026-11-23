// Il Conto extension: shared utilities, namespace, message handling, CSV download.
// SPDX-License-Identifier: AGPL-3.0-or-later
// Content script, loaded first on ALL bank sites.
'use strict';

// ============================================================
// Namespace setup
// ============================================================

globalThis.BankExtract = {
  VERSION: '1.0.0',

  // Wealthsimple: activity feed has complete coverage from this date onward.
  WS_RECONCILE_CUTOFF_DATE: '2023-04-01',

  CSV_HEADERS: [
    'canonical_id', 'date', 'account_id', 'activity_type', 'sub_type',
    'amount', 'currency', 'status', 'description', 'e_transfer_name',
    'institution_name', 'source', 'registered_type',
  ],

  // Investment accounts (fund managers, brokers): Il Conto's bank-CSV path
  // with investment columns (ADR-0857), all of an institution's accounts in
  // one file. A client opts in with csvFormat: 'investment'. `amount` is
  // signed as the account's cash moved (a buy is negative); holding rows
  // (positions at a date) have no canonical_id. `registered_type` is the
  // account's tax wrapper as an Il Conto type ref (ca.rrsp, au.super, ...),
  // `none` when the provider says non-registered, blank when it doesn't say.
  INVESTMENT_CSV_HEADERS: [
    'canonical_id', 'date', 'account_id', 'institution_name', 'registered_type', 'activity_type',
    'security_name', 'symbol', 'isin', 'quantity', 'price', 'amount', 'fee',
    'withholding', 'balance', 'currency', 'memo',
    // RSU vests: the grant tranche the shares came from (Il Conto's grants file)
    'tranche_id',
  ],

  // Equity grants (RSU tranches, vested and future), one row per tranche.
  // Never mixed with activity: future shares must not touch balances.
  // Clients mark these records with _file: 'grants'.
  GRANTS_CSV_HEADERS: [
    'grant_id', 'tranche_id', 'account_id', 'institution_name', 'plan_type', 'grant_date',
    'security_name', 'symbol', 'isin', 'vest_date', 'units', 'status', 'vested_units',
    'strike', 'currency', 'grant_fmv', 'memo',
  ],

  // The hosts each adapter declares: the pages it runs on (its content
  // scripts' matches in both manifests) and the API hosts it calls. Page
  // fetches go only to the page's own host and its adapter's APIs; the bridge
  // (content/page-fetch-bridge.js) refuses anything else.
  ADAPTER_HOSTS: {
    wealthsimple: { pages: ['my.wealthsimple.com'], apis: [] },
    td: { pages: ['easyweb.td.com'], apis: [] },
    td_webbroker: { pages: ['webbroker.td.com'], apis: [] },
    bmo: { pages: ['www1.bmo.com'], apis: [] },
    tangerine: { pages: ['secure.tangerine.ca', 'www.tangerine.ca'], apis: ['secure.tangerine.ca'] },
    ctfs: { pages: ['www.ctfs.com'], apis: [] },
    ubank: { pages: ['www.ubank.com.au'], apis: [] },
    commbank: { pages: ['netbank.web.commbank.com.au'], apis: [] },
    ing: { pages: ['www.ing.com.au'], apis: [] },
    canadalife: { pages: ['my.canadalife.com'], apis: [] },
    vanguard: { pages: ['www.vanguard.com.au'], apis: [] },
    australiansuper: { pages: ['portal.australiansuper.com'], apis: ['apis-v5.australiansuper.com'] },
    morganstanley: { pages: ['atwork.morganstanley.com'], apis: [] },
    fidelity: { pages: ['netbenefitsww.fidelity.com'], apis: [] },
    costco: { pages: ['www.costco.ca'], apis: ['ecom-api.costco.com'] },
    loblaw: {
      pages: [
        'www.loblaws.ca', 'www.nofrills.ca', 'www.yourindependentgrocer.ca', 'www.provigo.ca',
        'www.realcanadiansuperstore.ca', 'www.zehrs.ca', 'www.valumart.ca', 'www.fortinos.ca',
        'www.maxi.ca', 'www.wholesaleclub.ca', 'www.independentcitymarket.ca',
        'www.atlanticsuperstore.ca', 'www.dominionstores.ca',
      ],
      apis: ['api.pcexpress.ca'],
    },
  },

  // The hosts a page may fetch: its own host and its adapter's APIs, or none
  // when no adapter declares the page.
  declaredHosts(pageHost) {
    for (const { pages, apis } of Object.values(this.ADAPTER_HOSTS)) {
      if (pages.includes(pageHost)) return [...new Set([pageHost, ...apis])];
    }
    return [];
  },

  // Page fetches never follow a redirect: the URL is checked against the
  // declared hosts once, and a redirect could lead anywhere. A redirect
  // answers as an 'opaqueredirect' response, which is refused.
  refuseRedirect(resp, fullUrl) {
    if (resp.type === 'opaqueredirect') {
      throw new Error(`Refused: ${new URL(fullUrl).host} answered with a redirect, which is not followed`);
    }
    return resp;
  },

  // Throws unless the URL is https on one of the page's declared hosts.
  assertDeclared(fullUrl) {
    const url = new URL(fullUrl);
    const ok = url.protocol === 'https:' && url.port === '' && !url.username && !url.password
      && this.declaredHosts(window.location.hostname).includes(url.hostname);
    if (!ok) throw new Error(`Refused: ${url.host} is not a declared host`);
  },

  banks: {},

  registerBank(id, client) {
    this.banks[id] = client;
  },

  // Resolve relative URL against the page origin (content scripts in Firefox
  // resolve relative URLs against the extension origin, not the page).
  pageUrl(path) {
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    return window.location.origin + path;
  },

  // ============================================================
  // Page-context fetch bridge
  // ============================================================
  // Injects a script into the page that listens for postMessage requests,
  // performs fetch() in the page's JS context (with full cookies/session),
  // and posts results back. This is identical to how Tampermonkey works.

  _bridgeReadyPromise: null,
  _bridgeAvailable: false,

  _ensureBridge() {
    if (this._bridgeReadyPromise) return this._bridgeReadyPromise;

    this._bridgeReadyPromise = new Promise((resolve) => {
      const readyHandler = (event) => {
        if (event.source !== window || event.origin !== window.location.origin) return;
        if (event.data?.type === 'be-fetch-bridge-ready') {
          window.removeEventListener('message', readyHandler);
          clearTimeout(timeout);
          this._bridgeAvailable = true;
          console.log('[BankExtract] Page fetch bridge ready');
          resolve();
        }
      };
      window.addEventListener('message', readyHandler);

      // Inject bridge script from web_accessible_resource
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('content/page-fetch-bridge.js');
      s.setAttribute('data-hosts', this.declaredHosts(window.location.hostname).join(' '));
      s.onload = () => s.remove();
      s.onerror = () => {
        s.remove();
        console.log('[BankExtract] page-fetch-bridge.js injection blocked (CSP?), using fallback');
        window.removeEventListener('message', readyHandler);
        clearTimeout(timeout);
        resolve(); // _bridgeAvailable stays false → falls through to wrappedJSObject
      };
      (document.head || document.documentElement).appendChild(s);

      const timeout = setTimeout(() => {
        window.removeEventListener('message', readyHandler);
        console.log('[BankExtract] Bridge ready signal timed out, using fallback');
        resolve(); // _bridgeAvailable stays false
      }, 3000);
    });

    return this._bridgeReadyPromise;
  },

  // Fetch in the page's JS context so cookies are included and Origin
  // matches the page. Three strategies tried in order:
  // 1. Injected page-context bridge (postMessage, identical to Tampermonkey)
  // 2. wrappedJSObject.fetch (Firefox Xray wrapper)
  // 3. Regular fetch (Chrome with host permissions)
  async pageFetch(url, options) {
    const fullUrl = this.pageUrl(url);
    this.assertDeclared(fullUrl);

    // Strategy 1: Page-context bridge (most reliable, works like Tampermonkey)
    await this._ensureBridge();
    if (this._bridgeAvailable) {
      const callId = 'bf-' + Math.random().toString(36).substr(2, 12);

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          window.removeEventListener('message', handler);
          console.log('[BankExtract] Bridge fetch timeout for', fullUrl);
          reject(new Error('pageFetch bridge timeout'));
        }, 30000);

        const handler = (event) => {
          if (event.source !== window || event.origin !== window.location.origin) return;
          if (!event.data || event.data.type !== 'be-fetch-response') return;
          if (event.data.callId !== callId) return;
          window.removeEventListener('message', handler);
          clearTimeout(timeout);

          if (event.data.error) {
            reject(new Error(event.data.error));
            return;
          }

          const bodyText = event.data.body || '';
          resolve({
            ok: event.data.ok,
            status: event.data.status,
            text() { return Promise.resolve(bodyText); },
            json() { return Promise.resolve(JSON.parse(bodyText)); },
          });
        };
        window.addEventListener('message', handler);

        window.postMessage({
          type: 'be-fetch-request',
          callId,
          url: fullUrl,
          options: {
            method: options?.method || 'GET',
            credentials: options?.credentials || 'include',
            headers: options?.headers || {},
            body: options?.body,
          }
        }, window.location.origin);
      });
    }

    // Strategy 2: wrappedJSObject.fetch (Firefox fallback)
    if (window.wrappedJSObject && window.wrappedJSObject.fetch) {
      console.log('[BankExtract] Using wrappedJSObject.fetch fallback for', fullUrl);
      const optsJson = JSON.stringify({
        method: options?.method || 'GET',
        credentials: options?.credentials || 'include',
        headers: options?.headers || {},
        body: options?.body || undefined,
        redirect: 'manual',
      });
      const pageOpts = window.wrappedJSObject.JSON.parse(optsJson);
      const resp = this.refuseRedirect(await window.wrappedJSObject.fetch(fullUrl, pageOpts), fullUrl);
      const ok = resp.ok;
      const status = resp.status;
      const bodyText = String(await resp.text());
      return {
        ok,
        status,
        text() { return Promise.resolve(bodyText); },
        json() { return Promise.resolve(JSON.parse(bodyText)); },
      };
    }

    // Strategy 3: Chrome regular fetch (host permissions grant cookie access)
    return this.refuseRedirect(await fetch(fullUrl, { ...options, redirect: 'manual' }), fullUrl);
  },

  // Fetch via background script proxy. The background reads cookies via
  // the cookies API and injects them with webRequest. Useful for endpoints
  // that require session cookies from a different sub-app (e.g. WAW).
  async bgFetch(url, options) {
    const fullUrl = this.pageUrl(url);
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        {
          action: 'proxy-fetch',
          url: fullUrl,
          options: {
            method: options?.method || 'GET',
            headers: options?.headers || {},
            body: options?.body || undefined,
          },
        },
        (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!response) {
            reject(new Error('No response from background proxy-fetch'));
            return;
          }
          if (response.error) {
            reject(new Error(response.error));
            return;
          }
          const bodyText = response.body || '';
          resolve({
            ok: response.ok,
            status: response.status,
            text() { return Promise.resolve(bodyText); },
            json() { return Promise.resolve(JSON.parse(bodyText)); },
          });
        }
      );
    });
  },

  // ============================================================
  // Utilities
  // ============================================================

  normalizeDate(raw) {
    if (!raw) return '';

    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(raw)) {
      return raw;
    }

    if (raw.includes('.')) {
      const dotPos = raw.indexOf('.');
      const before = raw.substring(0, dotPos);
      const afterDot = raw.substring(dotPos + 1);

      let tz = '+00:00';
      const plusIdx = afterDot.indexOf('+');
      const minusIdx = afterDot.indexOf('-');
      if (plusIdx !== -1) {
        tz = afterDot.substring(plusIdx);
      } else if (minusIdx !== -1) {
        tz = afterDot.substring(minusIdx);
      } else if (afterDot.endsWith('Z')) {
        tz = '+00:00';
      }
      return before + tz;
    }

    if (raw.endsWith('Z')) {
      return raw.replace('Z', '+00:00');
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return raw + 'T00:00:00+00:00';
    }

    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
      return raw + '+00:00';
    }

    return raw;
  },

  generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  },

  getCookie(name) {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  },

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  // ============================================================
  // Export ranges: { from: 'YYYY-MM-DD'|null, to: 'YYYY-MM-DD'|null }, inclusive.
  // Dates compare as the bank printed them (first 10 chars), never converted
  // between time zones: date-only rows are stored as T00:00:00+00:00.
  // ============================================================

  rangeFor(ranges, accountId) {
    const r = ranges && ranges[accountId];
    return { from: (r && r.from) || null, to: (r && r.to) || null };
  },

  isFullRange(range) {
    return !range || (!range.from && !range.to);
  },

  inRange(isoDate, range) {
    if (this.isFullRange(range)) return true;
    const d = String(isoDate || '').slice(0, 10);
    if (!d) return false;
    if (range.from && d < range.from) return false;
    if (range.to && d > range.to) return false;
    return true;
  },

  // Keep records inside their account's range. Modules whose record
  // account_id differs from the panel's account id set _rangeKey.
  filterRange(records, ranges) {
    return records.filter(r => this.inRange(r.date, this.rangeFor(ranges, r._rangeKey !== undefined ? r._rangeKey : r.account_id)));
  },

  localToday() {
    return new Date().toLocaleDateString('en-CA');
  },

  formatAmount(n) {
    return n.toFixed(2);
  },

  todayStr() {
    return new Date().toISOString().substring(0, 10);
  },

  daysAgo(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString().substring(0, 10);
  },

  isoTimestamp() {
    return new Date().toISOString();
  },

  datesWithinOneDay(dateA, dateB) {
    const parseDay = (s) => {
      const d = s && s.length >= 10 ? s.substring(0, 10) : s;
      const ms = Date.parse(d + 'T00:00:00Z');
      return isNaN(ms) ? null : ms;
    };
    const a = parseDay(dateA);
    const b = parseDay(dateB);
    if (a === null || b === null) return false;
    return Math.abs(a - b) <= 86400000;
  },

  // ============================================================
  // TransactionRecord + CSV
  // ============================================================

  makeRecord(fields) {
    return {
      canonical_id: fields.canonical_id || '',
      date: fields.date || '',
      account_id: fields.account_id || '',
      activity_type: fields.activity_type || '',
      sub_type: fields.sub_type || '',
      amount: fields.amount || '0.00',
      currency: fields.currency || 'CAD',
      status: fields.status || '',
      description: fields.description || '',
      e_transfer_name: fields.e_transfer_name || '',
      institution_name: fields.institution_name || '',
      source: fields.source || '',
      registered_type: fields.registered_type || '',
    };
  },

  csvEscape(val) {
    const s = String(val);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  },

  // Receipts (Costco, Loblaw): one ilconto.receipts v1 JSON file per export,
  // oldest first. Keys starting with _ are internal (range keys) and dropped.
  receiptsJson(records, source, exportedAt) {
    const receipts = records
      .map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('_'))))
      .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')) || String(a.id).localeCompare(String(b.id)));
    return JSON.stringify({ format: 'ilconto.receipts', version: 1, source, exported_at: exportedAt || new Date().toISOString(), receipts }, null, 1);
  },

  recordsToCsv(records, format) {
    if (format === 'grants') {
      const cols = this.GRANTS_CSV_HEADERS;
      return [cols.join(',')].concat(records.map(rec => cols.map(k => this.csvEscape(rec[k] == null ? '' : rec[k])).join(','))).join('\n');
    }
    if (format === 'investment') {
      const cols = this.INVESTMENT_CSV_HEADERS;
      const out = [cols.join(',')];
      for (const rec of records) {
        out.push(cols.map(k => {
          const v = rec[k] == null ? '' : rec[k];
          return this.csvEscape(k === 'date' ? String(v).slice(0, 10) : v);
        }).join(','));
      }
      return out.join('\n');
    }
    const headers = this.CSV_HEADERS;
    const lines = [headers.join(',')];
    for (const rec of records) {
      const row = headers.map(h => this.csvEscape(rec[h]));
      lines.push(row.join(','));
    }
    return lines.join('\n');
  },

  // ============================================================
  // Bank detection
  // ============================================================

  detectBank() {
    const host = window.location.hostname;
    if (host.includes('wealthsimple.com')) return 'wealthsimple';
    if (host.includes('easyweb.td.com')) return 'td';
    if (host.includes('webbroker.td.com')) return 'td_webbroker';
    if (host.includes('ubank.com.au')) return 'ubank';
    if (host.includes('netbank.web.commbank.com.au')) return 'commbank';
    if (host === 'www.ing.com.au') return 'ing';
    if (host === 'my.canadalife.com') return 'canadalife';
    if (host === 'www.vanguard.com.au') return 'vanguard';
    if (host === 'portal.australiansuper.com') return 'australiansuper';
    if (host === 'atwork.morganstanley.com') return 'morganstanley';
    if (host === 'netbenefitsww.fidelity.com') return 'fidelity';
    if (host === 'www.costco.ca') return 'costco';
    if (/(^|\.)(loblaws|nofrills|yourindependentgrocer|provigo|realcanadiansuperstore|zehrs|valumart|fortinos|maxi|wholesaleclub|independentcitymarket|atlanticsuperstore|dominionstores)\.ca$/.test(host)) return 'loblaw';
    if (host.includes('bmo.com')) return 'bmo';
    if (host.includes('tangerine.ca')) return 'tangerine';
    if (host.includes('ctfs.com')) return 'ctfs';
    return null;
  },

  // ============================================================
  // CSV download (runs in content script context with document access)
  // ============================================================

  downloadCsv(csvContent, filename, type) {
    const blob = new Blob([csvContent], { type: type || 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },
};

// ============================================================
// Message listener — one-shot messages from side panel via background
// ============================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const BE = globalThis.BankExtract;

  if (message.action === 'detect-bank') {
    const bankId = BE.detectBank();
    const client = bankId ? BE.banks[bankId] : null;
    const hint = client && client.getHint ? client.getHint() : null;
    sendResponse({ bank: bankId, name: client ? client.name : null, hint });
    return;
  }

  if (message.action === 'fetch-accounts') {
    const bankId = BE.detectBank();
    const client = bankId ? BE.banks[bankId] : null;
    if (!client) {
      sendResponse({ error: 'No bank detected on this page' });
      return;
    }

    const log = (msg) => console.log('[BankExtract]', msg);

    (async () => {
      try {
        let accounts;
        if (client.fetchAccounts.length >= 2) {
          // Wealthsimple: needs auth first (getAuth returns a Promise)
          const auth = await client.getAuth();
          accounts = await client.fetchAccounts(auth, log);
        } else {
          accounts = await client.fetchAccounts(log);
        }
        const currentAccountId = client.detectCurrentAccount
          ? client.detectCurrentAccount(accounts)
          : null;
        sendResponse({ accounts, currentAccountId });
      } catch (e) {
        sendResponse({ error: e.message });
      }
    })();
    return true; // async response
  }

  if (message.action === 'download-csv') {
    try {
      const client = BE.banks[message.bankId] || BE.banks[BE.detectBank()];
      const suffix = message.filenameSuffix || BE.todayStr();
      if (client && client.csvFormat === 'receipts') {
        const name = `${message.bankId || 'store'}_receipts_${suffix}.json`;
        BE.downloadCsv(BE.receiptsJson(message.records, client.receiptSource || message.bankId), name, 'application/json;charset=utf-8;');
        sendResponse({ success: true, filename: name });
        return;
      }
      const investment = client && client.csvFormat === 'investment';
      const grants = message.records.filter(r => r._file === 'grants');
      const rows = message.records.filter(r => r._file !== 'grants');
      let filename = `${message.bankId || 'bank'}_${investment ? 'investments' : 'transactions'}_${suffix}.csv`;
      BE.downloadCsv(BE.recordsToCsv(rows, investment ? 'investment' : 'bank'), filename);
      if (grants.length) {
        const gname = `${message.bankId || 'bank'}_grants_${suffix}.csv`;
        BE.downloadCsv(BE.recordsToCsv(grants, 'grants'), gname);
        filename += ', ' + gname;
      }
      sendResponse({ success: true, filename });
    } catch (e) {
      sendResponse({ error: e.message });
    }
    return;
  }
});

// ============================================================
// Port listener — streaming fetch-transactions
// ============================================================

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'fetch-transactions') return;

  port.onMessage.addListener(async (message) => {
    if (message.action !== 'start') return;

    const BE = globalThis.BankExtract;
    const bankId = BE.detectBank();
    const client = bankId ? BE.banks[bankId] : null;

    if (!client) {
      port.postMessage({ type: 'error', message: 'No bank detected on this page' });
      return;
    }

    const accountIds = message.accountIds || [];
    const accounts = message.accounts || [];
    const ranges = message.ranges || {};

    const log = (msg) => {
      console.log('[BankExtract]', msg);
      try { port.postMessage({ type: 'log', message: msg }); } catch (e) { /* port closed */ }
    };
    const setProgress = (msg) => {
      try { port.postMessage({ type: 'progress', message: msg }); } catch (e) { /* port closed */ }
    };

    try {
      let result;

      if (bankId === 'wealthsimple') {
        const auth = await client.getAuth();
        result = await client.fetchTransactions(auth, accountIds, log, setProgress, ranges);
      } else {
        // TD, BMO, Tangerine, CTFS, ubank: pass full account objects
        const selectedAccounts = accounts.filter(a => accountIds.includes(a.id));
        result = await client.fetchTransactions(selectedAccounts, log, setProgress, ranges);
      }

      // Modules return { records, status } (status per account id); a bare
      // array is the older contract and carries no status.
      const records = Array.isArray(result) ? result : ((result && result.records) || []);
      const status = Array.isArray(result) ? {} : ((result && result.status) || {});
      port.postMessage({ type: 'done', records, status });
    } catch (e) {
      port.postMessage({ type: 'error', message: e.message });
    }
  });
});
