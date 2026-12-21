// SPDX-License-Identifier: AGPL-3.0-or-later
// Wealthsimple (my.wealthsimple.com), ported from content/wealthsimple.js to
// Il Conto's adapter format (ADR-1003). Reads, through the app's own GraphQL
// API with the token and identity its own requests send (capture_header):
// the open accounts, every account's activity feed (posted items only), the
// card's transactions (merchant names and cash cashback), each cash
// account's balance, and each investment account's holdings and monthly
// statements (each currency's lines of a multi-currency one), with the
// feed's units the statements don't list and a subdivision's parts. An
// activity it can't make an investment line of stays a cash line and is
// counted: in the log, and as its account's failure when it moved units.
// What a statement and the feed both list (cash, or a month's fee) goes out
// once, as the feed gives it; the statement's lines left out are counted in
// the log. Only GraphQL queries are sent (the one declared write).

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
        securityId status subType type transferType unifiedStatus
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
        isMultiCurrency
        currentTransactions { transactionDate transactionType description cashMovement balance unit }
        activitiesPerCurrency {
          currency
          currentTransactions { transactionDate transactionType description cashMovement balance unit }
        }
      }
    }
  }
}`;

// A corporate action's parts: a subdivision's units held and received.
const CHILDREN = `query FetchCorporateActionChildActivities($activityCanonicalId: String!) {
  corporateActionChildActivities(condition: {activityCanonicalId: $activityCanonicalId}) {
    nodes { canonicalId activityCanonicalId assetSymbol entitlementType quantity __typename }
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

// The feed's kinds of activity that move only cash, and those that are
// investment()'s (a trade is any `*_BUY` or `*_SELL`). Any other kind is
// unknown: kept as cash and counted, never dropped (the run's log, and its
// account's failure when it moved units).
const FEED_CASH = new Set([
  "DEPOSIT", "WITHDRAWAL", "INTERNAL_TRANSFER", "INTEREST", "REIMBURSEMENT", "REFUND", "NON_RESIDENT_TAX",
  "FUNDS_CONVERSION", "PROMOTION", "REFERRAL", "SPEND", "P2P_PAYMENT", "CREDIT_CARD", "CREDIT_CARD_PAYMENT",
  "INTEREST_CHARGE", "FEE",
]);
// Kinds that move units in kind when they carry some: from another
// institution, between the person's own accounts.
const FEED_UNITS = new Set(["INSTITUTIONAL_TRANSFER_INTENT", "ASSET_MOVEMENT", "LEGACY_TRANSFER", "LEGACY_INTERNAL_TRANSFER"]);
const feedKnown = (type) => FEED_CASH.has(type) || FEED_UNITS.has(type)
  || ["DIVIDEND", "CORPORATE_ACTION"].includes(type) || /_(BUY|SELL)$/.test(type);
/** An activity's kind as the log and a failure name it. */
const kindName = (a) => (a.subType ? `${a.type}/${a.subType}` : a.type || "no kind");
/** A number as a decimal string, without a float's noise. */
const decimal = (n) => String(Number(n.toFixed(8)));

/**
 * An activity's security: its symbol, or, without one, the security of its
 * id among the account's holdings (`symbols`).
 */
function feedSecurity(a, symbols) {
  if (a.assetSymbol) return { symbol: a.assetSymbol, name: a.assetSymbol };
  return (a.securityId && symbols.get(a.securityId)) || null;
}

/**
 * An investment account's activity (`common` its record): `{line}`, an
 * investment line; `{subdivision}`, a split whose parts are still to read;
 * `{unmapped}`, one that moved units but says too little to be a line (kept
 * as cash); `{unknown, units}`, a kind it doesn't know; or null, a cash
 * movement. A trade's price is its amount over its units: Wealthsimple
 * charges no commission. A managed portfolio's trades (`MANAGED_BUY`), a
 * reinvested dividend's (a `DIY_BUY`), an IPO's (`NEW_ISSUE_BUY`) are
 * trades alike.
 */
function investment(a, common, symbols) {
  const type = a.type || "";
  const units = Math.abs(number(a.assetQuantity));
  if (kind(a.accountId || "") !== "investment") return feedKnown(type) ? null : { unknown: kindName(a), units: false };
  const security = feedSecurity(a, symbols);
  const cash = Math.abs(number(common.amount));
  const trade = /_BUY$/.test(type) ? "buy" : /_SELL$/.test(type) ? "sell" : null;
  if (trade) {
    if (!security || units === 0 || cash === 0) return { unmapped: kindName(a) };
    const price = (cash / units).toFixed(6);
    return { line: { ...common, activity_type: trade, investment: { kind: trade, security, quantity: decimal(units), price, fee: "0.00" } } };
  }
  if (type === "DIVIDEND") {
    if (!security) return { unmapped: kindName(a) };
    return { line: { ...common, activity_type: "dividend", investment: { kind: "dividend", security } } };
  }
  if (type === "FEE") return { line: { ...common, activity_type: "fee", investment: { kind: "fee", security: null } } };
  if (FEED_UNITS.has(type) && units > 0) {
    const sub = a.subType || "";
    const out = ["SOURCE", "TRANSFER_OUT"].includes(sub) || (!["DESTINATION", "TRANSFER_IN"].includes(sub) && a.amountSign === "negative");
    const into = ["DESTINATION", "TRANSFER_IN"].includes(sub) || (!out && a.amountSign === "positive");
    if (!security || (!out && !into)) return { unmapped: kindName(a) };
    const move = out ? "transfer_out" : "transfer_in";
    // What the units arriving are worth, as Wealthsimple states it: their cost until the person says otherwise.
    const price = into && cash > 0 ? (cash / units).toFixed(6) : null;
    return { line: { ...common, activity_type: move, amount: into ? money(cash) : "0.00", investment: { kind: move, security, quantity: decimal(units), price } } };
  }
  if (type === "CORPORATE_ACTION") {
    if (a.subType !== "SUBDIVISION") return { unknown: kindName(a), units: true };
    return security ? { subdivision: security } : { unmapped: kindName(a) };
  }
  if (!feedKnown(type)) return { unknown: kindName(a), units: units > 0 };
  return null;
}

/** A statement's security: `SYM - Name: ...`. */
function statementSecurity(description) {
  const m = /^([A-Z0-9.-]+) - ([^:]+):/.exec(description || "");
  return m ? { symbol: m[1], name: m[2].trim() } : null;
}

// A statement's codes that move only cash: a contribution, a withdrawal,
// tax withheld at source, interest (stock lending's too), a refund.
const STATEMENT_CASH = new Set(["CONT", "WD", "NRT", "INT", "FPLINT", "REFUND"]);

/**
 * One line of an investment account's monthly statement in `currency`
 * (`own`, the account's): `{investment}`, a trade, a dividend or a fee;
 * else `{transaction}`, a cash movement, with `unmapped` when it is a trade
 * or a dividend that says too little to be a line, or `unknown` (and
 * `units`, whether it moved some) when its code is one it doesn't know.
 * A trade is a `BUY` or `SELL`, or any line that says it bought or sold
 * shares (a reinvested dividend's); its units are those it says, else its
 * `unit`. `n` keeps two identical lines of a day apart.
 */
function statementLine(accountId, currency, own, t, n) {
  const amount = number(t.cashMovement);
  const date = String(t.transactionDate || "").slice(0, 10);
  const type = String(t.transactionType || "").toUpperCase();
  const common = {
    canonical_id: `wsst_${accountId}_${own ? "" : `${currency}_`}${date}_${type}_${money(amount)}_${t.balance ?? ""}_${n}`,
    date,
    account_id: accountId,
    activity_type: type,
    sub_type: null,
    amount: money(amount),
    currency,
    status: "posted",
    description: String(t.description || "").replace(/\s*\((executed|received) at [^)]*\)\s*$/, ""),
    e_transfer_name: null,
    institution_name: INSTITUTION,
    source: STATEMENT_SOURCE,
  };
  const security = statementSecurity(t.description);
  const traded = /(Bought|Sold) ([0-9.,]+) shares?/.exec(t.description || "");
  const trade = type === "BUY" ? "buy" : type === "SELL" ? "sell" : traded ? (traded[1] === "Bought" ? "buy" : "sell") : null;
  if (trade) {
    const units = traded ? number(traded[2].replace(/,/g, "")) : Math.abs(number(t.unit));
    if (!security || units === 0 || amount === 0) return { transaction: common, unmapped: type };
    const price = (Math.abs(amount) / units).toFixed(6);
    return { investment: { ...common, activity_type: trade, investment: { kind: trade, security, quantity: decimal(units), price, fee: "0.00" } } };
  }
  if (type === "DIV") {
    if (!security) return { transaction: common, unmapped: type };
    return { investment: { ...common, activity_type: "dividend", investment: { kind: "dividend", security } } };
  }
  if (type === "FEE") {
    if (amount < 0) return { investment: { ...common, activity_type: "fee", investment: { kind: "fee", security: null } } };
    return { transaction: common };
  }
  if (STATEMENT_CASH.has(type)) return { transaction: common };
  return { transaction: common, unknown: type || "no code", units: number(t.unit) !== 0 };
}

/**
 * A statement's lists of lines, each with its currency: a multi-currency
 * account's per currency, else its one list in the account's own.
 */
function statementLists(data, own) {
  const per = (data.activitiesPerCurrency || []).filter((c) => c.currency && (c.currentTransactions || []).length > 0);
  if (data.isMultiCurrency && per.length > 0) return per.map((c) => ({ currency: c.currency, lines: c.currentTransactions }));
  return [{ currency: own, lines: data.currentTransactions || [] }];
}

const UNIT_KINDS = new Set(["buy", "sell", "transfer_in", "transfer_out", "split"]);
const daysApart = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000;

// How many days apart a statement may date what the feed lists: the
// statement dates a transfer the day it was sent and the feed the day it
// arrived, and a month's fee is the statement's on the month's last day
// and the feed's on the next month's first (or the Monday after).
const STATEMENT_LAG_DAYS = 3;

/**
 * The statement's line (one of `twins`, each taken once) that is the feed's
 * `item`: of its account, its kind (`cash`, or a `fee`) and its amount,
 * dated within STATEMENT_LAG_DAYS of it, the nearest first. Its cash or its
 * fee then goes out once, as the feed gives it: the id and wording earlier
 * runs sent, before the month had a statement.
 */
function twinOf(twins, kind, item) {
  const near = twins.filter((t) => !t.taken && t.kind === kind && t.item.account_id === item.account_id
    && t.item.amount === item.amount && daysApart(t.item.date, item.date) <= STATEMENT_LAG_DAYS);
  near.sort((a, b) => daysApart(a.item.date, item.date) - daysApart(b.item.date, item.date));
  if (near.length === 0) return null;
  near[0].taken = true;
  return near[0];
}

/**
 * Whether a statement's line (one of `stated`, each used once) is the
 * feed's `line`: the same kind of the same security, the same units (to
 * the statement's four decimals), within a week (a trade's day and its
 * settlement's).
 */
function statedAlready(stated, line) {
  const found = stated.find((s) => !s.used && s.investment.kind === line.investment.kind
    && s.investment.security.symbol === line.investment.security.symbol
    && Math.abs(number(s.investment.quantity) - number(line.investment.quantity)) <= 0.0001
    && daysApart(s.date, line.date) <= 7);
  if (found) found.used = true;
  return found !== undefined;
}

/** `counts` (a Map of names to counts) as `A ×2, B ×1`. */
const tally = (counts) => [...counts].map(([k, n]) => `${k} ×${n}`).join(", ");
const count = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1);
/** One fewer of `key` in `counts`, gone at none. */
const uncount = (counts, key) => {
  const n = counts.get(key) - 1;
  if (n > 0) counts.set(key, n);
  else counts.delete(key);
};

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

// The runtime refuses any output holding what the page's own requests sent
// (secret_in_output, as it matches: in any case). Wealthsimple's own text
// and ids can carry the sign-in's identity id: 1.2.0's runs stopped on one
// in what a statement or the feed gave. It is cut out where it shows, and
// the fields it was cut from are counted in the log (their names, never
// their values).
const MIN_SECRET = 8;
/** `text` with every `secret` in it (in any case) replaced by `by`. */
function cut(text, secret, by) {
  const lower = text.toLowerCase();
  const wanted = secret.toLowerCase();
  let out = "";
  let at = 0;
  for (let found = lower.indexOf(wanted); found >= 0; found = lower.indexOf(wanted, at)) {
    out += `${text.slice(at, found)}${by}`;
    at = found + wanted.length;
  }
  return out + text.slice(at);
}
/** What a text says once a value is cut out of it: no empty brackets, no doubled spaces, no dangling separator. */
const tidy = (text) => text.replace(/\(\s*\)|\[\s*\]/g, "").replace(/\s+/g, " ").replace(/ ([)\]])/g, "$1").replace(/^[\s:,;/#-]+|[\s:,;/#-]+$/g, "");

/**
 * `value` (an output item, or a part of it at `key`) without `secrets` in
 * any of its strings: an id keeps its place with `self` (it stays one and
 * the same), any other text loses it; `noted(key)` hears each field cut.
 */
function withoutSignIn(value, secrets, noted, key = "") {
  if (typeof value === "string") {
    const held = secrets.filter((s) => value.toLowerCase().includes(s.toLowerCase()));
    if (held.length === 0) return value;
    noted(key);
    const id = /(^|\.)canonical_id$|(^|\.)account_id$/.test(key);
    const rest = held.reduce((text, s) => cut(text, s, id ? "self" : ""), value);
    return id ? rest : tidy(rest);
  }
  if (Array.isArray(value)) return value.map((v) => withoutSignIn(v, secrets, noted, key));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutSignIn(v, secrets, noted, key === "" ? k : `${key}.${k}`)]));
  }
  return value;
}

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

  // What the page sent for the sign-in, longest first (the header whole, then its token alone).
  const signIn = [authorization, authorization.replace(/^\S+\s+/, ""), identity].filter((s) => s.length >= MIN_SECRET);
  const cutOut = new Map();
  const plain = (text) => withoutSignIn(text, signIn, () => {});
  /**
   * An output of `kind` as the person sees it, without the sign-in: a
   * description or a name left empty says what the item is (its kind, its
   * account's kind).
   */
  const output = (kind, items) => ctx.output[kind](items.map((item) => {
    const out = withoutSignIn(item, signIn, (field) => count(cutOut, `${kind}.${field}`));
    if (out.description === "" && item.description !== "") out.description = out.activity_type;
    if (out.name === "" && item.name !== "") out.name = label(out.account_id);
    return out;
  }));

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

  /**
   * A subdivision as a split of `security`: its parts, the units held and
   * those received, make its ratio (10 held and 10 received: 20 for 10).
   */
  async function subdivision(a, record, security) {
    let nodes;
    try {
      const data = await graphql("FetchCorporateActionChildActivities", { activityCanonicalId: a.canonicalId }, CHILDREN);
      nodes = (data.corporateActionChildActivities && data.corporateActionChildActivities.nodes) || [];
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      ctx.log(plain(`a subdivision's parts couldn't be read (${error.message})`));
      return { unmapped: kindName(a) };
    }
    const part = (entitlement) => Math.abs(number(nodes.find((n) => n.entitlementType === entitlement)?.quantity));
    const held = part("HOLD");
    const received = part("RECEIVE");
    if (held === 0 || received === 0) return { unmapped: kindName(a) };
    return { line: { ...record, activity_type: "split", amount: "0.00", investment: { kind: "split", security, split: { new_units: decimal(held + received), old_units: decimal(held) } } } };
  }

  try {
    const nodes = await pages("FetchAllAccounts", { identityId: identity, filter: {}, pageSize: 25 }, ACCOUNTS,
      (d) => ({ list: d.identity.accounts.edges.map((e) => e.node), info: d.identity.accounts.pageInfo }), "cursor");
    const open = nodes.filter((a) => a.status === "open");
    await output("accounts", open.map((a) => ({
      account_id: a.id,
      institution_name: INSTITUTION,
      source: SOURCE,
      name: a.nickname || label(a.id),
      currency: a.currency,
      kind: kind(a.id),
    })));
    if (open.length === 0) return;
    const ids = open.map((a) => a.id);

    // Each investment account's holdings today (its cash as its balance,
    // below), read first: they name the securities the feed gives only by id.
    const holdings = new Map();
    const symbols = new Map();
    for (const id of ids.filter((i) => kind(i) === "investment")) {
      let nodes;
      try {
        const data = await graphql("FetchAccountCurrentFinancialPositions",
          { id, currency: "CAD", positionFilter: { includeCash: true, includeManaged: true } }, POSITIONS);
        nodes = data.account.financials.current.positions.edges.map((e) => e.node);
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(id, plain(`its holdings couldn't be read (${error.message})`));
        continue;
      }
      holdings.set(id, nodes);
      for (const n of nodes) {
        if (n.security?.id && n.security?.stock?.symbol) {
          symbols.set(n.security.id, { symbol: n.security.stock.symbol, name: n.security.stock.name || n.security.stock.symbol });
        }
      }
    }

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
        ctx.accountFailed(id, plain(`its card transactions couldn't be read (${error.message})`));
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
    // one; the feed only after the last of them (the month not yet stated),
    // and, in the stated months, for units the statements don't list.
    const records = [];
    const investments = [];
    const statedUntil = new Map();
    const stated = new Map();
    // What it couldn't make lines of, per investment account (it failed
    // them, saying so), and the kinds it doesn't know that moved only cash.
    const unmapped = new Map();
    const unknown = new Map();
    const cashOnly = new Map();
    const of = (map, id) => map.get(id) || map.set(id, new Map()).get(id);
    // The statements' cash lines and fees, which the feed may list too
    // (twinOf), each with the count it added (`counted`, to take back).
    const twins = [];
    for (const account of open.filter((a) => kind(a.id) === "investment")) {
      const from = ctx.since !== undefined && ctx.since > String(account.createdAt || "") ? ctx.since : account.createdAt;
      const lines = [];
      stated.set(account.id, lines);
      let last = null;
      for (const period of months(from || today(), today())) {
        let data;
        try {
          const answer = await graphql("FetchMonthlyStatementWithTransactions",
            { accountId: account.id, period, statementType: "brokerage_monthly_statement" }, STATEMENT);
          data = answer.monthlyStatement && answer.monthlyStatement.data;
        } catch (error) {
          if (error instanceof SignedOut) throw error;
          ctx.accountFailed(account.id, plain(`its statement of ${period.slice(0, 7)} couldn't be read (${error.message})`));
          break;
        }
        if (!data) continue;
        const own = account.currency || "CAD";
        for (const list of statementLists(data, own)) {
          const repeats = new Map();
          for (const t of list.lines) {
            const key = JSON.stringify([t.transactionDate, t.transactionType, t.cashMovement, t.balance]);
            const n = repeats.get(key) || 0;
            repeats.set(key, n + 1);
            const line = statementLine(account.id, list.currency, list.currency === own, t, n);
            if (line.investment) {
              investments.push(line.investment);
              if (UNIT_KINDS.has(line.investment.investment.kind)) lines.push({ ...line.investment });
              if (line.investment.investment.kind === "fee") twins.push({ kind: "fee", item: line.investment, code: "FEE", counted: null });
              continue;
            }
            records.push(line.transaction);
            const twin = { kind: "cash", item: line.transaction, code: line.transaction.activity_type || "no code", counted: null };
            twins.push(twin);
            if (line.unmapped) twin.counted = [of(unmapped, account.id), `${line.unmapped} in a statement`];
            else if (line.unknown && line.units) twin.counted = [of(unknown, account.id), `${line.unknown} in a statement`];
            else if (line.unknown) twin.counted = [cashOnly, `${line.unknown} in a statement`];
            if (twin.counted) count(...twin.counted);
          }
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

    const skipped = new Map();
    let filled = 0;
    // The statements' lines the feed lists too: left out, the feed's sent.
    const leftOut = new Set();
    const twinned = new Map();
    for (const a of feed) {
      if (!posted(a) || !a.canonicalId) {
        count(skipped, a.canonicalId ? String(a.unifiedStatus || a.status || "no status") : "no id");
        continue;
      }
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
      let line = investment(a, record, symbols);
      if (line && line.subdivision) line = await subdivision(a, record, line.subdivision);
      // Cash, or a fee, a statement lists too (a month's fee on its last
      // day, the feed's the next month's first): the feed's goes out, the
      // statement's line is left out, whichever month it is.
      const fee = line && line.line && line.line.investment.kind === "fee";
      const twin = fee ? twinOf(twins, "fee", line.line) : !(line && line.line) ? twinOf(twins, "cash", record) : null;
      if (twin) {
        leftOut.add(twin.item);
        count(twinned, twin.code);
        if (twin.counted) uncount(...twin.counted);
      }
      // A stated month: the statement has its cash; the feed adds only the
      // units it lists that the statement doesn't (a managed portfolio's
      // trades, a reinvested dividend's).
      if (!twin && statedUntil.has(a.accountId) && record.date <= statedUntil.get(a.accountId)) {
        if (line && line.line && UNIT_KINDS.has(line.line.investment.kind) && !statedAlready(stated.get(a.accountId), line.line)) {
          investments.push(line.line);
          filled += 1;
        }
        continue;
      }
      if (line && line.line) {
        investments.push(line.line);
        continue;
      }
      records.push(record);
      if (line && line.unmapped) count(of(unmapped, a.accountId), line.unmapped);
      else if (line && line.unknown && line.units) count(of(unknown, a.accountId), line.unknown);
      else if (line && line.unknown) count(cashOnly, line.unknown);
    }
    const since = ctx.since === undefined ? "" : ctx.since;
    const kept = [...records, ...cashback].filter((r) => r.date >= since && !leftOut.has(r));
    const activities = investments.filter((r) => r.date >= since && !leftOut.has(r));
    const left = [...skipped.values()].reduce((t, n) => t + n, 0);
    ctx.log(`${kept.length} transactions and ${activities.length} investment activities (${left} not completed or without an id left out${left > 0 ? `: ${tally(skipped)}` : ""})`);
    if (leftOut.size > 0) ctx.log(`${leftOut.size} monthly statement lines the activity feed gives too, left out (the feed's sent instead): ${tally(twinned)}`);
    if (filled > 0) ctx.log(`${filled} trades and transfers of units the activity feed lists and the monthly statements don't, added from the feed`);
    if (cashOnly.size > 0) ctx.log(`activities of kinds it doesn't map, kept as cash: ${tally(cashOnly)}`);
    for (const id of new Set([...unmapped.keys(), ...unknown.keys()])) {
      const parts = [];
      const say = (counts, what) => {
        const n = [...counts.values()].reduce((t, c) => t + c, 0);
        parts.push(`${n} ${what} (${tally(counts)})`);
      };
      if (unknown.has(id)) say(unknown.get(id), "of kinds it doesn't map");
      if (unmapped.has(id)) say(unmapped.get(id), "without their security, units or amount");
      ctx.accountFailed(id, `${parts.join("; ")}: kept as cash, their units not counted, so its holdings may not match Wealthsimple's`);
      ctx.log(`an investment account's activities it couldn't make investment activities of: ${parts.join("; ")}`);
    }
    if (kept.length > 0) await output("transactions", kept);
    if (activities.length > 0) await output("investments", activities);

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
        ctx.accountFailed(id, plain(`its balance couldn't be read (${error.message})`));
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
    for (const [id, nodes] of holdings) {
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
    if (balances.length > 0) await output("balances", balances);
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    ctx.status("signed_out", { reason: "Wealthsimple ended the session: sign in again, then try again" });
  } finally {
    // Where it cut the sign-in out, by output and field: what to look at.
    if (cutOut.size > 0) ctx.log(`Wealthsimple's sign-in (its identity id or token) cut out of what it gave: ${tally(cutOut)}`);
  }
});
