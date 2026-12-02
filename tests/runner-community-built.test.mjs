// Adapters built with the household's AI, kept as local adapters
// (runner/community.js, ADR-1180 decision 6, ADR-1181): origin `ai` with its
// synthetic site, a repair of a bundled adapter under `local.<site>` naming
// it, a repair of the person's own as a waiting update with its diff, and
// the official fix that arrives (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getDomain } from 'tldts';

import { load } from './helpers/runner.mjs';
import { recipeDraft } from './helpers/drafts.mjs';

const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

function world() {
  const store = {};
  const api = { storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => '2026-12-01T00:00:00Z', diff: Draft.diffLines });
  return { kept, store };
}

const checked = (over) => Draft.checkDraft(recipeDraft({ over }), { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable: (h) => getDomain(h) }).draft;
const BUNDLED = { 'example.example-bank': { manifest: { id: 'example.example-bank', name: 'Example Bank', version: '1.1.0' } } };

test('a draft approved is a local adapter of origin ai, with its synthetic site; its domains approved first', async () => {
  const { kept } = world();
  const draft = checked();
  await assert.rejects(kept.keepBuilt(draft, BUNDLED, ['bank.example']), (e) => e.code === 'approval_missing');
  await assert.rejects(kept.keepBuilt({ ...draft, manifest: { ...draft.manifest, id: 'example.example-bank' } }, BUNDLED, ['bank.example', '*.bank.example']), /ships/);
  assert.deepEqual(await kept.keepBuilt(draft, BUNDLED, ['bank.example', '*.bank.example'], null), { id: 'local.example-bank-ai', waiting: false });
  const record = await kept.get('local.example-bank-ai');
  assert.deepEqual([record.origin, record.review, record.source, record.entry.domain, Object.keys(record.site).sort()], ['ai', 'local', '', 'bank.example', ['expected.json', 'harness.json', 'pages/accounts.html', 'pages/activity.html', 'pages/not-found.html', 'pages/site.json']]);
  assert.equal(JSON.parse(record.json).id, 'local.example-bank-ai');
  assert.equal(record.repairs, undefined);
  const listed = community.summary('local.example-bank-ai', record.manifest, 'local', record);
  assert.deepEqual([listed.built, listed.repairs], [true, null]);
  assert.deepEqual([community.summary('x', record.manifest, 'local').built], [false]);
  await assert.rejects(kept.keepBuilt(draft, BUNDLED, ['bank.example', '*.bank.example'], null), (e) => e.code === 'id_taken');
  // A code draft keeps its adapter.js and adapter.json as given; past the limit it is refused.
  const code = { ...draft, id: 'local.code', target: 'code', manifest: { ...draft.manifest, id: 'local.code' }, source: 'defineAdapter(() => {});', json: '{"id": "local.code"}', entry: null };
  await kept.keepBuilt(code, BUNDLED, ['bank.example', '*.bank.example'], null);
  assert.deepEqual([(await kept.get('local.code')).source, (await kept.get('local.code')).json, (await kept.get('local.code')).entry], ['defineAdapter(() => {});', '{"id": "local.code"}', undefined]);
  await assert.rejects(kept.keepBuilt({ ...code, manifest: { ...code.manifest, id: 'local.big' }, source: 'x'.repeat(community.SOURCE_BYTES + 1) }, BUNDLED, ['bank.example', '*.bank.example'], null), /too large|1 MiB|larger/i);
});

test("a repair of a bundled adapter names it and steps aside for its fix; a repair of the person's own waits as an update", async () => {
  const { kept } = world();
  const repair = checked({ id: 'local.example-bank' });
  await kept.keepBuilt(repair, BUNDLED, ['bank.example', '*.bank.example'], { id: 'example.example-bank', origin: 'bundled', version: '1.0.0' });
  const record = await kept.get('local.example-bank');
  assert.deepEqual(record.repairs, { id: 'example.example-bank', version: '1.0.0', origin: 'bundled' });
  assert.deepEqual(community.summary('local.example-bank', record.manifest, 'local', record).repairs, { id: 'example.example-bank', version: '1.0.0' });
  // The official one is newer: its fix arrived, until the person keeps the repair over that version.
  assert.deepEqual(await kept.fixes(BUNDLED, Draft.compareVersions), [{ id: 'local.example-bank', name: 'Example Bank (AI)', original: 'example.example-bank', original_name: 'Example Bank', version: '1.1.0' }]);
  assert.deepEqual(await kept.fixes({ 'example.example-bank': { manifest: { version: '1.0.0' } } }, Draft.compareVersions), []);
  assert.deepEqual(await kept.fixes({}, Draft.compareVersions), []);
  await kept.keep('local.example-bank', { ...record, repairs: { ...record.repairs, kept_over: '1.1.0' } });
  assert.deepEqual(await kept.fixes(BUNDLED, Draft.compareVersions), []);
  // Repairing it again (its own now): a waiting update, the version in use kept, with its diff.
  const again = checked({ id: 'local.example-bank', version: '0.1.1', hosts: ['bank.example'] });
  again.entry = { ...again.entry, recipe: again.entry.recipe.replace('"max_pages": 12', '"max_pages": 6') };
  assert.deepEqual(await kept.keepBuilt(again, BUNDLED, ['bank.example', '*.bank.example'], { id: 'local.example-bank', origin: 'ai', version: '0.1.0' }), { id: 'local.example-bank', waiting: true });
  assert.equal((await kept.get('local.example-bank')).manifest.version, '0.1.0', 'the approved version runs meanwhile');
  assert.deepEqual((await kept.get('local.example-bank')).update.repairs.id, 'example.example-bank');
  const waiting = await kept.waiting();
  assert.deepEqual(waiting, [{ repository: null, repository_name: null, local: true, id: 'local.example-bank', name: 'Example Bank (AI)', version: '0.1.1', installed: '0.1.0', added: [] }]);
  const update = await kept.update('local.example-bank');
  assert.deepEqual([update.from, update.version, update.added], ['0.1.0', '0.1.1', []]);
  assert.deepEqual(update.diff.filter((d) => d.op !== ' ').map((d) => `${d.op}${d.line.trim()}`), ['+"max_pages": 6', '-"max_pages": 12']);
  assert.equal(await kept.applyUpdate('local.example-bank'), 'local.example-bank');
  const now = await kept.get('local.example-bank');
  assert.deepEqual([now.manifest.version, now.update, now.added], ['0.1.1', undefined, '2026-12-01T00:00:00Z']);
  await assert.rejects(kept.update('local.example-bank'), (e) => e.code === 'no_update');
  await assert.rejects(kept.applyUpdate('nothing'), (e) => e.code === 'no_update');
  await assert.rejects(kept.update('nothing'), (e) => e.code === 'no_update');
  // A repair of a code adapter of the person's own, without a `repairs`: none on its update.
  const own = { ...checked({ id: 'local.mine' }) };
  await kept.keepBuilt(own, BUNDLED, ['bank.example', '*.bank.example'], null);
  await kept.keepBuilt(checked({ id: 'local.mine', version: '0.2.0' }), BUNDLED, ['bank.example', '*.bank.example'], { id: 'local.mine', origin: 'ai', version: '0.1.0' });
  assert.equal(Object.hasOwn((await kept.get('local.mine')).update, 'repairs'), false);
  const code = { ...own, target: 'code', source: 'a\nb', json: '{}', entry: null, manifest: { ...own.manifest, id: 'local.c' } };
  await kept.keepBuilt(code, BUNDLED, ['bank.example', '*.bank.example'], null);
  await kept.keepBuilt({ ...code, source: 'a\nc', manifest: { ...code.manifest, version: '0.2.0' } }, BUNDLED, ['bank.example', '*.bank.example'], { id: 'local.c', origin: 'ai' });
  assert.deepEqual((await kept.update('local.c')).diff, [{ op: ' ', line: 'a' }, { op: '+', line: 'c' }, { op: '-', line: 'b' }]);
});

test("what the person submitted: Il Conto's own version arrived once bundled or added from its catalogue, or listed there to add (ADR-1183 decision 6)", async () => {
  const { kept } = world();
  await kept.keepBuilt(checked({ id: 'local.example-bank-ai' }), BUNDLED, ['bank.example', '*.bank.example'], null);
  const submissions = { 'local.example-bank-ai': { id: 'ilconto.example-bank-ai', version: '0.1.0' }, 'local.gone': { id: 'ilconto.gone' }, 'local.broken': null };
  assert.deepEqual(await kept.accepted(BUNDLED, submissions), [], 'not arrived');
  assert.deepEqual(await kept.accepted(BUNDLED, submissions, ['ilconto.example-bank-ai']), [{ id: 'local.example-bank-ai', name: 'Example Bank (AI)', original: 'ilconto.example-bank-ai', original_name: 'Example Bank (AI)', version: null, accepted: 'listed' }]);
  const bundled = { ...BUNDLED, 'ilconto.example-bank-ai': { manifest: { name: 'Example Bank', version: '1.0.0' } } };
  assert.deepEqual(await kept.accepted(bundled, submissions), [{ id: 'local.example-bank-ai', name: 'Example Bank (AI)', original: 'ilconto.example-bank-ai', original_name: 'Example Bank', version: '1.0.0', accepted: 'bundled' }]);
  // Added from Il Conto's own catalogue (never someone's).
  await kept.keep('ilconto.example-bank-ai', { manifest: { name: 'Example Bank', version: '1.0.1' }, origin: 'catalogue', catalogue: { official: true } });
  assert.deepEqual((await kept.accepted(BUNDLED, submissions)).map((a) => [a.accepted, a.version]), [['catalogue', '1.0.1']]);
  await kept.keep('ilconto.example-bank-ai', { manifest: { name: 'Example Bank', version: '1.0.1' }, origin: 'catalogue', catalogue: { official: false } });
  assert.deepEqual(await kept.accepted(BUNDLED, submissions), []);
  // Kept over: not asked again for that one.
  const mine = await kept.get('local.example-bank-ai');
  await kept.keep('local.example-bank-ai', { ...mine, accepted: { id: 'ilconto.example-bank-ai', kept_over: 'bundled 1.0.0' } });
  assert.deepEqual(await kept.accepted(bundled, submissions), []);
  // A submission of an adapter that came from a catalogue isn't the person's.
  await kept.keep('local.example-bank-ai', { ...mine, origin: 'catalogue' });
  assert.deepEqual(await kept.accepted(bundled, submissions), []);
  assert.deepEqual(await kept.accepted(bundled, undefined), []);
});
