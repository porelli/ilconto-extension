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
// Unconfirmed on the live site (the operator's capture names the answers'
// fields only): the list calls' `params` (filterOf below is a guess), whether
// the app sends `namespace` (either way is handled; a non-empty one isn't
// declared, and the run stops saying so), the codes of relations, payees and
// payment methods, and the in-progress list's items (read by the processed
// list's field names only). Each run logs the field names of what the page's
// own calls send and what the in-progress list holds, never their values.

/* global window, location, XMLHttpRequest, setTimeout -- page code only: claimsSession runs in the page (ctx.page.run) */

const INSTITUTION = "Canada Life";
const AURA_PATH = "/identity/s/sfsites/aura";
const AURA = `https://my.canadalife.com${AURA_PATH}`;
const CONTROLLER = "MclawClaimHistoryController";
const APEX_EXECUTE = "aura://ApexActionController/ACTION$execute";
const CURRENCY = "CAD";
/** How long the person's tab has to send its next Aura request, which carries the session. */
const SESSION_WAIT_MS = 60000;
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
  "paymentStatusCode", "services",
]);

/** Whose claim, by Canada Life's relation code (a code only, never a name). */
const RELATIONS = new Map([
  ...["E", "EE", "EMP", "EMPLOYEE", "M", "MBR", "MEM", "MEMBER", "PM", "PLANMEMBER", "SELF", "SUB", "SUBSCRIBER"].map((c) => [c, "self"]),
  ...["S", "SP", "SPS", "SPOUSE"].map((c) => [c, "spouse"]),
  ...["C", "CH", "CHILD", "D", "DEP", "DEPENDANT", "DEPENDENT"].map((c) => [c, "child"]),
]);
/** Who was paid, by its code: the provider (drugs paid direct), else the member. */
const PROVIDER_CODES = new Set(["P", "PR", "PRV", "PROV", "PROVIDER"]);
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

/** A day (YYYY-MM-DD) of an ISO date, YYYY/MM/DD, "Nov 3, 2026", "3 Nov 2026" or a time in ms; null otherwise. */
function dayOf(v) {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v).toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  let m = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/.exec(s) || /^(\d{1,2}) ([A-Za-z]{3})[a-z]*\.? (\d{4})$/.exec(s);
  if (!m) return null;
  const [month, date] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
  const i = MONTHS.indexOf(month.toLowerCase());
  return i < 0 ? null : `${m[3]}-${String(i + 1).padStart(2, "0")}-${date.padStart(2, "0")}`;
}

function addYears(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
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

/**
 * The list calls' `params` for a plan, a page and the days it reads: a
 * guess until the operator's capture names the filter's fields (the
 * adapter's header). Each run logs the field names the page's own calls send.
 */
function filterOf(policy, from, to, page) {
  return { filter: JSON.stringify({ policyId: policy.id ?? null, fromDate: from, toDate: to, pageNumber: page }) };
}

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

/** Who was paid: `provider`, `member`, or null for a code it doesn't know. */
function paidToOf(raw) {
  const c = code(raw.paidToRelationCode);
  if (PROVIDER_CODES.has(c)) return "provider";
  return RELATIONS.has(c) || c === "PATIENT" ? "member" : null;
}

/** The provider's name: the claim's `name` when it names neither the patient nor a drug or service. */
function providerOf(raw) {
  const name = text(raw.name, 100);
  if (name === null) return null;
  const not = [raw.patientsName, raw.relationToCustomer, ...(Array.isArray(raw.services) ? raw.services.flatMap((s) => [s?.drugName, s?.serviceDescription]) : [])]
    .map((v) => text(v, 1000)?.toLowerCase()).filter(Boolean);
  return not.includes(name.toLowerCase()) ? null : name;
}

/**
 * A claim of `list` (`processed`, or `in_progress`) as a ClaimRecord of plan
 * `account`, with `unknown` codes noted; `{left}` with why when it doesn't
 * hold together (Il Conto would refuse it).
 */
function claimOf(raw, account, list, unknown) {
  const left = (why) => ({ left: why });
  const canonical = text(raw.uniqueIndex, 200);
  const benefitCode = text(raw.benefitCode, 50);
  if (canonical === null || benefitCode === null) return left("no id or benefit");
  const services = Array.isArray(raw.services) ? raw.services : [];
  const lineDays = services.map((s) => dayOf(s?.date)).filter(Boolean).sort();
  const served = dayOf(raw.serviceDate) ?? lineDays[0] ?? null;
  if (served === null) return left("no day of service");
  const status = list === "in_progress" ? "in_progress" : REFUSED.test(String(raw.status ?? "")) ? "refused" : "processed";
  const processed = dayOf(raw.processeddate);
  if (status !== "in_progress" && (processed === null || processed < served)) return left("no day it was processed");
  const submitted = cents(raw.totalSubmittedAmount ?? raw.submitted);
  if (submitted === null || submitted <= 0) return left("no amount claimed");
  const eligible = cents(raw.totalEligibleAmount);
  const deductible = cents(raw.totalDeductibleAmount);
  const paid = cents(raw.totalPaid ?? raw.paid);
  const toMember = cents(raw.totalPaidToPatient);
  if (status === "processed" && paid === null) return left("no amount paid");
  if ([eligible, deductible, paid, toMember].some((c) => c !== null && c < 0)
    || (eligible !== null && eligible > submitted) || (deductible !== null && deductible > (eligible ?? submitted)) || (paid !== null && paid > submitted)) {
    return left("amounts that don't add up");
  }
  const paidTo = paidToOf(raw);
  if (paidTo === null && text(raw.paidToRelationCode, 20) !== null) unknown.add(`paid to ${code(raw.paidToRelationCode)}`);
  if ((toMember !== null && toMember > (paid ?? 0)) || (paidTo === "provider" && toMember !== null && toMember > 0)) {
    return left("amounts that don't add up");
  }
  const relationCode = code(raw.relationToCustomerCode);
  if (!RELATIONS.has(relationCode)) unknown.add(`relation ${relationCode || "none"}`);
  const method = METHODS.get(code(raw.paymentMethodCode)) ?? null;
  if (method === null && text(raw.paymentMethodCode, 20) !== null) unknown.add(`payment ${code(raw.paymentMethodCode)}`);
  const lines = [];
  for (const s of services.slice(0, MAX_LINES)) {
    const line = { service_date: dayOf(s?.date) ?? served, submitted: cents(s?.submittedAmount) };
    if (line.submitted === null || line.submitted < 0) continue;
    for (const [field, from] of [["eligible", "eligibleAmount"], ["deductible", "deductibleAmount"], ["paid", "paid"]]) {
      const c = cents(s[from]);
      if (c !== null && c >= 0) line[field] = decimal(c);
    }
    lines.push({ ...line, submitted: decimal(line.submitted) });
  }
  const optional = {
    benefit: text(raw.benefitDescription ?? raw.benefit, 100),
    provider: providerOf(raw),
    processed_date: status === "in_progress" ? null : processed,
    eligible: eligible === null ? null : decimal(eligible),
    deductible: deductible === null ? null : decimal(deductible),
    paid: paid === null ? null : decimal(paid),
    paid_to_member: toMember === null || paidTo === "provider" ? null : decimal(toMember),
    paid_to: paidTo,
    payment_method: method,
    payment_number: text(raw.paymentNumber, 50),
    payment_status: text(raw.paymentStatusCode, 50),
  };
  const record = {
    canonical_id: canonical,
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
  return { record, dropped: services.length - lines.length };
}

/** A plan's processed and refused claims, page by page, from `from` to `to`. */
async function processedOf(ctx, aura, policy, from, to) {
  const claims = [];
  const ids = new Set();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const value = await apex(ctx, aura, "getProcesseedClaimList", filterOf(policy, from, to, page));
    const rows = Array.isArray(value?.tableResponse) ? value.tableResponse : null;
    if (rows === null) throw new SiteChanged("Canada Life's claims list came without its claims");
    const fresh = rows.filter((c) => !ids.has(String(c?.uniqueIndex)));
    for (const c of fresh) ids.add(String(c?.uniqueIndex));
    claims.push(...fresh);
    const total = Number(value.totalCount);
    if (fresh.length === 0 || !Number.isFinite(total) || claims.length >= total) return claims;
  }
  throw new SiteChanged(`Canada Life's claims list went past ${MAX_PAGES} pages`);
}

/** A plan's claims in progress: the list's items, read by the processed list's field names only. */
async function inProgressOf(ctx, aura, policy, from, to, strange) {
  const value = await apex(ctx, aura, "getInProgressClaimList", filterOf(policy, from, to, 1));
  const items = Array.isArray(value) ? value : Array.isArray(value?.tableResponse) ? value.tableResponse : [];
  return items.filter((c) => c !== null && typeof c === "object").map((c) => {
    for (const k of Object.keys(c)) if (!CLAIM_FIELDS.has(k)) strange.add(k);
    return Object.fromEntries(Object.entries(c).filter(([k]) => CLAIM_FIELDS.has(k)));
  });
}

defineAdapter(async (ctx) => {
  const session = await ctx.page.run(claimsSession, SESSION_WAIT_MS, AURA_PATH, CONTROLLER);
  if (session === null) {
    ctx.status("signed_out", { reason: "the Canada Life page sent no request to join while the run went on: open your claims history on Canada Life's site (Benefits, Claims), then run it again" });
    return;
  }
  for (const [method, fields] of Object.entries(session.shapes)) ctx.log(`the page's own ${method} sent ${fields.join(", ") || "no params"}`);
  if (session.namespace !== null && session.namespace.value !== "") {
    ctx.status("site_changed", { reason: `Canada Life's page calls its claims in the namespace ${session.namespace.value}, which this site script doesn't name: it needs an update` });
    return;
  }
  const aura = { ...session, calls: 0 };
  const today = new Date().toISOString().slice(0, 10);
  const from = ctx.since ?? addYears(today, -2);
  try {
    const details = await apex(ctx, aura, "getPoliciesDetails", {});
    const policies = Array.isArray(details?.policies) ? details.policies : null;
    if (policies === null) throw new SignedOut("Canada Life answered without the member's plans");
    const seen = new Set();
    for (const [done, policy] of policies.entries()) {
      ctx.progress({ message: `Plan ${done + 1} of ${policies.length}: its claims`, done, total: policies.length });
      const account = planId(policy);
      const strange = new Set();
      const unknown = new Set();
      const processed = await processedOf(ctx, aura, policy, from, today);
      const pending = await inProgressOf(ctx, aura, policy, from, today, strange);
      const records = [];
      const left = new Map();
      let dropped = 0;
      for (const [list, raw] of [...processed.map((c) => ["processed", c]), ...pending.map((c) => ["in_progress", c])]) {
        const out = claimOf(raw, account, list, unknown);
        if (out.left !== undefined) {
          left.set(out.left, (left.get(out.left) ?? 0) + 1);
          continue;
        }
        // A claim already read (processed, or under another plan): the first one kept.
        if (seen.has(out.record.canonical_id)) continue;
        seen.add(out.record.canonical_id);
        dropped += out.dropped;
        records.push(out.record);
      }
      if (records.length > 0) await ctx.output.claims(records);
      const count = (s) => records.filter((r) => r.status === s).length;
      ctx.log(`plan ${done + 1}: ${records.length} claims (${count("processed")} processed, ${count("refused")} refused, ${count("in_progress")} in progress)`);
      if (strange.size > 0) ctx.log(`plan ${done + 1}: ${strange.size} fields of its claims in progress left out: ${[...strange].sort().join(", ")}`);
      if (unknown.size > 0) ctx.log(`plan ${done + 1}: codes it doesn't know: ${[...unknown].sort().join(", ")}`);
      if (dropped > 0) ctx.log(`plan ${done + 1}: ${dropped} service lines left out (no amount, or past ${MAX_LINES} a claim)`);
      if (left.size > 0) {
        const n = [...left.values()].reduce((a, b) => a + b, 0);
        ctx.accountFailed(account, `${n} of its claims left out (${[...left.keys()].join("; ")})`);
      }
    }
    ctx.progress({ done: policies.length, total: policies.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
