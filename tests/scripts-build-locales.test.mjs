// The word tables' build and form (scripts/build-locales.mjs, ADR-1096):
// runner/locales.js and _locales in a build, the tables written back in
// their one form (placeholders made from the English message), and the keys
// a language lacks. Synthetic tables only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { BASE, build, bundleText, COMPLETE, fileText, format, formatTable, LOCALES, main, missing, placeholdersOf, readTables, readUnreviewed, ROOT, UNREVIEWED, unreviewedText } from '../scripts/build-locales.mjs';

/** A checkout of synthetic tables, `tables` by language, each file as given. */
function checkout(tables) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-locales-'));
  for (const [lang, table] of Object.entries(tables)) {
    fs.mkdirSync(path.join(dir, LOCALES, lang), { recursive: true });
    fs.writeFileSync(path.join(dir, LOCALES, lang, 'messages.json'), typeof table === 'string' ? table : JSON.stringify(table));
  }
  return dir;
}

test('placeholders: each $name$ once, in the order first used, lowercase; $$ is none', () => {
  assert.deepEqual(placeholdersOf('$Name$ sent $n$ to $name$ for $$5'), ['name', 'n']);
  assert.deepEqual(placeholdersOf('none'), []);
  assert.equal(BASE, 'en');
  assert.equal(ROOT, path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'));
});

test('the one form: keys sorted, message, description, placeholders from the English message', () => {
  const en = { b_x: { message: 'To $url$ as $name$', description: 'Where it went' }, a_y: { message: 'plain', description: '' } };
  const fr = { b_x: { message: '$name$ vers $url$' } };
  const formed = formatTable(en, en);
  assert.deepEqual(Object.keys(formed), ['a_y', 'b_x']);
  assert.deepEqual(formed.a_y, { message: 'plain' });
  assert.deepEqual(formed.b_x, { message: 'To $url$ as $name$', description: 'Where it went', placeholders: { url: { content: '$1' }, name: { content: '$2' } } });
  // French numbers them as English does: a browser fills both from the same values.
  assert.deepEqual(formatTable(fr, en).b_x.placeholders, formed.b_x.placeholders);
  // A key English lacks keeps its own (the check refuses it anyway).
  assert.deepEqual(formatTable({ z_z: { message: '$a$' } }, en).z_z.placeholders, { a: { content: '$1' } });
  assert.equal(fileText({ a: 1 }), '{\n  "a": 1\n}\n');
});

test('--format writes back only the tables not in their form; --missing lists what a language lacks', () => {
  const en = { a_x: { message: 'One $n$' }, a_y: { message: 'Two' } };
  const dir = checkout({ en: fileText(formatTable(en, en)), fr: { a_x: { message: 'Un $n$' } } });
  const logged = [];
  assert.equal(main(['--format'], dir, (l) => logged.push(l)), 0);
  assert.deepEqual(logged, ['Formatted: fr']);
  assert.deepEqual(format(dir), []);
  assert.equal(main(['--format'], dir, (l) => logged.push(l)), 0);
  assert.equal(logged.at(-1), 'The word tables are in their form.');
  assert.deepEqual(readTables(dir).fr.a_x.placeholders, { n: { content: '$1' } });
  assert.deepEqual(missing('fr', dir), { a_y: 'Two' });
  assert.deepEqual(missing('de', dir), { a_x: 'One $n$', a_y: 'Two' }, 'a language with no table lacks them all');
  assert.equal(main(['--missing', 'fr'], dir, (l) => logged.push(l)), 0);
  assert.deepEqual(logged.slice(-2), ['a_y\tTwo', '1 of 2 keys have no fr words.']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a language's drafts: its _unreviewed.json's keys, written back sorted and once each, never in a build", () => {
  const en = { a_x: { message: 'One' }, a_y: { message: 'Two' } };
  const dir = checkout({ en: fileText(formatTable(en, en)), fr: fileText(formatTable(en, en)), it: fileText(formatTable(en, en)) });
  fs.writeFileSync(path.join(dir, LOCALES, 'fr', UNREVIEWED), unreviewedText(['a_y']));
  fs.writeFileSync(path.join(dir, LOCALES, 'it', UNREVIEWED), JSON.stringify(['a_y', 'a_x', 'a_y']));
  assert.deepEqual(readUnreviewed(dir), { en: [], fr: ['a_y'], it: ['a_y', 'a_x', 'a_y'] }, 'none without a list');
  assert.deepEqual(format(dir), ['it'], 'only the list not in its form');
  assert.equal(fs.readFileSync(path.join(dir, LOCALES, 'it', UNREVIEWED), 'utf8'), '[\n  "a_x",\n  "a_y"\n]\n');
  // A table and its list both out of form: the language once.
  fs.writeFileSync(path.join(dir, LOCALES, 'it', 'messages.json'), JSON.stringify(en));
  fs.writeFileSync(path.join(dir, LOCALES, 'it', UNREVIEWED), JSON.stringify(['a_y', 'a_x']));
  assert.deepEqual(format(dir), ['it']);
  assert.deepEqual(format(dir), []);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-locales-out-'));
  build(out, dir);
  for (const lang of ['en', 'fr', 'it']) assert.deepEqual(fs.readdirSync(path.join(out, LOCALES, lang)), ['messages.json'], `${lang}: the browsers' file only`);
  assert.deepEqual(COMPLETE, ['en', 'fr', 'it', 'de', 'es', 'pt']);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});

test('a build: the tables as the browsers read them, and runner/locales.js with all of them', () => {
  const dir = checkout({ en: { a_x: { message: 'One' } }, fr: { a_x: { message: 'Un' } } });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-locales-out-'));
  fs.mkdirSync(path.join(out, LOCALES, 'old'), { recursive: true });
  const logged = [];
  assert.equal(main([out], dir, (l) => logged.push(l)), 0);
  assert.deepEqual(logged, [`Word tables in ${out}: en, fr`]);
  assert.deepEqual(fs.readdirSync(path.join(out, LOCALES)).sort(), ['en', 'fr'], 'a table gone from the checkout is gone from the build');
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(out, 'runner', 'locales.js'), 'utf8'), ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.IlContoLocales)), readTables(dir));
  assert.match(bundleText({}), /^\/\/ Generated by scripts\/build-locales\.mjs/);
  assert.deepEqual(build(out, dir), ['en', 'fr']);
  // No folder: how it is used.
  assert.equal(main([], dir, (l) => logged.push(l)), 2);
  assert.match(logged.at(-1), /^usage: /);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});
