// Il Conto extension: the banks tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));
const Banks = () => loadBank(['sidepanel/banks.js']).context.Banks;
const names = (groups) => plain(groups.map(g => [g.country.code, g.banks.map(b => b.id)]));

test('registry has every supported bank id', () => {
  const ids = Banks().LIST.filter(b => b.status === 'supported').map(b => b.id).sort();
  assert.deepEqual(plain(ids), ['australiansuper', 'bmo', 'canadalife', 'commbank', 'costco', 'ctfs', 'fidelity', 'ing', 'loblaw', 'morganstanley', 'tangerine', 'td', 'td_webbroker', 'ubank', 'vanguard', 'wealthsimple']);
  for (const b of Banks().LIST) assert.match(b.url, /^https:\/\//);
});

test('group filters by name, alias and country', () => {
  const B = Banks();
  assert.deepEqual(names(B.group(B.LIST, 'ub')), [['AU', ['ubank']]]);
  assert.deepEqual(names(B.group(B.LIST, 'netbank')), [['AU', ['commbank']]]);
  const ca = B.group(B.LIST, 'canada');
  assert.equal(ca.length, 1);
  assert.equal(ca[0].country.code, 'CA');
  assert.ok(ca[0].banks.length >= 6);
  const all = B.group(B.LIST, '');
  assert.deepEqual(plain(all.map(g => g.country.code)), ['CA', 'AU', 'US']);
});

test('filter hides empty groups', () => {
  const B = Banks();
  assert.deepEqual(plain(B.group(B.LIST, 'zzz')), []);
  assert.deepEqual(names(B.group(B.LIST, '  TANGERINE ')), [['CA', ['tangerine']]]);
});

test('summarize keeps the latest date per bank', () => {
  const s = Banks().summarize({
    'lastExport:td:a': { date: '2026-10-01' },
    'lastExport:td:b': { date: '2026-11-15' },
    'lastExport:bmo:x': { date: '2026-01-01' },
  });
  assert.deepEqual(plain(s), { td: '2026-11-15', bmo: '2026-01-01' });
});

test('summarize ignores non-export keys', () => {
  const s = Banks().summarize({ 'timeframe:td': 'since', theme: 'dark', 'lastExport:ubank:a': { at: 'x' } });
  assert.deepEqual(plain(s), {});
});

test('relative dates and due flag', () => {
  const r = Banks().relative;
  assert.deepEqual(plain(r(null, '2026-11-21')), { text: 'Never downloaded/checked', due: false });
  assert.deepEqual(plain(r('2026-11-21', '2026-11-21')), { text: 'Last download/check today', due: false });
  assert.deepEqual(plain(r('2026-11-20', '2026-11-21')), { text: 'Last download/check yesterday', due: false });
  assert.deepEqual(plain(r('2026-10-22', '2026-11-21')), { text: 'Last download/check 30 days ago', due: false });
  assert.deepEqual(plain(r('2026-10-21', '2026-11-21')), { text: 'Last download/check 31 days ago', due: true });
});

test('meta line: unsupported banks say Coming soon, supported ones their last export', () => {
  const B = Banks();
  const ing = B.LIST.find(b => b.id === 'ing');
  const soon = { ...ing, status: 'soon' }; // every listed bank is supported now
  assert.deepEqual(plain(B.meta(soon, '2026-01-01', '2026-11-21')), { text: 'Coming soon', due: false });
  assert.deepEqual(plain(B.meta(ing, null, '2026-11-21')), { text: 'Never downloaded/checked', due: false });
  assert.deepEqual(plain(B.meta(ing, '2026-10-21', '2026-11-21')), { text: 'Last download/check 31 days ago', due: true });
});

test('logFilename formats local date and time', () => {
  assert.equal(Banks().logFilename(new Date(2026, 10, 21, 9, 5, 7)), 'bank-extract-log-2026-11-21_090507.txt');
});

test('stores are searchable by "receipts" and their banner names', () => {
  const B = Banks();
  assert.deepEqual(names(B.group(B.LIST, 'no frills')), [['CA', ['loblaw']]]);
  assert.deepEqual(names(B.group(B.LIST, 'receipts')), [['CA', ['costco', 'loblaw']]]);
});

test('sections split banks from supermarkets, each grouped by country', () => {
  const B = Banks();
  const s = B.sections(B.LIST, '');
  assert.deepEqual(plain(s.map(x => [x.kind, x.title])), [['bank', 'Banks & investments'], ['store', 'Supermarkets']]);
  assert.deepEqual(names(s[1].groups), [['CA', ['costco', 'loblaw']]]);
  assert.ok(!s[0].groups.some(g => g.banks.some(b => ['costco', 'loblaw'].includes(b.id))));
  assert.deepEqual(plain(B.sections(B.LIST, 'supermarket').map(x => x.kind)), ['store']);
  assert.deepEqual(plain(B.sections(B.LIST, 'tangerine').map(x => x.kind)), ['bank']);
  assert.deepEqual(plain(B.sections(B.LIST, 'zzz')), []);
});
