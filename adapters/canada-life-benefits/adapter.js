// SPDX-License-Identifier: AGPL-3.0-or-later
// Canada Life group benefits: the health, dental, drug and spending account
// claims the member made, as Il Conto's `claims` (ADR-1393), one line each
// of Canada Life's expense report. The design is the extension's
// docs/superpowers/specs/2026-12-19-canada-life-claims.md, accepted by the
// user on 2026-12-19: a source of its own beside the retirement plans'
// (adapters/canada-life), the same sign-in.
//
// The claims page is a Salesforce Experience Cloud site under /identity/s/
// (Aura). Three reads of one Apex controller, POSTed to
// /identity/s/sfsites/aura with the app's own `aura.context` and
// `aura.token` (the write narrowed to them, ADR-1009 decision 2, with the
// framework's route check its app sends as the person moves about, and
// getUserFlag, a read its claim history sends as it loads, which the adapter
// never calls): getPoliciesDetails (the member's plans), getProcesseedClaimList
// (sic, the processed and refused claims of a plan) and getInProgressClaimList.
// Nothing else of the controller is ever called: never the claim statements
// (retrieveProcessedClaimDocs) nor the page's own writes
// (SavePDFTransactionData, deletePDFDataByTransaction).
//
// It runs in the person's own signed-in tab (extension.json, ADR-1002
// decisions 32 and 38): the session lives in the Aura app's memory, and a
// copy would start the whole app again under the guard.
//
// A loaded claims page sits idle (below), so when the tab sends nothing at
// once the run opens the claim history in it (the `navigate` capability, Il
// Conto's ADR-1228; ADR-1002 decision 43), /identity/s/benefits/claim-history,
// whose app POSTs its calls to AURA_PATH as it loads (getUserFlag,
// getPoliciesDetails, getProcesseedClaimList and others: the operator's
// trace of 2026-12-31, names only), said in the run's log; it asks the person
// to act only when that load sent nothing either. A page that lands off the
// site ends the run signed out: Canada Life's signed-out landing
// (www.canadalife.com/sign-in.html, the operator's trace) or its Auth0
// sign-in (secureme.canadalife.com); neither host is one of the adapter's,
// so none of its pages is ever the adapter's own. Where the runner opens no
// pages (Il Conto's harness and apps: no `ctx.extension`), it asks the
// person at once, as before.
//
// Never read into what it sends: the patient's name (`patientsName`,
// `relationToCustomer`), the drug's name and DIN, a service's description,
// the remarks, and the certificate and policy numbers (the plan's account id
// is a checksum of them). Il Conto's ClaimRecord refuses any field it
// doesn't name, so none could go by mistake.
//
// Seen on the live site (the operator's run of 2026-12-22, names, shapes,
// codes and counts only): the page's calls are XHRs carrying `aura.context`
// and `aura.token`, and send `namespace` as "". A loaded claims page sits idle
// and sends nothing until the person acts on it (Next page, or the history
// opened again), so the run asks for that while it waits; the extension
// never calls the app's own code to make it send (the decision made for BMO
// too). getProcesseedClaimList takes `{policyId, offset}`, the offset in steps
// of 15, and answers the whole history (the run's first day is applied
// here); past its end, `{}`. Each of its rows is one service line, `count`
// the claims on the page; a claim is its payment (`uniqueIndex`, one
// payment covers several claims) and its day of service. Every row of a
// claim repeats the claim's totals (all 9 claims of several rows): its
// totalPaid is the sum of its services' paid, while a row's own `paid` is its
// line's only sometimes, so a claim's totals are read once, of the claim,
// never summed over its rows nor taken of a row's own amounts. Codes are
// numeric strings: relationToCustomerCode "6" (its text "Member") is the plan
// member and "1" the spouse (confirmed with the user, 2026-12-22; 1.0.1 had
// "1" as the member); paymentMethodCode "5" and "7" name no method Il Conto
// has (sent without one). Still unknown: getInProgressClaimList's params and
// items (read best-effort, by the processed list's field names only). Each
// run logs the field names of what the page's own calls send, never values,
// and once the codes it read, by how many claims.

/* global window, location, XMLHttpRequest, setTimeout -- page code only: claimsSession runs in the page (ctx.page.run) */

const INSTITUTION = "Canada Life";
const AURA_PATH = "/identity/s/sfsites/aura";
const AURA = `https://my.canadalife.com${AURA_PATH}`;
const CONTROLLER = "MclawClaimHistoryController";
const APEX_EXECUTE = "aura://ApexActionController/ACTION$execute";
const CURRENCY = "CAD";
/**
 * How long the person's tab has to send its next Aura request, which carries
 * the session: well under the page bridge's own limit (runner/agent.js
 * PAGE_MS, 60 s), so the run ends with its own words, not the bridge's.
 */
const SESSION_WAIT_MS = 40000;
/** How long the tab's page, then the claim history the run opened, have to send a request before the person is asked. */
const QUICK_WAIT_MS = 3000;
const LOAD_WAIT_MS = 15000;
/**
 * The claim history, which the run opens when the tab sends nothing: the
 * claims site's own (the operator's trace of 2026-12-31), whose app calls
 * AURA_PATH. `/s/benefits/claim-history`, without `/identity`, is another
 * site's, calling `/s/sfsites/aura`.
 */
const CLAIMS_PAGE = "https://my.canadalife.com/identity/s/benefits/claim-history";
/** What the person is asked to do in their tab while the run waits for its session. */
const WAIT_HINT = "Press Next page, or open your claim history again, in this tab now";
/** The claims list's page: its offset steps by this many claims. */
const PAGE_STEP = 15;
/** The most pages of a plan's claims it reads, against a list that never ends. */
const MAX_PAGES = 50;
/** A claim's service lines Il Conto takes. */
const MAX_LINES = 100;

class SignedOut extends Error {}
class SiteChanged extends Error {}

/** The processed list's fields, the only ones read of an in-progress claim too. */
const CLAIM_FIELDS = new Set([
  "uniqueIndex", "benefitCode", "benefitDescription", "benefit", "name", "status", "patientsName",
  "relationToCustomer", "relationToCustomerCode", "serviceDate", "processeddate", "submitted", "paid",
  "totalSubmittedAmount", "totalEligibleAmount", "totalDeductibleAmount", "totalPaid", "totalPaidToPatient",
  "isEquivalentToTotal", "paidTo", "paidToRelationCode", "paymentMethodCode", "paymentNumber",
  "paymentStatusCode", "services", "totalOtherPaidAmount",
]);

/**
 * Whose claim, by Canada Life's relation code (the user, 2026-12-22): "6",
 * whose text is "Member", the plan member; "1" the spouse. Any other code is
 * "other". The text is read only to tell "Member", never sent.
 */
const RELATIONS = new Map([["6", "self"], ["1", "spouse"]]);
const MEMBER = /^member$/i;
const METHODS = new Map([
  ...["D", "DD", "DEP", "DEPOSIT", "DIRECTDEPOSIT", "EFT"].map((c) => [c, "deposit"]),
  ...["C", "CHQ", "CHEQUE", "CHECK", "CK"].map((c) => [c, "cheque"]),
]);
const REFUSED = /refus|declin|denied|reject|not eligible|ineligible|not covered/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const code = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const text = (v, most) => {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  return t === "" ? null : t.slice(0, most);
};
const decimal = (c) => (c / 100).toFixed(2);

/** An amount in cents: a number, or text such as "$1,234.50"; null when it doesn't read. */
function cents(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/** A day (YYYY-MM-DD) of an ISO date, YYYY/MM/DD, "Nov 3, 2026", "03 NOV 2026" or a time in ms; null otherwise. */
function dayOf(v) {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v).toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  let m = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^([A-Za-z]{3})[A-Za-z]*\.? (\d{1,2}),? (\d{4})$/.exec(s) || /^(\d{1,2}) ([A-Za-z]{3})[A-Za-z]*\.? (\d{4})$/.exec(s);
  if (!m) return null;
  const [month, date] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
  const i = MONTHS.indexOf(month.toLowerCase());
  return i < 0 ? null : `${m[3]}-${String(i + 1).padStart(2, "0")}-${date.padStart(2, "0")}`;
}

/**
 * The plan's account id: a checksum of its policy, division and
 * certificate numbers (two 32-bit FNV-1a sums), the same on every run,
 * never the numbers themselves.
 */
function planId(policy) {
  const key = [policy.policyNumber, policy.divisionNumber, policy.certificateNumber].map((v) => String(v ?? "")).join("|");
  const sum = (seed) => {
    let hash = seed;
    for (const ch of key) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, "0");
  };
  return `plan-${sum(0x811c9dc5)}${sum(0x050c5d1f)}`;
}

/** The list calls' `params` for a plan and a page's offset, as the page's own calls send them. */
const listParams = (policy, offset) => ({ policyId: policy.id ?? null, offset });

/**
 * In the page: the app's `aura.context`, `aura.token` and page URI, read
 * from the body of its next request to `path` (the claims site's Aura
 * endpoint; the retirement site's /s/ has its own), whether the app's calls
 * of `controller` send a `namespace` and which, and the field names of the
 * params they send (never their values); null after `waitMs` without one.
 */
function claimsSession(waitMs, path, controller) {
  const seen = window.__ilcontoClaims || (window.__ilcontoClaims = { context: null, token: null, uri: null, namespace: null, shapes: {} });
  if (!seen.hooked) {
    seen.hooked = true;
    const names = (value) => {
      let v = value;
      if (typeof v === "string") {
        try {
          v = JSON.parse(v);
        } catch {
          return [];
        }
      }
      return v !== null && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort() : [];
    };
    const remember = (url, body) => {
      const text = typeof body === "string" ? body : body instanceof URLSearchParams ? body.toString() : "";
      // The request's path, of a URL whole or from the site's root (no URL in every page world).
      const at = String(url).replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0];
      if (at !== path || text.indexOf("aura.context=") === -1) return;
      const fields = new URLSearchParams(text);
      seen.context = fields.get("aura.context") || seen.context;
      seen.token = fields.get("aura.token") || seen.token;
      seen.uri = fields.get("aura.pageURI") || seen.uri;
      let actions = [];
      try {
        actions = JSON.parse(fields.get("message")).actions || [];
      } catch {
        // no message, or not one of the app's
      }
      for (const action of actions) {
        const p = action && action.descriptor === "aura://ApexActionController/ACTION$execute" ? action.params || {} : {};
        if (p.classname !== controller) continue;
        seen.namespace = Object.prototype.hasOwnProperty.call(p, "namespace") ? { sent: true, value: String(p.namespace ?? "") } : { sent: false, value: "" };
        const params = p.params || {};
        seen.shapes[p.method] = Object.keys(params).sort().map((k) => {
          const inner = names(params[k]);
          return inner.length === 0 ? k : `${k}{${inner.join(",")}}`;
        });
      }
    };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__ilcontoUrl = url;
      return open.apply(this, arguments);
    };
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try {
        remember(this.__ilcontoUrl, body);
      } catch {
        // the app's request goes on whatever it holds
      }
      return send.apply(this, arguments);
    };
  }
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (seen.context && seen.token) resolve({ context: seen.context, token: seen.token, uri: seen.uri || location.pathname, namespace: seen.namespace, shapes: seen.shapes });
      else if (Date.now() - started >= waitMs) resolve(null);
      else setTimeout(check, 100);
    };
    check();
  });
}

/** Calls the claims controller's Apex `method`: answers its value. */
async function apex(ctx, aura, method, params) {
  aura.calls += 1;
  const r = 900 + aura.calls;
  // As the app sends it: with its namespace (empty) or without the field.
  const space = aura.namespace !== null && aura.namespace.sent === false ? {} : { namespace: "" };
  const message = {
    actions: [{
      id: `${r};a`,
      descriptor: APEX_EXECUTE,
      callingDescriptor: "UNKNOWN",
      params: { ...space, classname: CONTROLLER, method, params, cacheable: false, isContinuation: false },
    }],
  };
  const body = new URLSearchParams({
    message: JSON.stringify(message),
    "aura.context": aura.context,
    "aura.pageURI": aura.uri,
    "aura.token": aura.token,
  });
  const response = await ctx.fetch(`${AURA}?r=${r}&aura.ApexAction.execute=1`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: body.toString(),
  });
  let json = null;
  try {
    json = JSON.parse(response.text().replace(/^\s*while\(1\);\s*/, "").replace(/^\/\*[\s\S]*?\*\/\s*/, ""));
  } catch {
    // its sign-in page
  }
  if (json === null || (json.events ?? []).some((e) => /invalidSession|clientOutOfSync/i.test(JSON.stringify(e.descriptor ?? e)))) {
    throw new SignedOut("Canada Life refused the session: sign in again, open your claims, then run it again");
  }
  const action = json.actions?.[0];
  if (action?.state === "ERROR") throw new SiteChanged(`Canada Life refused its call ${method}, which may have changed`);
  if (action?.state !== "SUCCESS") throw new Error(`${method} answered ${action?.state ?? "nothing"}`);
  const value = action.returnValue;
  return value && Object.prototype.hasOwnProperty.call(value, "returnValue") ? value.returnValue : value;
}


/** A count as the list gives it (a number, or digits); null otherwise. */
function countOf(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** A row's service lines (one each, seen live). */
const servicesOf = (row) => (Array.isArray(row.services) ? row.services : []);

/** A row's day of service: its own, else its first line's; null when none reads. */
function servedOf(row) {
  return dayOf(row.serviceDate) ?? servicesOf(row).map((s) => dayOf(s?.date)).filter(Boolean).sort()[0] ?? null;
}

/**
 * The claim a row is a line of: its payment (`uniqueIndex`, which one
 * payment shares across several claims) and its day of service; null when
 * either doesn't read.
 */
function claimKey(row) {
  const payment = text(row.uniqueIndex, 150);
  const served = servedOf(row);
  return payment === null || served === null ? null : `${payment}|${served}`;
}

/** `rows` (the list's objects) as claims, each the rows of one claim key, in the order read; a row without a key a claim of its own. */
function claimsOf(rows) {
  const by = new Map();
  const claims = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const key = claimKey(row);
    if (key !== null && by.has(key)) {
      by.get(key).push(row);
      continue;
    }
    const claim = [row];
    claims.push(claim);
    if (key !== null) by.set(key, claim);
  }
  return claims;
}

/** Whose claim a row is (RELATIONS), and its relation code as read ("none" without one). */
function relationOf(row) {
  const relationCode = code(row.relationToCustomerCode) || "none";
  const relation = MEMBER.test(text(row.relationToCustomer, 100) ?? "") ? "self" : RELATIONS.get(relationCode) ?? "other";
  return { relation, relationCode };
}

/** The claim's totals each of its rows carries, the fields read of its first row. */
const TOTALS = ["totalSubmittedAmount", "totalEligibleAmount", "totalDeductibleAmount", "totalPaid", "totalPaidToPatient"];
/** Whether a claim's rows all repeat its first row's totals (each row of one carries its claim's, seen live). */
const repeated = (rows) => rows.every((r) => TOTALS.every((f) => cents(r[f]) === cents(rows[0][f])));

/** Counts `code` read as `as` in `codes` (a map of "code as" to claims). */
function noted(codes, kind, value, as) {
  const key = `${kind}\u0000${value}\u0000${as}`;
  codes.set(key, (codes.get(key) ?? 0) + 1);
}

/** The provider's name: the claim's `name` when it names neither the patient nor a drug or service. */
function providerOf(rows) {
  const name = text(rows[0].name, 100);
  if (name === null) return null;
  const not = rows.flatMap((raw) => [raw.patientsName, raw.relationToCustomer, ...servicesOf(raw).flatMap((s) => [s?.drugName, s?.serviceDescription])])
    .map((v) => text(v, 1000)?.toLowerCase()).filter(Boolean);
  return not.includes(name.toLowerCase()) ? null : name;
}

/** The sum of the amounts that read, or null when none does. */
const sumOf = (values) => (values.some((c) => c !== null) ? values.reduce((a, c) => a + (c ?? 0), 0) : null);

/**
 * A claim (its rows, of `list`: `processed`, or `in_progress`) as a
 * ClaimRecord of plan `account`, its codes counted in `codes` (noted's);
 * `{left}` with why when it doesn't hold together (Il Conto would refuse
 * it). Its lines are its rows' service lines (one a row, seen live) merged;
 * its amounts the claim's totals, read once of its first row (each row
 * repeats them), a total that doesn't read its lines' sum.
 */
function claimOf(rows, account, list, codes) {
  const left = (why) => ({ left: why });
  const [first] = rows;
  const payment = text(first.uniqueIndex, 150);
  const benefitCode = text(first.benefitCode, 50);
  if (payment === null || benefitCode === null) return left("no id or benefit");
  const served = servedOf(first);
  if (served === null) return left("no day of service");
  const status = list === "in_progress" ? "in_progress" : rows.every((r) => REFUSED.test(String(r.status ?? ""))) ? "refused" : "processed";
  const processed = rows.map((r) => dayOf(r.processeddate)).filter(Boolean).sort().pop() ?? null;
  if (status !== "in_progress" && (processed === null || processed < served)) return left("no day it was processed");
  const read = [];
  let dropped = 0;
  for (const row of rows) {
    for (const s of servicesOf(row)) {
      const submitted = cents(s?.submittedAmount);
      if (submitted === null || submitted < 0) dropped += 1;
      else read.push({ s, submitted });
    }
  }
  const amount = (l, from) => {
    const c = cents(l.s[from]);
    return c !== null && c >= 0 ? c : null;
  };
  // The claim's total, else (none that reads) the sum of its lines'; never a row's own amount.
  const total = (field, lineAmount) => cents(first[field]) ?? (read.length > 0 ? sumOf(read.map(lineAmount)) : null);
  const submitted = total("totalSubmittedAmount", (l) => l.submitted);
  const eligible = total("totalEligibleAmount", (l) => amount(l, "eligibleAmount"));
  const deductible = total("totalDeductibleAmount", (l) => amount(l, "deductibleAmount"));
  const paid = total("totalPaid", (l) => amount(l, "paid"));
  const toMember = cents(first.totalPaidToPatient);
  if (submitted === null || submitted <= 0) return left("no amount claimed");
  if (status === "processed" && paid === null) return left("no amount paid");
  if ([eligible, deductible, paid, toMember].some((c) => c !== null && c < 0)
    || (eligible !== null && eligible > submitted) || (deductible !== null && deductible > (eligible ?? submitted)) || (paid !== null && paid > submitted)
    || (paid !== null && toMember !== null && toMember > paid)) {
    return left("amounts that don't add up");
  }
  // Member or provider by what went to the member of what was paid, never by the payee's code; nothing paid says neither.
  const paidTo = paid === null || paid <= 0 || toMember === null ? null : toMember === 0 ? "provider" : "member";
  const paidToCode = text(first.paidToRelationCode, 20);
  if (paidToCode !== null) noted(codes, "paid to", code(paidToCode), "");
  const { relation, relationCode } = relationOf(first);
  noted(codes, "relation", relationCode, relation);
  const method = METHODS.get(code(first.paymentMethodCode)) ?? null;
  if (text(first.paymentMethodCode, 20) !== null) noted(codes, "payment", code(first.paymentMethodCode), method ?? "none");
  const lines = read.slice(0, MAX_LINES).map((l) => {
    const line = { service_date: dayOf(l.s.date) ?? served, submitted: decimal(l.submitted) };
    for (const [field, from] of [["eligible", "eligibleAmount"], ["deductible", "deductibleAmount"], ["paid", "paid"]]) {
      const c = amount(l, from);
      if (c !== null) line[field] = decimal(c);
    }
    return line;
  });
  dropped += read.length - lines.length;
  const optional = {
    benefit: text(first.benefitDescription ?? first.benefit, 100),
    provider: providerOf(rows),
    processed_date: status === "in_progress" ? null : processed,
    eligible: eligible === null ? null : decimal(eligible),
    deductible: deductible === null ? null : decimal(deductible),
    paid: paid === null ? null : decimal(paid),
    paid_to_member: paidTo === "member" ? decimal(toMember) : null,
    paid_to: paidTo,
    payment_method: method,
    // The payment Il Conto links one deposit to all its claims by.
    payment_number: text(first.paymentNumber, 50) ?? text(first.uniqueIndex, 50),
    payment_status: text(first.paymentStatusCode, 50),
  };
  const record = {
    canonical_id: `${payment}|${served}`,
    institution_name: INSTITUTION,
    account_id: account,
    benefit_code: benefitCode,
    relation,
    service_date: served,
    status,
    currency: CURRENCY,
    submitted: decimal(submitted),
    lines,
  };
  for (const [k, v] of Object.entries(optional)) if (v !== null) record[k] = v;
  return { record, dropped, rows: rows.length, repeated: repeated(rows) };
}

/**
 * A plan's processed and refused claims' rows, the whole history, page by
 * page (offsets 0, 15, 30...): until the pages' counts reach the list's
 * total, or a page without its table (`{}`, past the end).
 */
async function processedOf(ctx, aura, policy, n) {
  const rows = [];
  let total = null;
  let counted = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const offset = page * PAGE_STEP;
    const value = await apex(ctx, aura, "getProcesseedClaimList", listParams(policy, offset));
    const table = Array.isArray(value?.tableResponse) ? value.tableResponse : null;
    if (table === null || table.length === 0) {
      if (total !== null && counted < total) ctx.log(`plan ${n}: its claims list ended at offset ${offset}, with ${counted} of its ${total} claims`);
      return rows;
    }
    total ??= countOf(value.totalCount);
    rows.push(...table);
    const keys = claimsOf(table).length;
    const count = countOf(value.count) ?? keys;
    if (count !== keys) ctx.log(`plan ${n}: the page at offset ${offset} has ${keys} claims by payment and day, ${count} by its count`);
    counted += count;
    if (total !== null && counted >= total) return rows;
  }
  throw new SiteChanged(`Canada Life's claims list went past ${MAX_PAGES} pages`);
}

/**
 * A plan's claims in progress, best-effort (their call's params and items
 * are unknown): the list's items, read by the processed list's field names
 * only; an error, or an answer that isn't a list, is logged and gives none.
 */
async function inProgressOf(ctx, aura, policy, n, strange) {
  let value;
  try {
    value = await apex(ctx, aura, "getInProgressClaimList", listParams(policy, 0));
  } catch (error) {
    ctx.log(`plan ${n}: its claims in progress didn't read (${error.message}), left out`);
    return [];
  }
  const items = Array.isArray(value) ? value : Array.isArray(value?.tableResponse) ? value.tableResponse : null;
  if (items === null) {
    const fields = value !== null && typeof value === "object" ? Object.keys(value).sort() : [];
    if (value !== null && value !== undefined && !(typeof value === "object" && fields.length === 0)) {
      ctx.log(`plan ${n}: its claims in progress came as ${fields.length > 0 ? `fields ${fields.join(", ")}` : typeof value}, not a list, left out`);
    }
    return [];
  }
  return items.filter((c) => c !== null && typeof c === "object").map((c) => {
    for (const k of Object.keys(c)) if (!CLAIM_FIELDS.has(k)) strange.add(k);
    return Object.fromEntries(Object.entries(c).filter(([k]) => CLAIM_FIELDS.has(k)));
  });
}

/**
 * Logs the run's codes once (`codes`, noted's), as a summary: each kind's
 * codes with what they were sent as and how many claims had them; then the
 * relation codes it doesn't know, sent as "other".
 */
function logCodes(ctx, codes) {
  if (codes.size === 0) return;
  const kinds = new Map();
  for (const [key, count] of [...codes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const [kind, value, as] = key.split("\u0000");
    if (!kinds.has(kind)) kinds.set(kind, []);
    kinds.get(kind).push(`${value}${as === "" ? "" : ` as ${as}`} x${count}`);
  }
  ctx.log(`codes read: ${[...kinds].map(([kind, said]) => `${kind} ${said.join(", ")}`).join("; ")}`);
  const others = [...codes.entries()].filter(([key]) => key.startsWith("relation\u0000") && key.endsWith("\u0000other")).map(([key, count]) => `${key.split("\u0000")[1]} x${count}`);
  if (others.length > 0) ctx.log(`relation codes it doesn't know, sent as other: ${others.join(", ")}`);
}

/** The session from the tab's next request within `waitMs`, or null (the page bridge's own error logged). */
async function sessionWithin(ctx, waitMs) {
  try {
    return await ctx.page.run(claimsSession, waitMs, AURA_PATH, CONTROLLER);
  } catch (error) {
    // The page bridge's own error: logged, and the run ends with its own words below.
    ctx.log(`the page's code ended without the session: ${error.message}`);
    return null;
  }
}

defineAdapter(async (ctx) => {
  let session = null;
  if (ctx.extension !== undefined) {
    // The tab's page first, then the claim history opened, whose app sends its calls as it loads.
    session = await sessionWithin(ctx, QUICK_WAIT_MS);
    if (session === null) {
      const page = await ctx.page.navigate(CLAIMS_PAGE);
      ctx.log("opened your claim history in Canada Life, as its page sent nothing to read the session from");
      if (new URL(page.url).origin !== new URL(AURA).origin || page.status === 401 || page.status === 403) {
        ctx.status("signed_out", { reason: "Canada Life wants you to sign in" });
        return;
      }
      session = await sessionWithin(ctx, LOAD_WAIT_MS);
    }
  }
  if (session === null) {
    // The page sends nothing until the person acts on it: asked in the run's line while it waits.
    ctx.progress({ message: WAIT_HINT, needs_you: "you" });
    session = await sessionWithin(ctx, SESSION_WAIT_MS);
  }
  if (session === null) {
    ctx.status("signed_out", { reason: "the Canada Life page sent nothing while the run waited: run it again, then press Next page, or open your claim history again, in your Canada Life tab" });
    return;
  }
  for (const [method, fields] of Object.entries(session.shapes)) ctx.log(`the page's own ${method} sent ${fields.join(", ") || "no params"}`);
  if (session.namespace !== null && session.namespace.value !== "") {
    ctx.status("site_changed", { reason: `Canada Life's page calls its claims in the namespace ${session.namespace.value}, which this site script doesn't name: it needs an update` });
    return;
  }
  const aura = { ...session, calls: 0 };
  // The list is the whole history: the run's first day applied here, to a claim served or decided since.
  const from = ctx.since ?? null;
  try {
    const details = await apex(ctx, aura, "getPoliciesDetails", {});
    const policies = Array.isArray(details?.policies) ? details.policies : null;
    if (policies === null) throw new SignedOut("Canada Life answered without the member's plans");
    const seen = new Set();
    // The codes the run read, by kind, code and what it sent them as: logged once, as a summary.
    const codes = new Map();
    for (const [done, policy] of policies.entries()) {
      const n = done + 1;
      ctx.progress({ message: `Plan ${n} of ${policies.length}: its claims`, done, total: policies.length });
      const account = planId(policy);
      const strange = new Set();
      const processed = claimsOf(await processedOf(ctx, aura, policy, n));
      const pending = claimsOf(await inProgressOf(ctx, aura, policy, n, strange));
      const records = [];
      const left = new Map();
      const several = { claims: 0, differing: 0 };
      let [dropped, earlier, pendingLeft] = [0, 0, 0];
      for (const [list, rows] of [...processed.map((c) => ["processed", c]), ...pending.map((c) => ["in_progress", c])]) {
        const out = claimOf(rows, account, list, codes);
        if (out.left !== undefined) {
          // A claim in progress that doesn't read is logged only: that list is best-effort.
          if (list === "in_progress") pendingLeft += 1;
          else left.set(out.left, (left.get(out.left) ?? 0) + 1);
          continue;
        }
        if (out.rows > 1) {
          several.claims += 1;
          if (!out.repeated) several.differing += 1;
        }
        const r = out.record;
        if (from !== null && r.service_date < from && (r.processed_date ?? "") < from) {
          earlier += 1;
          continue;
        }
        // A claim already read (processed, or under another plan): the first one kept.
        if (seen.has(r.canonical_id)) continue;
        seen.add(r.canonical_id);
        dropped += out.dropped;
        records.push(r);
      }
      if (records.length > 0) await ctx.output.claims(records);
      const count = (s) => records.filter((r) => r.status === s).length;
      const since = from === null ? "" : `, ${earlier} from before ${from} left out`;
      ctx.log(`plan ${n}: ${processed.length + pending.length} claims read${since}, ${records.length} sent (${count("processed")} processed, ${count("refused")} refused, ${count("in_progress")} in progress)`);
      if (several.claims > 0) {
        const differing = several.differing > 0 ? `; ${several.differing} whose rows' totals differ, the first row's taken` : "";
        ctx.log(`plan ${n}: ${several.claims} claims of several rows, the claim's totals read once of each${differing}`);
      }
      if (strange.size > 0) ctx.log(`plan ${n}: ${strange.size} fields of its claims in progress left out: ${[...strange].sort().join(", ")}`);
      if (pendingLeft > 0) ctx.log(`plan ${n}: ${pendingLeft} of its claims in progress didn't read, left out`);
      if (dropped > 0) ctx.log(`plan ${n}: ${dropped} service lines left out (no amount, or past ${MAX_LINES} a claim)`);
      if (left.size > 0) {
        const total = [...left.values()].reduce((a, b) => a + b, 0);
        ctx.accountFailed(account, `${total} of its claims left out (${[...left.keys()].join("; ")})`);
      }
    }
    logCodes(ctx, codes);
    ctx.progress({ done: policies.length, total: policies.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
