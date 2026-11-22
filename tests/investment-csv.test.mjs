import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const load = () => loadBank(['content/common.js'], { hostname: 'my.canadalife.com', pathname: '/s/' });

const ROW = {
  date: '2026-11-14T00:00:00+00:00', type: 'buy', symbol: '', isin: '', name: 'BlackRock LifePath 2055, Index',
  quantity: '1.2345', price: '20.5000', amount: '25.31', fee: '', currency: 'CAD', externalId: 'cl_RRSP_1', memo: 'Member', fileKey: 'RRSP', account_id: 'agr1',
};

test('recordsToCsv investment header and rows', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([ROW, { ...ROW, type: 'holding', amount: '', externalId: 'cl_RRSP_2', memo: '' }], 'investment');
  const lines = csv.split('\n');
  assert.equal(lines[0], 'Date,Type,Symbol,ISIN,Name,Quantity,Price,Amount,Fee,Currency,External ID,Memo');
  assert.equal(lines[1], '2026-11-14,buy,,,"BlackRock LifePath 2055, Index",1.2345,20.5000,25.31,,CAD,cl_RRSP_1,Member');
  assert.equal(lines[2], '2026-11-14,holding,,,"BlackRock LifePath 2055, Index",1.2345,20.5000,,,CAD,cl_RRSP_2,');
});

test('download writes one investment file per account', () => {
  const { BE, listeners } = load();
  BE.registerBank('inv', { name: 'Inv', csvFormat: 'investment', fetchAccounts() {}, fetchTransactions() {} });
  const got = [];
  BE.downloadCsv = (csv, filename) => { got.push({ csv, filename }); };
  let resp = null;
  const dpsp = { ...ROW, fileKey: 'DPSP', account_id: 'agr2', externalId: 'cl_DPSP_1' };
  listeners.message.forEach(fn => fn({ action: 'download-csv', records: [ROW, dpsp, ROW], bankId: 'inv', filenameSuffix: '2026-11-21' }, {}, r => { resp = r; }));
  // one file per account
  assert.deepEqual(got.map(g => g.filename), ['inv_investments_RRSP_2026-11-21.csv', 'inv_investments_DPSP_2026-11-21.csv']);
  assert.equal(got[0].csv.split('\n').length, 3);
  assert.equal(got[1].csv.split('\n').length, 2);
  assert.ok(got[0].csv.startsWith('Date,Type,Symbol'));
  assert.equal(resp.success, true);
});

test('bank format unchanged', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([BE.makeRecord({ canonical_id: 'x', date: '2026-01-01', amount: '1.00' })]);
  assert.ok(csv.startsWith('canonical_id,date,account_id'));
});
