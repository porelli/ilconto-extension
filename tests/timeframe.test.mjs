// Il Conto extension: the timeframe tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const T = () => loadBank(['sidepanel/timeframe.js']).context.Timeframe;
const plain = (v) => JSON.parse(JSON.stringify(v));
const A = { id: 'a', exportKey: 'ka' };
const B = { id: 'b' }; // no exportKey: falls back to id
const TODAY = '2026-11-21';

test('computeRanges since subtracts 7 days', () => {
  const r = T().computeRanges([A], 'since', { ka: { date: '2026-11-21' } }, TODAY, {});
  assert.deepEqual(plain(r), { a: { from: '2026-11-14', to: null } });
});

test('computeRanges falls back to full history without a stored date', () => {
  const r = T().computeRanges([A, B], 'since', { ka: { date: '2026-03-01' } }, TODAY, {});
  assert.deepEqual(plain(r), { a: { from: '2026-02-22', to: null }, b: { from: null, to: null } });
});

test('computeRanges full is unbounded for every account', () => {
  const r = T().computeRanges([A, B], 'full', { ka: { date: '2026-03-01' } }, TODAY, {});
  assert.deepEqual(plain(r), { a: { from: null, to: null }, b: { from: null, to: null } });
});

test('computeRanges custom applies to every account', () => {
  const r = T().computeRanges([A, B], 'custom', {}, TODAY, { from: '2026-01-01', to: '2026-06-30' });
  assert.deepEqual(plain(r), { a: { from: '2026-01-01', to: '2026-06-30' }, b: { from: '2026-01-01', to: '2026-06-30' } });
});

test('nextStored skips partial and failed accounts', () => {
  const ranges = { a: { from: null, to: null }, b: { from: null, to: null } };
  const n = T().nextStored([A, B], 'full', ranges, { a: 'partial', b: 'failed' }, {}, TODAY);
  assert.deepEqual(plain(n), {});
});

test('nextStored never moves backwards', () => {
  const ranges = { a: { from: '2026-01-01', to: '2026-03-31' } };
  const n = T().nextStored([A], 'custom', ranges, { a: 'complete' }, { ka: { date: '2026-11-21' } }, TODAY);
  assert.deepEqual(plain(n), {});
});

test('nextStored custom leaves no gap', () => {
  const stored = { ka: { date: '2026-06-30' } };
  const gap = T().nextStored([A], 'custom', { a: { from: '2026-08-01', to: '2026-09-30' } }, { a: 'complete' }, stored, TODAY);
  assert.deepEqual(plain(gap), {});
  const ok = T().nextStored([A], 'custom', { a: { from: '2026-06-01', to: '2026-09-30' } }, { a: 'complete' }, stored, TODAY);
  assert.equal(ok.ka.date, '2026-09-30');
});

test('nextStored full always sets, using today for an open range', () => {
  const n = T().nextStored([A, B], 'full', { a: { from: null, to: null }, b: { from: null, to: null } }, { a: 'complete', b: 'complete' }, { ka: { date: '2026-01-01' } }, TODAY);
  assert.equal(n.ka.date, TODAY);
  assert.equal(n.b.date, TODAY);
  assert.ok(n.ka.at);
});

test('nextStored since advances to today', () => {
  const n = T().nextStored([A], 'since', { a: { from: '2026-11-07', to: null } }, { a: 'complete' }, { ka: { date: '2026-11-14' } }, TODAY);
  assert.equal(n.ka.date, TODAY);
});

test('filenameSuffix', () => {
  const t = T();
  assert.equal(t.filenameSuffix({ a: { from: null, to: null } }, TODAY), TODAY);
  assert.equal(t.filenameSuffix({ a: { from: '2026-11-14', to: null }, b: { from: '2026-11-20', to: null } }, TODAY), '2026-11-14_to_2026-11-21');
  assert.equal(t.filenameSuffix({ a: { from: null, to: '2020-06-30' } }, TODAY), 'start_to_2020-06-30');
});

test('nextStored never stores a future date', () => {
  const n = T().nextStored([A], 'custom', { a: { from: '2026-11-01', to: '2026-12-31' } }, { a: 'complete' }, { ka: { date: '2026-11-10' } }, TODAY);
  assert.equal(n.ka.date, TODAY);
});

test('nextStored: a first-ever custom export with a start date stores nothing', () => {
  const n = T().nextStored([A], 'custom', { a: { from: '2026-10-22', to: null } }, { a: 'complete' }, {}, TODAY);
  assert.deepEqual(plain(n), {});
});
