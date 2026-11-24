// Il Conto extension: the investment-csv tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const load = () => loadBank(['content/common.js'], { hostname: 'my.canadalife.com', pathname: '/s/' });

const ROW = {
  canonical_id: 'cl_RRSP_1', date: '2026-11-14T00:00:00+00:00', account_id: 'agr1', institution_name: 'Canada Life', activity_type: 'buy',
  security_name: 'BlackRock LifePath 2055, Index', symbol: '', isin: '', quantity: '1.2345', price: '20.5000', amount: '-25.31', fee: '', currency: 'CAD', memo: 'Member', registered_type: 'ca.rrsp',
};

test('recordsToCsv investment header and rows', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([ROW, { ...ROW, canonical_id: '', activity_type: 'holding', amount: '30.00', memo: '' }], 'investment');
  const lines = csv.split('\n');
  assert.equal(lines[0], 'canonical_id,date,account_id,institution_name,registered_type,activity_type,security_name,symbol,isin,quantity,price,amount,fee,withholding,balance,currency,memo,tranche_id');
  assert.equal(lines[1], 'cl_RRSP_1,2026-11-14,agr1,Canada Life,ca.rrsp,buy,"BlackRock LifePath 2055, Index",,,1.2345,20.5000,-25.31,,,,CAD,Member,');
  assert.equal(lines[2], ',2026-11-14,agr1,Canada Life,ca.rrsp,holding,"BlackRock LifePath 2055, Index",,,1.2345,20.5000,30.00,,,,CAD,,');
});

test('download writes all accounts into one investment file', () => {
  const { BE, listeners } = load();
  BE.registerBank('inv', { name: 'Inv', csvFormat: 'investment', fetchAccounts() {}, fetchTransactions() {} });
  const got = [];
  BE.downloadCsv = (csv, filename) => { got.push({ csv, filename }); };
  let resp = null;
  const dpsp = { ...ROW, account_id: 'agr2', canonical_id: 'cl_DPSP_1' };
  listeners.message.forEach(fn => fn({ action: 'download-csv', records: [ROW, dpsp], bankId: 'inv', filenameSuffix: '2026-11-21' }, {}, r => { resp = r; }));
  assert.deepEqual(got.map(g => g.filename), ['inv_investments_2026-11-21.csv']);
  assert.equal(got[0].csv.split('\n').length, 3);
  assert.equal(resp.success, true);
  assert.equal(resp.filename, 'inv_investments_2026-11-21.csv');
});

test('bank format unchanged', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([BE.makeRecord({ canonical_id: 'x', date: '2026-01-01', amount: '1.00' })]);
  assert.ok(csv.startsWith('canonical_id,date,account_id'));
});

test('bank format carries registered_type last', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([BE.makeRecord({ canonical_id: 'x', date: '2026-01-01', amount: '1.00', registered_type: 'ca.tfsa' })]);
  const [head, row] = csv.split('\n');
  assert.equal(head, 'canonical_id,date,account_id,activity_type,sub_type,amount,currency,status,description,e_transfer_name,institution_name,source,registered_type');
  assert.ok(row.endsWith(',ca.tfsa'));
});

test('grant rows go to a separate grants file', () => {
  const { BE, listeners } = load();
  BE.registerBank('rsu', { name: 'RSU', csvFormat: 'investment', fetchAccounts() {}, fetchTransactions() {} });
  const got = [];
  BE.downloadCsv = (csv, filename) => { got.push({ csv, filename }); };
  const grant = { _file: 'grants', grant_id: 'RS1', tranche_id: 'RS1_2027-02-15', account_id: 'a1', institution_name: 'Fidelity', plan_type: 'rsu', grant_date: '2025-04-01', security_name: 'AMAZON.COM INC', symbol: 'AMZN', isin: '', vest_date: '2027-02-15', units: '10', status: 'unvested', vested_units: '', strike: '', currency: 'USD', grant_fmv: '', memo: 'value 2300.00' };
  let resp = null;
  listeners.message.forEach(fn => fn({ action: 'download-csv', records: [ROW, grant], bankId: 'rsu', filenameSuffix: '2026-11-22' }, {}, r => { resp = r; }));
  assert.deepEqual(got.map(g => g.filename), ['rsu_investments_2026-11-22.csv', 'rsu_grants_2026-11-22.csv']);
  assert.equal(got[0].csv.split('\n').length, 2); // the grant row is not in the investment file
  assert.deepEqual(got[1].csv.split('\n'), [
    'grant_id,tranche_id,account_id,institution_name,plan_type,grant_date,security_name,symbol,isin,vest_date,units,status,vested_units,strike,currency,grant_fmv,memo',
    'RS1,RS1_2027-02-15,a1,Fidelity,rsu,2025-04-01,AMAZON.COM INC,AMZN,,2027-02-15,10,unvested,,,USD,,value 2300.00',
  ]);
  assert.equal(resp.filename, 'rsu_investments_2026-11-22.csv, rsu_grants_2026-11-22.csv');
});

// Plan call 7's precondition (ADR-1003, decision 5): the headers the content
// scripts' RSU exports write are the ones Il Conto reads. This is not call 7's
// confirmation, which needs the ported Fidelity and Morgan Stanley adapters. Il Conto's ilconto.extension.investments mapping
// (crates/importers/data/bank-csv-mappings.json and the datapack's copy, on
// eq/q-3 since dfaa4125c) is recognised by this signature: the header, lower
// case, underscores as spaces. The grants file's header is Q-4's
// (docs/imports/grants-csv.md, eq/q-4).
const IL_CONTO_INVESTMENTS = 'canonical id|date|account id|institution name|registered type|activity type|security name|symbol|isin|quantity|price|amount|fee|withholding|balance|currency|memo|tranche id';
const IL_CONTO_GRANTS = 'grant_id,tranche_id,account_id,institution_name,plan_type,grant_date,security_name,symbol,isin,vest_date,units,status,vested_units,strike,currency,grant_fmv,memo';

test("the content scripts' investment and grants headers are the ones Il Conto's importers read", () => {
  const { BE } = load();
  const investment = BE.recordsToCsv([], 'investment').split('\n')[0];
  assert.equal(investment.split(',').map((c) => c.replaceAll('_', ' ')).join('|'), IL_CONTO_INVESTMENTS);
  assert.equal(BE.recordsToCsv([], 'grants').split('\n')[0], IL_CONTO_GRANTS);
  // The tranche is the last column, the withholding and balance before the currency.
  assert.deepEqual(investment.split(',').slice(-5), ['withholding', 'balance', 'currency', 'memo', 'tranche_id']);
});
