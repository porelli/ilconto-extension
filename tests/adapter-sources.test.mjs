// Every `source` a bundled adapter can write, and every one its catalogue
// pack publishes, is one Il Conto takes: [a-z0-9_-], at most 50 characters
// (its import-core `staged_row` and statement balances refuse anything else
// as `bad_source`). Wealthsimple wrote "ilconto.wealthsimple", so each of
// its rows and balances would have been refused (ADR-1003). The code is
// read, not run: each `source` property and `.source =` resolved to the
// strings it can hold, through constants and both arms of a choice; a value
// passed on from another `source` (`account.source`) is held where it was
// written. A value read any other way fails the check, so a new adapter
// can't pass by computing it. The runs' outputs (expected.json) are checked
// too. Synthetic files only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as acorn from 'acorn';

import * as cat from '../scripts/build-catalogue.mjs';
import { ALL } from './helpers/bundled.mjs';
import { ROOT } from './helpers/runner.mjs';

/** Il Conto's rule for a record's source (crates/import-core/src/external.rs, balances.rs). */
const SOURCE = /^[a-z0-9_-]{1,50}$/;
/** The outputs whose records carry a source. */
const WITH_SOURCE = ['accounts', 'transactions', 'balances', 'statements', 'investments', 'grants'];

const isSource = (n) => !n.computed && ((n.type === 'Identifier' && n.name === 'source') || (n.type === 'Literal' && n.value === 'source'));

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (node === null || typeof node !== 'object' || typeof node.type !== 'string') return;
  visit(node);
  for (const [key, value] of Object.entries(node)) if (key !== 'loc') walk(value, visit);
}

/**
 * The sources `code` can write: { values, unresolved }, `unresolved` each
 * value it can't name as `<what>:<line>`.
 */
function sourcesIn(code, what) {
  const program = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowReturnOutsideFunction: true });
  const bindings = new Map();
  const written = [];
  walk(program, (n) => {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) {
      if (!bindings.has(n.id.name)) bindings.set(n.id.name, []);
      bindings.get(n.id.name).push(n.init);
    }
    if (n.type === 'Property' && isSource(n.key)) written.push(n.value);
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && isSource(n.left.property)) written.push(n.right);
  });
  const values = new Set();
  const unresolved = [];
  const resolve = (n, seen) => {
    if (n.type === 'Literal' && typeof n.value === 'string') values.add(n.value);
    else if (n.type === 'TemplateLiteral' && n.expressions.length === 0) values.add(n.quasis[0].value.cooked);
    else if (n.type === 'ConditionalExpression') {
      resolve(n.consequent, seen);
      resolve(n.alternate, seen);
    } else if (n.type === 'LogicalExpression') {
      resolve(n.left, seen);
      resolve(n.right, seen);
    } else if (n.type === 'MemberExpression' && isSource(n.property)) {
      // Passed on from another source, checked where it was written.
    } else if (n.type === 'Identifier' && bindings.has(n.name) && !seen.has(n.name)) {
      for (const init of bindings.get(n.name)) resolve(init, new Set([...seen, n.name]));
    } else unresolved.push(`${what}:${n.loc.start.line}`);
  };
  for (const n of written) resolve(n, new Set());
  return { values: [...values].sort(), unresolved };
}

/** Every `source` string in an expected.json's outputs. */
function outputSources(expected) {
  const out = new Set();
  walk2(expected.outputs);
  function walk2(v) {
    if (Array.isArray(v)) v.forEach(walk2);
    else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'source') out.add(x);
        else walk2(x);
      }
    }
  }
  return [...out].sort();
}

const bad = (values) => values.filter((v) => typeof v !== 'string' || !SOURCE.test(v));

describe('the check itself', () => {
  test('finds a constant Il Conto refuses, through both arms of a choice', () => {
    const { values, unresolved } = sourcesIn([
      'const SOURCE = "ilconto.example";',
      'const OTHER = `other`;',
      'ctx.output.accounts([{ source: SOURCE }]);',
      'ctx.output.balances([{ "source": x ? OTHER : "Card" }]);',
      'row.source = "fine_one";',
      'ctx.output.transactions([{ source: account.source }]);',
    ].join('\n'), 'example.js');
    assert.deepEqual(values, ['Card', 'fine_one', 'ilconto.example', 'other']);
    assert.deepEqual(unresolved, []);
    assert.deepEqual(bad(values), ['Card', 'ilconto.example']);
  });

  test('a source it can\'t name fails, with where it is', () => {
    const { unresolved } = sourcesIn('const p = "x";\nout({ source: p + site.kind });\nout({ source: read() });\nout({ source });', 'example.js');
    assert.deepEqual(unresolved, ['example.js:2', 'example.js:3', 'example.js:4']);
  });

  test('a longer source than Il Conto keeps fails', () => {
    assert.deepEqual(bad(['a'.repeat(50), 'a'.repeat(51)]), ['a'.repeat(51)]);
  });
});

describe('every bundled adapter writes only sources Il Conto takes', () => {
  for (const name of ALL) {
    test(name, () => {
      const dir = path.join(ROOT, 'adapters', name);
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'adapter.json'), 'utf8'));
      const values = new Set();
      for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
        const found = sourcesIn(fs.readFileSync(path.join(dir, file), 'utf8'), `adapters/${name}/${file}`);
        assert.deepEqual(found.unresolved, [], 'each source is a string the code names');
        found.values.forEach((v) => values.add(v));
      }
      const expected = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
      const ran = outputSources(expected);
      assert.deepEqual(bad([...values]), [], `adapters/${name}/adapter.js`);
      assert.deepEqual(bad(ran), [], `adapters/${name}/expected.json`);
      // What a run wrote is among what the code names.
      for (const s of ran) assert.ok(values.has(s), `${s} is one the code names`);
      if (manifest.outputs.some((o) => WITH_SOURCE.includes(o))) assert.ok(values.size > 0, 'its records name a source');
    });
  }
});

const temps = [];
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test('the signed catalogue publishes only sources Il Conto takes', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-sources-test-'));
  temps.push(out);
  const { packs } = cat.build({ out: path.join(out, 'catalogue'), key: cat.readSecretKey(cat.newKey().key), maintainers: ['a-maintainer'] });
  assert.deepEqual(Object.keys(packs).sort(), ALL.map((n) => `ilconto.${n}`).sort());
  for (const [id, pack] of Object.entries(packs)) {
    const found = sourcesIn(pack.code, `${id} code`);
    assert.deepEqual(found.unresolved, [], id);
    assert.deepEqual(bad(found.values), [], id);
    assert.ok(pack.fixtures['expected.json'] !== undefined, `${id} publishes its expected run`);
    assert.deepEqual(bad(outputSources(JSON.parse(pack.fixtures['expected.json']))), [], `${id} expected.json`);
  }
});
