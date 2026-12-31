// SPDX-License-Identifier: AGPL-3.0-or-later
// Canada Life (group retirement plans: RRSP, DPSP, TFSA...): plans and their
// activity from the site's Aura Apex actions (a Salesforce community), POSTed
// to /s/sfsites/aura with the app's own `aura.context` and `aura.token`: three
// reads of one controller, the write narrowed to them and the page's own
// (`aura_actions`, ADR-1009: Firefox and ctx.fetch hold every request to it
// to those; Chrome holds the page's own to the URL only). The framework won't give the session out, so page code
// (page_script) reads it from the app's next request, as the app sends one
// every few seconds. Contributions are buys of fund units with the cash the
// employer paid in, reversals sells with the cash going back;
// the units held as balances. Ported from content/canadalife.js and its page
// script (ADR-1003).
//
// When the page sends no Aura request while the run waits (a page left idle),
// the run opens the portfolio page in its tab (the `navigate` capability, Il
// Conto's ADR-1228; ADR-1002 decision 43), whose app POSTs its own calls to
// /s/sfsites/aura as it loads (MclawGetSavingsPortfolioController.getSavingsPortfolio,
// MclawSavingsController.getMember and others: the operator's trace of
// 2026-12-31, names only), and reads the session from those, said in the
// run's log. Those two are the page's reads, declared beside the adapter's
// (never sent by it) so the guard lets the page load. A page that lands off
// the site ends the run signed out: Canada Life's signed-out landing
// (www.canadalife.com/sign-in.html, the operator's trace) or its Auth0
// sign-in (secureme.canadalife.com); neither host is one of the adapter's,
// so none of its pages is ever the adapter's own. Where the runner opens no
// pages (Il Conto's harness and apps: no `ctx.extension`), the run asks the
// person to open a page, as before.

/* global window, location, XMLHttpRequest, setTimeout -- page code only: auraSession runs in the page (ctx.page.run) */

const SOURCE = "canadalife";
const INSTITUTION = "Canada Life";
const AURA = "https://my.canadalife.com/s/sfsites/aura";
const CONTROLLER = "MclawGrsaActivityPlansController";
/** The page the run opens when the tab's sends nothing: the plans' portfolio, the site's own start (its sign_in_url). */
const PLANS_PAGE = "https://my.canadalife.com/s/savings/your-portfolio";
/** How long a page has to send its next Aura request. */
const SESSION_WAIT_MS = 15000;
/**
 * A contribution Canada Life received but hasn't invested yet (pending,
 * the operator's retest of 2026-12-31: "New contribution  - awaiting
 * investment"): left out without failing the plan, as importing it would
 * count it twice once invested. Invested, it is expected as a "New
 * contribution" with its units (the buy and its cash below), read by a later
 * run (a run starts a week before the last export); nothing here links the
 * two, and the live site hasn't yet shown the invested one.
 */
const AWAITING = /^new contribution ?- ?awaiting investment$/i;
const TAX_TYPES = { RRSP: "ca.rrsp", DPSP: "ca.dpsp", TFSA: "ca.tfsa", FHSA: "ca.fhsa", RESP: "ca.resp", RDSP: "ca.rdsp" };

class SignedOut extends Error {}

const day = (s) => String(s ?? "").slice(0, 10);
const cents = (n) => Math.round(Number(n) * 100);
const fixed = (n, d) => Math.abs(Number(n) || 0).toFixed(d);
const title = (s) => String(s ?? "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const slug = (t) => String(t ?? "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The last day of a window starting at `ymd`: Canada Life allows a year. */
function yearEnd(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** "<fund>-<sub-account>" as [fund, sub-account]. */
function vehicle(s) {
  const t = String(s ?? "");
  const i = t.lastIndexOf("-");
  return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : [t, ""];
}

/**
 * In the page: the app's `aura.context` and `aura.token`, read from the
 * body of its next Aura request (it sends one every few seconds), and the
 * page's path; null after `waitMs` without one.
 */
function auraSession(waitMs) {
  const seen = window.__ilcontoAura || (window.__ilcontoAura = { context: null, token: null });
  if (!seen.hooked) {
    seen.hooked = true;
    const remember = (body) => {
      const text = typeof body === "string" ? body : body instanceof URLSearchParams ? body.toString() : "";
      if (text.indexOf("aura.context=") === -1) return;
      const fields = new URLSearchParams(text);
      seen.context = fields.get("aura.context") || seen.context;
      seen.token = fields.get("aura.token") || seen.token;
    };
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      remember(body);
      return send.apply(this, arguments);
    };
  }
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (seen.context && seen.token) resolve({ context: seen.context, token: seen.token, path: location.pathname });
      else if (Date.now() - started >= waitMs) resolve(null);
      else setTimeout(check, 100);
    };
    check();
  });
}

/** Calls the Apex `method` of the plans' controller: answers its value. */
async function apex(ctx, aura, method, params) {
  aura.calls += 1;
  const r = 900 + aura.calls;
  const message = {
    actions: [{
      id: `${r};a`,
      descriptor: "aura://ApexActionController/ACTION$execute",
      callingDescriptor: "UNKNOWN",
      params: { namespace: "", classname: CONTROLLER, method, params, cacheable: false, isContinuation: false },
    }],
  };
  const body = new URLSearchParams({
    message: JSON.stringify(message),
    "aura.context": aura.context,
    "aura.pageURI": aura.path,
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
    throw new SignedOut("Canada Life refused the session");
  }
  const action = json.actions?.[0];
  if (action?.state !== "SUCCESS") throw new Error(`${method} answered ${action?.state ?? "nothing"}`);
  const value = action.returnValue;
  return value && Object.prototype.hasOwnProperty.call(value, "returnValue") ? value.returnValue : value;
}

/** A plan's activity from `start` to today, a year a window, and what it holds. */
async function readPlan(ctx, aura, plan, today) {
  const enrolled = day(plan.EnrollmentDate) || "2000-01-01";
  const start = ctx.since !== undefined && ctx.since > enrolled ? ctx.since : enrolled;
  const problems = [];
  const rows = [];
  const funds = new Set();
  let previous = null;
  let breakdown = null;
  for (let from = start, to; from <= today; from = addDays(to, 1)) {
    to = yearEnd(from) < today ? yearEnd(from) : today;
    ctx.progress({ message: `${plan.EnglishShortName}, ${from.slice(0, 4)} to ${to.slice(0, 4)}`, account_id: plan.agreementId });
    const value = await apex(ctx, aura, "getActivityReportByPlanCode", { language: "en", agreementId: plan.agreementId, startDate: from, endDate: to });
    const report = value?.activityReportMap;
    if (!report?.success || !report.data) throw new Error(`its activity report from ${from} to ${to} is unavailable`);
    const data = report.data;
    const details = data.Summary?.Details ?? [];
    const opening = details.find((x) => /^value of this plan on/i.test(x.Description));
    const flows = details.filter((x) => x !== opening && !/market value/i.test(x.Description));
    const activities = data.Activities ?? [];
    // The activities add up to the summary's contribution lines.
    if (flows.reduce((t, x) => t + cents(x.Value), 0) !== activities.reduce((t, a) => t + cents(a.Amount), 0)) {
      problems.push(`its activities from ${from} to ${to} don't match the report's summary; some may be missing`);
    }
    // Windows join: each opens at the last one's closing value (zero at enrolment).
    const expected = previous ?? (from === enrolled ? 0 : null);
    if (expected !== null && opening && cents(opening.Value) !== expected) {
      problems.push(`its report for ${from} doesn't open at the last one's closing value`);
    }
    previous = data.Summary?.Total ? cents(data.Summary.Total.Value) : null;
    for (const a of activities) {
      const [fund, sub] = vehicle(a.InvestmentVehicleAndAccountLongName);
      funds.add(fund);
      // The site's labels, their spaces as one ("New contribution  - awaiting investment").
      const label = String(a.Activity ?? "").replace(/\s+/g, " ").trim();
      if (AWAITING.test(label)) {
        ctx.log(`${plan.EnglishShortName}: left out a contribution of ${day(a.Date)} still awaiting investment: it is sent once it's invested`);
        continue;
      }
      const kind = /^new contribution$/i.test(label) ? "buy" : /^new contribution \(reversed\)$/i.test(label) ? "sell" : null;
      if (kind === null) {
        problems.push(`an activity of a kind it doesn't know (${a.Activity}), left out`);
        continue;
      }
      rows.push({ date: day(a.Date), kind, activity: a.Activity, fund, sub, units: a.Units, price: a.InterestRateOrUnitPrice, amount: a.Amount });
    }
    breakdown = data.Breakdown;
  }

  const held = new Map();
  for (const assetClass of breakdown?.AssetClasses ?? []) {
    for (const v of assetClass.InvestmentVehicles ?? []) {
      const before = held.get(v.InvestmentVehicleLongName);
      held.set(v.InvestmentVehicleLongName, before
        ? { ...v, Units: before.Units + v.Units, CurrentValue: before.CurrentValue + v.CurrentValue }
        : v);
    }
  }
  let positions = null;
  if (held.size === 0 && funds.size > 0) {
    // Never every fund sold out for a report without its breakdown.
    problems.push("its report has no fund breakdown, so what it holds isn't known");
  } else {
    positions = [...held].map(([name, v]) => ({
      security: { name },
      quantity: fixed(v.Units, 4),
      price: v.CurrentPrice == null ? null : fixed(v.CurrentPrice, 4),
      value: fixed(v.CurrentValue, 2),
    }));
    // A fund bought earlier but no longer held: an explicit zero position.
    for (const f of funds) if (!held.has(f)) positions.push({ security: { name: f }, quantity: "0.0000", price: null, value: "0.00" });
    // From enrolment, the units bought less those sold are what it holds.
    if (start === enrolled) {
      const net = new Map();
      for (const r of rows) net.set(r.fund, (net.get(r.fund) ?? 0) + Math.sign(Number(r.amount) || 0) * Math.abs(Number(r.units) || 0));
      if (positions.some((p) => Math.abs((net.get(p.security.name) ?? 0) - Number(p.quantity)) > 0.0005)) {
        problems.push("the units held in a fund don't match the units bought and sold");
      }
    }
  }
  return { rows, positions, problems };
}

/** Import records of a plan's rows: each buy or sell and the cash with it. */
function records(plan, account, rows) {
  const seen = {};
  const short = String(plan.agreementId).replace(/[^A-Za-z0-9]/g, "").slice(-6);
  const once = (id) => {
    seen[id] = (seen[id] ?? 0) + 1;
    return seen[id] > 1 ? `${id}_${seen[id]}` : id;
  };
  const registered = TAX_TYPES[String(plan.EnglishShortName).toUpperCase()] ?? null;
  const transactions = [];
  const investments = [];
  for (const r of rows) {
    const value = Math.abs(cents(r.amount));
    // The ids content/canadalife.js gave them: settled values only.
    const id = once(`cl_${plan.EnglishShortName}_${short}_${r.date.replaceAll("-", "")}_${r.kind}_${slug(r.fund)}_${slug(r.sub)}_${value}_${Math.abs(Math.round(Number(r.units) * 10000))}`);
    const common = {
      date: r.date,
      account_id: account.account_id,
      currency: account.currency,
      status: "posted",
      institution_name: INSTITUTION,
      source: SOURCE,
      registered_type: registered,
    };
    const what = `${r.fund}${r.sub ? ` (${r.sub})` : ""}`;
    // A buy takes the plan's cash, a sell gives it back.
    investments.push({
      ...common,
      canonical_id: id,
      activity_type: r.kind,
      amount: ((r.kind === "buy" ? -value : value) / 100).toFixed(2),
      description: `${r.activity}: ${what}`,
      investment: { kind: r.kind, security: { name: r.fund }, quantity: fixed(r.units, 4), price: fixed(r.price, 4) },
    });
    // The employer pays Canada Life directly: the contribution comes into
    // the plan (a reversal goes back out), so its cash nets to zero. The
    // kinds content/canadalife.js gave, which Il Conto counts toward the
    // contribution caps, as AustralianSuper's `cash_contribution`.
    transactions.push({
      ...common,
      canonical_id: `${id}_cash`,
      activity_type: r.kind === "buy" ? "cash_contribution" : "cash_withdrawal",
      amount: ((r.kind === "buy" ? value : -value) / 100).toFixed(2),
      description: `${r.kind === "buy" ? "Contribution to" : "Contribution reversed from"} ${what}`,
    });
  }
  return { transactions, investments };
}

defineAdapter(async (ctx) => {
  let session = await ctx.page.run(auraSession, SESSION_WAIT_MS);
  // Nothing came: the portfolio opened in the tab, whose app sends its requests as it loads.
  if (session === null && ctx.extension !== undefined) {
    const page = await ctx.page.navigate(PLANS_PAGE);
    ctx.log("opened your portfolio in Canada Life, as its page sent nothing to read the session from");
    if (new URL(page.url).origin !== new URL(AURA).origin || page.status === 401 || page.status === 403) {
      ctx.status("signed_out", { reason: "Canada Life wants you to sign in" });
      return;
    }
    session = await ctx.page.run(auraSession, SESSION_WAIT_MS);
  }
  if (session === null) {
    ctx.status("signed_out", { reason: "the Canada Life page sent no request to join while the run went on: open any page of the site, then run it again" });
    return;
  }
  const aura = { ...session, calls: 0 };
  const today = new Date().toISOString().slice(0, 10);
  try {
    const basic = await apex(ctx, aura, "getBasicUserData", {});
    const adminSystemId = basic?.targetAgreementMap?.adminSystemId;
    if (!adminSystemId) throw new SignedOut("Canada Life answered without the member's plans");
    const data = await apex(ctx, aura, "getPlanSelectionScreenData", { adminSystemId, language: "en" });
    const plans = (data?.plansList ?? []).filter((p) => p.StatusCode === "A");
    const accounts = plans.map((p) => ({
      account_id: p.agreementId,
      institution_name: INSTITUTION,
      source: SOURCE,
      name: `${p.EnglishShortName}: ${title(p.LongNameEnglish)}`,
      currency: "CAD",
      kind: "investment",
    }));
    await ctx.output.accounts(accounts);
    for (const [done, plan] of plans.entries()) {
      const account = accounts[done];
      ctx.progress({ done, total: plans.length });
      let read;
      try {
        read = await readPlan(ctx, aura, plan, today);
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const out = records(plan, account, read.rows);
      if (out.investments.length > 0) await ctx.output.investments(out.investments);
      if (out.transactions.length > 0) await ctx.output.transactions(out.transactions);
      if (read.positions !== null) {
        await ctx.output.balances({
          institution_name: INSTITUTION,
          account_id: account.account_id,
          source: SOURCE,
          date: today,
          amount: "0.00",
          currency: account.currency,
          positions: read.positions,
        });
      }
      ctx.log(`${account.name}: ${read.rows.length} activities`);
      if (read.problems.length > 0) ctx.accountFailed(account.account_id, read.problems.join("; "));
    }
    ctx.progress({ done: plans.length, total: plans.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
