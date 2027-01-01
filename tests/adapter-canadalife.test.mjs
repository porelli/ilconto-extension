// SPDX-License-Identifier: AGPL-3.0-or-later
// The Canada Life adapter (adapters/canada-life, ADR-1003) beyond its
// synthetic run: the Aura session read from the app's own requests, the
// Apex calls, the reports' checks, and how it ends without a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, adapterAt, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'canada-life');
const CONTEXT = '{"mode":"PROD","fwuid":"cl.SYNTHETIC-fwuid-71c4e0"}';
const TOKEN = 'cl.SYNTHETIC-aura-token-4b8e92';
const aura = (value) => text(`while(1);\n${JSON.stringify({ actions: [{ state: 'SUCCESS', returnValue: { returnValue: value } }], events: [] })}`);
const PLANS = [
  { agreementId: 'a0XSYNTH000001', EnglishShortName: 'RRSP', LongNameEnglish: 'GROUP RRSP', StatusCode: 'A', EnrollmentDate: '2025-03-01' },
  { agreementId: 'a0XSYNTH000002', EnglishShortName: 'Pension', LongNameEnglish: 'OTHER PLAN', StatusCode: 'A' },
];
const act = (date, activity, fund, units, price, amount) => ({ Date: date, Activity: activity, InvestmentVehicleAndAccountLongName: fund, Units: units, InterestRateOrUnitPrice: price, Amount: amount });
const report = (opening, flows, total, activities, held) => ({
  activityReportMap: {
    success: true,
    data: {
      Summary: { Details: [...(opening === null ? [] : [{ Description: 'Value of this plan on a day', Value: opening }]), { Description: 'Contributions', Value: flows }, { Description: 'Change in market value', Value: 1 }], Total: total === null ? undefined : { Value: total } },
      Activities: activities,
      Breakdown: held === null ? undefined : { AssetClasses: [{ InvestmentVehicles: held.map(([name, units, value, price]) => ({ InvestmentVehicleLongName: name, Units: units, CurrentValue: value, CurrentPrice: price })) }] },
    },
  },
});

/** The Aura endpoint: `reports(params)` answers each plan's windows. */
function site(reports, overrides = {}) {
  return (method, url, body) => {
    if (method !== 'POST' || url.pathname !== '/s/sfsites/aura' || !url.search.includes('ApexAction')) return undefined;
    const form = new URLSearchParams(body);
    const [action] = JSON.parse(form.get('message')).actions;
    const { method: name, params } = action.params;
    if (overrides[name]) return overrides[name](params, form);
    if (name === 'getBasicUserData') return aura({ targetAgreementMap: { adminSystemId: 'SYNTH-ADMIN-01' } });
    if (name === 'getPlanSelectionScreenData') return aura({ plansList: PLANS });
    return aura(reports(params));
  };
}

test("the Apex calls carry the app's context and token, read from its own request", async () => {
  const forms = [];
  await runAdapter(DIR, { answer: (m, url, body) => { if (url.search.includes('ApexAction')) forms.push({ url, form: new URLSearchParams(body) }); } });
  const [first, second] = forms;
  assert.equal(first.form.get('aura.context'), '{"mode":"PROD","fwuid":"cl.SYNTHETIC-fwuid-71c4e0","app":"siteforce:communityApp","loaded":{}}');
  assert.equal(first.form.get('aura.token'), TOKEN);
  assert.equal(first.form.get('aura.pageURI'), '/s/');
  assert.equal(first.url.search, '?r=901&aura.ApexAction.execute=1');
  assert.equal(second.url.search, '?r=902&aura.ApexAction.execute=1');
  const message = JSON.parse(second.form.get('message'));
  assert.deepEqual(message.actions[0].params, { namespace: '', classname: 'MclawGrsaActivityPlansController', method: 'getPlanSelectionScreenData', params: { adminSystemId: 'SYNTH-ADMIN-01', language: 'en' }, cacheable: false, isContinuation: false });
});

test('the session from requests whose bodies are form objects, after ones without it', async () => {
  const pageSource = `
    var sent = 0;
    setInterval(function () {
      sent += 1;
      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/s/sfsites/aura?r=1&poll=1');
      if (sent === 1) xhr.send(null);
      else if (sent === 2) xhr.send('message=%7B%7D');
      else xhr.send(new URLSearchParams({ 'aura.context': '${CONTEXT}', 'aura.token': 'cl.SYNTHETIC-object-token-11' }));
    }, 20);`;
  const forms = [];
  const run = await runAdapter(DIR, { pageSource, answer: (m, url, body) => { if (url.search.includes('ApexAction')) forms.push(new URLSearchParams(body)); } });
  assert.equal(run.result.outcome, 'complete');
  assert.equal(forms[0].get('aura.token'), 'cl.SYNTHETIC-object-token-11');
});

test('a page that sends no Aura request while the run waits: it asks to open the site', async () => {
  // The page's clock runs fast, so the wait ends at once.
  const report = await runAdapter(DIR, { pageSource: 'var t = Date.now(); Date.now = function () { t += 20000; return t; };' });
  assert.equal(report.result.outcome, 'signed_out');
  assert.match(report.result.reason, /open any page of the site/);
  assert.deepEqual(report.requests, []);
});

/** The synthetic portfolio's own script: its load's Aura calls (the operator's trace of 2026-12-31). */
const PORTFOLIO_JS = fs.readFileSync(path.join(DIR, 'pages', 'portfolio.js'), 'utf8');
const PORTFOLIO = 'https://my.canadalife.com/s/savings/your-portfolio';

/**
 * A page left idle (its clock runs fast, so the wait ends at once) but on
 * `path`, where the synthetic portfolio's script sends its calls as it loads.
 */
const idleBut = (path) => `
  if (location.pathname !== '${path}') {
    var t = Date.now(); Date.now = function () { t += 20000; return t; };
  } else {
    ${PORTFOLIO_JS}
  }`;

test("a page that sends nothing while the run waits, in the extension: its portfolio opened in the run's tab, whose load's own calls give the session (ADR-1002 decision 43)", async () => {
  const waits = [];
  const extension = { wait: async (ms) => waits.push(ms) };
  const forms = [];
  const report = await runAdapter(DIR, { extension, pageSource: idleBut('/s/savings/your-portfolio'), answer: (m, url, body) => { if (Number(url.searchParams.get('r')) > 900) forms.push(new URLSearchParams(body)); } });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.requests.filter((r) => r.navigation).map((r) => r.url), [PORTFOLIO]);
  assert.ok(report.logs.includes('opened your portfolio in Canada Life, as its page sent nothing to read the session from'));
  assert.deepEqual([forms[0].get('aura.token'), forms[0].get('aura.pageURI')], [TOKEN, '/s/savings/your-portfolio']);
  // The page's own calls went through the guard, as Firefox's holds them: declared, never blocked.
  const own = report.requests.filter((r) => r.method === 'POST' && Number(new URL(r.url).searchParams.get('r')) < 900);
  assert.ok(own.length >= 1);
  assert.deepEqual(own.filter((r) => r.blocked), []);
  const actions = adapterAt(DIR).raw.writes[0].aura_actions;
  for (const a of ['apex://MclawGetSavingsPortfolioController/ACTION$getSavingsPortfolio', 'apex://MclawSavingsController/ACTION$getMember']) assert.ok(actions.includes(a), a);
  // Its load sending nothing either: asked to open a page, as before.
  const idle = await runAdapter(DIR, { extension, pageSource: idleBut('/s/nowhere') });
  assert.equal(idle.result.outcome, 'signed_out');
  assert.match(idle.result.reason, /open any page of the site/);
  // Sent to Canada Life's signed-out landing or its Auth0 sign-in (secureme.canadalife.com/authorize, the operator's, 2026-12-31), or refused: signed out.
  const html = (url) => ({ status: 200, type: 'text/html', body: Buffer.from('<html></html>'), url });
  for (const answer of [html('https://www.canadalife.com/sign-in.html'), html('https://secureme.canadalife.com/u/login?SYNTHETIC=1'), html('https://secureme.canadalife.com/authorize?SYNTHETIC=1'), { status: 403, type: 'text/html', body: Buffer.from('') }]) {
    const out = await runAdapter(DIR, { extension, pageSource: idleBut('/s/nowhere'), answer: (m, url, body, headers, navigation) => (navigation ? answer : undefined) });
    assert.deepEqual([out.result.outcome, out.result.reason], ['signed_out', 'Canada Life wants you to sign in']);
    assert.deepEqual(out.outputs, {});
  }
  assert.deepEqual(waits, []);
});

test("Canada Life's signed-out landing is on www.canadalife.com, no host of the adapter's: none of its pages is the adapter's", () => {
  const { raw } = adapterAt(DIR);
  const hosts = raw.hosts.map((h) => h.host);
  assert.deepEqual(hosts, ['my.canadalife.com']);
  assert.equal(new URL(raw.sign_in_url).hostname, 'my.canadalife.com');
  assert.equal(raw.version, '1.2.2');
});

test('signed out: a sign-in page, an invalid session event, no plans for the member', async () => {
  const cases = [
    { getBasicUserData: () => text('<!doctype html><title>Sign in</title>', 200, 'text/html') },
    { getBasicUserData: () => text(`/*ERROR*/${JSON.stringify({ events: [{ descriptor: 'markup://aura:invalidSession' }] })}`) },
    { getBasicUserData: () => text(JSON.stringify({ events: [{ name: 'clientOutOfSync' }], actions: [] })) },
    { getBasicUserData: () => aura({}) },
    { getActivityReportByPlanCode: () => text('<html></html>', 200, 'text/html') },
  ];
  for (const overrides of cases) {
    const run = await runAdapter(DIR, { answer: site(() => ({}), overrides) });
    assert.equal(run.result.outcome, 'signed_out', JSON.stringify(Object.keys(overrides)));
  }
});

test('an Apex action that fails fails the run, a missing report that plan only', async () => {
  const failed = await runAdapter(DIR, { answer: site(() => ({}), { getPlanSelectionScreenData: () => text(JSON.stringify({ actions: [{ state: 'ERROR' }] })) }) });
  assert.equal(failed.result.outcome, 'failed');
  assert.match(failed.result.reason, /getPlanSelectionScreenData answered ERROR/);
  const nothing = await runAdapter(DIR, { answer: site(() => ({}), { getPlanSelectionScreenData: () => text(JSON.stringify({})) }) });
  assert.match(nothing.result.reason, /answered nothing/);
  const missing = await runAdapter(DIR, { answer: site((p) => (p.agreementId === 'a0XSYNTH000001' ? { activityReportMap: { success: false } } : report(null, 0, 0, [], []))) });
  assert.equal(missing.result.outcome, 'partial');
  assert.deepEqual(missing.result.accounts, [{ account_id: 'a0XSYNTH000001', reason: 'its activity report from 2026-10-01 to 2026-11-20 is unavailable' }]);
});

test('from enrolment: a window a year, each opening at the last one\'s closing, units held matching those bought and sold', async () => {
  const windows = [];
  const run = await runAdapter(DIR, {
    since: undefined,
    answer: site((p) => {
      windows.push([p.agreementId.slice(-1), p.startDate, p.endDate]);
      if (p.agreementId.endsWith('2')) return report(null, 0, null, [], []);
      if (p.startDate === '2025-03-01') return report(0, 100, 100, [act('2025-04-01', 'New Contribution', 'Fund A-Employee', 10, 10, 100)], [['Fund A', 10, 100, 10]]);
      return report(100, -10, 95, [act('2026-04-01', 'New Contribution (Reversed)', 'Fund A-Employee', -1, 10, -10)], [['Fund A', 8, 80, 10], ['Fund B', 1, 15, null]]);
    }),
  });
  assert.deepEqual(windows, [['1', '2025-03-01', '2026-02-28'], ['1', '2026-03-01', '2026-11-20'], ['2', '2000-01-01', '2000-12-31'], ...windows.slice(3)]);
  assert.equal(windows.filter((w) => w[0] === '2').length, 27);
  assert.deepEqual(run.result.accounts, [{ account_id: 'a0XSYNTH000001', reason: "the units held in a fund don't match the units bought and sold" }]);
  const balance = run.outputs.balances.find((b) => b.account_id === 'a0XSYNTH000001');
  assert.deepEqual(balance.positions, [
    { security: { name: 'Fund A' }, quantity: '8.0000', price: '10.0000', value: '80.00' },
    { security: { name: 'Fund B' }, quantity: '1.0000', price: null, value: '15.00' },
  ]);
  assert.deepEqual(run.outputs.accounts.map((a) => a.name), ['RRSP: Group Rrsp', 'Pension: Other Plan']);
  const pension = run.outputs.transactions.filter((t) => t.account_id === 'a0XSYNTH000002');
  assert.deepEqual(pension, []);
  const [sell] = run.outputs.investments.filter((t) => t.activity_type === 'sell');
  assert.equal(sell.registered_type, 'ca.rrsp');
  assert.equal(run.outputs.investments.find((t) => t.account_id === 'a0XSYNTH000001').canonical_id, 'cl_RRSP_000001_20250401_buy_Fund-A_Employee_10000_100000');
});

test("the reports' checks: activities against the summary, the first window's opening, kinds it doesn't know, a breakdown missing", async () => {
  const run = await runAdapter(DIR, {
    since: undefined,
    answer: site((p) => {
      if (p.agreementId.endsWith('2')) return report(null, 0, null, p.startDate === '2000-01-01' ? [act('2000-06-01', 'New Contribution', 'Fund C', 1, 1, 1)] : [], null);
      if (p.startDate === '2025-03-01') return report(5, 100, 100, [act('2025-04-01', 'Transfer In', 'Fund A-X', 1, 1, 1), act('2025-04-02', 'New Contribution', 'Fund A-X', 1, 50, 50)], []);
      return report(100, 0, 100, [], [['Fund D', 1, 1, 1]]);
    }),
  });
  assert.deepEqual(run.result.accounts.map((a) => a.reason), [
    "its activities from 2025-03-01 to 2026-02-28 don't match the report's summary; some may be missing; its report for 2025-03-01 doesn't open at the last one's closing value; an activity of a kind it doesn't know (Transfer In), left out; the units held in a fund don't match the units bought and sold",
    "its activities from 2000-01-01 to 2000-12-31 don't match the report's summary; some may be missing; its report has no fund breakdown, so what it holds isn't known",
  ]);
  const rrsp = run.outputs.balances.find((b) => b.account_id === 'a0XSYNTH000001');
  assert.deepEqual(rrsp.positions.map((p) => [p.security.name, p.quantity]), [['Fund D', '1.0000'], ['Fund A', '0.0000']]);
  assert.equal(run.outputs.balances.some((b) => b.account_id === 'a0XSYNTH000002'), false);
  const fundC = run.outputs.transactions.find((t) => t.account_id === 'a0XSYNTH000002');
  assert.equal(fundC.description, 'Contribution to Fund C');
  assert.equal(fundC.registered_type, null);
});

test('repeated rows keep their ids apart; a plan list of none', async () => {
  const twice = act('2026-10-02', 'New Contribution', 'Fund A-X', 1, 10, 10);
  const run = await runAdapter(DIR, { answer: site(() => report(null, 20, null, [twice, twice], [['Fund A', 2, 20, 10]])) });
  const ids = run.outputs.investments.filter((t) => t.account_id === 'a0XSYNTH000001').map((t) => t.canonical_id);
  assert.equal(ids[1], `${ids[0]}_2`);
  const none = await runAdapter(DIR, { answer: site(() => ({}), { getPlanSelectionScreenData: () => aura({}) }) });
  assert.deepEqual(none.outputs.accounts, []);
});

test("a contribution still awaiting investment is left out, said in the log, and the plan isn't partial", async () => {
  // The site's label as it came (two spaces), and one spaced otherwise: no units until invested.
  const pending = [act('2026-11-18', 'New contribution  - awaiting investment', 'Fund A-Employer', 0, 0, 40), act('2026-11-19', ' New Contribution -  Awaiting Investment ', 'Fund A-Member', 0, 0, 10)];
  const run = await runAdapter(DIR, {
    since: '2026-11-01',
    answer: site((p) => p.agreementId.endsWith('1') ? report(100, 60, 160, [act('2026-11-07', 'New Contribution', 'Fund A-Employer', 1, 10, 10), ...pending], [['Fund A', 50, 160, 3.2]]) : report(100, 0, 100, [], [['Fund A', 50, 160, 3.2]])),
  });
  assert.equal(run.result.outcome, 'complete', JSON.stringify(run.result));
  assert.deepEqual(run.outputs.investments.filter((t) => t.account_id === 'a0XSYNTH000001').map((t) => t.date), ['2026-11-07']);
  assert.deepEqual(run.outputs.transactions.filter((t) => t.account_id === 'a0XSYNTH000001').map((t) => t.date), ['2026-11-07']);
  assert.deepEqual(run.logs.filter((l) => l.includes('awaiting investment')), [
    "RRSP: left out a contribution of 2026-11-18 still awaiting investment: it is sent once it's invested",
    "RRSP: left out a contribution of 2026-11-19 still awaiting investment: it is sent once it's invested",
  ]);
});
