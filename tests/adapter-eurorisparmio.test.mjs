// SPDX-License-Identifier: AGPL-3.0-or-later
// The Eurorisparmio adapter (adapters/eurorisparmio, Previnet's member
// portal) beyond its synthetic run: what it sends, how operations become
// records, and how it ends when the session or the site isn't as expected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'eurorisparmio');
const BASE = '/w-horizon-service-eurorisp-iscritto/rs/iscritto';
const POS = `${BASE}/posizione`;
const OPS = `${BASE}/operazioni`;
const page = (f) => JSON.parse(fs.readFileSync(path.join(DIR, 'pages', f), 'utf8'));
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);
const ops = () => page('operazioni.json');
const withOps = (list) => on(OPS, () => json(list));

test('it reads the position and the operations with the page cookies only, as GETs', async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ method, path: url.pathname, headers }); } });
  assert.deepEqual(seen.map((s) => [s.method, s.path]), [['GET', POS], ['GET', OPS]]);
  for (const s of seen) assert.equal(s.headers.authorization, undefined);
});

test('a refused session or a sign-in page ends the run signed out', async () => {
  for (const answer of [json({}, 401), json({}, 403), text('<!doctype html><title>Accedi</title>', 200, 'text/html')]) {
    const report = await runAdapter(DIR, { answer: on(POS, () => answer) });
    assert.equal(report.result.outcome, 'signed_out');
  }
  const odd = await runAdapter(DIR, { answer: on(OPS, () => json({ error: 'x' })) });
  assert.equal(odd.result.outcome, 'signed_out');
  assert.equal(odd.result.reason, "Previnet answered without the member's position");
});

test('another failed answer fails the run', async () => {
  const report = await runAdapter(DIR, { answer: on(OPS, () => text('oops', 500)) });
  assert.equal(report.result.outcome, 'failed');
});

test('without a last import every operation is read', async () => {
  const report = await runAdapter(DIR, { since: undefined });
  assert.equal(report.outputs.investments.length, 5);
  assert.equal(report.result.outcome, 'complete');
});

test('operations not yet valued are left for a later run and skip the units check', async () => {
  const list = ops();
  list.push({ ...list[4], idOperazione: 2000, statoOperazione: 'IN_LAVORAZIONE' });
  const report = await runAdapter(DIR, { answer: withOps(list) });
  assert.equal(report.result.outcome, 'complete');
  assert.ok(!report.outputs.investments.some((r) => r.canonical_id.startsWith('previnet_2000_')));
});

test('an operation of another kind is left out and fails the account', async () => {
  const list = ops();
  list.push({ ...list[4], idOperazione: 2001, tipoOperazione: 'AN' });
  list.push({ ...list[4], idOperazione: 2002, tipoOperazione: 'TR' });
  const report = await runAdapter(DIR, { answer: withOps(list) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'eurorisp-555000', reason: "2 operations of a kind it doesn't read yet, left out" }]);
  list.pop();
  const one = await runAdapter(DIR, { answer: withOps(list) });
  assert.match(one.result.accounts[0].reason, /^an operation of a kind/);
});

test("units that don't match the position, or a contribution investing more than was paid in, fail the account", async () => {
  const pos = page('posizione.json');
  pos[0].quote = 1;
  const units = await runAdapter(DIR, { answer: on(POS, () => json(pos)) });
  assert.deepEqual(units.result.accounts[0].reason, "the units held in a sub-fund don't match the units bought and sold");
  const list = ops();
  list[3].listaMovimenti[0].impNettoTfr = 999;
  const sums = await runAdapter(DIR, { answer: withOps(list) });
  assert.match(sums.result.accounts[0].reason, /a contribution invested more than was paid in \(operation 1004\)/);
});

test('names, payers, dates and ids when the portal leaves things out', async () => {
  const list = ops().slice(3, 5);
  // Employer and member, the sub-fund only by its operation's name, no price, the value date missing.
  Object.assign(list[0], { impAzienda: 10, impAderente: 5, impTfr: 0, dataValuta: undefined });
  Object.assign(list[0].listaMovimenti[0], { codProdotto: 'OTHER', impValoreQuota: undefined });
  // No payer at all, the sub-fund by its code only, no membership id.
  Object.assign(list[1], { impTfr: 0, codDivisa: '' });
  Object.assign(list[1].listaMovimenti[0], { codProdotto: 'SYN99', denProdotto: undefined });
  for (const o of list) delete o.idIscrizione;
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === OPS ? json(list) : url.pathname === POS ? json([]) : undefined) });
  const [a, b] = report.outputs.investments;
  assert.equal(a.description, 'Contribution (employer and member): COMPARTO SINTETICO');
  assert.equal(a.investment.price, null);
  assert.equal(a.date, '2026-06-30', 'from the effective date');
  assert.equal(b.description, 'Contribution (unassigned): SYN99');
  assert.equal(b.currency, 'EUR');
  assert.equal(report.outputs.accounts[0].account_id, 'eurorisp');
  // No position: an empty snapshot dated today.
  assert.deepEqual(report.outputs.balances[0].positions, []);
  assert.equal(report.outputs.balances[0].date, '2026-11-20');
});

test('a position entry without a code, a price or a value', async () => {
  const pos = [{ comparto: 'Garantito', quote: undefined, valoreQuota: undefined, controvalore: undefined, dataValoreQuota: undefined }];
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === POS ? json(pos) : url.pathname === OPS ? json([]) : undefined) });
  assert.deepEqual(report.outputs.balances[0].positions, [{ security: { name: 'Garantito', asset_kind: 'mutual_fund' }, quantity: '0.0000', price: null, value: '0.00' }]);
  assert.equal(report.outputs.investments, undefined);
});

test("a contribution's cash is the operation's gross; what it didn't invest is one fee", async () => {
  const list = ops();
  // The operation's gross is more than its movements' net: fees and dues.
  list[4].impTfr = 125.5;
  const report = await runAdapter(DIR, { answer: withOps(list) });
  const rows = report.outputs.transactions.filter((t) => t.canonical_id.startsWith('previnet_1005_'));
  assert.deepEqual(rows.map((t) => [t.activity_type, t.amount]), [['cash_contribution', '125.50'], ['cash_fee', '-5.50']]);
  const all = [...report.outputs.transactions, ...report.outputs.investments];
  assert.equal(all.reduce((s, t) => s + Math.round(Number(t.amount) * 100), 0), 0, 'the cash nets to zero');
});

test("the portal's own pop-up and consent checks are known page writes: blocked, and failing no run", async () => {
  const { createRequire } = await import('node:module');
  const runtime = createRequire(import.meta.url)('./helpers/ilconto-runtime.cjs');
  const manifest = runtime.readManifest(JSON.parse(fs.readFileSync(path.join(DIR, 'adapter.json'), 'utf8')));
  const known = (p) => runtime.knownPageWrite(manifest, 'POST', `https://funds.previnet.it/w-horizon-service-eurorisp-iscritto${p}`)?.note;
  for (const p of ['/rs/common/showPrivacyPopup', '/rs/common/showPopupSezione/HOME', '/rs/iscritto/getDatiCrsFatca', '/rs/iscritto/getPianoPrevidenzialeIscrizione']) {
    assert.equal(known(p), "the portal's pop-up and consent checks; not needed, blocked", p);
  }
  // Its sign-in, before a run, isn't one: a write then still stops a run.
  assert.equal(known('/rs/iscritto/login'), undefined);
  assert.equal(manifest.known_page_writes.length, 11);
});

test("a contribution's cash is one record per payer, in the words Italy's pack reads; TFR never carries them", async () => {
  const list = ops();
  // Member and employer instead of TFR, the same gross.
  Object.assign(list[4], { impTfr: 0, impAderente: 80, impAzienda: 40 });
  const report = await runAdapter(DIR, { answer: withOps(list) });
  const rows = report.outputs.transactions.filter((t) => t.canonical_id.startsWith('previnet_1005_cash'));
  assert.deepEqual(rows.map((t) => [t.canonical_id.slice(-8), t.amount, t.description.split(' (')[0]]), [
    ['h_member', '80.00', 'Contributo aderente'],
    ['employer', '40.00', 'Contributo datore di lavoro'],
  ]);
  const tfr = (await runAdapter(DIR)).outputs.transactions.filter((t) => t.activity_type === 'cash_contribution');
  assert.ok(tfr.every((t) => t.description.startsWith('TFR (TFR)') && !/contributo/i.test(t.description)));
  const odd = ops();
  Object.assign(odd[4], { impTfr: 0, impIndefinito: 120 });
  const unassigned = (await runAdapter(DIR, { answer: withOps(odd) })).outputs.transactions.filter((t) => t.canonical_id.startsWith('previnet_1005_cash'));
  assert.deepEqual(unassigned.map((t) => [t.canonical_id.slice(-10), t.amount]), [['unassigned', '120.00']]);
});

test("a fee deduction's amount is its operation's fee, shared over its movements by the value of their units", async () => {
  // As Previnet sends it: the fee on the operation, none on the movement.
  const fees = (report) => report.outputs.transactions.filter((t) => t.activity_type === 'cash_fee' && t.canonical_id.startsWith('previnet_1003_'));
  const sells = (report) => report.outputs.investments.filter((t) => t.canonical_id.startsWith('previnet_1003_'));
  const one = await runAdapter(DIR);
  assert.deepEqual(fees(one).map((t) => t.amount), ['-2.10']);
  assert.deepEqual(sells(one).map((t) => t.amount), ['2.10']);
  // Two movements of 1 and 3 units at 1.00: the fee 2.10 shared 0.53 and 1.57.
  const list = ops();
  const m = list[2].listaMovimenti[0];
  list[2].listaMovimenti = [{ ...m, idMovimento: '9101', numQuoteTfr: -1, impValoreQuota: 1 }, { ...m, idMovimento: '9102', numQuoteTfr: -3, impValoreQuota: 1 }];
  list[2].impSpeseTfr = 2.1;
  const two = await runAdapter(DIR, { since: undefined, answer: (meth, url) => (url.pathname.endsWith('/operazioni') ? json(list) : url.pathname.endsWith('/posizione') ? json([{ ...page('posizione.json')[0], quote: 35.3899 - 0.205 + 0.205 - 4 + 0.205 }]) : undefined) });
  assert.deepEqual(sells(two).map((t) => t.amount), ['0.53', '1.57']);
  assert.deepEqual(fees(two).map((t) => t.amount), ['-2.10']);
  // Without prices the fee is shared evenly.
  list[2].listaMovimenti = list[2].listaMovimenti.map((x) => ({ ...x, impValoreQuota: undefined }));
  const even = await runAdapter(DIR, { answer: withOps(list) });
  assert.deepEqual(sells(even).map((t) => t.amount), ['1.05', '1.05']);
  // Without a fee on the operation: the movement's own, else its units at their price.
  const own = ops();
  own[2].impSpeseTfr = 0;
  own[2].listaMovimenti[0].impSpeseTfr = 2.1;
  assert.deepEqual(sells(await runAdapter(DIR, { answer: withOps(own) })).map((t) => t.amount), ['2.10']);
  own[2].listaMovimenti[0].impSpeseTfr = 0;
  own[2].listaMovimenti[0].numQuoteTfr = -0.2;
  own[2].listaMovimenti[0].impValoreQuota = 10.5;
  assert.deepEqual(sells(await runAdapter(DIR, { answer: withOps(own) })).map((t) => t.amount), ['2.10']);
});
