// Il Conto extension: the panel-storage tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));
const load = (store) => loadBank(['sidepanel/timeframe.js', 'sidepanel/panel-storage.js'], { chromeStorage: store }).context.PanelStorage;
const ACCTS = [{ id: 'a', exportKey: 'ka' }, { id: 'b' }];

test('loadStored reads lastExport keys by exportKey', async () => {
  const PS = load({ 'lastExport:td:ka': { date: '2026-11-01', at: 'x' }, 'lastExport:bmo:b': { date: '2020-01-01' } });
  assert.deepEqual(plain(await PS.loadStored('td', ACCTS)), { ka: { date: '2026-11-01', at: 'x' } });
});

test('saveStored writes lastExport keys', async () => {
  const store = {};
  const PS = load(store);
  await PS.saveStored('td', { ka: { date: '2026-11-21', at: 'y' } });
  assert.deepEqual(store, { 'lastExport:td:ka': { date: '2026-11-21', at: 'y' } });
});

test('timeframe choice is remembered per bank', async () => {
  const store = {};
  const PS = load(store);
  assert.equal(await PS.loadChoice('td'), null);
  await PS.saveChoice('td', 'custom');
  assert.equal(await PS.loadChoice('td'), 'custom');
  assert.equal(await PS.loadChoice('bmo'), null);
});

test('afterDownload stores dates for complete accounts only', async () => {
  const store = {};
  const PS = load(store);
  const saved = await PS.afterDownload({ success: true, filename: 'x.csv' }, {
    bankId: 'td', accounts: ACCTS, choice: 'full',
    ranges: { a: { from: null, to: null }, b: { from: null, to: null } },
    status: { a: 'complete', b: 'partial' }, stored: {}, today: '2026-11-21',
  });
  assert.deepEqual(Object.keys(store), ['lastExport:td:ka']);
  assert.equal(store['lastExport:td:ka'].date, '2026-11-21');
  assert.deepEqual(plain(Object.keys(saved)), ['ka']);
});

test('lastExport is not written when the download fails', async () => {
  const store = {};
  const PS = load(store);
  await PS.afterDownload({ error: 'disk full' }, {
    bankId: 'td', accounts: ACCTS, choice: 'full',
    ranges: { a: { from: null, to: null } }, status: { a: 'complete' }, stored: {}, today: '2026-11-21',
  });
  assert.deepEqual(store, {});
});

test('a missing or unsuccessful download response stores nothing', async () => {
  const store = {};
  const PS = load(store);
  const ctx = { bankId: 'td', accounts: ACCTS, choice: 'full', ranges: { a: { from: null, to: null } }, status: { a: 'complete' }, stored: {}, today: '2026-11-21' };
  await PS.afterDownload(undefined, ctx);
  await PS.afterDownload({}, ctx);
  assert.deepEqual(store, {});
});

test('theme defaults to system and is remembered', async () => {
  const store = {};
  const PS = load(store);
  assert.equal(await PS.loadTheme(), 'system');
  await PS.saveTheme('dark');
  assert.equal(await PS.loadTheme(), 'dark');
  assert.equal(store.theme, 'dark');
});

test('loadAll returns every stored item', async () => {
  const PS = load({ 'lastExport:td:a': { date: '2026-11-01' }, theme: 'light' });
  assert.deepEqual(plain(await PS.loadAll()), { 'lastExport:td:a': { date: '2026-11-01' }, theme: 'light' });
});

test('afterCheck stores dates for complete accounts when nothing new was found', async () => {
  const store = {};
  const PS = load(store);
  const saved = await PS.afterCheck({
    bankId: 'ing', accounts: ACCTS, choice: 'since',
    ranges: { a: { from: '2026-11-01', to: null }, b: { from: '2026-11-01', to: null } },
    status: { a: 'complete', b: 'failed' }, stored: {}, today: '2026-11-21',
  });
  assert.deepEqual(Object.keys(store), ['lastExport:ing:ka']);
  assert.equal(store['lastExport:ing:ka'].date, '2026-11-21');
  assert.deepEqual(plain(Object.keys(saved)), ['ka']);
});
