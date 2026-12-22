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
// framework's route check its app sends as the person moves about):
// getPoliciesDetails (the member's plans), getProcesseedClaimList (sic, the
// processed and refused claims of a plan) and getInProgressClaimList. Nothing
// else of the controller is ever called: never the claim statements
// (retrieveProcessedClaimDocs) nor the page's own writes
// (SavePDFTransactionData, deletePDFDataByTransaction).
//
// It runs in the person's own signed-in tab (extension.json, ADR-1002
// decisions 32 and 38): the session lives in the Aura app's memory, and a
// copy would start the whole app again under the guard.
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
// payment covers several claims) and its day of service. Codes are numeric
// strings ("1" the member). Still unknown: getInProgressClaimList's params
// and items (read best-effort, by the processed list's field names only),
// and whether a row's totals are its claim's or its own line's (a claim's
// amounts are its lines', and the run logs which the totals matched). Each
// run logs the field names of what the page's own calls send, never values.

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

/** Whose claim, by Canada Life's relation code (a code only, never a name): "1" is the member, seen live. */
const RELATIONS = new Map([
  ["1", "self"],
  ...["E", "EE", "EMP", "EMPLOYEE", "M", "MBR", "MEM", "MEMBER", "PM", "PLANMEMBER", "SELF", "SUB", "SUBSCRIBER"].map((c) => [c, "self"]),
  ...["S", "SP", "SPS", "SPOUSE"].map((c) => [c, "spouse"]),
  ...["C", "CH", "CHILD", "D", "DEP", "DEPENDANT", "DEPENDENT"].map((c) => [c, "child"]),
]);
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

/**
 * The share of a row's payment that went to the member: its
 * totalPaidToPatient against its totalPaid (the same share whether they are
 * its claim's totals or its own line's), never by the payee's code; null
 * when they don't say.
 */
function shareOf(row) {
  const paid = cents(row.totalPaid ?? row.paid);
  const toMember = cents(row.totalPaidToPatient);
  return paid === null || toMember === null || paid <= 0 ? null : toMember / paid;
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
 * Whether a claim's rows carry their claim's totals or their own line's:
 * `claim`, `line` or `neither`, by what they say was submitted; null for a
 * claim of one row, where both are the same.
 */
function totalsOf(rows, lines) {
  if (rows.length < 2) return null;
  const totals = rows.map((r) => cents(r.totalSubmittedAmount));
  const whole = lines.reduce((a, l) => a + l.submitted, 0);
  if (totals.every((t) => t === whole)) return "claim";
  return rows.every((r, i) => totals[i] === lines.filter((l) => l.row === r).reduce((a, l) => a + l.submitted, 0)) ? "line" : "neither";
}

/**
 * A claim (its rows, of `list`: `processed`, or `in_progress`) as a
 * ClaimRecord of plan `account`, with `unknown` codes noted; `{left}` with
 * why when it doesn't hold together (Il Conto would refuse it). Its amounts
 * are its service lines', each row's (one, seen live) merged; a claim
 * without a line that reads takes its first row's totals.
 */
function claimOf(rows, account, list, unknown) {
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
  const shares = rows.map(shareOf);
  if (shares.some((x) => x !== null && (x < 0 || x > 1))) return left("amounts that don't add up");
  const read = [];
  let dropped = 0;
  for (const [i, row] of rows.entries()) {
    for (const s of servicesOf(row)) {
      const submitted = cents(s?.submittedAmount);
      if (submitted === null || submitted < 0) dropped += 1;
      else read.push({ s, row, submitted, share: shares[i] });
    }
  }
  const amount = (l, from) => {
    const c = cents(l.s[from]);
    return c !== null && c >= 0 ? c : null;
  };
  let [submitted, eligible, deductible, paid, toMember] = [null, null, null, null, null];
  if (read.length > 0) {
    submitted = read.reduce((a, l) => a + l.submitted, 0);
    eligible = sumOf(read.map((l) => amount(l, "eligibleAmount")));
    deductible = sumOf(read.map((l) => amount(l, "deductibleAmount")));
    paid = sumOf(read.map((l) => amount(l, "paid")));
    toMember = sumOf(read.map((l) => (amount(l, "paid") === null || l.share === null ? null : Math.round(amount(l, "paid") * l.share))));
  } else {
    submitted = cents(first.totalSubmittedAmount ?? first.submitted);
    eligible = cents(first.totalEligibleAmount);
    deductible = cents(first.totalDeductibleAmount);
    paid = cents(first.totalPaid ?? first.paid);
    toMember = paid === null || shares[0] === null ? null : Math.round(paid * shares[0]);
  }
  if (submitted === null || submitted <= 0) return left("no amount claimed");
  if (status === "processed" && paid === null) return left("no amount paid");
  if ([eligible, deductible, paid].some((c) => c !== null && c < 0)
    || (eligible !== null && eligible > submitted) || (deductible !== null && deductible > (eligible ?? submitted)) || (paid !== null && paid > submitted)) {
    return left("amounts that don't add up");
  }
  // Member or provider by what went to the member of what was paid; nothing paid says neither.
  const paidTo = paid === null || paid <= 0 || toMember === null ? null : toMember === 0 ? "provider" : "member";
  const paidToCode = text(first.paidToRelationCode, 20);
  if (paidToCode !== null) unknown.add(`paid to ${code(paidToCode)}`);
  const relationCode = code(first.relationToCustomerCode);
  if (!RELATIONS.has(relationCode)) unknown.add(`relation ${relationCode || "none"}`);
  const method = METHODS.get(code(first.paymentMethodCode)) ?? null;
  if (method === null && text(first.paymentMethodCode, 20) !== null) unknown.add(`payment ${code(first.paymentMethodCode)}`);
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
    relation: RELATIONS.get(relationCode) ?? "other",
    service_date: served,
    status,
    currency: CURRENCY,
    submitted: decimal(submitted),
    lines,
  };
  for (const [k, v] of Object.entries(optional)) if (v !== null) record[k] = v;
  return { record, dropped, totals: totalsOf(rows, read) };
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

defineAdapter(async (ctx) => {
  // The page sends nothing until the person acts on it: asked in the run's line while it waits.
  ctx.progress({ message: WAIT_HINT, needs_you: "you" });
  let session = null;
  try {
    session = await ctx.page.run(claimsSession, SESSION_WAIT_MS, AURA_PATH, CONTROLLER);
  } catch (error) {
    // The page bridge's own error: logged, and the run ends with its own words below.
    ctx.log(`the page's code ended without the session: ${error.message}`);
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
    for (const [done, policy] of policies.entries()) {
      const n = done + 1;
      ctx.progress({ message: `Plan ${n} of ${policies.length}: its claims`, done, total: policies.length });
      const account = planId(policy);
      const strange = new Set();
      const unknown = new Set();
      const processed = claimsOf(await processedOf(ctx, aura, policy, n));
      const pending = claimsOf(await inProgressOf(ctx, aura, policy, n, strange));
      const records = [];
      const left = new Map();
      const totals = { claim: 0, line: 0, neither: 0 };
      let [dropped, earlier, pendingLeft] = [0, 0, 0];
      for (const [list, rows] of [...processed.map((c) => ["processed", c]), ...pending.map((c) => ["in_progress", c])]) {
        const out = claimOf(rows, account, list, unknown);
        if (out.left !== undefined) {
          // A claim in progress that doesn't read is logged only: that list is best-effort.
          if (list === "in_progress") pendingLeft += 1;
          else left.set(out.left, (left.get(out.left) ?? 0) + 1);
          continue;
        }
        if (out.totals !== null) totals[out.totals] += 1;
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
      if (totals.claim + totals.line + totals.neither > 0) ctx.log(`plan ${n}: claims of several rows whose rows' totals are the claim's ${totals.claim}, their own line's ${totals.line}, neither ${totals.neither}`);
      if (strange.size > 0) ctx.log(`plan ${n}: ${strange.size} fields of its claims in progress left out: ${[...strange].sort().join(", ")}`);
      if (pendingLeft > 0) ctx.log(`plan ${n}: ${pendingLeft} of its claims in progress didn't read, left out`);
      if (unknown.size > 0) ctx.log(`plan ${n}: codes it doesn't know: ${[...unknown].sort().join(", ")}`);
      if (dropped > 0) ctx.log(`plan ${n}: ${dropped} service lines left out (no amount, or past ${MAX_LINES} a claim)`);
      if (left.size > 0) {
        const total = [...left.values()].reduce((a, b) => a + b, 0);
        ctx.accountFailed(account, `${total} of its claims left out (${[...left.keys()].join("; ")})`);
      }
    }
    ctx.progress({ done: policies.length, total: policies.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
