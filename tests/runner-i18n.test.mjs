// The extension's word tables (`_locales/<lang>/messages.json`) and their
// lookup (runner/i18n.js, ADR-1096): the language chosen, placeholders,
// plurals, English for a key a language lacks, coded messages from the
// background worded by a page, a page's static words; and the check that
// holds the tables to the code: every key the code, the pages and the
// manifests use has English words, no table has a key English lacks or a
// placeholder its English doesn't, and every table is in its one form.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeDom, inBrowser, load, locales, ROOT } from './helpers/runner.mjs';
import { COMPLETE, fileText, formatTable, placeholdersOf, readUnreviewed, unreviewedText } from '../scripts/build-locales.mjs';

const I18n = load('runner/i18n.js');
const TABLES = locales();
const DRAFTS = readUnreviewed();
const EN = TABLES.en;

test('the language: the browser\'s when a table has it (its region dropped), else English', () => {
  assert.deepEqual(I18n.languages(), ['en', 'de', 'es', 'fr', 'it', 'pt']);
  for (const [tag, want] of [['fr', 'fr'], ['fr-CA', 'fr'], ['FR_be', 'fr'], ['en-AU', 'en'], ['de-DE', 'de'], ['it-CH', 'it'], ['es-MX', 'es'], ['pt-BR', 'pt'], ['pt-PT', 'pt'], ['ja-JP', 'en'], ['', 'en'], [undefined, 'en']]) {
    assert.equal(I18n.language(tag), want, String(tag));
  }
  assert.equal(I18n.here({ language: 'fr-FR' }), 'fr');
  assert.equal(I18n.here({}), 'en');
  assert.equal(I18n.here(null), 'en');
  assert.equal(I18n.here(), 'en', "Node's own: no navigator language");
});

test('words: placeholders by name, $$ a dollar sign, English (and said so) for a key a language lacks', () => {
  assert.equal(I18n.say('en', 'sources_removed', { name: 'Example Bank' }), 'Removed Example Bank.');
  assert.equal(I18n.say('fr', 'sources_removed', { name: 'Example Bank' }), 'Example Bank retiré.');
  assert.equal(I18n.say('en', 'sources_removed', { NAME: 'x' }), 'Removed .', 'by its own name only, as written');
  assert.equal(I18n.say('en', 'sources_removed'), 'Removed .', 'a value not given is empty');
  assert.equal(I18n.langOf('fr', 'sources_removed'), 'fr');
  assert.equal(I18n.langOf('ja', 'sources_removed'), 'en', 'a language with no table');
  assert.equal(I18n.known('sources_removed'), true);
  assert.equal(I18n.known('no_such_key'), false);
  assert.throws(() => I18n.say('en', 'no_such_key'), /no English words for no_such_key/);
  // A key a language lacks: its English, and its language English.
  const fake = inBrowser([], { IlContoLocales: { en: { a_b: { message: 'Pay $$$n$ to $Who$' }, a_c_one: { message: 'one' }, a_c_other: { message: '$n$ many' } }, fr: { a_c_one: { message: 'un' }, a_c_other: { message: '$n$ plusieurs' } } } });
  const fr = fake.IlContoI18n.words('fr');
  assert.equal(fr('a_b', { n: 5, who: 'X' }), 'Pay $5 to X', '$Who$ is $who$, as the browsers take names');
  assert.equal(fr.langOf('a_b'), 'en');
  assert.equal(fr.lang, 'fr');
  // In a page, a key no table has says itself (a page never breaks on one).
  assert.equal(fr('no_such_key'), 'no_such_key');
  // Plurals: the language's own category.
  assert.deepEqual([fr.plural('a_c', 1), fr.plural('a_c', 0), fr.plural('a_c', 2)], ['un', 'un', '2 plusieurs'], 'French counts 0 as one');
  assert.deepEqual([fake.IlContoI18n.plural('en', 'a_c', 0), fake.IlContoI18n.plural('en', 'a_c', 1)], ['0 many', 'one']);
  // A category the table has no key for: its "other".
  const few = inBrowser([], { IlContoLocales: { en: { a_c_other: { message: '$n$' } }, pl: { a_c_other: { message: '$n$ pl' } } } });
  assert.equal(few.IlContoI18n.plural('pl', 'a_c', 3), '3 pl');
  assert.equal(few.IlContoI18n.pluralKey('en', 'a_c', 1), 'a_c_other');
});

test('coded messages: the background sends a key and its values, each page words them in its language; errors keep an English message', () => {
  const removed = I18n.coded('sources_removed', { name: 'Example Bank' });
  assert.deepEqual(removed, { word: 'sources_removed', params: { name: 'Example Bank' } });
  assert.equal(I18n.isCoded(removed), true);
  assert.equal(I18n.isCoded('text'), false);
  assert.equal(I18n.isCoded(null), false);
  assert.equal(I18n.word('fr', removed), 'Example Bank retiré.');
  assert.equal(I18n.word('en', { word: 'stale_button' }), 'Reload the extension', 'no values');
  // A value that is itself coded is worded in the same language.
  assert.equal(I18n.word('fr', I18n.coded('sources_details', { name: I18n.coded('stale_button') })), 'Détails de Recharger l’extension');
  // Plain text, or an error without a code, as it is.
  assert.equal(I18n.word('fr', 'as it is'), 'as it is');
  assert.equal(I18n.word('fr', new Error('plain')), 'plain');
  assert.equal(I18n.word('fr', null), '');
  assert.equal(I18n.word('fr', undefined), '');
  assert.equal(I18n.word('fr', 3), '3');
  const error = I18n.fail('busy', 'sources_removed', { name: 'Example Bank' });
  assert.deepEqual([error.message, error.code, error.word, error.params], ['Removed Example Bank.', 'busy', 'sources_removed', { name: 'Example Bank' }]);
  assert.equal(I18n.word('fr', error), 'Example Bank retiré.');
  assert.equal(I18n.fail('x', 'stale_button').message, 'Reload the extension');
});

test("a page's static words: each element's data-i18n keys as its text and attributes, in their language", () => {
  const { doc, byId } = fakeDom(['a', 'b', 'c']);
  byId('a').setAttribute('data-i18n', 'stale_button');
  byId('b').setAttribute('data-i18n-title', 'popup_update_hint');
  byId('b').setAttribute('data-i18n-aria-label', 'popup_update');
  byId('c').setAttribute('data-i18n-placeholder', 'stale_button');
  doc.documentElement = byId('c');
  doc.querySelectorAll = () => [byId('a'), byId('b'), byId('c')];
  assert.equal(I18n.localize(doc, 'fr'), 3);
  assert.deepEqual([byId('a').textContent, byId('a').getAttribute('lang')], ['Recharger l’extension', 'fr']);
  assert.deepEqual([byId('b').getAttribute('title'), byId('b').getAttribute('aria-label'), byId('b').getAttribute('lang')], [I18n.say('fr', 'popup_update_hint'), I18n.say('fr', 'popup_update'), null]);
  assert.equal(byId('c').getAttribute('placeholder'), 'Recharger l’extension');
  assert.equal(byId('c').getAttribute('lang'), 'fr', "the page's language on its root");
  // No root element (a fragment): its elements only.
  delete doc.documentElement;
  assert.equal(I18n.localize(doc, 'en'), 3);
  assert.equal(byId('a').textContent, 'Reload the extension');
  // A document that can't be searched: nothing worded.
  assert.equal(I18n.localize({}, 'en'), 0);
  // A note: its first sentence shown, the rest folded under "What's this?"; one sentence stays whole.
  const notes = fakeDom(['n', 'one', 'whole']);
  notes.byId('n').className = 'be-note be-ex-note';
  notes.byId('n').setAttribute('data-i18n', 'adapters_add_note');
  notes.byId('one').className = 'be-note';
  notes.byId('one').setAttribute('data-i18n', 'stale_button');
  notes.byId('whole').className = 'be-note';
  notes.byId('whole').setAttribute('data-i18n', 'adapters_add_note');
  notes.byId('whole').setAttribute('data-i18n-whole', '');
  notes.doc.querySelectorAll = () => ['n', 'one', 'whole'].map((id) => notes.byId(id));
  assert.equal(I18n.localize(notes.doc, 'fr'), 3);
  const [first, more] = notes.byId('n').children;
  const [whole, rest] = I18n.noteParts('fr', I18n.say('fr', 'adapters_add_note'));
  assert.ok(whole.length > 0 && rest.length > 0);
  assert.deepEqual([first.textContent, more.tagName, more.className, notes.byId('n').getAttribute('lang')], [whole, 'DETAILS', 'be-why', 'fr']);
  assert.deepEqual(more.children.map((kid) => [kid.tagName, kid.textContent, kid.getAttribute('lang')]), [['SUMMARY', 'Qu’est-ce que c’est ?', 'fr'], ['SPAN', rest, null]]);
  assert.equal(notes.byId('one').textContent, 'Recharger l’extension');
  assert.equal(notes.byId('whole').textContent, I18n.say('fr', 'adapters_add_note'));
  assert.deepEqual(I18n.noteParts('en', 'One. Two. Three.'), ['One.', 'Two. Three.']);
  assert.deepEqual(I18n.noteParts('en', 'Only one'), ['Only one', '']);
  // A browser that can't split sentences: the note whole.
  const Segmenter = Intl.Segmenter;
  try {
    Intl.Segmenter = undefined;
    assert.deepEqual(I18n.sentences('en', 'One. Two.'), ['One. Two.']);
  } finally {
    Intl.Segmenter = Segmenter;
  }
});

test('in a page or the background the tables are the build\'s runner/locales.js (IlContoLocales)', () => {
  const ctx = inBrowser(['runner/i18n.js'], { IlContoLocales: TABLES, navigator: { language: 'fr-CH' } });
  assert.equal(ctx.IlContoI18n.here(), 'fr');
  assert.equal(ctx.IlContoI18n.words()('stale_button'), 'Recharger l’extension');
  assert.equal(ctx.IlContoI18n.TABLES, ctx.IlContoLocales);
});

/** Every file under `dir` (relative to the root) ending in one of `exts`. */
function filesOf(dir, exts) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const f = path.join(rel, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'adapters') walk(f);
      } else if (exts.some((x) => e.name.endsWith(x))) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

/** The code and pages that word things: the runner, the side panel, the background's entry. */
const CODE = [...filesOf('runner', ['.js']), ...filesOf('sidepanel', ['.js']), ...filesOf('background', ['.js'])].filter((f) => f !== path.join('runner', 'locales.js'));
const PAGES = [...filesOf('runner', ['.html']), ...filesOf('sidepanel', ['.html'])];

/** The namespaces of the English keys: the part before their first `_`. */
const SPACES = new Set(Object.keys(EN).map((k) => k.split('_')[0]));

/**
 * The keys the code uses: every quoted string that is shaped as a key
 * (lowercase words joined by `_`) of a namespace the tables have. The rule
 * that makes this hold: a key is always written whole, as a literal (a
 * table of keys, never one put together from parts).
 */
function codeKeys() {
  const used = new Map();
  for (const file of CODE) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, key] of text.matchAll(/['"`]([a-z][a-z0-9]*(?:_[a-z0-9]+)+)['"`]/g)) {
      if (SPACES.has(key.split('_')[0])) used.set(key, file);
    }
    // A key put together from parts can't be checked: never.
    for (const [part] of text.matchAll(/`([a-z][a-z0-9]*)_[a-z0-9_]*\$\{/g)) {
      if (SPACES.has(part.slice(1).split('_')[0])) assert.fail(`${file}: a key put together from parts (${part}…): write each whole`);
    }
  }
  for (const file of PAGES) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, key] of text.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) used.set(key, file);
  }
  for (const file of ['manifests/chrome.json', 'manifests/firefox.json']) {
    for (const [, key] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) used.set(key, file);
  }
  return used;
}

test('every key the code, the pages and the manifests use has English words; every English key is used', () => {
  const used = codeKeys();
  for (const [key, file] of used) {
    // A plural is used by its stem: `<key>_one`, `<key>_other`.
    assert.ok(key in EN || `${key}_other` in EN, `${file} uses ${key}, which has no English words`);
  }
  for (const key of Object.keys(EN)) {
    const stem = key.replace(/_(zero|one|two|few|many|other)$/, '');
    assert.ok(used.has(key) || used.has(stem), `${key} is in the English table but nothing uses it`);
  }
});

test('each language\'s table: no key English lacks, only the placeholders its English has, in the tables\' one form', () => {
  assert.ok(Object.keys(TABLES).includes('en') && Object.keys(TABLES).includes('fr'));
  for (const [lang, table] of Object.entries(TABLES)) {
    for (const [key, entry] of Object.entries(table)) {
      assert.ok(key in EN, `${lang} has ${key}, which English hasn't`);
      assert.match(key, /^[A-Za-z0-9_]+$/, 'a key the browsers take');
      assert.equal(typeof entry.message, 'string', `${lang} ${key}`);
      const extra = placeholdersOf(entry.message).filter((n) => !placeholdersOf(EN[key].message).includes(n));
      assert.deepEqual(extra, [], `${lang} ${key} uses placeholders its English hasn't`);
    }
    assert.equal(fs.readFileSync(path.join(ROOT, '_locales', lang, 'messages.json'), 'utf8'), fileText(formatTable(table, EN)), `_locales/${lang}/messages.json is in its form: node scripts/build-locales.mjs --format`);
  }
});

test('every complete language has every English key, with the same placeholders, words of its own and its line breaks', () => {
  assert.deepEqual(Object.keys(TABLES).sort(), [...COMPLETE].sort(), 'each language a table, each table a complete language');
  const sorted = (message) => placeholdersOf(message).sort();
  for (const lang of COMPLETE) {
    const table = TABLES[lang];
    // The manifests' description, within the 132 characters Chrome takes.
    assert.ok(table.ext_description.message.length <= 132, `${lang} ext_description is 132 characters at most`);
    const lacking = Object.keys(EN).filter((key) => !(key in table));
    assert.deepEqual(lacking, [], `${lang} lacks ${lacking.length} keys: node scripts/build-locales.mjs --missing ${lang}`);
    for (const [key, entry] of Object.entries(table)) {
      assert.match(entry.message, /\S/, `${lang} ${key} has words`);
      assert.deepEqual(sorted(entry.message), sorted(EN[key].message), `${lang} ${key} uses every placeholder its English does`);
      assert.equal(entry.message.split('\n').length, EN[key].message.split('\n').length, `${lang} ${key} breaks its lines as English does`);
      if (/^\s/.test(EN[key].message)) assert.match(entry.message, /^\s/, `${lang} ${key} starts with a space, as English does (it follows other words)`);
    }
  }
});

test("each language's drafts (_locales/<lang>/_unreviewed.json): keys its table has, sorted, once each; English has none", () => {
  assert.deepEqual(DRAFTS.en, [], 'English is the source: nothing to review');
  for (const [lang, keys] of Object.entries(DRAFTS)) {
    assert.ok(Array.isArray(keys) && keys.every((k) => typeof k === 'string'), `${lang}: a list of keys`);
    for (const key of keys) assert.ok(key in TABLES[lang], `${lang} lists ${key} as a draft, but its table hasn't it`);
    const file = path.join(ROOT, '_locales', lang, '_unreviewed.json');
    if (fs.existsSync(file)) assert.equal(fs.readFileSync(file, 'utf8'), unreviewedText(keys), `${file} is in its form: node scripts/build-locales.mjs --format`);
  }
});
