// SPDX-License-Identifier: AGPL-3.0-or-later
// The Canada Life benefits adapter (adapters/canada-life-benefits, Il Conto's
// ADR-1393) beyond its synthetic run: the Aura session read from the claims
// site's own requests, the namespace either way, the three Apex reads and
// nothing else, what never leaves the page (names, drugs, remarks, the plan's
// numbers), each claim checked as Il Conto checks it, the list's pages
// (offsets of 15, `{}` past the end), a claim as its payment and day with its
// rows merged, the run's first day, the in-progress list best-effort, and how
// it ends without a session (in its own words, within the page bridge's
// limit) or when the site changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, adapterAt, runAdapter, runtime, text } from './helpers/harness-x3b.mjs';
import { load } from './helpers/runner.mjs';

const DIR = path.join(ADAPTERS, 'canada-life-benefits');
const TOKEN = 'clb.SYNTHETIC-aura-token-7d1f30';
const aura = (value) => text(`while(1);\n${JSON.stringify({ actions: [{ state: 'SUCCESS', returnValue: { returnValue: value } }], events: [] })}`);
const failing = () => text(JSON.stringify({ actions: [{ state: 'ERROR', error: [{ message: 'SYNTHETIC apex error' }] }] }));
const POLICY = { certificateNumber: 'SYNTH-CERT-9', policyNumber: 'SYNTH-POL-9', divisionNumber: 'SYNTH-DIV-9', id: 'a1BSYNTH9' };
const claim = (over = {}) => ({
  uniqueIndex: 'SYN-T-1', benefitCode: 'PARAMED', benefitDescription: 'Massage therapy', name: 'Synthetic Clinic', status: 'Processed',
  patientsName: 'SYNTHETIC PATIENT', relationToCustomer: 'Member', relationToCustomerCode: '6', serviceDate: '2026-11-03', processeddate: '2026-11-08',
  totalSubmittedAmount: 100, totalEligibleAmount: 100, totalDeductibleAmount: 0, totalPaid: 80, totalPaidToPatient: 80,
  paidToRelationCode: '6', paymentMethodCode: 'DD', paymentNumber: '7001', paymentStatusCode: 'PAID',
  services: [{ date: '2026-11-03', submittedAmount: 100, eligibleAmount: 100, deductibleAmount: 0, paid: 80 }],
  ...over,
});
/** The claims a page's rows hold: their payments and days, as the list's `count` counts them. */
const keysOf = (rows) => new Set(rows.map((r) => `${r.uniqueIndex}|${r.serviceDate}`)).size;

/**
 * The claims site's Aura endpoint: each Apex method's answer, of its params
 * and the form sent. `processed(params)` answers the list's value, or its
 * rows: all on the first page, `{}` past it.
 */
function site({ policies = [POLICY], processed = () => [claim()], pending = () => [], overrides = {}, calls = [] } = {}) {
  return (method, url, body) => {
    if (method !== 'POST' || url.pathname !== '/identity/s/sfsites/aura' || !url.search.includes('ApexAction')) return undefined;
    const form = new URLSearchParams(body);
    const [action] = JSON.parse(form.get('message')).actions;
    calls.push(action.params);
    const { method: name, params } = action.params;
    if (overrides[name]) return overrides[name](params, form);
    if (name === 'getPoliciesDetails') return aura({ count: policies.length, policies });
    if (name === 'getProcesseedClaimList') {
      const rows = processed(params);
      if (!Array.isArray(rows)) return aura(rows);
      return aura(params.offset === 0 ? { totalCount: keysOf(rows), count: keysOf(rows), tableResponse: rows } : {});
    }
    return aura(pending(params));
  };
}
const run = (options) => runAdapter(DIR, options);
const claimsOf = (report) => report.outputs.claims || [];

test('its manifest: claims only, the three Apex reads and the route check on the claims site, by the pinned read-only rules, in the person\'s tab', () => {
  const a = adapterAt(DIR);
  const manifest = runtime.readManifest(a.raw);
  assert.deepEqual(manifest.outputs, ['claims']);
  assert.deepEqual(a.raw.writes.map((w) => [w.method, w.url]), [['POST', 'https://my.canadalife.com/identity/s/sfsites/aura']]);
  // Its three reads, and getUserFlag, the claim history's own read as it loads (the operator's trace of 2026-12-31), which it never calls.
  assert.deepEqual(a.raw.writes[0].aura_actions.filter((n) => n.startsWith('apex://')), ['getPoliciesDetails', 'getProcesseedClaimList', 'getInProgressClaimList', 'getUserFlag'].map((m) => `apex://MclawClaimHistoryController/ACTION$${m}`));
  assert.doesNotMatch(a.source, /"getUserFlag"/);
  assert.equal(a.raw.version, '1.1.1');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIR, 'extension.json'), 'utf8')), { run_in: 'own_tab' });
  // The calls it must never make, by the narrowed write: the claim statements and the page's own writes.
  const rules = { hosts: manifest.hosts, writes: runtime.writeRules(manifest) };
  const body = (method, namespace) => `message=${encodeURIComponent(JSON.stringify({ actions: [{ descriptor: 'aura://ApexActionController/ACTION$execute', params: { ...namespace, classname: 'MclawClaimHistoryController', method, params: {} } }] }))}`;
  for (const method of ['retrieveProcessedClaimDocs', 'SavePDFTransactionData', 'deletePDFDataByTransaction']) {
    assert.throws(() => runtime.checkRequest(rules, 'POST', 'https://my.canadalife.com/identity/s/sfsites/aura?r=1', {}, body(method, { namespace: '' })), { code: 'action_not_declared' }, method);
  }
  // Its own reads, with an empty namespace or none.
  for (const namespace of [{ namespace: '' }, {}, { namespace: null }]) {
    runtime.checkRequest(rules, 'POST', 'https://my.canadalife.com/identity/s/sfsites/aura?r=1', {}, body('getPoliciesDetails', namespace));
  }
  // A namespace it doesn't name is another call.
  assert.throws(() => runtime.checkRequest(rules, 'POST', 'https://my.canadalife.com/identity/s/sfsites/aura?r=1', {}, body('getPoliciesDetails', { namespace: 'mclaw' })), { code: 'action_not_declared' });
});

test("the Apex calls carry the claims site's context, page and token, read from its own request; nothing it must never send leaves the page", async () => {
  const forms = [];
  const report = await run({ answer: (m, url, body) => { if (url.search.includes('ApexAction')) forms.push({ url, form: new URLSearchParams(body) }); } });
  assert.equal(report.result.outcome, 'complete');
  const [first, second] = forms;
  assert.equal(first.url.pathname, '/identity/s/sfsites/aura');
  assert.equal(first.form.get('aura.token'), TOKEN);
  assert.equal(first.form.get('aura.pageURI'), '/identity/s/benefits/claim-history');
  assert.match(first.form.get('aura.context'), /clb\.SYNTHETIC-fwuid-9a20c7/);
  assert.deepEqual(JSON.parse(second.form.get('message')).actions[0].params, {
    namespace: '', classname: 'MclawClaimHistoryController', method: 'getProcesseedClaimList', cacheable: false, isContinuation: false,
    params: { policyId: 'a1BSYNTH0000001', offset: 0 },
  });
  // Only the controller's three reads: the first plan's list in two pages, the second plan's empty (`{}`).
  const actions = forms.map((f) => JSON.parse(f.form.get('message')).actions[0].params);
  assert.deepEqual(actions.map((p) => [p.method, p.params.offset]), [
    ['getPoliciesDetails', undefined], ['getProcesseedClaimList', 0], ['getProcesseedClaimList', 15], ['getInProgressClaimList', 0],
    ['getProcesseedClaimList', 0], ['getInProgressClaimList', 0],
  ]);
  assert.deepEqual(report.logs.filter((l) => /claims read|in progress didn't|several rows/.test(l)), [
    'plan 1: 6 claims read, 1 from before 2026-09-01 left out, 5 sent (3 processed, 1 refused, 1 in progress)',
    "plan 1: 1 claims of several rows, the claim's totals read once of each",
    "plan 2: its claims in progress didn't read (Canada Life refused its call getInProgressClaimList, which may have changed), left out",
    'plan 2: 0 claims read, 0 from before 2026-09-01 left out, 0 sent (0 processed, 0 refused, 0 in progress)',
  ]);
  // Two claims one payment paid: the same payment number, for Il Conto to link one deposit to both.
  assert.deepEqual(claimsOf(report).filter((c) => c.payment_number === '7001000101').map((c) => c.canonical_id), ['7001000101-2026-11-08-SYN|2026-11-03', '7001000101-2026-11-08-SYN|2026-11-05']);
  const told = JSON.stringify({ outputs: report.outputs, logs: report.logs, progress: report.progress, result: report.result });
  for (const never of ['SYNTHETIC PATIENT', 'SYNTHETIC RELATION', 'SYNTHETIC PAYEE', 'SYNTHETIC DRUG', 'SYNTH-DIN', 'SYNTHETIC REMARK', 'SYNTHETIC SERVICE', 'SYN-CONF', 'SYNTH-CERT', 'SYNTH-POL', 'SYNTH-DIV', 'SYNTH-VALUE', 'a1BSYNTH']) {
    assert.ok(!told.includes(never), `${never} is in what it reports`);
  }
  // The in-progress list's fields it doesn't know: their names logged, never their values.
  assert.ok(report.logs.includes('plan 1: 2 fields of its claims in progress left out: claimSource, submittedOn'));
  assert.ok(!told.includes('SYNTHETIC-ONLINE'));
});

test("the page's own calls of the controller: their namespace followed, the names of their params logged, a namespace it doesn't name refused", async () => {
  const call = (params) => JSON.stringify({ actions: [{ descriptor: 'aura://ApexActionController/ACTION$execute', params }] });
  const page = (message, extra = '') => `
    setInterval(function () {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', 'https://my.canadalife.com/identity/s/sfsites/aura?r=1');
      ${extra}
      xhr.send(new URLSearchParams({ message: ${JSON.stringify(message)}, 'aura.context': '{}', 'aura.token': 'clb.SYNTHETIC-own-call-token-5' }));
    }, 20);`;
  const calls = [];
  const without = await run({
    pageSource: page(call({ classname: 'MclawClaimHistoryController', method: 'getProcesseedClaimList', params: { filter: '{"policy":"x","from":"y"}', page: 2, sorted: { by: 'date' }, odd: 'not json', list: [1] } })),
    answer: site({ calls }),
  });
  assert.equal(without.result.outcome, 'complete');
  assert.ok(calls.every((p) => !('namespace' in p)), 'sent without a namespace, as the app does');
  assert.deepEqual(without.logs[0], "the page's own getProcesseedClaimList sent filter{from,policy}, list, odd, page, sorted{by}");
  // The page's URI from where it is, when its requests don't say.
  const sent = [];
  await run({ pageSource: page(call({ namespace: '', classname: 'MclawClaimHistoryController', method: 'getPoliciesDetails' })), answer: (m, url, body) => { if (url.search.includes('ApexAction')) sent.push(new URLSearchParams(body)); } });
  assert.equal(sent[0].get('aura.pageURI'), '/identity/s/');
  assert.deepEqual(JSON.parse(sent[0].get('message')).actions[0].params.namespace, '');
  const named = await run({ pageSource: page(call({ namespace: 'mclaw', classname: 'MclawClaimHistoryController', method: 'getPoliciesDetails', params: {} })) });
  assert.equal(named.result.outcome, 'site_changed');
  assert.match(named.result.reason, /namespace mclaw, which this site script doesn't name/);
  assert.deepEqual(named.logs, ["the page's own getPoliciesDetails sent no params"]);
  assert.deepEqual(named.requests.filter((r) => r.url.includes('ApexAction')), []);
  // Another controller's calls, a message that isn't one, another site's endpoint, and a message whose actions don't read:
  // the app's requests go on, and the session comes from the claims site's next one.
  const other = await run({
    pageSource: `
      var n = 0;
      setInterval(function () {
        n += 1;
        var xhr = new XMLHttpRequest();
        var body = n === 1 ? 'message=%7B%7D&aura.context=a&aura.token=clb.SYNTHETIC-wrong-site-1' : n === 2 ? 'message=nope&aura.context=a' : n === 3 ? 'message=' + encodeURIComponent('{"actions":5}') + '&aura.context=a' : 'message=' + encodeURIComponent(${JSON.stringify(call({ classname: 'OtherController', method: 'x' }))}) + '&aura.context=a&aura.token=clb.SYNTHETIC-own-call-token-6';
        xhr.open('POST', n === 1 ? '/s/sfsites/aura?r=1' : '/identity/s/sfsites/aura?r=1');
        xhr.send(n === 5 ? null : body);
      }, 20);`,
    answer: site(),
  });
  assert.equal(other.result.outcome, 'complete');
  assert.deepEqual(other.logs.filter((l) => l.startsWith("the page's own")), []);
});

test('a page that sends no Aura request while the run waits: it asks, in the run\'s line, to act on the page, and ends in its own words', async () => {
  // The page's clock runs fast, so the wait ends at once.
  const report = await run({ pageSource: 'var t = Date.now(); Date.now = function () { t += 20000; return t; };' });
  assert.deepEqual(report.progress[0], { message: 'Press Next page, or open your claim history again, in this tab now', needs_you: 'you' });
  assert.equal(report.result.outcome, 'signed_out');
  assert.match(report.result.reason, /press Next page, or open your claim history again, in your Canada Life tab/);
  assert.deepEqual(report.requests, []);
  // The page bridge's own error (its code failing, or not answering) never takes the adapter's words' place.
  const broken = await run({ pageSource: 'XMLHttpRequest = undefined;' });
  assert.equal(broken.result.outcome, 'signed_out');
  assert.match(broken.result.reason, /press Next page/);
  assert.match(broken.logs[0], /^the page's code ended without the session: /);
});

test("its waits for the session stay well under the page bridge's limit, so the bridge never answers first", () => {
  const { PAGE_MS } = load('runner/agent.js');
  const { source } = adapterAt(DIR);
  assert.equal(PAGE_MS, 60_000);
  for (const name of ['QUICK_WAIT_MS', 'LOAD_WAIT_MS', 'SESSION_WAIT_MS']) {
    const wait = Number(new RegExp(`const ${name} = (\\d+);`).exec(source)[1]);
    assert.ok(wait + 15_000 <= PAGE_MS, `${name} ${wait} against PAGE_MS ${PAGE_MS}`);
    assert.match(source, new RegExp(`sessionWithin\\(ctx, ${name}\\)`), name);
  }
  // The page code's own deadline is that wait: what the adapter passes to it.
  assert.match(source, /ctx\.page\.run\(claimsSession, waitMs, /);
});

/** The synthetic claim history's own script: its load's Aura calls (the operator's trace of 2026-12-31). */
const CLAIM_HISTORY_JS = fs.readFileSync(path.join(DIR, 'pages', 'claim-history.js'), 'utf8');
const CLAIM_HISTORY = 'https://my.canadalife.com/identity/s/benefits/claim-history';

/**
 * A claims page left idle (its clock runs fast there, so each wait ends at
 * once) but on `path`, where the synthetic claim history's script sends its
 * calls as it loads.
 */
const idleBut = (path) => `
  if (location.pathname !== '${path}') {
    var t = Date.now(); Date.now = function () { t += 20000; return t; };
  } else {
    ${CLAIM_HISTORY_JS}
  }`;

test("in the extension, a tab that sends nothing at once: the claim history opened in it, whose load's own calls give the session, the person asked only when it sent nothing (ADR-1002 decision 43)", async () => {
  const extension = { wait: async () => {} };
  const report = await run({ extension, pageSource: idleBut('/identity/s/benefits/claim-history'), answer: site() });
  assert.equal(report.result.outcome, 'complete');
  assert.equal(claimsOf(report).length, 1);
  assert.deepEqual(report.requests.filter((r) => r.navigation).map((r) => r.url), [CLAIM_HISTORY]);
  assert.ok(report.logs.includes('opened your claim history in Canada Life, as its page sent nothing to read the session from'));
  assert.ok(!report.progress.some((p) => p.needs_you), 'nothing asked of the person');
  // The page's own calls, on the claims site's endpoint, went through the guard as Firefox's holds them.
  const own = report.requests.filter((r) => r.method === 'POST' && Number(new URL(r.url).searchParams.get('r')) < 900);
  assert.ok(own.length >= 1);
  assert.deepEqual(own.filter((r) => r.blocked || new URL(r.url).pathname !== '/identity/s/sfsites/aura'), []);
  // A tab whose page sends at once: nothing opened.
  const busy = await run({ extension, answer: site() });
  assert.deepEqual(busy.requests.filter((r) => r.navigation), []);
  // Its load sending nothing either: the person asked, then signed out as before.
  const idle = await run({ extension, pageSource: idleBut('/identity/s/nowhere') });
  assert.ok(idle.progress.some((p) => p.needs_you === 'you' && /Press Next page/.test(p.message)));
  assert.equal(idle.result.outcome, 'signed_out');
  assert.match(idle.result.reason, /the Canada Life page sent nothing while the run waited/);
  // Sent to Canada Life's signed-out landing or its Auth0 sign-in (secureme.canadalife.com/authorize, the operator's, 2026-12-31), or refused: signed out.
  const landing = (url) => ({ ...text('<html></html>', 200, 'text/html'), url });
  for (const answer of [landing('https://www.canadalife.com/sign-in.html'), landing('https://secureme.canadalife.com/u/login?SYNTHETIC=1'), landing('https://secureme.canadalife.com/authorize?SYNTHETIC=1'), text('', 401, 'text/html')]) {
    const out = await run({ extension, pageSource: idleBut('/identity/s/nowhere'), answer: (m, url, body, headers, navigation) => (navigation ? answer : undefined) });
    assert.deepEqual([out.result.outcome, out.result.reason], ['signed_out', 'Canada Life wants you to sign in']);
    assert.ok(!out.progress.some((p) => p.needs_you), 'signed out, not asked to act on the page');
  }
});

test("Canada Life's signed-out landing is on www.canadalife.com, no host of the adapter's: none of its pages is the adapter's", () => {
  const { raw } = adapterAt(DIR);
  assert.deepEqual(raw.hosts.map((h) => h.host), ['my.canadalife.com']);
  assert.equal(new URL(raw.sign_in_url).hostname, 'my.canadalife.com');
});

test('signed out, the site changed, or a call failing', async () => {
  const outcome = async (overrides) => (await run({ answer: site({ overrides }) })).result;
  assert.equal((await outcome({ getPoliciesDetails: () => text('<!doctype html><title>Sign in</title>', 200, 'text/html') })).outcome, 'signed_out');
  assert.equal((await outcome({ getPoliciesDetails: () => text(JSON.stringify({ events: [{ descriptor: 'markup://aura:invalidSession' }] })) })).outcome, 'signed_out');
  assert.equal((await outcome({ getPoliciesDetails: () => text(JSON.stringify({ events: [{ name: 'clientOutOfSync' }], actions: [] })) })).outcome, 'signed_out');
  assert.deepEqual(await outcome({ getPoliciesDetails: () => aura({ count: 0 }) }), { outcome: 'signed_out', reason: "Canada Life answered without the member's plans", accounts: [], refusals: [], counts: {} });
  const refused = await outcome({ getProcesseedClaimList: failing });
  assert.deepEqual([refused.outcome, refused.reason], ['site_changed', 'Canada Life refused its call getProcesseedClaimList, which may have changed']);
  const failed = await outcome({ getProcesseedClaimList: () => text(JSON.stringify({ actions: [] })) });
  assert.deepEqual([failed.outcome, failed.reason], ['failed', 'the adapter stopped: getProcesseedClaimList answered nothing']);
  const none = await run({ answer: site({ policies: [] }) });
  assert.deepEqual([none.result.outcome, none.outputs], ['complete', {}]);
});

test("a plan's claims page by page, offsets of 15, until the counts reach the total or a page is `{}`; a list that never ends stops", async () => {
  const offsets = [];
  const rows = (from, n) => Array.from({ length: n }, (_, i) => claim({ uniqueIndex: `P-${from + i}` }));
  // Two pages of two claims each (a row a claim here), their counts reaching the total.
  const paged = await run({
    since: undefined,
    answer: site({
      processed: (params) => {
        offsets.push(params.offset);
        return [{ totalCount: 4, count: 2, tableResponse: rows(0, 2) }, { totalCount: 4, count: 2, tableResponse: rows(2, 2) }][params.offset / 15] ?? {};
      },
    }),
  });
  assert.deepEqual(offsets, [0, 15]);
  assert.deepEqual(claimsOf(paged).map((c) => c.canonical_id), ['P-0|2026-11-03', 'P-1|2026-11-03', 'P-2|2026-11-03', 'P-3|2026-11-03']);
  // Without a first day, the whole history.
  assert.ok(paged.logs.includes('plan 1: 4 claims read, 4 sent (4 processed, 0 refused, 0 in progress)'));
  // A page `{}` before the total: the list ends there, said; one without a total reads on until `{}`.
  offsets.length = 0;
  const short = await run({ answer: site({ processed: (params) => { offsets.push(params.offset); return params.offset === 0 ? { totalCount: 3, count: 2, tableResponse: rows(0, 2) } : {}; } }) });
  assert.deepEqual([short.result.outcome, claimsOf(short).length, offsets], ['complete', 2, [0, 15]]);
  assert.ok(short.logs.includes('plan 1: its claims list ended at offset 15, with 2 of its 3 claims'));
  const untold = await run({ answer: site({ processed: (params) => (params.offset < 30 ? { tableResponse: rows(params.offset, 1) } : { tableResponse: [] }) }) });
  assert.deepEqual(claimsOf(untold).map((c) => c.canonical_id), ['P-0|2026-11-03', 'P-15|2026-11-03']);
  // A first page `{}`: a plan without claims, not a site that changed.
  const empty = await run({ answer: site({ processed: () => ({}) }) });
  assert.deepEqual([empty.result.outcome, empty.outputs], ['complete', {}]);
  // A page whose count isn't the claims its rows hold: said, and its count followed.
  const odd = await run({ answer: site({ processed: (params) => (params.offset === 0 ? { totalCount: 3, count: 3, tableResponse: rows(0, 2) } : {}) }) });
  assert.ok(odd.logs.includes('plan 1: the page at offset 0 has 2 claims by payment and day, 3 by its count'));
  let n = 0;
  const endless = await run({ answer: site({ processed: () => { n += 1; return { totalCount: 1000, count: 1, tableResponse: [claim({ uniqueIndex: `E-${n}` })] }; } }) });
  assert.deepEqual([endless.result.outcome, endless.result.reason, n], ['site_changed', "Canada Life's claims list went past 50 pages", 50]);
});

test('a claim is its payment and its day of service: its rows merged as its lines, one payment shared by several claims', async () => {
  const line = (date, submitted, paid) => ({ date, submittedAmount: submitted, eligibleAmount: submitted, deductibleAmount: 0, paid });
  const payment = '12345678-2026-11-08-SYN';
  const rows = [
    // Two rows of one claim, each repeating the claim's totals (as every claim of several rows does on the live
    // site); a row's own `paid` its line's only sometimes, never read.
    claim({ uniqueIndex: payment, serviceDate: '03 NOV 2026', totalSubmittedAmount: 90, totalEligibleAmount: 90, totalPaid: 60, totalPaidToPatient: 60, paid: 60, services: [line('03 NOV 2026', 60, 40)] }),
    claim({ uniqueIndex: payment, serviceDate: '03 NOV 2026', totalSubmittedAmount: 90, totalEligibleAmount: 90, totalPaid: 60, totalPaidToPatient: 60, paid: 20, processeddate: '09 NOV 2026', services: [line('03 NOV 2026', 30, 20)] }),
    // The same payment, another day: another claim.
    claim({ uniqueIndex: payment, serviceDate: '04 NOV 2026', totalSubmittedAmount: 50, totalEligibleAmount: 50, totalPaid: 50, totalPaidToPatient: 50, services: [line('04 NOV 2026', 50, 50)] }),
    // Rows whose claim's submitted total isn't its lines' sum (6 of the 9 live): the claim's, as it says, never summed over rows.
    claim({ uniqueIndex: 'N-1', serviceDate: '05 NOV 2026', totalSubmittedAmount: 25, totalEligibleAmount: 16, totalPaid: 16, totalPaidToPatient: 16, services: [line('05 NOV 2026', 10, 8)] }),
    claim({ uniqueIndex: 'N-1', serviceDate: '05 NOV 2026', totalSubmittedAmount: 25, totalEligibleAmount: 16, totalPaid: 16, totalPaidToPatient: 16, services: [line('05 NOV 2026', 10, 8)] }),
  ];
  const report = await run({ answer: site({ processed: () => ({ totalCount: 3, count: 3, tableResponse: rows }) }) });
  const [merged, other, unsummed] = claimsOf(report);
  assert.deepEqual([merged.canonical_id, merged.submitted, merged.paid, merged.paid_to_member, merged.processed_date, merged.lines.length, merged.payment_number], [`${payment}|2026-11-03`, '90.00', '60.00', '60.00', '2026-11-09', 2, '7001']);
  assert.deepEqual(merged.lines.map((l) => [l.submitted, l.paid]), [['60.00', '40.00'], ['30.00', '20.00']]);
  assert.deepEqual([other.canonical_id, other.submitted, other.payment_number], [`${payment}|2026-11-04`, '50.00', '7001']);
  assert.deepEqual([unsummed.submitted, unsummed.paid, unsummed.lines.length], ['25.00', '16.00', 2]);
  // Logged as what it is, nothing to warn of.
  assert.deepEqual(report.logs.filter((l) => l.includes('several rows')), ["plan 1: 2 claims of several rows, the claim's totals read once of each"]);
  // Rows of one claim whose totals differ (never seen live): the first row's, and said.
  const differ = await run({ answer: site({ processed: () => [claim({ uniqueIndex: 'X-1' }), claim({ uniqueIndex: 'X-1', totalPaid: 70, totalPaidToPatient: 70 })] }) });
  assert.deepEqual([claimsOf(differ)[0].paid, claimsOf(differ)[0].lines.length], ['80.00', 2]);
  assert.ok(differ.logs.includes("plan 1: 1 claims of several rows, the claim's totals read once of each; 1 whose rows' totals differ, the first row's taken"));
  // A claim without its totals: its lines' sums.
  const bare = await run({ answer: site({ processed: () => [claim({ uniqueIndex: 'L-1', totalSubmittedAmount: null, totalEligibleAmount: undefined, totalDeductibleAmount: undefined, totalPaid: null, totalPaidToPatient: null, services: [line('2026-11-03', 30, 20), line('2026-11-03', 10, 5)] })] }) });
  assert.deepEqual(['submitted', 'eligible', 'deductible', 'paid', 'paid_to'].map((k) => claimsOf(bare)[0][k]), ['40.00', '40.00', '0.00', '25.00', undefined]);
  // Without a payment number, the payment's index names it.
  const unnumbered = await run({ answer: site({ processed: () => [claim({ uniqueIndex: payment, paymentNumber: null })] }) });
  assert.equal(claimsOf(unnumbered)[0].payment_number, payment);
});

test("the run's first day: a claim served or decided since it is sent, an older one left out and counted", async () => {
  const rows = [
    claim({ uniqueIndex: 'D-1', serviceDate: '2026-08-20', processeddate: '2026-08-25', services: [{ date: '2026-08-20', submittedAmount: 10, paid: 8 }] }),
    claim({ uniqueIndex: 'D-2', serviceDate: '2026-08-28', processeddate: '2026-09-02', services: [{ date: '2026-08-28', submittedAmount: 10, paid: 8 }] }),
    claim({ uniqueIndex: 'D-3', serviceDate: '2026-09-01', processeddate: '2026-09-04', services: [{ date: '2026-09-01', submittedAmount: 10, paid: 8 }] }),
  ];
  const report = await run({ answer: site({ processed: () => rows, pending: () => [{ uniqueIndex: 'D-0', benefitCode: 'PARAMED', serviceDate: '2026-08-01', totalSubmittedAmount: 5 }] }) });
  assert.deepEqual(claimsOf(report).map((c) => c.canonical_id), ['D-2|2026-08-28', 'D-3|2026-09-01']);
  assert.ok(report.logs.includes('plan 1: 4 claims read, 2 from before 2026-09-01 left out, 2 sent (2 processed, 0 refused, 0 in progress)'));
});

test('claims in progress, best-effort: as a list or a table, by the processed fields only; an error or another shape logged, never failing the run', async () => {
  const table = await run({
    answer: site({
      processed: () => [],
      pending: () => ({ tableResponse: [null, 'x', { uniqueIndex: 'IP-1', benefitCode: 'DENTAL', serviceDate: '3 Nov 2026', totalSubmittedAmount: '$1,200.50', relationToCustomerCode: '1', paymentMethodCode: 'C', claimRef: 'SYNTHETIC' }] }),
    }),
  });
  assert.deepEqual(claimsOf(table), [{
    canonical_id: 'IP-1|2026-11-03', institution_name: 'Canada Life', account_id: claimsOf(table)[0].account_id, benefit_code: 'DENTAL', relation: 'spouse',
    service_date: '2026-11-03', status: 'in_progress', currency: 'CAD', submitted: '1200.50', lines: [], payment_method: 'cheque', payment_number: 'IP-1',
  }]);
  assert.match(claimsOf(table)[0].account_id, /^plan-[0-9a-f]{16}$/);
  assert.ok(table.logs.includes('plan 1: 1 fields of its claims in progress left out: claimRef'));
  // Nothing, `{}`, or no list: none, the shape's field names logged (never their values).
  for (const [value, line] of [[null, null], [{}, null], [{ items: 'SYNTHETIC', total: 1 }, 'fields items, total'], ['SYNTHETIC', 'string']]) {
    const report = await run({ answer: site({ processed: () => [], pending: () => value }) });
    assert.deepEqual([report.result.outcome, report.outputs], ['complete', {}]);
    const said = report.logs.filter((l) => l.includes('not a list'));
    assert.deepEqual(said, line === null ? [] : [`plan 1: its claims in progress came as ${line}, not a list, left out`]);
  }
  // Its call refused, or answering nothing: logged, the processed claims still sent.
  for (const [answer, why] of [[failing, 'Canada Life refused its call getInProgressClaimList, which may have changed'], [() => text(JSON.stringify({ actions: [] })), 'getInProgressClaimList answered nothing']]) {
    const report = await run({ answer: site({ overrides: { getInProgressClaimList: answer } }) });
    assert.deepEqual([report.result.outcome, claimsOf(report).length], ['complete', 1]);
    assert.ok(report.logs.includes(`plan 1: its claims in progress didn't read (${why}), left out`));
  }
  // One that doesn't hold together: logged, its plan not partial.
  const bad = await run({ answer: site({ pending: () => [{ benefitCode: 'DENTAL', serviceDate: '2026-11-03', totalSubmittedAmount: 5 }] }) });
  assert.deepEqual([bad.result.outcome, bad.result.accounts], ['complete', []]);
  assert.ok(bad.logs.includes("plan 1: 1 of its claims in progress didn't read, left out"));
  // A claim both processed and in progress, or under two plans: the first one read.
  const twice = await run({ answer: site({ policies: [POLICY, { ...POLICY, certificateNumber: 'SYNTH-CERT-10' }], pending: () => [claim({ status: 'In progress' })] }) });
  assert.deepEqual(claimsOf(twice).map((c) => [c.canonical_id, c.status]), [['SYN-T-1|2026-11-03', 'processed']]);
});

test("each claim as Il Conto checks it: one that doesn't hold together left out and said, the plan partial", async () => {
  const lines = (over) => [{ date: '2026-11-03', submittedAmount: 100, eligibleAmount: 100, deductibleAmount: 0, paid: 80, ...over }];
  const bad = [
    claim({ uniqueIndex: '' }),
    claim({ uniqueIndex: 'B-1', benefitCode: null }),
    claim({ uniqueIndex: 'B-2', serviceDate: 'someday', services: [] }),
    claim({ uniqueIndex: 'B-3', processeddate: null }),
    claim({ uniqueIndex: 'B-4', processeddate: '2026-11-01' }),
    claim({ uniqueIndex: 'B-5', totalSubmittedAmount: 0, services: lines({ submittedAmount: 0 }) }),
    claim({ uniqueIndex: 'B-6', totalSubmittedAmount: 'n/a', services: lines({ submittedAmount: 'n/a' }) }),
    claim({ uniqueIndex: 'B-7', totalPaid: null, services: lines({ paid: undefined }) }),
    claim({ uniqueIndex: 'B-8', totalEligibleAmount: 120 }),
    claim({ uniqueIndex: 'B-9', totalEligibleAmount: 50, totalDeductibleAmount: 60 }),
    claim({ uniqueIndex: 'B-10', totalPaid: 101 }),
    claim({ uniqueIndex: 'B-11', totalPaidToPatient: -1 }),
    claim({ uniqueIndex: 'B-12', totalPaidToPatient: 90 }),
    claim({ uniqueIndex: 'B-13', services: [], totalSubmittedAmount: 100, totalEligibleAmount: -1 }),
  ];
  const report = await run({ answer: site({ processed: () => [...bad, claim({ uniqueIndex: 'G-1' })] }) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(claimsOf(report).map((c) => c.canonical_id), ['G-1|2026-11-03']);
  assert.deepEqual(report.result.accounts, [{
    account_id: claimsOf(report)[0].account_id,
    reason: "14 of its claims left out (no id or benefit; no day of service; no day it was processed; no amount claimed; no amount paid; amounts that don't add up)",
  }]);
});

test("member or provider by what went to the member of what was paid, never by the payee's code; numeric codes, capital months", async () => {
  const rows = [
    claim({ uniqueIndex: 'M-1', relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: '1', paidToRelationCode: '6', paymentMethodCode: '7', serviceDate: '03 NOV 2026', processeddate: '08 NOV 2026' }),
    claim({ uniqueIndex: 'M-2', paidToRelationCode: '8003', paymentMethodCode: '5', totalPaidToPatient: 0, serviceDate: '03 SEPT 2026', processeddate: '08 SEPT 2026', services: [{ date: '03 SEPT 2026', submittedAmount: 100, paid: 80 }] }),
    claim({ uniqueIndex: 'M-3', totalPaidToPatient: 40 }),
    claim({ uniqueIndex: 'M-4', totalPaid: 0, totalPaidToPatient: 0, services: [{ date: '2026-11-03', submittedAmount: 100, paid: 0 }] }),
    claim({ uniqueIndex: 'M-5', totalPaidToPatient: null }),
  ];
  const report = await run({ answer: site({ processed: () => rows }) });
  const of = (c) => [c.relation, c.paid_to, c.paid_to_member, c.payment_method, c.service_date];
  assert.deepEqual(claimsOf(report).map(of), [
    ['spouse', 'member', '80.00', undefined, '2026-11-03'],
    ['self', 'provider', undefined, undefined, '2026-09-03'],
    ['self', 'member', '40.00', 'deposit', '2026-11-03'],
    ['self', undefined, undefined, 'deposit', '2026-11-03'],
    ['self', undefined, undefined, 'deposit', '2026-11-03'],
  ]);
  // The run's codes: logged once, a summary (payment 5 and 7 name no method Il Conto has: none sent, as expected), no claim dropped for one.
  assert.deepEqual(report.logs.filter((l) => /codes/.test(l)), ['codes read: paid to 6 x4, 8003 x1; payment 5 as none x1, 7 as none x1, DD as deposit x3; relation 1 as spouse x1, 6 as self x4']);
  assert.equal(report.result.outcome, 'complete');
});

test('codes, dates, amounts, providers and service lines as the site may give them', async () => {
  const lines = Array.from({ length: 102 }, (_, i) => ({ date: i === 0 ? null : '2026-11-03', submittedAmount: i === 1 ? null : '1', eligibleAmount: i === 2 ? -1 : 1, paid: '0.50' }));
  const rows = [
    // Its totals missing: its lines' sums.
    claim({ uniqueIndex: 'C-1', totalSubmittedAmount: null, totalEligibleAmount: null, totalPaid: null, totalPaidToPatient: 50.5, relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: 'sp', paidToRelationCode: 'PATIENT', paymentMethodCode: 'Cheque', serviceDate: Date.parse('2026-11-02T00:00:00Z'), processeddate: '2026/11/09', name: 'SYNTHETIC PATIENT', services: lines }),
    claim({ uniqueIndex: 'C-2', relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: 'X9', paidToRelationCode: 'Q', paymentMethodCode: 'WIRE', status: 'Declined', totalPaid: null, paid: null, totalPaidToPatient: null, serviceDate: null, services: [null, { date: 'Nov 4, 2026', submittedAmount: 5, drugName: 'Synthetic Clinic' }] }),
    claim({ uniqueIndex: 'C-3', relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: null, paidToRelationCode: null, paymentMethodCode: null, serviceDate: 'Foo 3, 2026', services: [{ date: '2026-11-05', submittedAmount: 1, paid: 1 }] }),
  ];
  const report = await run({ answer: site({ processed: () => rows }) });
  const [one, two, three] = claimsOf(report);
  assert.deepEqual([one.relation, one.paid_to, one.payment_method, one.service_date, one.processed_date, one.provider], ['other', 'member', 'cheque', '2026-11-02', '2026-11-09', undefined]);
  // At most 100 lines; one without an amount left out, a negative amount left off its line, a line's day the claim's without one.
  assert.equal(one.lines.length, 100);
  assert.deepEqual([one.submitted, one.paid, one.eligible], ['101.00', '50.50', '100.00']);
  assert.deepEqual(one.lines[0], { service_date: '2026-11-02', submitted: '1.00', eligible: '1.00', paid: '0.50' });
  assert.deepEqual(one.lines[1], { service_date: '2026-11-03', submitted: '1.00', paid: '0.50' });
  // Refused, its day of service its first line's, the codes it doesn't know left out and logged, a provider named as a drug isn't one.
  assert.deepEqual([two.status, two.relation, two.service_date, two.paid, two.paid_to, two.payment_method, two.provider, two.paid_to_member], ['refused', 'other', '2026-11-04', undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(two.lines, [{ service_date: '2026-11-04', submitted: '5.00' }]);
  assert.equal(three.service_date, '2026-11-05');
  assert.equal(three.relation, 'other');
  assert.deepEqual(report.logs.filter((l) => /codes|service lines/.test(l)), [
    'plan 1: 3 service lines left out (no amount, or past 100 a claim)',
    'codes read: paid to PATIENT x1, Q x1; payment CHEQUE as cheque x1, WIRE as none x1; relation SP as other x1, X9 as other x1, none as other x1',
    "relation codes it doesn't know, sent as other: SP x1, X9 x1, none x1",
  ]);
  assert.equal(report.result.outcome, 'complete');
});

test('whose claim (confirmed with the user, 2026-12-22): code 6 or the text "Member" the member, code 1 the spouse, any other "other", logged once a run', async () => {
  const rows = [
    claim({ uniqueIndex: 'R-1', relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: '6' }),
    claim({ uniqueIndex: 'R-2', relationToCustomer: ' member ', relationToCustomerCode: '9' }),
    claim({ uniqueIndex: 'R-3', relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: '1' }),
    claim({ uniqueIndex: 'R-4', relationToCustomer: 'SYNTHETIC RELATION', relationToCustomerCode: '3' }),
    claim({ uniqueIndex: 'R-5', relationToCustomer: null, relationToCustomerCode: 3 }),
  ];
  const policies = [POLICY, { ...POLICY, certificateNumber: 'SYNTH-CERT-10', id: 'a1BSYNTH10' }];
  const report = await run({ answer: site({ policies, processed: (p) => rows.map((r) => ({ ...r, uniqueIndex: `${r.uniqueIndex}-${p.policyId}` })) }) });
  assert.deepEqual(claimsOf(report).map((c) => c.relation), ['self', 'self', 'spouse', 'other', 'other', 'self', 'self', 'spouse', 'other', 'other']);
  // Once for the run (both plans), never the relation's text.
  const said = report.logs.filter((l) => /relation/.test(l));
  assert.deepEqual(said, [
    'codes read: paid to 6 x10; payment DD as deposit x10; relation 1 as spouse x2, 3 as other x4, 6 as self x2, 9 as self x2',
    "relation codes it doesn't know, sent as other: 3 x4",
  ]);
  assert.ok(!JSON.stringify(report).includes('SYNTHETIC RELATION'));
});

test("the plan's account id: a checksum of its numbers, the same every run, another for another plan", async () => {
  const ids = async (policies) => claimsOf(await run({ answer: site({ policies, processed: (p) => [claim({ uniqueIndex: p.policyId ?? 'none' })] }) })).map((c) => c.account_id);
  const [a, b, c] = await ids([POLICY, { ...POLICY, divisionNumber: 'SYNTH-DIV-10', id: 'a1BSYNTH10' }, {}]);
  assert.equal(new Set([a, b, c]).size, 3);
  assert.deepEqual(await ids([POLICY]), [a]);
});
