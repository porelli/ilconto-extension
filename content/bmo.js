// Content script — BMO client + parser
// Loaded only on www1.bmo.com
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  // -- Parser helpers --

  function bmoMapTxnCode(code, isCredit) {
    switch (code) {
      case 'CW': return isCredit ? 'DEPOSIT' : 'WITHDRAWAL';
      case 'DS': return 'BILL_PAYMENT';
      case 'PR': return 'PURCHASE';
      case 'MB': return 'WITHDRAWAL';
      case 'IN': return 'INTEREST';
      case 'SC': return 'FEE';
      default: return code;
    }
  }

  function bmoExtractEtransferName(descr) {
    const parts = descr.split(/\s+/);
    if (parts.length < 5) return '';
    const skip = parts.includes('AD') ? 4 : 3;
    const nameParts = [];
    for (let i = skip; i < parts.length; i++) {
      if (parts[i].length > 10 && /^[A-Za-z0-9]+$/.test(parts[i])) break;
      nameParts.push(parts[i]);
    }
    return nameParts.join(' ');
  }

  function bmoTxnToRecord(txn, accountId) {
    const amount = parseFloat(txn.txnAmount) || 0;
    const activityType = bmoMapTxnCode(txn.code, amount >= 0);

    let eTransferName = '';
    if ((txn.descr || '').includes('INTERAC ETRNSFR')) {
      eTransferName = bmoExtractEtransferName(txn.descr);
    }

    return BE.makeRecord({
      canonical_id: `bmo_${txn.txnDate}_${txn.txnAmount}_${(txn.descr || '').trim().substring(0, 20)}`,
      date: BE.normalizeDate(txn.txnDate || ''),
      account_id: accountId,
      activity_type: activityType,
      sub_type: txn.code || '',
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: 'posted',
      description: (txn.descr || '').trim(),
      e_transfer_name: eTransferName,
      source: 'bmo_banking',
    });
  }

  // -- Client --

  BE.registerBank('bmo', {
    name: 'BMO',

    makeHdrRq() {
      const now = new Date();
      return {
        ver: '1.0',
        channelType: 'OLB',
        appName: 'OLB',
        hostName: 'BDBN-HostName',
        clientDate: now.toISOString().replace('Z', ''),
        rqUID: 'REQ_' + Math.random().toString(16).substring(2, 18),
        clientSessionID: 'session-id',
        userAgent: navigator.userAgent,
        clientIP: '127.0.0.1',
      };
    },

    getXsrfToken() {
      const token = BE.getCookie('XSRF-TOKEN');
      if (!token) throw new Error('BMO: XSRF-TOKEN cookie not found. Make sure you are logged in.');
      return token;
    },

    async fetchEntitlements(log) {
      log('Fetching BMO account entitlements...');
      const xsrf = this.getXsrfToken();

      const resp = await BE.pageFetch('/banking/services/accounts/entitlements', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-XSRF-TOKEN': xsrf,
        },
        body: JSON.stringify({
          GetEntitlementsRq: {
            HdrRq: this.makeHdrRq(),
            BodyRq: {},
          },
        }),
      });

      if (!resp.ok) {
        throw new Error(`BMO entitlements failed (HTTP ${resp.status})`);
      }

      const data = await resp.json();

      if (data.EntitlementsRs && data.EntitlementsRs.HdrRs.callStatus === 'Success') {
        return data.EntitlementsRs.BodyRs;
      }

      if (data.UnknownRs) {
        const errorList = data.UnknownRs.BodyRs && data.UnknownRs.BodyRs.errorList;
        const msg = (errorList && errorList[0] && errorList[0].errorMessage) || 'Unknown error';
        throw new Error('BMO entitlements error: ' + msg);
      }

      throw new Error('BMO: Unexpected entitlements response');
    },

    async fetchAccountDetails(accountIndex, fromDate, toDate, log) {
      const xsrf = this.getXsrfToken();

      const resp = await BE.pageFetch('/banking/services/accountdetails/getBankAccountDetails', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-XSRF-TOKEN': xsrf,
        },
        body: JSON.stringify({
          GetBankAccountDetailsRq: {
            HdrRq: this.makeHdrRq(),
            BodyRq: {
              accountIndex: String(accountIndex),
              limitNoTxns: '1500',
              filterFromDate: fromDate,
              filterToDate: toDate,
            },
          },
        }),
      });

      if (!resp.ok) {
        throw new Error(`BMO account details failed (HTTP ${resp.status})`);
      }

      const data = await resp.json();

      if (data.GetBankAccountDetailsRs && data.GetBankAccountDetailsRs.HdrRs.callStatus === 'Success') {
        return data.GetBankAccountDetailsRs.BodyRs;
      }

      if (data.UnknownRs) {
        const errorList = data.UnknownRs.BodyRs && data.UnknownRs.BodyRs.errorList;
        const msg = (errorList && errorList[0] && errorList[0].errorMessage) || 'Unknown error';
        throw new Error('BMO account details error: ' + msg);
      }

      throw new Error('BMO: Unexpected account details response');
    },

    async fetchAccounts(log) {
      const entitlements = await this.fetchEntitlements(log);
      const accounts = [];
      const bankAccts = entitlements.bankAccounts || [];

      for (let idx = 0; idx < bankAccts.length; idx++) {
        const acctNum = bankAccts[idx].accountNumber;
        try {
          const details = await this.fetchAccountDetails(idx, BE.daysAgo(1), BE.todayStr(), log);
          const d = details.bankAccountDetails;
          const plan = d.bankPlan || 'Bank Account';
          accounts.push({
            id: acctNum,
            type: 'Banking',
            name: `${plan} (${d.accountNumber})`,
            currency: d.currency || 'CAD',
            _index: idx,
          });
        } catch (e) {
          log(`BMO: Failed to get details for account ${idx}: ${e.message}`);
          accounts.push({
            id: acctNum,
            type: 'Banking',
            name: acctNum,
            currency: 'CAD',
            _index: idx,
          });
        }
      }

      return accounts;
    },

    async fetchTransactions(accounts, log, setProgress) {
      let allRecords = [];

      for (const acct of accounts) {
        log(`BMO: Fetching transactions for ${acct.name || acct.id}`);
        let allTxns = [];
        let endDate = new Date();

        for (let window = 0; window < 8; window++) {
          const startDate = new Date(endDate);
          startDate.setDate(startDate.getDate() - 180);
          const fromStr = startDate.toISOString().substring(0, 10);
          const toStr = endDate.toISOString().substring(0, 10);

          setProgress(`BMO: ${acct.name} window ${window} (${fromStr} to ${toStr})`);
          log(`BMO: fetching account ${acct.id} (index ${acct._index}) ${fromStr} to ${toStr} (window ${window})`);

          try {
            const details = await this.fetchAccountDetails(acct._index, fromStr, toStr, log);
            const txnCount = (details.bankAccountTransactions || []).length;
            const more = (details.bankAccountDetails.moreTxns || 'N');

            log(`BMO: got ${txnCount} transactions in window ${window} (moreTxns: ${more})`);

            if (txnCount === 0 && window > 0) break;
            allTxns = allTxns.concat(details.bankAccountTransactions || []);
          } catch (e) {
            if (window > 0) {
              log(`BMO: window ${window} failed, stopping: ${e.message}`);
              break;
            }
            throw e;
          }

          endDate = new Date(startDate);
          endDate.setDate(endDate.getDate() - 1);
        }

        // Deduplicate
        const seen = new Set();
        allTxns = allTxns.filter(t => {
          const key = `${t.txnDate}|${(t.descr || '').trim()}|${t.txnAmount}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

        const records = allTxns.map(t => bmoTxnToRecord(t, acct.id));
        log(`BMO: ${records.length} records for ${acct.id}`);
        allRecords = allRecords.concat(records);
      }

      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      return allRecords;
    },
  });
})();
