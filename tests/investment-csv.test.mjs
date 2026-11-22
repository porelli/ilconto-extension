import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const load = () => loadBank(['content/common.js'], { hostname: 'my.canadalife.com', pathname: '/s/' });

const ROW = {
  date: '2026-11-14T00:00:00+00:00', type: 'buy', symbol: '', isin: '', name: 'BlackRock LifePath 2055, Index',
  quantity: '1.2345', price: '20.5000', amount: '25.31', fee: '', currency: 'CAD', externalId: 'cl_RRSP_1', account: 'RRSP — Member', account_id: 'agr1',
};

test('recordsToCsv investment header and rows', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([ROW, { ...ROW, type: 'holding', amount: '', externalId: 'cl_RRSP_2' }], 'investment');
  const lines = csv.split('\n');
  assert.equal(lines[0], 'Date,Type,Symbol,ISIN,Name,Quantity,Price,Amount,Fee,Currency,External ID,Account');
  assert.equal(lines[1], '2026-11-14,buy,,,"BlackRock LifePath 2055, Index",1.2345,20.5000,25.31,,CAD,cl_RRSP_1,RRSP — Member');
  assert.equal(lines[2], '2026-11-14,holding,,,"BlackRock LifePath 2055, Index",1.2345,20.5000,,,CAD,cl_RRSP_2,RRSP — Member');
});

test('download uses the investment format and file name', () => {
  const { BE, listeners } = load();
  BE.registerBank('inv', { name: 'Inv', csvFormat: 'investment', fetchAccounts() {}, fetchTransactions() {} });
  let got = null;
  BE.downloadCsv = (csv, filename) => { got = { csv, filename }; };
  let resp = null;
  listeners.message.forEach(fn => fn({ action: 'download-csv', records: [ROW], bankId: 'inv', filenameSuffix: '2026-11-21' }, {}, r => { resp = r; }));
  assert.equal(got.filename, 'inv_investments_2026-11-21.csv');
  assert.ok(got.csv.startsWith('Date,Type,Symbol'));
  assert.equal(resp.success, true);
});

test('bank format unchanged', () => {
  const { BE } = load();
  const csv = BE.recordsToCsv([BE.makeRecord({ canonical_id: 'x', date: '2026-01-01', amount: '1.00' })]);
  assert.ok(csv.startsWith('canonical_id,date,account_id'));
});
