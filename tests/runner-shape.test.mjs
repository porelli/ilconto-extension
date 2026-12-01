// Il Conto's masked outline and its checks (ADR-1136) through the pin the
// extension masks with (vendor/ilconto/recipe-adapter.js, the recipe
// runner's `shape` export): every case of Il Conto's corpus
// (crates/site-recipe/tests/fixtures/shape, pinned with the runtime) gives
// here what it gives in Rust, so the extension's masks are the server's
// checks (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { load, ROOT } from './helpers/runner.mjs';

const runtime = load('tests/helpers/ilconto-runtime.cjs');
const shape = runtime.recipes;
const CORPUS = path.join(ROOT, 'tests', 'fixtures', 'ilconto', 'crates', 'site-recipe', 'tests', 'fixtures', 'shape');
const plain = (v) => JSON.parse(JSON.stringify(v));

test('the pin has the five functions the build page masks and checks with', () => {
  for (const name of ['outlinePage', 'shapeJson', 'requestPattern', 'checkShape', 'checkFixture']) assert.equal(typeof shape[name], 'function', name);
});

const cases = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.json')).sort();
assert.ok(cases.length > 30, 'the corpus is pinned');
for (const file of cases) {
  const c = JSON.parse(fs.readFileSync(path.join(CORPUS, file), 'utf8'));
  test(`the corpus: ${file} (${c.about})`, async () => {
    if (c.kind === 'check_shape') {
      assert.deepEqual(plain(await shape.checkShape(c.input.shape, c.input.seen)), c.leaks);
      return;
    }
    if (c.kind === 'check_fixture') {
      assert.deepEqual(plain(await shape.checkFixture(c.input.files, c.input.seen)), c.leaks);
      return;
    }
    const masked = c.kind === 'outline' ? await shape.outlinePage(c.input)
      : c.kind === 'json' ? await shape.shapeJson(c.input)
        : await shape.requestPattern(c.input);
    assert.equal(masked.text, c.text);
    assert.deepEqual([...masked.seen].sort(), [...c.seen].sort());
    for (const gone of c.absent || []) assert.equal(masked.text.includes(gone), false, gone);
    // What it masked passes its check, the values it replaced given as seen.
    const field = c.kind === 'outline' ? { outline: masked.text, answers: [], requests: [], notes: [] }
      : c.kind === 'json' ? { outline: '', answers: [masked.text], requests: [], notes: [] }
        : { outline: '', answers: [], requests: [masked.text], notes: [] };
    assert.deepEqual(plain(await shape.checkShape(field, masked.seen)), []);
  });
}

test("the extension's notes to the model pass the check: codes, field names and counts as shapes", async () => {
  const Draft = load('runner/draft.js');
  const notes = [
    ...Draft.notesOf([{ code: 'host_not_seen', field: 'adapter.json hosts[1]' }, { code: 'write_not_asked', field: 'adapter.json writes[0]' }]),
    'check run: outcome site_changed; refusals output_invalid; counts {"accounts": 9}',
    "look refused: not https on one of the build's hosts",
    'synthetic site: outcome failed; refusals none; expected.json not matched',
    'fixture refused: seen at pages/activity.html',
  ];
  assert.deepEqual(plain(await shape.checkShape({ outline: '', answers: [], requests: [], notes }, [])), []);
});
