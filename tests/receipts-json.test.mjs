// Il Conto extension: the receipts-json tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const load = () => loadBank(['content/common.js'], { hostname: 'www.costco.ca', pathname: '/myaccount/' });
const R1 = { id: 'shop_1', kind: 'in_store', date: '2026-08-18', time: '18:39', merchant: 'Shop', currency: 'CAD', lines: [], subtotal: '1.00', taxes: [], total: '1.00', _rangeKey: 'receipts' };
const R0 = { ...R1, id: 'shop_0', date: '2026-01-02' };

test('receiptsJson wraps receipts in the ilconto.receipts v1 envelope, oldest first, internal keys dropped', () => {
  const { BE } = load();
  const j = JSON.parse(BE.receiptsJson([R1, R0], 'shop.ca', '2026-11-22T10:00:00Z'));
  assert.equal(j.format, 'ilconto.receipts');
  assert.equal(j.version, 1);
  assert.equal(j.source, 'shop.ca');
  assert.equal(j.exported_at, '2026-11-22T10:00:00Z');
  assert.deepEqual(j.receipts.map(r => r.id), ['shop_0', 'shop_1']);
  assert.ok(j.receipts.every(r => !Object.keys(r).some(k => k.startsWith('_'))));
});

test('download writes one receipts JSON file for a receipts client', () => {
  const { BE, listeners } = load();
  BE.registerBank('shop', { name: 'Shop', csvFormat: 'receipts', receiptSource: 'shop.ca', fetchAccounts() {}, fetchTransactions() {} });
  const got = [];
  BE.downloadCsv = (content, filename, type) => { got.push({ content, filename, type }); };
  let resp = null;
  listeners.message.forEach(fn => fn({ action: 'download-csv', records: [R1, R0], bankId: 'shop', filenameSuffix: '2026-11-22' }, {}, r => { resp = r; }));
  assert.deepEqual(got.map(g => [g.filename, g.type]), [['shop_receipts_2026-11-22.json', 'application/json;charset=utf-8;']]);
  const j = JSON.parse(got[0].content);
  assert.equal(j.source, 'shop.ca');
  assert.equal(j.receipts.length, 2);
  assert.equal(resp.filename, 'shop_receipts_2026-11-22.json');
});

test('detectBank: costco.ca and the Loblaw banners', () => {
  assert.equal(load().BE.detectBank(), 'costco');
  for (const h of ['www.loblaws.ca', 'www.nofrills.ca', 'www.yourindependentgrocer.ca', 'www.provigo.ca', 'www.realcanadiansuperstore.ca', 'www.zehrs.ca', 'www.valumart.ca', 'www.fortinos.ca', 'www.maxi.ca', 'www.wholesaleclub.ca', 'www.independentcitymarket.ca', 'www.atlanticsuperstore.ca', 'www.dominionstores.ca'])
    assert.equal(loadBank(['content/common.js'], { hostname: h, pathname: '/' }).BE.detectBank(), 'loblaw', h);
});
