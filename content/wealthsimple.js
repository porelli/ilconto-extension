// Content script — Wealthsimple client + parser
// Loaded only on my.wealthsimple.com
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  // -- Parser helpers --

  function wsSignedAmount(a) {
    let raw = 0;
    if (a.amount != null) {
      raw = typeof a.amount === 'string' ? parseFloat(a.amount) : Number(a.amount);
      if (isNaN(raw)) raw = 0;
    }

    const type = a.type || '';
    const subType = a.subType || '';

    if (type === 'WITHDRAWAL') return -Math.abs(raw);
    if (type === 'INTERNAL_TRANSFER' && subType === 'SOURCE') return -Math.abs(raw);
    if (type === 'INTERNAL_TRANSFER' && subType === 'DESTINATION') return Math.abs(raw);
    if (type === 'DEPOSIT') return Math.abs(raw);
    if (type === 'INTEREST' || type === 'REIMBURSEMENT') return Math.abs(raw);

    if (a.amountSign === 'negative') return -Math.abs(raw);
    if (a.amountSign === 'positive') return Math.abs(raw);

    return raw;
  }

  function wsIsCompletedStatus(a) {
    const status = (a.unifiedStatus || a.status || '').toLowerCase();
    return status === 'completed' || status === 'posted';
  }

  function wsFriendlyAccountLabel(accountId) {
    if (!accountId) return '';
    if (accountId.startsWith('tfsa-')) return 'TFSA';
    if (accountId.startsWith('fhsa-')) return 'FHSA';
    if (accountId.startsWith('rrsp-')) return 'RRSP';
    if (accountId.startsWith('non-registered-')) return 'Non-Registered';
    if (accountId.startsWith('ca-cash-owz')) return 'Savings';
    if (accountId.startsWith('ca-cash-')) return 'Cash';
    return accountId;
  }

  function wsDescription(a, spendMerchantLookup) {
    if (a.aftOriginatorName) return a.aftOriginatorName;
    if (a.spendMerchant) return a.spendMerchant;
    if (a.eTransferName) return a.eTransferName;
    if (a.institutionName) return a.institutionName;
    if (a.assetSymbol) return a.assetSymbol;
    if (a.billPayCompanyName) return a.billPayCompanyName;

    if (a.type === 'SPEND' && spendMerchantLookup && a.externalCanonicalId) {
      const merchant = spendMerchantLookup[a.externalCanonicalId];
      if (merchant) return merchant;
    }

    const type = a.type || '';
    const sub = a.subType || '';

    if (type === 'INTERNAL_TRANSFER') {
      const direction = sub === 'SOURCE' ? 'to' : 'from';
      if (a.opposingAccountId) {
        return 'Transfer ' + direction + ' ' + wsFriendlyAccountLabel(a.opposingAccountId);
      }
      if (sub) return 'INTERNAL_TRANSFER - ' + sub;
      return 'INTERNAL_TRANSFER';
    }
    if (type === 'P2P_PAYMENT') {
      return sub ? 'P2P ' + sub.replace(/_/g, ' ').toLowerCase() : 'P2P payment';
    }
    if (type === 'DEPOSIT' || type === 'WITHDRAWAL') {
      return sub ? type + ' - ' + sub : type;
    }
    if (type === 'REIMBURSEMENT') {
      return sub ? 'REIMBURSEMENT - ' + sub : 'REIMBURSEMENT';
    }
    if (type === 'INTEREST') return 'INTEREST';

    if (sub) return type + ' - ' + sub;
    return type;
  }

  function wsActivityToRecord(a, spendMerchantLookup) {
    const signed = wsSignedAmount(a);
    return BE.makeRecord({
      canonical_id: a.canonicalId || '',
      date: BE.normalizeDate(a.occurredAt || ''),
      account_id: a.accountId || '',
      activity_type: a.type || '',
      sub_type: a.subType || '',
      amount: BE.formatAmount(signed),
      currency: a.currency || '',
      status: a.unifiedStatus || a.status || '',
      description: wsDescription(a, spendMerchantLookup),
      e_transfer_name: a.eTransferName || '',
      institution_name: a.institutionName || '',
      source: 'feed',
    });
  }

  // -- Client --

  BE.registerBank('wealthsimple', {
    name: 'Wealthsimple',

    async getAuth() {
      // Strategy:
      // 1. Try localStorage for legacy token format (userscript compat)
      // 2. Ask background script for token intercepted from page's own API calls
      // 3. Extract identity from localStorage keys as fallback

      function getPageStorage(type) {
        try {
          if (window.wrappedJSObject && window.wrappedJSObject[type]) {
            return window.wrappedJSObject[type];
          }
        } catch (e) { /* fall through */ }
        return window[type];
      }

      const ls = getPageStorage('localStorage');

      // 1) Try legacy localStorage token
      for (let i = 0; i < ls.length; i++) {
        try {
          const raw = String(ls.getItem(ls.key(i)));
          const val = JSON.parse(raw);
          if (val && val.access_token && val.identity_canonical_id) {
            console.log('[BankExtract] Found legacy auth token in localStorage');
            return {
              accessToken: String(val.access_token),
              identityId: String(val.identity_canonical_id),
            };
          }
        } catch (e) { /* not JSON, skip */ }
      }

      // 2) Ask background for intercepted Bearer token (from page's own requests)
      const intercepted = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ action: 'get-intercepted-auth' }, (resp) => {
          resolve(resp);
        });
      });

      if (intercepted && intercepted.token) {
        // Extract identity from localStorage keys if not in intercepted headers
        let identityId = intercepted.identityId;
        if (!identityId) {
          for (let i = 0; i < ls.length; i++) {
            try {
              const key = String(ls.key(i));
              const m = key.match(/^(identity-[A-Za-z0-9]+):/);
              if (m) { identityId = m[1]; break; }
            } catch (e) { /* skip */ }
          }
        }
        console.log('[BankExtract] Using intercepted auth token, identity:', identityId);
        return { accessToken: intercepted.token, identityId: identityId || '' };
      }

      // 3) Fallback: identity from LS keys only (will likely 401 without token)
      for (let i = 0; i < ls.length; i++) {
        try {
          const key = String(ls.key(i));
          const m = key.match(/^(identity-[A-Za-z0-9]+):/);
          if (m) {
            console.log('[BankExtract] WARNING: No access token found, using identity only:', m[1]);
            return { accessToken: null, identityId: m[1] };
          }
        } catch (e) { /* skip */ }
      }

      throw new Error('Wealthsimple: Could not find auth. Make sure you are logged in.');
    },

    graphqlHeaders(auth, operationName) {
      const headers = {
        'accept': '*/*',
        'content-type': 'application/json',
        'x-ws-api-version': '12',
        'x-ws-locale': 'en-CA',
        'x-ws-profile': 'trade',
        'x-platform-os': 'web',
        'x-ws-device-id': 'extension-001',
        'x-ws-identity-id': auth.identityId,
        'x-ws-operation-name': operationName,
        'x-ws-client-library': 'gql-sdk',
      };
      // Include Bearer token if available (legacy), otherwise rely on httpOnly cookies
      if (auth.accessToken) {
        headers['authorization'] = 'Bearer ' + auth.accessToken;
      }
      return headers;
    },

    async graphql(auth, operationName, variables, query) {
      const resp = await BE.pageFetch('/graphql', {
        method: 'POST',
        credentials: 'include',
        headers: this.graphqlHeaders(auth, operationName),
        body: JSON.stringify({ operationName, variables, query }),
      });

      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`Wealthsimple GraphQL error (HTTP ${resp.status}): ${text.substring(0, 300)}`);
      }

      const json = await resp.json();
      if (json.errors && json.errors.length > 0) {
        throw new Error('Wealthsimple GraphQL: ' + json.errors.map(e => e.message).join(', '));
      }
      if (!json.data) {
        throw new Error('Wealthsimple GraphQL: No data in response');
      }
      return json.data;
    },

    async fetchAccounts(auth, log) {
      log('Fetching Wealthsimple accounts...');
      const query = `query FetchAllAccounts($identityId: ID!, $filter: AccountsFilter = {}, $pageSize: Int = 25, $cursor: String) {
  identity(id: $identityId) {
    id
    accounts(filter: $filter, first: $pageSize, after: $cursor) {
      pageInfo { hasNextPage endCursor __typename }
      edges {
        cursor
        node { id unifiedAccountType nickname currency status createdAt branch type __typename }
        __typename
      }
      __typename
    }
    __typename
  }
}`;

      let allAccounts = [];
      let cursor = null;

      while (true) {
        const variables = {
          identityId: auth.identityId,
          filter: {},
          pageSize: 25,
        };
        if (cursor) variables.cursor = cursor;

        const data = await this.graphql(auth, 'FetchAllAccounts', variables, query);
        const edges = data.identity.accounts.edges;
        allAccounts = allAccounts.concat(edges.map(e => e.node));

        const pageInfo = data.identity.accounts.pageInfo;
        if (pageInfo.hasNextPage && pageInfo.endCursor) {
          cursor = pageInfo.endCursor;
        } else {
          break;
        }
      }

      return allAccounts
        .filter(a => a.status === 'open')
        .map(a => ({
          id: a.id,
          type: a.unifiedAccountType || '',
          name: a.nickname || a.unifiedAccountType || a.id,
          currency: a.currency,
        }));
    },

    async fetchActivities(auth, accountIds, log, setProgress) {
      log('Fetching Wealthsimple activities...');
      const query = `query FetchActivityFeedItems($first: Int, $cursor: Cursor, $condition: ActivityCondition, $orderBy: [ActivitiesOrderBy!] = OCCURRED_AT_DESC) {
  activityFeedItems(first: $first, after: $cursor, condition: $condition, orderBy: $orderBy) {
    edges {
      node {
        accountId aftOriginatorName aftTransactionCategory aftTransactionType
        amount amountSign assetQuantity assetSymbol canonicalId currency
        eTransferEmail eTransferName externalCanonicalId institutionName
        occurredAt spendMerchant billPayCompanyName opposingAccountId
        status subType type transferType unifiedStatus
        __typename
      }
      __typename
    }
    pageInfo { hasNextPage endCursor __typename }
    __typename
  }
}`;

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const endDate = tomorrow.toISOString().replace(/\.\d{3}Z$/, '.999Z');

      let allActivities = [];
      let cursor = null;
      let page = 0;

      while (true) {
        const variables = {
          orderBy: 'OCCURRED_AT_DESC',
          first: 50,
          condition: { accountIds, endDate },
        };
        if (cursor) variables.cursor = cursor;

        const data = await this.graphql(auth, 'FetchActivityFeedItems', variables, query);
        const edges = data.activityFeedItems.edges;
        allActivities = allActivities.concat(edges.map(e => e.node));

        page++;
        setProgress(`Fetched ${allActivities.length} activities (page ${page})...`);
        log(`Activities page ${page}: ${edges.length} items (total: ${allActivities.length})`);

        const pageInfo = data.activityFeedItems.pageInfo;
        if (pageInfo.hasNextPage && pageInfo.endCursor) {
          cursor = pageInfo.endCursor;
        } else {
          break;
        }
      }

      log(`Fetched ${allActivities.length} total activities from feed`);
      return allActivities;
    },

    async fetchLegacyActivities(auth, accountId, log, setProgress) {
      log(`Fetching Wealthsimple legacy activities for ${accountId}...`);
      const query = `query ListActivitiesForAccount($accountId: ID!, $offset: Int, $limit: Int, $types: [String!], $futureDateString: String!) {
  account(id: $accountId) {
    id
    paginatedActivities(
      offset: $offset
      limit: $limit
      types: $types
      process_date_start: "2014-01-01"
      effective_date_start: "2014-01-01"
      process_date_end: $futureDateString
      effective_date_end: $futureDateString
    ) {
      offset
      total_count
      results {
        id
        type
        sub_type
        effective_date
        process_date
        net_cash { amount currency __typename }
        description
        __typename
      }
      __typename
    }
    __typename
  }
}`;

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const futureDateString = tomorrow.toISOString().substring(0, 10);

      let allLegacy = [];
      let offset = 0;
      const limit = 100;

      while (true) {
        const variables = {
          accountId,
          offset,
          limit,
          types: ['INT', 'DEP', 'WDL', 'TRFIN', 'TRFOUT', 'REFUND', 'REIMB'],
          futureDateString,
        };

        const data = await this.graphql(auth, 'ListActivitiesForAccount', variables, query);
        const page = data.account.paginatedActivities;
        const results = page.results || [];
        const total = page.total_count;

        allLegacy = allLegacy.concat(results);
        setProgress(`Legacy activities: ${allLegacy.length}/${total}`);
        log(`Legacy activities: fetched ${results.length} (total so far: ${allLegacy.length}, server total: ${total})`);

        if (allLegacy.length >= total || results.length === 0) break;
        offset += limit;
      }

      log(`Fetched ${allLegacy.length} legacy activities for ${accountId}`);
      return allLegacy;
    },

    async fetchSpendTransactions(auth, accountId, log, setProgress) {
      log(`Fetching Wealthsimple spend transactions for ${accountId}...`);
      const query = `query SpendTransactions($first: Int, $after: String, $accountId: String!) {
  spendTransactions(first: $first, after: $after, accountId: $accountId) {
    nodes {
      id
      postedAt
      merchantName
      status
      amount
      hasReward
      rewardAmount
      rewardCanonicalId
      rewardPayoutCustodianAccountId
      rewardPayoutCustodianAccountType
      rewardPayoutSecurityId
      rewardPayoutType
      roundupAmount
      __typename
    }
    pageInfo { startCursor endCursor hasNextPage hasPreviousPage __typename }
    __typename
  }
}`;

      let allTxns = [];
      let cursor = null;

      while (true) {
        const variables = {
          accountId,
          first: 250,
        };
        if (cursor) variables.after = cursor;

        const data = await this.graphql(auth, 'SpendTransactions', variables, query);
        const nodes = data.spendTransactions.nodes || [];
        const hasNext = data.spendTransactions.pageInfo.hasNextPage;

        allTxns = allTxns.concat(nodes);
        setProgress(`Spend transactions: ${allTxns.length}`);
        log(`Spend transactions: fetched ${nodes.length} (total so far: ${allTxns.length})`);

        if (hasNext) {
          cursor = data.spendTransactions.pageInfo.endCursor;
        } else {
          break;
        }
      }

      log(`Fetched ${allTxns.length} spend transactions for ${accountId}`);
      return allTxns;
    },

    async fetchTransactions(auth, accountIds, log, setProgress) {
      // 1) Fetch activity feed (primary source)
      const activities = await this.fetchActivities(auth, accountIds, log, setProgress);

      // 2) Fetch legacy + spend for each account (for reconciliation)
      let allLegacy = [];
      let allSpendTxns = [];
      for (const accountId of accountIds) {
        try {
          setProgress(`Legacy + Spend for ${wsFriendlyAccountLabel(accountId)}...`);
          const legacy = await this.fetchLegacyActivities(auth, accountId, log, setProgress);
          allLegacy = allLegacy.concat(legacy);
        } catch (e) {
          log(`Warning: failed to fetch legacy activities for ${accountId}: ${e.message}`);
        }

        try {
          const spend = await this.fetchSpendTransactions(auth, accountId, log, setProgress);
          allSpendTxns = allSpendTxns.concat(spend);
        } catch (e) {
          log(`Warning: failed to fetch spend transactions for ${accountId}: ${e.message}`);
        }
      }

      // 3) Build spend merchant lookup: id -> merchantName
      const spendMerchantLookup = {};
      for (const t of allSpendTxns) {
        if (t.merchantName) {
          spendMerchantLookup[t.id] = t.merchantName;
        }
      }

      // 4) Build reconciled records
      log('Building reconciled transaction records...');
      const allRecords = [];

      // 4a) Feed activities (completed/posted only)
      let feedCount = 0;
      let feedExcluded = 0;
      for (const a of activities) {
        if (!wsIsCompletedStatus(a)) {
          feedExcluded++;
          continue;
        }
        allRecords.push(wsActivityToRecord(a, spendMerchantLookup));
        feedCount++;
      }
      log(`Feed: ${feedCount} completed records (${feedExcluded} excluded)`);

      // 4b) Legacy REIMB entries not matched in feed
      const feedReimb = activities
        .filter(a => a.type === 'REIMBURSEMENT' && wsIsCompletedStatus(a))
        .map(a => ({
          amount: Math.abs(wsSignedAmount(a)),
          date: a.occurredAt || '',
        }));

      let synthReimbCount = 0;
      for (const lt of allLegacy) {
        if (lt.type !== 'REIMB') continue;

        const ltAmt = lt.net_cash ? Math.abs(parseFloat(lt.net_cash.amount) || 0) : 0;
        const ltDate = lt.effective_date || '';

        const isMatched = feedReimb.some(fr =>
          Math.abs(ltAmt - fr.amount) < 0.01 && BE.datesWithinOneDay(ltDate, fr.date)
        );

        if (!isMatched) {
          const amt = lt.net_cash ? parseFloat(lt.net_cash.amount) || 0 : 0;
          allRecords.push(BE.makeRecord({
            canonical_id: lt.id,
            date: BE.normalizeDate(lt.effective_date || ''),
            account_id: accountIds[0] || '',
            activity_type: 'REIMBURSEMENT',
            sub_type: 'REIMB_LEGACY',
            amount: BE.formatAmount(amt),
            currency: lt.net_cash ? lt.net_cash.currency : 'CAD',
            status: 'completed',
            description: lt.description || '',
            source: 'legacy',
          }));
          synthReimbCount++;
        }
      }
      if (synthReimbCount > 0) {
        log(`Legacy: added ${synthReimbCount} REIMB entries not in feed`);
      }

      // 4c) Cashback from SpendTransactions
      let synthCashbackCount = 0;
      let synthCashbackSum = 0;
      for (const t of allSpendTxns) {
        if (
          t.hasReward &&
          (t.rewardAmount || 0) > 0 &&
          t.rewardPayoutCustodianAccountType &&
          t.rewardPayoutCustodianAccountType.startsWith('ca_cash')
        ) {
          const rewardDollars = (t.rewardAmount || 0) / 100.0;
          allRecords.push(BE.makeRecord({
            canonical_id: 'cashback_' + t.id,
            date: BE.normalizeDate(t.postedAt || ''),
            account_id: accountIds[0] || '',
            activity_type: 'CASHBACK',
            amount: BE.formatAmount(rewardDollars),
            currency: 'CAD',
            status: 'completed',
            description: t.merchantName || '',
            source: 'spend_cashback',
          }));
          synthCashbackSum += rewardDollars;
          synthCashbackCount++;
        }
      }
      if (synthCashbackCount > 0) {
        log(`Cashback: added ${synthCashbackCount} entries ($${synthCashbackSum.toFixed(2)})`);
      }

      // Sort by date descending
      allRecords.sort((a, b) => b.date.localeCompare(a.date));

      log(`Reconciled total: ${feedCount} feed + ${synthReimbCount} legacy REIMB + ${synthCashbackCount} cashback = ${allRecords.length} records`);
      return allRecords;
    },
  });
})();
