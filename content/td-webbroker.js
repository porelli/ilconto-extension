// Content script — TD WebBroker (investment accounts) client
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on webbroker.td.com. TD's EasyWeb banking API does not list
// investment accounts (TFSA, FHSA, RRSP, ...); they are only reachable here,
// after SSO from EasyWeb ("WebBroker" link), using the page's WebBroker session.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const API = '/waw/brk/wb/services/rest';

  // WebBroker only serves the last 24 months of activity: a wider or older
  // window fails with 500 T24.ERROR.TRANSACTION_EOD_SEARCH.
  const HISTORY_MONTHS = 24;

  // Same format the WebBroker app sends: 2026-11-21T12:48:08-0500
  function wbDate(d) {
    const pad = (n) => String(n).padStart(2, '0');
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
      `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
      `${sign}${pad(Math.floor(Math.abs(off) / 60))}${pad(Math.abs(off) % 60)}`;
  }

  // "2026-03-27T00:00:00-0400" -> "2026-03-27T00:00:00-04:00"
  function normalizeWbDate(s) {
    if (!s) return '';
    return BE.normalizeDate(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  }

  function wbActivityType(action) {
    switch (action) {
      case 'CONT': return 'CONTRIBUTION';
      default: return action || 'UNKNOWN';
    }
  }

  async function wbJson(path, options) {
    const resp = await BE.pageFetch(API + path, {
      method: (options && options.method) || 'GET',
      credentials: 'include',
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
      body: options && options.body,
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    if (!resp.ok) {
      const code = json && json.errors && json.errors[0] && json.errors[0].code;
      throw new Error(`TD WebBroker ${path.split('?')[0]} failed (HTTP ${resp.status}${code ? ', ' + code : ''})`);
    }
    if (!json) {
      // An expired session answers 200 with an XML "Ajax-Response" redirect page
      if (/Ajax-Response|<html/i.test(text)) {
        throw new Error('TD WebBroker session has expired. Open WebBroker again from EasyWeb (or refresh this page and log in), then retry.');
      }
      throw new Error(`TD WebBroker ${path.split('?')[0]}: response is not JSON`);
    }
    return json;
  }

  BE.registerBank('td_webbroker', {
    name: 'TD WebBroker',

    getHint() {
      return 'Investment accounts (TFSA, FHSA, RRSP...). WebBroker only provides the last 24 months of activity.';
    },

    detectCurrentAccount() {
      return null;
    },

    async fetchAccounts(log) {
      log('Fetching TD WebBroker accounts...');
      const data = await wbJson('/v2/portfolio/aggregated-balances?aggregationType=ACCOUNT_DATA_GROUPED_BY_NUMBER_TYPE&AJAXREQUEST=1');
      const grouped = data.ACCOUNT_DATA_GROUPED_BY_NUMBER_TYPE;
      if (!grouped || !grouped.result) throw new Error('TD WebBroker: unexpected account list response');

      const accounts = [];
      for (const group of Object.values(grouped.result)) {
        for (const byType of Object.values(group)) {
          for (const a of byType.accounts || []) {
            const typeName = a.description || (a.type && a.type.name) || 'Investment';
            accounts.push({
              id: a.id,
              type: typeName,
              name: `${a.nickName || typeName} ${a.currency || ''} (…${String(a.number || '').slice(-3)})`.trim(),
              currency: a.currency || 'CAD',
            });
          }
        }
      }
      return accounts;
    },

    async fetchActivity(account, log, setProgress, range) {
      const now = new Date();
      const limit = new Date(now);
      limit.setMonth(limit.getMonth() - HISTORY_MONTHS);
      limit.setDate(limit.getDate() + 1); // stay safely inside the 24-month limit
      // Export range, clamped to what WebBroker serves (local dates)
      const end = range && range.to ? new Date(range.to + 'T23:59:59') : now;
      const wanted = range && range.from ? new Date(range.from + 'T00:00:00') : limit;
      const start = wanted > limit ? wanted : limit;
      if (range && range.from && wanted < limit) {
        log(`TD WebBroker: ${account.name}: activity before ${wbDate(limit).slice(0, 10)} isn't available (24-month limit)`);
      }

      let token = '';
      let page = 0;
      let records = [];
      do {
        setProgress(`WebBroker: ${account.name} (page ${page + 1})`);
        const data = await wbJson('/v2/accountsV2/activity/search-requests?AJAXREQUEST=1', {
          method: 'POST',
          // dateType is required: without it the date range is silently ignored
          body: JSON.stringify({
            accountId: account.id,
            restartToken: token,
            startDate: wbDate(start),
            endDate: wbDate(end),
            dateType: 'TRADE_DATE',
          }),
        });
        records = records.concat(data.records || []);
        token = (data.pagination && data.pagination.restartToken) || '';
        page++;
      } while (token && page < 200);

      log(`TD WebBroker: ${records.length} activity records for ${account.name} since ${wbDate(start).slice(0, 10)}`);
      return records;
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let allRecords = [];
      const status = {};
      for (const acct of accounts) {
        let activity;
        try {
          activity = await this.fetchActivity(acct, log, setProgress, BE.rangeFor(ranges, acct.id));
        } catch (e) {
          log(`TD WebBroker: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = 'complete';
        const seen = {};
        for (const r of activity) {
          const cents = Math.round((r.netAmount || 0) * 100);
          const day = (r.tradeDate || '').slice(0, 10).replace(/-/g, '');
          // No transaction ID in the API: build a stable one, disambiguating repeats
          let id = `td_wb_${String(acct.id).slice(-8)}_${day}_${r.action || ''}_${cents}`;
          seen[id] = (seen[id] || 0) + 1;
          if (seen[id] > 1) id += `_${seen[id]}`;

          allRecords.push(BE.makeRecord({
            canonical_id: id,
            date: normalizeWbDate(r.tradeDate || r.settlementDate || r.effectiveDate),
            account_id: acct.id,
            activity_type: wbActivityType(r.action),
            sub_type: r.action || '',
            amount: BE.formatAmount(r.netAmount || 0),
            currency: acct.currency || 'CAD',
            status: 'posted',
            description: r.description || '',
            source: 'td_webbroker',
          }));
        }
      }
      allRecords = BE.filterRange(allRecords, ranges);
      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      return { records: allRecords, status };
    },
  });
})();
