// Il Conto extension: the extension's own words, one table per language
// (the user's decision of 2026-11-29, ADR-1096).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every word the extension itself shows a person lives in
// `_locales/<lang>/messages.json`, the browsers' own format (each key's
// `message`, its `description`, its `placeholders`): the manifest's words
// through the browser (`__MSG_<key>__`, `default_locale` English), the
// pages' and the background's through this lookup, in the language the
// shared source pages speak (the browser's, when a table has it), so the
// extension's lines and Il Conto's shared lines beside them agree. Adding a
// language is adding its file: the build gathers every table into
// runner/locales.js (scripts/build-locales.mjs), which the pages and the
// background load before this file (in Node, the tests' helper reads the
// files into it). A key a language lacks is said in English (and marked so,
// `langOf`). The extension's other scripts find this one as
// `globalThis.IlContoI18n`, loaded before them.
//
// The background never words what it tells a page: an error, a notice or a
// line it sends is a code with its values (`coded`, `fail`), which each page
// words in its own language (`word`); its `message` stays English, for logs.
// A placeholder is written `$name$` (as the browsers' tables write them),
// filled from the values by name; `$$` is a dollar sign. A plural is two keys,
// `<key>_one` and `<key>_other` (and any other of the language's plural
// categories), chosen by `Intl.PluralRules`.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoI18n = api;
})(globalThis, (root) => {
  'use strict';

  /** The language every key is in, and the one a missing key is said in. */
  const BASE = 'en';

  /** The tables: the build's runner/locales.js (in Node, the tests' helper reads the files into it). */
  const TABLES = root.IlContoLocales;

  /** The languages there are tables for, English first. */
  const languages = () => [BASE, ...Object.keys(TABLES).filter((l) => l !== BASE).sort()];

  /** The table language for browser language `tag` ("fr-CA" is French): its own, its base's, else English. */
  function language(tag) {
    const want = String(tag || BASE).toLowerCase().replace('-', '_');
    const found = languages().find((l) => l.toLowerCase() === want)
      || languages().find((l) => l.toLowerCase() === want.split('_')[0]);
    return found || BASE;
  }

  /** The language of the extension's pages here: the browser's, as the shared pages take it. */
  const here = (nav = root.navigator) => language((nav && nav.language) || BASE);

  /** Whether `key` is in the English table (every key is). */
  const known = (key) => Object.prototype.hasOwnProperty.call(TABLES[BASE], key);

  /** The language `key` is said in, in `lang`: its own if its table has the key, else English. */
  const langOf = (lang, key) => (TABLES[lang] && Object.prototype.hasOwnProperty.call(TABLES[lang], key) ? lang : BASE);

  /** `text` with its `$name$` placeholders filled from `params` (each worded first when it is itself coded). */
  function fill(lang, text, params) {
    return text.replace(/\$([A-Za-z0-9_]*)\$/g, (all, name) => {
      if (name === '') return '$';
      const value = params[name] !== undefined ? params[name] : params[name.toLowerCase()];
      if (value === undefined || value === null) return '';
      return typeof value === 'object' ? word(lang, value) : String(value);
    });
  }

  /** `key` in `lang` with `params`; a key no table has answers itself (and fails in Node, where the tests run). */
  function say(lang, key, params = {}) {
    if (!known(key)) {
      if (typeof module === 'object' && module.exports) throw new Error(`no English words for ${key}`);
      return key;
    }
    return fill(lang, TABLES[langOf(lang, key)][key].message, params);
  }

  /** The plural key of `key` for `n` in `lang` (`<key>_one`, `<key>_other`, ...), `other` when the language's category has none. */
  function pluralKey(lang, key, n) {
    const category = new Intl.PluralRules(langOf(lang, `${key}_other`)).select(n);
    return known(`${key}_${category}`) ? `${key}_${category}` : `${key}_other`;
  }

  /** `key` for count `n` in `lang`, `n` among its values as `$n$`. */
  const plural = (lang, key, n, params = {}) => say(lang, pluralKey(lang, key, n), { ...params, n });

  /** A message the background sends instead of words: its key and its values. */
  const coded = (key, params = {}) => ({ word: key, params });
  /** Whether `value` is a coded message. */
  const isCoded = (value) => Boolean(value) && typeof value === 'object' && typeof value.word === 'string';

  /** A coded message counting `n`: its key's plural for the count (`<key>_one`, `<key>_other`), `n` among its values. */
  const codedPlural = (key, n, params = {}) => ({ word: key, n, params });
  /** Coded messages (or text) said one after the other, joined by the words of key `by` (a space without one). */
  const list = (items, by = null) => ({ list: items, by });
  /** Coded words said as a sentence: their first letter a capital, a full stop at their end. */
  const sentence = (value) => ({ sentence: value });

  /** A reason of Il Conto's shared source pages (one of their REASONS), worded by them in the page's language. */
  const reason = (code) => ({ reason: code });

  /**
   * A coded message (or an error carrying one, a list of them, a shared
   * reason, or plain text as it is) worded in `lang`.
   */
  function word(lang, value) {
    if (Array.isArray(value)) return word(lang, list(value));
    if (isCoded(value)) {
      return typeof value.n === 'number' ? plural(lang, value.word, value.n, value.params || {}) : say(lang, value.word, value.params || {});
    }
    if (value && typeof value === 'object' && Array.isArray(value.list)) {
      return value.list.map((v) => word(lang, v)).filter((v) => v !== '').join(value.by ? say(lang, value.by) : ' ');
    }
    if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'sentence')) {
      const text = word(lang, value.sentence).trim();
      if (text === '') return '';
      const capital = text[0].toLocaleUpperCase(lang) + text.slice(1);
      return /[.!?]$/.test(capital) ? capital : `${capital}.`;
    }
    if (value && typeof value === 'object' && typeof value.reason === 'string') {
      const pages = root.IlContoSourcePages;
      return pages ? pages.reasonText(pages.language(lang), value.reason) : value.reason;
    }
    if (value && typeof value === 'object' && typeof value.message === 'string') return value.message;
    return value === undefined || value === null ? '' : String(value);
  }

  /** An error with `code` (what the extension's code checks) and its words' key and values; its message English. */
  function fail(code, key, params = {}) {
    const error = new Error(say(BASE, key, params));
    error.code = code;
    error.word = key;
    error.params = params;
    return error;
  }

  /** `text`'s sentences in `lang` (the whole text where the browser can't split it). */
  function sentences(lang, text) {
    if (typeof Intl.Segmenter !== 'function') return [text];
    return Array.from(new Intl.Segmenter(lang, { granularity: 'sentence' }).segment(text), (part) => part.segment);
  }

  /**
   * A note's words in two: its first sentence, shown, and the rest, folded
   * (none when it is one sentence). The usability review of 2026-12-11:
   * every note one visible sentence, "What's this?" for the rest.
   */
  function noteParts(lang, text) {
    const [first, ...rest] = sentences(lang, text);
    return [first.trim(), rest.join('').trim()];
  }

  /**
   * Note `node` (of `doc`) says `text` in `lang` (`key`'s words): its first
   * sentence, then a folded "What's this?" holding the rest, when there is
   * a rest. Answers whether it folded.
   */
  function note(doc, node, text, lang, key = null) {
    const [first, rest] = noteParts(lang, text);
    if (key) node.setAttribute('lang', langOf(lang, key));
    if (rest === '') {
      node.textContent = text;
      return false;
    }
    node.textContent = first;
    const more = doc.createElement('details');
    more.className = 'be-why';
    const summary = doc.createElement('summary');
    summary.textContent = say(lang, 'note_more');
    summary.setAttribute('lang', langOf(lang, 'note_more'));
    const body = doc.createElement('span');
    body.className = 'be-why-text';
    body.textContent = rest;
    more.appendChild(summary);
    more.appendChild(body);
    node.appendChild(more);
    return true;
  }

  /** Whether `node` is a note whose words fold past their first sentence (`.be-note`, unless `data-i18n-whole`). */
  const folds = (node) => /(^|\s)be-note(\s|$)/.test(node.className || '') && node.getAttribute('data-i18n-whole') === null;

  /**
   * Page `doc`'s static words in `lang`: each element's `data-i18n` key as
   * its text (a note's first sentence, the rest folded: `note`),
   * `data-i18n-<attribute>` keys as those attributes (`title`,
   * `aria-label`, `placeholder`), its `lang` the words' own. Answers how
   * many elements it worded.
   */
  function localize(doc, lang) {
    // A document with no selectors (a test's small fake): nothing to word.
    if (typeof doc.querySelectorAll !== 'function') return 0;
    let n = 0;
    for (const node of doc.querySelectorAll('[data-i18n], [data-i18n-title], [data-i18n-aria-label], [data-i18n-placeholder]')) {
      const key = node.getAttribute('data-i18n');
      if (key && folds(node)) note(doc, node, say(lang, key), lang, key);
      else if (key) {
        node.textContent = say(lang, key);
        node.setAttribute('lang', langOf(lang, key));
      }
      for (const attr of ['title', 'aria-label', 'placeholder']) {
        const k = node.getAttribute(`data-i18n-${attr}`);
        if (k) node.setAttribute(attr, say(lang, k));
      }
      n += 1;
    }
    const html = doc.documentElement;
    if (html) html.setAttribute('lang', lang);
    return n;
  }

  /**
   * The words of `lang` (default: the page's), as one function: `t(key,
   * params)`, with `t.plural(key, n, params)`, `t.word(coded)`,
   * `t.langOf(key)` and `t.lang`.
   */
  function words(lang = here()) {
    const t = (key, params) => say(lang, key, params);
    t.lang = lang;
    t.plural = (key, n, params) => plural(lang, key, n, params);
    t.word = (value) => word(lang, value);
    t.langOf = (key) => langOf(lang, key);
    return t;
  }

  return { BASE, TABLES, languages, language, here, known, langOf, say, plural, pluralKey, coded, codedPlural, list, sentence, reason, isCoded, word, fail, sentences, noteParts, note, localize, words };
});
