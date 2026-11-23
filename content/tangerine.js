// Content script — Tangerine client + parser
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded on secure.tangerine.ca and www.tangerine.ca
// API lives on secure.tangerine.ca; the web app is on www.tangerine.ca
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const TANGERINE_API = 'https://secure.tangerine.ca';

  // -- Parser helpers --

  function tangerineExtractEtransferName(descr) {
    const fromIdx = descr.indexOf('From:');
    if (fromIdx !== -1) return descr.substring(fromIdx + 5).trim();
    const toIdx = descr.indexOf('To:');
    if (toIdx !== -1) return descr.substring(toIdx + 3).trim();
    return '';
  }

  function tangerineTxnToRecord(txn, accountId) {
    const activityType = txn.type || '';

    let eTransferName = '';
    if ((txn.description || '').includes('e-Transfer')) {
      eTransferName = tangerineExtractEtransferName(txn.description);
    }

    const dateRaw = txn.posted_date || txn.transaction_date || '';
    let normalizedDate;
    if (dateRaw.length === 10) {
      normalizedDate = BE.normalizeDate(dateRaw);
    } else if (!dateRaw.includes('+') && !dateRaw.endsWith('Z')) {
      normalizedDate = BE.normalizeDate(dateRaw + '+00:00');
    } else {
      normalizedDate = BE.normalizeDate(dateRaw);
    }

    return BE.makeRecord({
      canonical_id: 'tangerine_' + txn.id,
      date: normalizedDate,
      account_id: accountId,
      activity_type: activityType,
      sub_type: txn.type || '',
      amount: BE.formatAmount(txn.amount || 0),
      currency: 'CAD',
      status: (txn.status || '').toLowerCase(),
      description: txn.description || '',
      e_transfer_name: eTransferName,
      source: 'tangerine',
    });
  }

  // -- Client --

  BE.registerBank('tangerine', {
    name: 'Tangerine',

    // Build headers matching what the Tangerine SPA sends
    apiHeaders() {
      return {
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en_CA',
        'x-web-flavour': 'fbe',
        'If-Modified-Since': 'Mon, 26 Jul 1997 05:00:00 GMT',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      };
    },

    async fetchAccounts(log) {
      log('Fetching Tangerine accounts...');
      const resp = await BE.pageFetch(TANGERINE_API + '/web/rest/pfm/v1/accounts', {
        method: 'GET',
        credentials: 'include',
        headers: this.apiHeaders(),
      });

      if (!resp.ok) {
        throw new Error(`Tangerine accounts failed (HTTP ${resp.status})`);
      }

      const data = await resp.json();
      if (data.response_status && data.response_status.status_code !== 'SUCCESS') {
        throw new Error('Tangerine accounts: ' + data.response_status.status_code);
      }

      return (data.accounts || []).map(a => ({
        id: a.number,
        type: a.type || '',
        name: a.nickname || a.description || a.display_name || '',
        currency: a.currency_type || 'CAD',
      }));
    },

    async fetchTransactionsPage(accountId, periodFrom, periodTo, skip, take) {
      const url = TANGERINE_API + `/web/rest/pfm/v1/transactions?accountIdentifiers=${accountId}&periodFrom=${periodFrom}&periodTo=${periodTo}&skip=${skip}&take=${take}`;
      const resp = await BE.pageFetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: this.apiHeaders(),
      });

      if (!resp.ok) {
        throw new Error(`Tangerine transactions failed (HTTP ${resp.status})`);
      }

      return resp.json();
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let allRecords = [];
      const status = {};

      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        const periodFrom = (range.from || '2018-01-01') + 'T00:00:00.000';
        const periodTo = (range.to || new Date().toISOString().substring(0, 10)) + 'T23:59:59.999';
        log(`Tangerine: Fetching transactions for ${acct.name || acct.id}`);
        try {

        // First get total count
        const firstPage = await this.fetchTransactionsPage(acct.id, periodFrom, periodTo, 0, 1);
        const total = (firstPage.meta && firstPage.meta.totalCount) || 0;
        log(`Tangerine: Account ${acct.id.substring(0, 16)} has ${total} total transactions`);

        if (total === 0) { status[acct.id] = 'complete'; continue; }

        let allTxns = [];
        let skip = 0;
        const pageSize = 200;

        while (true) {
          setProgress(`Tangerine: ${acct.name} - ${allTxns.length}/${total} transactions`);
          const page = await this.fetchTransactionsPage(acct.id, periodFrom, periodTo, skip, pageSize);
          const count = (page.transactions || []).length;
          log(`Tangerine: Fetched ${count} transactions (skip=${skip}, total=${total})`);

          allTxns = allTxns.concat(page.transactions || []);

          if (count < pageSize || allTxns.length >= total) break;
          skip += pageSize;
        }

        const records = BE.filterRange(allTxns.map(t => tangerineTxnToRecord(t, acct.id)), { [acct.id]: range });
        log(`Tangerine: ${records.length} records for ${acct.id.substring(0, 16)}`);
        allRecords = allRecords.concat(records);
        status[acct.id] = 'complete';
        } catch (e) {
          log(`Tangerine: skipped ${acct.name || acct.id}: ${e.message}`);
          status[acct.id] = 'failed';
        }
      }

      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      return { records: allRecords, status };
    },
  });
})();
