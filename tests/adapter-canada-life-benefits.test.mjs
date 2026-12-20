// SPDX-License-Identifier: AGPL-3.0-or-later
// The Canada Life benefits adapter (adapters/canada-life-benefits, Il Conto's
// ADR-1393) beyond its synthetic run: the Aura session read from the claims
// site's own requests, the namespace either way, the three Apex reads and
// nothing else, what never leaves the page (names, drugs, remarks, the plan's
// numbers), each claim checked as Il Conto checks it, the lists' pages, and
// how it ends without a session or when the site changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, adapterAt, runAdapter, runtime, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'canada-life-benefits');
const TOKEN = 'clb.SYNTHETIC-aura-token-7d1f30';
const aura = (value) => text(`while(1);\n${JSON.stringify({ actions: [{ state: 'SUCCESS', returnValue: { returnValue: value } }], events: [] })}`);
const POLICY = { certificateNumber: 'SYNTH-CERT-9', policyNumber: 'SYNTH-POL-9', divisionNumber: 'SYNTH-DIV-9', id: 'a1BSYNTH9' };
const claim = (over = {}) => ({
  uniqueIndex: 'SYN-T-1', benefitCode: 'PARAMED', benefitDescription: 'Massage therapy', name: 'Synthetic Clinic', status: 'Processed',
  patientsName: 'SYNTHETIC PATIENT', relationToCustomerCode: 'EE', serviceDate: '2026-11-03', processeddate: '2026-11-08',
  totalSubmittedAmount: 100, totalEligibleAmount: 100, totalDeductibleAmount: 0, totalPaid: 80, totalPaidToPatient: 80,
  paidToRelationCode: 'EE', paymentMethodCode: 'DD', paymentNumber: '7001', paymentStatusCode: 'PAID',
  services: [{ date: '2026-11-03', submittedAmount: 100, eligibleAmount: 100, deductibleAmount: 0, paid: 80 }],
  ...over,
});

/** The claims site's Aura endpoint: each Apex method's answer, of its params and the form sent. */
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
      return aura(Array.isArray(rows) ? { totalCount: rows.length, count: rows.length, tableResponse: rows } : rows);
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
  assert.deepEqual(a.raw.writes[0].aura_actions.filter((n) => n.startsWith('apex://')), ['getPoliciesDetails', 'getProcesseedClaimList', 'getInProgressClaimList'].map((m) => `apex://MclawClaimHistoryController/ACTION$${m}`));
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
  assert.equal(first.form.get('aura.pageURI'), '/identity/s/claims-history');
  assert.match(first.form.get('aura.context'), /clb\.SYNTHETIC-fwuid-9a20c7/);
  assert.deepEqual(JSON.parse(second.form.get('message')).actions[0].params, {
    namespace: '', classname: 'MclawClaimHistoryController', method: 'getProcesseedClaimList', cacheable: false, isContinuation: false,
    params: { filter: JSON.stringify({ policyId: 'a1BSYNTH0000001', fromDate: '2026-09-01', toDate: '2026-11-20', pageNumber: 1 }) },
  });
  // Only the controller's three reads.
  assert.deepEqual(forms.map((f) => JSON.parse(f.form.get('message')).actions[0].params.method), ['getPoliciesDetails', 'getProcesseedClaimList', 'getInProgressClaimList', 'getProcesseedClaimList', 'getInProgressClaimList']);
  const told = JSON.stringify({ outputs: report.outputs, logs: report.logs, progress: report.progress, result: report.result });
  for (const never of ['SYNTHETIC PATIENT', 'SYNTHETIC RELATION', 'SYNTHETIC PAYEE', 'SYNTHETIC DRUG', 'SYNTH-DIN', 'SYNTHETIC REMARK', 'SYNTHETIC SERVICE', 'SYNTH-CERT', 'SYNTH-POL', 'SYNTH-DIV', 'SYNTH-VALUE', 'a1BSYNTH']) {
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

test('a page that sends no Aura request while the run waits: it asks to open the claims', async () => {
  // The page's clock runs fast, so the wait ends at once.
  const report = await run({ pageSource: 'var t = Date.now(); Date.now = function () { t += 20000; return t; };' });
  assert.equal(report.result.outcome, 'signed_out');
  assert.match(report.result.reason, /open your claims history/);
  assert.deepEqual(report.requests, []);
});

test('signed out, the site changed, or a call failing', async () => {
  const outcome = async (overrides) => (await run({ answer: site({ overrides }) })).result;
  assert.equal((await outcome({ getPoliciesDetails: () => text('<!doctype html><title>Sign in</title>', 200, 'text/html') })).outcome, 'signed_out');
  assert.equal((await outcome({ getPoliciesDetails: () => text(JSON.stringify({ events: [{ descriptor: 'markup://aura:invalidSession' }] })) })).outcome, 'signed_out');
  assert.equal((await outcome({ getPoliciesDetails: () => text(JSON.stringify({ events: [{ name: 'clientOutOfSync' }], actions: [] })) })).outcome, 'signed_out');
  assert.deepEqual(await outcome({ getPoliciesDetails: () => aura({ count: 0 }) }), { outcome: 'signed_out', reason: "Canada Life answered without the member's plans", accounts: [], refusals: [], counts: {} });
  const refused = await outcome({ getProcesseedClaimList: () => text(JSON.stringify({ actions: [{ state: 'ERROR', error: [{ message: 'SYNTHETIC apex error' }] }] })) });
  assert.deepEqual([refused.outcome, refused.reason], ['site_changed', 'Canada Life refused its call getProcesseedClaimList, which may have changed']);
  assert.equal((await outcome({ getProcesseedClaimList: () => aura({ totalCount: 1 }) })).reason, "Canada Life's claims list came without its claims");
  const failed = await outcome({ getInProgressClaimList: () => text(JSON.stringify({ actions: [] })) });
  assert.deepEqual([failed.outcome, failed.reason], ['failed', 'the adapter stopped: getInProgressClaimList answered nothing']);
  const none = await run({ answer: site({ policies: [] }) });
  assert.deepEqual([none.result.outcome, none.outputs], ['complete', {}]);
});

test("a plan's claims page by page, until the total or a page with nothing new; a list that never ends stops", async () => {
  const pages = [];
  const paged = await run({
    since: undefined,
    answer: site({
      processed: (params) => {
        const filter = JSON.parse(params.filter);
        pages.push([filter.pageNumber, filter.fromDate]);
        const rows = filter.pageNumber === 1 ? [claim({ uniqueIndex: 'P-1' }), claim({ uniqueIndex: 'P-2' })] : filter.pageNumber === 2 ? [claim({ uniqueIndex: 'P-2' }), claim({ uniqueIndex: 'P-3' })] : [];
        return { totalCount: 5, count: rows.length, tableResponse: rows };
      },
    }),
  });
  // Without a day to start from, two years back.
  assert.deepEqual(pages, [[1, '2024-11-20'], [2, '2024-11-20'], [3, '2024-11-20']]);
  assert.deepEqual(claimsOf(paged).map((c) => c.canonical_id), ['P-1', 'P-2', 'P-3']);
  let n = 0;
  const endless = await run({ answer: site({ processed: () => { n += 1; return { totalCount: 1000, tableResponse: [claim({ uniqueIndex: `E-${n}` })] }; } }) });
  assert.deepEqual([endless.result.outcome, endless.result.reason, n], ['site_changed', "Canada Life's claims list went past 50 pages", 50]);
  // A list without its total: one page.
  const untold = await run({ answer: site({ processed: () => ({ tableResponse: [claim()] }) }) });
  assert.equal(claimsOf(untold).length, 1);
});

test('claims in progress: as a list or a table, by the processed fields only, without a day processed or paid', async () => {
  const table = await run({
    answer: site({
      processed: () => [],
      pending: () => ({ tableResponse: [null, 'x', { uniqueIndex: 'IP-1', benefitCode: 'DENTAL', serviceDate: '3 Nov 2026', totalSubmittedAmount: '$1,200.50', relationToCustomerCode: 'C', paymentMethodCode: 'C', claimRef: 'SYNTHETIC' }] }),
    }),
  });
  assert.deepEqual(claimsOf(table), [{
    canonical_id: 'IP-1', institution_name: 'Canada Life', account_id: claimsOf(table)[0].account_id, benefit_code: 'DENTAL', relation: 'child',
    service_date: '2026-11-03', status: 'in_progress', currency: 'CAD', submitted: '1200.50', lines: [], payment_method: 'cheque',
  }]);
  assert.match(claimsOf(table)[0].account_id, /^plan-[0-9a-f]{16}$/);
  assert.ok(table.logs.includes('plan 1: 1 fields of its claims in progress left out: claimRef'));
  const nothing = await run({ answer: site({ processed: () => [], pending: () => null }) });
  assert.deepEqual(nothing.outputs, {});
  // A claim both processed and in progress, or under two plans: the first one read.
  const twice = await run({ answer: site({ policies: [POLICY, { ...POLICY, certificateNumber: 'SYNTH-CERT-10' }], pending: () => [claim({ status: 'In progress' })] }) });
  assert.deepEqual(claimsOf(twice).map((c) => [c.canonical_id, c.status]), [['SYN-T-1', 'processed']]);
});

test("each claim as Il Conto checks it: one that doesn't hold together left out and said, the plan partial", async () => {
  const bad = [
    claim({ uniqueIndex: '' }),
    claim({ uniqueIndex: 'B-1', benefitCode: null }),
    claim({ uniqueIndex: 'B-2', serviceDate: 'someday', services: [] }),
    claim({ uniqueIndex: 'B-3', processeddate: null }),
    claim({ uniqueIndex: 'B-4', processeddate: '2026-11-01' }),
    claim({ uniqueIndex: 'B-5', totalSubmittedAmount: 0 }),
    claim({ uniqueIndex: 'B-6', totalSubmittedAmount: 'n/a' }),
    claim({ uniqueIndex: 'B-7', totalPaid: null, paid: '' }),
    claim({ uniqueIndex: 'B-8', totalEligibleAmount: 120 }),
    claim({ uniqueIndex: 'B-9', totalEligibleAmount: 50, totalDeductibleAmount: 60 }),
    claim({ uniqueIndex: 'B-10', totalPaid: 101 }),
    claim({ uniqueIndex: 'B-11', totalDeductibleAmount: -1 }),
    claim({ uniqueIndex: 'B-12', totalPaidToPatient: 90 }),
    claim({ uniqueIndex: 'B-13', paidToRelationCode: 'PR', totalPaidToPatient: 10 }),
  ];
  const report = await run({ answer: site({ processed: () => [...bad, claim({ uniqueIndex: 'G-1' })] }) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(claimsOf(report).map((c) => c.canonical_id), ['G-1']);
  assert.deepEqual(report.result.accounts, [{
    account_id: claimsOf(report)[0].account_id,
    reason: "14 of its claims left out (no id or benefit; no day of service; no day it was processed; no amount claimed; no amount paid; amounts that don't add up)",
  }]);
});

test('codes, dates, amounts, providers and service lines as the site may give them', async () => {
  const lines = Array.from({ length: 102 }, (_, i) => ({ date: i === 0 ? null : '2026-11-03', submittedAmount: i === 1 ? null : '1', eligibleAmount: i === 2 ? -1 : 1, paid: '0.50' }));
  const rows = [
    claim({ uniqueIndex: 'C-1', relationToCustomerCode: 'sp', paidToRelationCode: 'PATIENT', paymentMethodCode: 'Cheque', serviceDate: Date.parse('2026-11-02T00:00:00Z'), processeddate: '2026/11/09', name: 'SYNTHETIC PATIENT', services: lines }),
    claim({ uniqueIndex: 'C-2', relationToCustomerCode: 'X9', paidToRelationCode: 'Q', paymentMethodCode: 'WIRE', status: 'Declined', totalPaid: null, paid: null, totalPaidToPatient: null, serviceDate: null, services: [null, { date: 'Nov 4, 2026', submittedAmount: 5, drugName: 'Synthetic Clinic' }] }),
    claim({ uniqueIndex: 'C-3', relationToCustomerCode: null, paidToRelationCode: null, paymentMethodCode: null, serviceDate: 'Foo 3, 2026', services: [{ date: '2026-11-05', submittedAmount: 1 }] }),
  ];
  const report = await run({ answer: site({ processed: () => rows }) });
  const [one, two, three] = claimsOf(report);
  assert.deepEqual([one.relation, one.paid_to, one.payment_method, one.service_date, one.processed_date, one.provider], ['spouse', 'member', 'cheque', '2026-11-02', '2026-11-09', undefined]);
  // At most 100 lines; one without an amount left out, a negative amount left off its line, a line's day the claim's without one.
  assert.equal(one.lines.length, 99);
  assert.deepEqual(one.lines[0], { service_date: '2026-11-02', submitted: '1.00', eligible: '1.00', paid: '0.50' });
  assert.deepEqual(one.lines[1], { service_date: '2026-11-03', submitted: '1.00', paid: '0.50' });
  // Refused, its day of service its first line's, the codes it doesn't know left out and logged, a provider named as a drug isn't one.
  assert.deepEqual([two.status, two.relation, two.service_date, two.paid, two.paid_to, two.payment_method, two.provider, two.paid_to_member], ['refused', 'other', '2026-11-04', undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(two.lines, [{ service_date: '2026-11-04', submitted: '5.00' }]);
  assert.equal(three.service_date, '2026-11-05');
  assert.equal(three.relation, 'other');
  assert.deepEqual(report.logs.filter((l) => /codes|service lines/.test(l)), [
    "plan 1: codes it doesn't know: paid to Q, payment WIRE, relation X9, relation none",
    'plan 1: 4 service lines left out (no amount, or past 100 a claim)',
  ]);
  assert.equal(report.result.outcome, 'complete');
});

test("the plan's account id: a checksum of its numbers, the same every run, another for another plan", async () => {
  const ids = async (policies) => claimsOf(await run({ answer: site({ policies, processed: (p) => [claim({ uniqueIndex: JSON.parse(p.filter).policyId ?? 'none' })] }) })).map((c) => c.account_id);
  const [a, b, c] = await ids([POLICY, { ...POLICY, divisionNumber: 'SYNTH-DIV-10', id: 'a1BSYNTH10' }, {}]);
  assert.equal(new Set([a, b, c]).size, 3);
  assert.deepEqual(await ids([POLICY]), [a]);
});
