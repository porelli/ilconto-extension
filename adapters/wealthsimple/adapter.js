// SPDX-License-Identifier: AGPL-3.0-or-later
// Wealthsimple (my.wealthsimple.com), ported from content/wealthsimple.js to
// Il Conto's adapter format (ADR-1003). Reads, through the app's own GraphQL
// API with the token and identity its own requests send (capture_header):
// the open accounts, every account's activity feed (posted items only), the
// card's transactions (merchant names and cash cashback) and each cash
// account's balance. Only GraphQL queries are sent (the one declared write).

// Il Conto takes a source of [a-z0-9_-] only. The feed's rows and the
// cashback keep the content script's sources (content/wealthsimple.js
// before b5bc2da), as the other ports keep theirs; the accounts and
// balances, which it never wrote, are "wealthsimple" (ADR-1003); the monthly
// statements' lines, which it never read, "wealthsimple_statement".
const SOURCE = "wealthsimple";
const FEED_SOURCE = "feed";
const CASHBACK_SOURCE = "spend_cashback";
const STATEMENT_SOURCE = "wealthsimple_statement";
const INSTITUTION = "Wealthsimple";
const HOST = "my.wealthsimple.com";
const GRAPHQL = `https://${HOST}/graphql`;
const PAGES = 100;

const ACCOUNTS = `query FetchAllAccounts($identityId: ID!, $filter: AccountsFilter = {}, $pageSize: Int = 25, $cursor: String) {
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

const FEED = `query FetchActivityFeedItems($first: Int, $cursor: Cursor, $condition: ActivityCondition, $orderBy: [ActivitiesOrderBy!] = OCCURRED_AT_DESC) {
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

const SPEND = `query SpendTransactions($first: Int, $after: String, $accountId: String!) {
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

const BALANCE = `query FetchCashBalance($id: ID!) {
  account(id: $id) {
    id
    financials { currentCombined { netLiquidationValue { amount currency } } }
  }
}`;

// What an investment account holds today, as its page asks (its cash too).
const POSITIONS = `query FetchAccountCurrentFinancialPositions($id: ID!, $currency: Currency, $positionFilter: PositionFilter) {
  account(id: $id) {
    id
    financials {
      current(currency: $currency) {
        id
        positions(filter: $positionFilter) {
          edges { node { id quantity security { id securityType stock { name symbol } } totalValue { amount currency } } }
          totalCount
        }
      }
    }
  }
}`;

// An investment account's month, as its monthly statement (the Documents
// page's CSV) gives it: every contribution, trade, dividend and fee, which
// the activity feed doesn't all list (a managed portfolio's contributions,
// trades in another of the person's accounts moved in).
const STATEMENT = `query FetchMonthlyStatementWithTransactions($accountId: String!, $period: String!, $statementType: StatementType!) {
  monthlyStatement(accountId: $accountId, period: $period, statementType: $statementType) {
    id
    statementType
    data {
      __typename
      ... on BrokerageMonthlyStatementObject {
        custodianAccountId
        currentTransactions { transactionDate transactionType description cashMovement balance unit }
      }
    }
  }
}`;

/** The site wants the person to sign in again. */
class SignedOut extends Error {}

const money = (n) => n.toFixed(2);
const number = (v) => {
  const n = typeof v === "string" ? parseFloat(v) : Number(v);
  return Number.isNaN(n) ? 0 : n;
};
const day = (timestamp) => String(timestamp || "").slice(0, 10);
const pad = (n) => String(n).padStart(2, "0");
/** Today in the browser's own time zone, as the person sees it. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const isCash = (id) => id.startsWith("ca-cash-");
const isSavings = (id) => id.startsWith("ca-cash-owz");

function label(id) {
  if (!id) return "";
  if (id.startsWith("tfsa-")) return "TFSA";
  if (id.startsWith("fhsa-")) return "FHSA";
  if (id.startsWith("rrsp-")) return "RRSP";
  if (id.startsWith("non-registered-")) return "Non-Registered";
  if (isSavings(id)) return "Savings";
  if (isCash(id)) return "Cash";
  return id;
}

function kind(id) {
  if (isSavings(id)) return "savings";
  if (isCash(id)) return "chequing";
  if (/^(tfsa|fhsa|rrsp|non-registered)-/.test(id)) return "investment";
  return "other";
}

/** An activity's amount, signed as the money moved in its account. */
function signed(a) {
  const raw = a.amount == null ? 0 : number(a.amount);
  const type = a.type || "";
  const sub = a.subType || "";
  if (type === "WITHDRAWAL") return -Math.abs(raw);
  if (type === "INTERNAL_TRANSFER" && sub === "SOURCE") return -Math.abs(raw);
  if (type === "INTERNAL_TRANSFER" && sub === "DESTINATION") return Math.abs(raw);
  if (type === "DEPOSIT" || type === "INTEREST" || type === "REIMBURSEMENT") return Math.abs(raw);
  if (a.amountSign === "negative") return -Math.abs(raw);
  if (a.amountSign === "positive") return Math.abs(raw);
  return raw;
}

/** What the person would call the activity. */
function describe(a, merchants) {
  const named = a.aftOriginatorName || a.spendMerchant || a.eTransferName || a.institutionName
    || a.assetSymbol || a.billPayCompanyName;
  if (named) return named;
  if (a.type === "SPEND" && merchants.has(a.externalCanonicalId)) return merchants.get(a.externalCanonicalId);
  const type = a.type || "";
  const sub = a.subType || "";
  if (type === "INTERNAL_TRANSFER") {
    if (a.opposingAccountId) return `Transfer ${sub === "SOURCE" ? "to" : "from"} ${label(a.opposingAccountId)}`;
    return sub ? `INTERNAL_TRANSFER - ${sub}` : "INTERNAL_TRANSFER";
  }
  if (type === "P2P_PAYMENT") return sub ? `P2P ${sub.replace(/_/g, " ").toLowerCase()}` : "P2P payment";
  if (type === "INTEREST") return "INTEREST";
  if (sub) return `${type} - ${sub}`;
  return type;
}

/**
 * An investment account's trade, dividend or fee as an investment line
 * (`common` its record), or null to keep it as a cash movement. A trade's
 * price is its amount over its units: Wealthsimple charges no commission.
 */
function investment(a, common) {
  if (kind(a.accountId || "") !== "investment") return null;
  const type = a.type || "";
  const symbol = a.assetSymbol || null;
  const security = symbol ? { symbol, name: symbol } : null;
  const units = Math.abs(number(a.assetQuantity));
  const trade = /_BUY$/.test(type) ? "buy" : /_SELL$/.test(type) ? "sell" : null;
  if (trade && security && units > 0) {
    const price = (Math.abs(number(common.amount)) / units).toFixed(6);
    return { ...common, activity_type: trade, investment: { kind: trade, security, quantity: String(units), price, fee: "0.00" } };
  }
  if (type === "DIVIDEND") return { ...common, activity_type: "dividend", investment: { kind: "dividend", security } };
  if (type === "FEE") return { ...common, activity_type: "fee", investment: { kind: "fee", security: null } };
  return null;
}

/** A statement's security: `SYM - Name: ...`. */
function statementSecurity(description) {
  const m = /^([A-Z0-9.]+) - ([^:]+):/.exec(description || "");
  return m ? { symbol: m[1], name: m[2].trim() } : null;
}

/**
 * One line of an investment account's monthly statement: an investment line
 * (a trade, a dividend, a fee) or a cash movement (a contribution, a
 * withdrawal, a rebate, cashback). `n` keeps two identical lines of a day
 * apart.
 */
function statementLine(accountId, t, n) {
  const amount = number(t.cashMovement);
  const date = String(t.transactionDate || "").slice(0, 10);
  const type = String(t.transactionType || "").toUpperCase();
  const common = {
    canonical_id: `wsst_${accountId}_${date}_${type}_${money(amount)}_${t.balance ?? ""}_${n}`,
    date,
    account_id: accountId,
    activity_type: type,
    sub_type: null,
    amount: money(amount),
    currency: "CAD",
    status: "posted",
    description: String(t.description || "").replace(/\s*\((executed|received) at [^)]*\)\s*$/, ""),
    e_transfer_name: null,
    institution_name: INSTITUTION,
    source: STATEMENT_SOURCE,
  };
  const security = statementSecurity(t.description);
  const traded = /(Bought|Sold) ([0-9.,]+) shares?/.exec(t.description || "");
  if ((type === "BUY" || type === "SELL") && security && traded) {
    const units = number(traded[2].replace(/,/g, ""));
    const kind = type === "BUY" ? "buy" : "sell";
    if (units > 0) {
      const price = (Math.abs(amount) / units).toFixed(6);
      return { investment: { ...common, activity_type: kind, investment: { kind, security, quantity: String(units), price, fee: "0.00" } } };
    }
  }
  if (type === "DIV" && security) return { investment: { ...common, activity_type: "dividend", investment: { kind: "dividend", security } } };
  if (type === "FEE" && amount < 0) return { investment: { ...common, activity_type: "fee", investment: { kind: "fee", security: null } } };
  return { transaction: common };
}

/** The first day of each month from `from` (a date) to the month before `today`. */
function months(from, today) {
  const out = [];
  const d = new Date(`${String(from).slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  while (d < end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

const posted = (a) => ["completed", "posted"].includes(String(a.unifiedStatus || a.status || "").toLowerCase());

defineAdapter(async (ctx) => {
  const authorization = await ctx.headers.captured("authorization", HOST);
  if (authorization === null) {
    ctx.status("signed_out", { reason: "Wealthsimple's page sent no sign-in: sign in, then try again" });
    return;
  }
  const identity = await ctx.headers.captured("x-ws-identity-id", HOST);
  if (identity === null) {
    ctx.status("site_changed", { reason: "Wealthsimple's page no longer sends its identity header" });
    return;
  }

  async function graphql(operationName, variables, query) {
    const response = await ctx.fetch(GRAPHQL, {
      method: "POST",
      headers: {
        accept: "*/*",
        "content-type": "application/json",
        "x-ws-api-version": "12",
        "x-ws-locale": "en-CA",
        "x-ws-profile": "trade",
        "x-platform-os": "web",
        "x-ws-device-id": "extension-001",
        "x-ws-identity-id": identity,
        "x-ws-operation-name": operationName,
        "x-ws-client-library": "gql-sdk",
        authorization,
      },
      body: JSON.stringify({ operationName, variables, query }),
    });
    if (response.status === 401 || response.status === 403) throw new SignedOut();
    if (!response.ok) throw new Error(`${operationName} answered HTTP ${response.status}`);
    const body = response.json();
    if (body.errors && body.errors.length > 0) {
      throw new Error(`${operationName}: ${body.errors.map((e) => e.message).join(", ")}`);
    }
    if (!body.data) throw new Error(`${operationName} answered no data`);
    return body.data;
  }

  /** Every page of a connection, `read(data)` giving `{items, next}`. */
  async function pages(operationName, variables, query, read, cursorName) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < PAGES; page += 1) {
      const data = await graphql(operationName, cursor === null ? variables : { ...variables, [cursorName]: cursor }, query);
      const { list, info } = read(data);
      items.push(...list);
      ctx.progress({ message: `${operationName}: ${items.length}` });
      if (!info.hasNextPage || !info.endCursor) return items;
      cursor = info.endCursor;
    }
    throw new Error(`${operationName} has more than ${PAGES} pages`);
  }

  try {
    const nodes = await pages("FetchAllAccounts", { identityId: identity, filter: {}, pageSize: 25 }, ACCOUNTS,
      (d) => ({ list: d.identity.accounts.edges.map((e) => e.node), info: d.identity.accounts.pageInfo }), "cursor");
    const open = nodes.filter((a) => a.status === "open");
    await ctx.output.accounts(open.map((a) => ({
      account_id: a.id,
      institution_name: INSTITUTION,
      source: SOURCE,
      name: a.nickname || label(a.id),
      currency: a.currency,
      kind: kind(a.id),
    })));
    if (open.length === 0) return;
    const ids = open.map((a) => a.id);

    // The feed, from ctx.since when the runner knows the last import.
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const condition = { accountIds: ids, endDate: `${tomorrow}T23:59:59.999Z` };
    if (ctx.since !== undefined) condition.startDate = `${ctx.since}T00:00:00.000Z`;
    const feed = await pages("FetchActivityFeedItems", { orderBy: "OCCURRED_AT_DESC", first: 50, condition }, FEED,
      (d) => ({ list: d.activityFeedItems.edges.map((e) => e.node), info: d.activityFeedItems.pageInfo }), "cursor");

    // The card's transactions (a savings account has none): merchant names, cashback.
    const merchants = new Map();
    const cashback = [];
    for (const id of ids.filter((i) => isCash(i) && !isSavings(i))) {
      let spend;
      try {
        spend = await pages("SpendTransactions", { accountId: id, first: 250 }, SPEND,
          (d) => ({ list: d.spendTransactions.nodes || [], info: d.spendTransactions.pageInfo }), "after");
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(id, `its card transactions couldn't be read (${error.message})`);
        continue;
      }
      for (const t of spend) {
        if (t.merchantName) merchants.set(t.id, t.merchantName);
        const type = t.rewardPayoutCustodianAccountType || "";
        if (t.hasReward && (t.rewardAmount || 0) > 0 && type.startsWith("ca_cash")) {
          cashback.push({
            canonical_id: `cashback_${t.id}`,
            date: day(t.postedAt),
            account_id: id,
            activity_type: "CASHBACK",
            sub_type: null,
            amount: money(t.rewardAmount / 100),
            currency: "CAD",
            status: "posted",
            description: t.merchantName || "",
            e_transfer_name: null,
            institution_name: INSTITUTION,
            source: CASHBACK_SOURCE,
          });
        }
      }
    }

    // Investment accounts: their monthly statements, every month they have
    // one; the feed only after the last of them (the month not yet stated).
    const records = [];
    const investments = [];
    const statedUntil = new Map();
    for (const account of open.filter((a) => kind(a.id) === "investment")) {
      const from = ctx.since !== undefined && ctx.since > String(account.createdAt || "") ? ctx.since : account.createdAt;
      let last = null;
      for (const period of months(from || today(), today())) {
        let data;
        try {
          const answer = await graphql("FetchMonthlyStatementWithTransactions",
            { accountId: account.id, period, statementType: "brokerage_monthly_statement" }, STATEMENT);
          data = answer.monthlyStatement && answer.monthlyStatement.data;
        } catch (error) {
          if (error instanceof SignedOut) throw error;
          ctx.accountFailed(account.id, `its statement of ${period.slice(0, 7)} couldn't be read (${error.message})`);
          break;
        }
        if (!data) continue;
        const repeats = new Map();
        for (const t of data.currentTransactions || []) {
          const key = JSON.stringify([t.transactionDate, t.transactionType, t.cashMovement, t.balance]);
          const n = repeats.get(key) || 0;
          repeats.set(key, n + 1);
          const line = statementLine(account.id, t, n);
          if (line.investment) investments.push(line.investment);
          else records.push(line.transaction);
        }
        last = period;
      }
      if (last !== null) {
        const end = new Date(`${last}T00:00:00Z`);
        end.setUTCMonth(end.getUTCMonth() + 1);
        end.setUTCDate(0);
        statedUntil.set(account.id, end.toISOString().slice(0, 10));
      }
    }

    let skipped = 0;
    for (const a of feed) {
      if (!posted(a) || !a.canonicalId) {
        skipped += 1;
        continue;
      }
      // Already in a monthly statement.
      if (statedUntil.has(a.accountId) && day(a.occurredAt) <= statedUntil.get(a.accountId)) continue;
      const record = {
        canonical_id: a.canonicalId,
        date: day(a.occurredAt),
        account_id: a.accountId,
        activity_type: a.type || "",
        sub_type: a.subType || null,
        amount: money(signed(a)),
        currency: a.currency,
        status: "posted",
        description: describe(a, merchants),
        e_transfer_name: a.eTransferName || null,
        institution_name: INSTITUTION,
        source: FEED_SOURCE,
      };
      const line = investment(a, record);
      if (line) investments.push(line);
      else records.push(record);
    }
    const since = ctx.since === undefined ? "" : ctx.since;
    const kept = [...records, ...cashback].filter((r) => r.date >= since);
    const activities = investments.filter((r) => r.date >= since);
    ctx.log(`${kept.length} transactions and ${activities.length} investment activities (${skipped} pending or without an id left out)`);
    if (kept.length > 0) await ctx.output.transactions(kept);
    if (activities.length > 0) await ctx.output.investments(activities);

    // Each cash account's balance today: Il Conto's reconciliation shows any
    // gap the feed leaves (investment accounts' value holds their holdings).
    const balances = [];
    for (const id of ids.filter(isCash)) {
      // A balance it can't read fails its account (partial): without it,
      // reconciliation can't show the gap, and the person should know.
      let nlv;
      try {
        const data = await graphql("FetchCashBalance", { id }, BALANCE);
        nlv = data.account && data.account.financials && data.account.financials.currentCombined
          && data.account.financials.currentCombined.netLiquidationValue;
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(id, `its balance couldn't be read (${error.message})`);
        continue;
      }
      if (!nlv || nlv.amount == null) {
        ctx.accountFailed(id, "Wealthsimple gave no balance for it");
        continue;
      }
      balances.push({
        institution_name: INSTITUTION,
        account_id: id,
        source: SOURCE,
        date: today(),
        amount: money(number(nlv.amount)),
        currency: nlv.currency || "CAD",
      });
    }
    // Each investment account's holdings today, its cash as the balance.
    for (const id of ids.filter((i) => kind(i) === "investment")) {
      let nodes;
      try {
        const data = await graphql("FetchAccountCurrentFinancialPositions",
          { id, currency: "CAD", positionFilter: { includeCash: true, includeManaged: true } }, POSITIONS);
        nodes = data.account.financials.current.positions.edges.map((e) => e.node);
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(id, `its holdings couldn't be read (${error.message})`);
        continue;
      }
      // Its cash is a position too: a currency (CAD, USD), or a cash security.
      const isCashPosition = (n) => /cash|currency/i.test(n.security?.securityType || "") || /^(CAD|USD)$/.test(n.security?.stock?.symbol || "");
      const cash = nodes.filter(isCashPosition).reduce((sum, n) => sum + number(n.totalValue?.amount), 0);
      const positions = nodes.filter((n) => !isCashPosition(n) && n.security?.stock?.symbol).map((n) => {
        const units = Math.abs(number(n.quantity));
        const value = Math.abs(number(n.totalValue?.amount));
        return {
          security: { symbol: n.security.stock.symbol, name: n.security.stock.name || n.security.stock.symbol },
          quantity: String(units),
          price: units > 0 ? (value / units).toFixed(6) : null,
          value: money(value),
        };
      });
      balances.push({ institution_name: INSTITUTION, account_id: id, source: SOURCE, date: today(), amount: money(cash), currency: "CAD", positions });
    }
    if (balances.length > 0) await ctx.output.balances(balances);
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    ctx.status("signed_out", { reason: "Wealthsimple ended the session: sign in again, then try again" });
  }
});
