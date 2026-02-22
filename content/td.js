// Content script — TD client + parser
// Loaded only on easyweb.td.com
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  // -- Parser helpers --

  function tdMapBankingType(txnType, isDeposit) {
    if (!txnType) return isDeposit ? 'DEPOSIT' : 'WITHDRAWAL';
    switch (txnType) {
      case 'INCOME': return 'INTEREST';
      case 'TRF': return 'TRANSFER';
      case 'PPYMT': return 'PAYMENT';
      case 'IEMT': return 'E_TRANSFER';
      case 'FEES': return 'FEE';
      default: return txnType;
    }
  }

  function tdBankingTxnToRecord(txn, accountId) {
    const deposit = txn.depositAmt || 0;
    const withdrawal = txn.withdrawalAmt || 0;

    let amount, activityType;
    if (deposit > 0) {
      amount = deposit;
      activityType = tdMapBankingType(txn.transactionType, true);
    } else if (withdrawal > 0) {
      amount = -withdrawal;
      activityType = tdMapBankingType(txn.transactionType, false);
    } else {
      amount = 0;
      activityType = 'UNKNOWN';
    }

    return BE.makeRecord({
      canonical_id: txn.transactionId || '',
      date: BE.normalizeDate(txn.date || ''),
      account_id: accountId,
      activity_type: activityType,
      sub_type: txn.transactionSubType || '',
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: 'posted',
      description: txn.description || '',
      source: 'td_banking',
    });
  }

  function tdCcTxnToRecord(txn, accountId, isAuthorized) {
    const debit = (txn.debit && txn.debit.amt) || 0;
    const credit = (txn.credit && txn.credit.amt) || 0;

    let amount, activityType;
    if (debit > 0) {
      amount = -debit;
      activityType = 'PURCHASE';
    } else if (credit > 0) {
      amount = credit;
      activityType = 'PAYMENT';
    } else {
      amount = 0;
      activityType = 'UNKNOWN';
    }

    const description = (txn.merchant && txn.merchant.name) || txn.transactionDesc || '';
    const dateStr = txn.postedDt || txn.transactionDt || '';

    return BE.makeRecord({
      canonical_id: txn.transactionId || '',
      date: BE.normalizeDate(dateStr),
      account_id: accountId,
      activity_type: activityType,
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: isAuthorized ? 'authorized' : 'posted',
      description: description,
      source: 'td_creditcard',
    });
  }

  // -- Client --

  BE.registerBank('td', {
    name: 'TD',

    bankingHeaders() {
      const now = new Date();
      return {
        'TraceabilityID': BE.generateUUID(),
        'MessageID': BE.generateUUID(),
        'TimeStamp': now.toISOString(),
        'Originating-Channel-Name': 'EWP',
        'Originating-App-Name': 'RWUI-uf-da',
        'Originating-App-Version-Num': '25.8.2',
        'Accept-Language': 'en_CA',
        'Accept-Secondary-Language': 'fr_CA',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };
    },

    detectCurrentAccount(accounts) {
      const params = new URLSearchParams(window.location.search);
      const accountKey = params.get('accountKey');
      if (accountKey) return accountKey;

      // On the CC page (/waw/), select only CC accounts
      if (window.location.pathname.startsWith('/waw/')) {
        const ccTypes = ['VSA', 'MCA', 'ACA'];
        const ccAccounts = (accounts || []).filter(a => ccTypes.includes(a.type));
        if (ccAccounts.length === 1) return ccAccounts[0].id;
      }

      return null;
    },

    getHint() {
      const params = new URLSearchParams(window.location.search);
      const hasAccount = !!params.get('accountKey');
      if (hasAccount) {
        return 'The account on this page is pre-selected. To fetch a different account, navigate to it on TD first, then click Fetch Accounts again.';
      }
      return 'Navigate to an account page on TD EasyWeb, then click Fetch Accounts. For credit cards, you must be on the credit card page for transactions to work.';
    },

    async fetchAccounts(log) {
      log('Fetching TD accounts...');
      const resp = await BE.pageFetch('/ms/uainq/v1/accounts/list', {
        method: 'GET',
        credentials: 'include',
        headers: this.bankingHeaders(),
      });

      if (!resp.ok) {
        throw new Error(`TD account list failed (HTTP ${resp.status})`);
      }

      const data = await resp.json();
      return (data.accountList || []).map(a => ({
        id: a.accountKey,
        type: a.accountType,
        name: a.accountDisplayName || a.accountNickName || a.accountName || '',
        currency: (a.accountBalance && a.accountBalance.ccy) || 'CAD',
      }));
    },

    async fetchBankingTransactions(accountKey, log) {
      const today = BE.todayStr();
      let allTxns = [];
      let endDt = today;

      // TD's website uses ~60-day windows with empty description.
      // Use 60-day windows and iterate up to 30 times (~5 years).
      for (let window = 0; window < 30; window++) {
        const endDate = new Date(endDt + 'T00:00:00Z');
        const startDate = new Date(endDate);
        startDate.setDate(startDate.getDate() - 60);
        const startDt = startDate.toISOString().substring(0, 10);

        log(`TD banking: fetching ${startDt} to ${endDt} (window ${window})`);

        const headers = this.bankingHeaders();
        headers['Referer'] = `https://easyweb.td.com/ui/ew/da?accountKey=${accountKey}`;

        const resp = await BE.pageFetch(`/ms/uainq/v1/accounts/${accountKey}/transactions`, {
          method: 'POST',
          credentials: 'include',
          headers: headers,
          body: JSON.stringify({
            startDt: startDt,
            endDt: endDt,
            description: '',
          }),
        });

        if (!resp.ok) {
          if (window > 0) {
            log(`TD banking: window ${window} returned HTTP ${resp.status} - stopping`);
            break;
          }
          throw new Error(`TD banking transactions failed (HTTP ${resp.status})`);
        }

        const respText = await resp.text();
        const data = JSON.parse(respText);
        const txns = (data.transactionList && data.transactionList.transactions) || [];
        log(`TD banking: got ${txns.length} transactions in window ${window}`);

        if (txns.length === 0 && window > 0) break;
        allTxns = allTxns.concat(txns);

        const nextEnd = new Date(startDate);
        nextEnd.setDate(nextEnd.getDate() - 1);
        endDt = nextEnd.toISOString().substring(0, 10);
      }

      // Deduplicate
      const seen = new Set();
      return allTxns.filter(t => {
        const id = t.transactionId;
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    },

    async fetchCcTransactions(accountKey, log) {
      let allAuthorized = [];
      let allPosted = [];

      for (let cycleId = 0; cycleId < 20; cycleId++) {
        const resp = await BE.pageFetch(`/waw/api/account/creditcard/transactions?accountKey=${accountKey}&cycleId=${cycleId}`, {
          method: 'GET',
          credentials: 'include',
          headers: {
            'Accept': 'application/json, text/plain, */*',
            'Referer': 'https://easyweb.td.com/waw/webui/acct/',
          },
        });

        if (!resp.ok) {
          const errBody = await resp.text();
          log(`TD CC: cycle ${cycleId} HTTP ${resp.status} body: ${errBody.substring(0, 300)}`);
          if (cycleId > 0) {
            break;
          }
          throw new Error(`TD CC transactions failed (HTTP ${resp.status})`);
        }

        const text = await resp.text();
        if (!text || text === 'null') {
          log(`TD CC: cycle ${cycleId} empty - stopping`);
          break;
        }

        const data = JSON.parse(text);
        const txns = data.transactions;
        if (!txns) {
          log(`TD CC: cycle ${cycleId} has no transactions - stopping`);
          break;
        }

        const authCount = (txns.authorized || []).length;
        const postedCount = (txns.posted || []).length;
        log(`TD CC: cycle ${cycleId} - ${authCount} authorized, ${postedCount} posted`);

        if (authCount === 0 && postedCount === 0 && cycleId > 0) break;
        allAuthorized = allAuthorized.concat(txns.authorized || []);
        allPosted = allPosted.concat(txns.posted || []);
      }

      // Deduplicate
      const seen = new Set();
      allAuthorized = allAuthorized.filter(t => {
        if (!t.transactionId || seen.has(t.transactionId)) return false;
        seen.add(t.transactionId);
        return true;
      });
      allPosted = allPosted.filter(t => {
        if (!t.transactionId || seen.has(t.transactionId)) return false;
        seen.add(t.transactionId);
        return true;
      });

      return { authorized: allAuthorized, posted: allPosted };
    },

    async fetchTransactions(accounts, log, setProgress) {
      let allRecords = [];

      // Log fetch strategy and account details
      log(`TD: pageFetch strategy: ${BE._bridgeAvailable ? 'page-context bridge' : (window.wrappedJSObject ? 'wrappedJSObject' : 'regular fetch')}`);
      for (const acct of accounts) {
        log(`TD: Account "${acct.name}" type=${acct.type} id=${acct.id}`);
      }

      for (const acct of accounts) {
        const acctType = acct.type;

        if (acctType === 'PDA' || acctType === 'SDA' || acctType === 'SMA') {
          log(`TD: Fetching banking transactions for ${acct.name || acct.id} (type=${acctType})`);
          setProgress(`Fetching banking: ${acct.name || acct.id}`);
          const txns = await this.fetchBankingTransactions(acct.id, log);
          const records = txns.map(t => tdBankingTxnToRecord(t, acct.id));
          log(`TD: ${records.length} banking records for ${acct.id}`);
          allRecords = allRecords.concat(records);
        } else if (acctType === 'VSA' || acctType === 'MCA' || acctType === 'ACA') {
          log(`TD: Fetching credit card transactions for ${acct.name || acct.id} (type=${acctType})`);
          setProgress(`Fetching CC: ${acct.name || acct.id}`);

          const { authorized, posted } = await this.fetchCcTransactions(acct.id, log);
          const authRecords = authorized.map(t => tdCcTxnToRecord(t, acct.id, true));
          const postedRecords = posted.map(t => tdCcTxnToRecord(t, acct.id, false));
          log(`TD: ${authRecords.length} authorized + ${postedRecords.length} posted CC records for ${acct.id}`);
          allRecords = allRecords.concat(authRecords, postedRecords);
        } else {
          log(`TD: Unknown account type '${acctType}' for ${acct.id} - skipping`);
        }
      }

      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      return allRecords;
    },
  });
})();
