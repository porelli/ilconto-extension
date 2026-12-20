// "Add sources"'s checklist (runner/add-sources-ui.js, ADR-1350): grouped by
// country, then by type, each group folding with its count and "Tick all";
// the search and the country and type filters, which keep every tick; on a
// small fake DOM, with synthetic adapters only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ROOT, load } from './helpers/runner.mjs';
import * as build from '../scripts/build-adapters.mjs';

const I18n = load('runner/i18n.js');
const ui = load('runner/add-sources-ui.js');

const IDS = ['be-add-none', 'be-add-box', 'be-add-list', 'be-add-search', 'be-add-country', 'be-add-type', 'be-add-shown', 'be-add-clear', 'be-src-add'];

/** Just enough DOM: elements by id, children, text, attributes, events, focus. */
function dom() {
  const focused = { at: null };
  const make = (tag = 'div') => {
    const el = {
      tag, children: [], hidden: false, disabled: false, checked: false, value: '', open: false, listeners: {}, attrs: {},
      get textContent() { return el.text !== undefined ? el.text : el.children.map((c) => c.textContent).join(''); },
      set textContent(v) { el.text = String(v); },
      replaceChildren: (...kids) => { el.children = kids; el.text = undefined; },
      appendChild: (kid) => { el.children.push(kid); return kid; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      fire: (type) => (el.listeners[type] || []).forEach((fn) => fn()),
      setAttribute: (k, v) => { el.attrs[k] = String(v); },
      focus: () => { focused.at = el; },
    };
    return el;
  };
  const byId = Object.fromEntries(IDS.map((id) => [id, make(id === 'be-add-country' || id === 'be-add-type' ? 'select' : 'div')]));
  return { byId, focused, doc: { createElement: make } };
}

/** The checklist over a fake page, in `lang`. */
function page(lang = 'en', calls = null) {
  const { byId, focused, doc } = dom();
  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(doc.createElement(tag), props);
    if (kids.length > 0) node.replaceChildren(...kids);
    return node;
  };
  const button = (text, onClick, className) => {
    const b = el('button', { type: 'button', className, textContent: text });
    b.addEventListener('click', onClick);
    return b;
  };
  const words = () => I18n.words(lang);
  const inWords = (node, key) => {
    node.setAttribute('lang', words().langOf(key));
    return node;
  };
  const asked = calls === null ? {} : { onStop: (c) => calls.push(['stop', c.id]), onAgain: (c) => calls.push(['again', c.id]) };
  const list = ui.checklist(doc, { $: (id) => byId[id], el, button, words, inWords, now: () => Date.parse('2026-12-19T12:00:00Z'), ...asked });
  return { byId, focused, list };
}

/** Every node under `node` that `pick` takes, in order. */
function all(node, pick) {
  const out = [];
  const walk = (n) => {
    if (pick(n)) out.push(n);
    for (const kid of n.children || []) walk(kid);
  };
  walk(node);
  return out;
}
const groupsOf = (byId) => all(byId['be-add-list'], (n) => n.tag === 'details').map((d) => {
  const [summary, body] = d.children;
  // "Stopped suggesting (n)": its summary its words alone.
  const [name = summary, count = { textContent: null }] = summary.children;
  return { node: d, id: d.attrs['data-group'], name: name.textContent, count: count.textContent, all: body.children[0], open: d.open };
});
const rowsOf = (node) => all(node, (n) => n.tag === 'li').map((li) => ({ key: li.attrs['data-key'], box: li.children[0], page: li.children.at(-1), url: li.children.at(-1).children[1] }));
const keys = (byId) => rowsOf(byId['be-add-list']).map((r) => r.key);
const tick = (row, on) => {
  row.box.checked = on;
  row.box.fire('change');
};
const typeIn = (field, text) => {
  field.value = text;
  field.fire(field.tag === 'select' ? 'change' : 'input');
};

/** Synthetic adapters: two Canadian banks, a card, an Australian broker, a store of two countries, a pension of Italy's, one naming no country. */
const CHOICES = [
  { kind: 'bundled', id: 'example.north-bank', name: 'North Bank', url: 'https://north.example/', type: 'bank', countries: ['CA'], outputs: ['accounts', 'transactions'], terms: ['North Bank', 'Banque du Nord', 'north.example'], why: null },
  { kind: 'bundled', id: 'example.maple-bank', name: 'Maple Bank', url: 'https://maple.example/', type: null, countries: ['CA'], outputs: ['accounts', 'transactions'], terms: ['Maple Bank', 'maple.example'], why: 'open' },
  { kind: 'bundled', id: 'example.leaf-card', name: 'Leaf Card', url: 'https://leaf.example/', type: 'card', countries: ['CA'], outputs: ['accounts', 'transactions'], terms: ['Leaf', 'leaf.example'], why: null },
  { kind: 'bundled', id: 'example.reef-broker', name: 'Reef Broker', url: 'https://reef.example/', type: null, countries: ['AU'], outputs: ['accounts', 'investments'], terms: ['Reef', 'reef.example'], why: null },
  { kind: 'bundled', id: 'example.both-store', name: 'Both Store', url: 'https://both.example/', type: null, countries: ['CA', 'AU'], outputs: ['receipts'], terms: ['Both', 'both.example'], why: 'receipts' },
  { kind: 'bundled', id: 'example.fondo', name: 'Fondo Pensione', url: 'https://fondo.example/', type: 'pension', countries: ['IT'], outputs: ['accounts'], terms: ['Fondo Pensione Città', 'fondo.example'], why: null },
  { kind: 'community', id: 'local.nowhere', name: 'Nowhere (local)', url: 'https://nowhere.example/', countries: [], outputs: ['accounts', 'grants'], terms: ['nowhere.example'], why: null },
];

test("the types: the page's list is the build's, every bundled adapter has one in the catalogue, and one without is told from its outputs", () => {
  assert.deepEqual(ui.TYPES, build.TYPES);
  const ids = fs.readdirSync(path.join(ROOT, 'adapters'), { withFileTypes: true }).filter((e) => e.isDirectory())
    .map((e) => JSON.parse(fs.readFileSync(path.join(ROOT, 'adapters', e.name, 'adapter.json'), 'utf8')).id);
  const types = build.typesOf(ROOT);
  assert.deepEqual(ids.filter((id) => !ui.TYPES.includes(types[id])), [], 'each bundled adapter has its type');
  assert.deepEqual([
    { type: 'pension', outputs: ['receipts'] }, { outputs: ['receipts'] }, { outputs: ['accounts', 'investments', 'grants'] }, { outputs: ['accounts', 'grants'] }, { outputs: ['accounts'] }, {}, { type: 'insurer' }, { outputs: ['claims'] },
  ].map(ui.typeOf), ['pension', 'store', 'investments', 'stock_plan', 'bank', 'bank', 'bank', 'benefits']);
  assert.equal(ui.fold('Città ÉPARGNE'), 'citta epargne');
  assert.equal(ui.countryName('en', 'CA'), 'Canada');
  assert.equal(ui.countryName('en', 'not a code'), 'not a code');
});

test('grouped by country, those with a suggestion first and open, then by type in order; each group with its count and Tick all', () => {
  const { byId, list } = page();
  list.set(CHOICES);
  assert.deepEqual([byId['be-add-none'].hidden, byId['be-add-box'].hidden], [true, false]);
  assert.deepEqual(groupsOf(byId).map((g) => [g.id, g.name, g.count, g.open]), [
    // Suggestions (Maple Bank's tab, Both Store's receipts) in both: by name.
    ['AU', 'Australia', '1 of 2 ticked', true],
    ['AU:investments', 'Investments', '0 of 1 ticked', true],
    ['AU:store', 'Stores', '1 of 1 ticked', true],
    ['CA', 'Canada', '2 of 4 ticked', true],
    ['CA:bank', 'Banks', '1 of 2 ticked', true],
    ['CA:card', 'Credit cards', '0 of 1 ticked', true],
    ['CA:store', 'Stores', '1 of 1 ticked', true],
    ['IT', 'Italy', '0 of 1 ticked', false],
    ['IT:pension', 'Pensions', '0 of 1 ticked', true],
    // Naming no country: last.
    ['-', 'Any country', '0 of 1 ticked', false],
    ['-:stock_plan', 'Stock plans', '0 of 1 ticked', true],
  ]);
  // In each type, the suggested first, then by name; the store of two countries under each.
  assert.deepEqual(keys(byId), ['bundled:example.reef-broker', 'bundled:example.both-store', 'bundled:example.maple-bank', 'bundled:example.north-bank', 'bundled:example.leaf-card', 'bundled:example.both-store', 'bundled:example.fondo', 'community:local.nowhere']);
  // Each row's box its own id, its name's label for it.
  const ids = rowsOf(byId['be-add-list']).map((r) => r.box.id);
  assert.equal(new Set(ids).size, ids.length);
  const groups = groupsOf(byId);
  // A country's name in the page's language, a type's in its words, "Tick all" named for the group (its visible words first, WCAG 2.5.3).
  assert.deepEqual([groups[3].node.children[0].children[0].attrs.lang, groups[4].node.children[0].children[0].attrs.lang, groups[9].node.children[0].children[0].attrs.lang], ['en', 'en', 'en']);
  assert.deepEqual([groups[3].all.textContent, groups[3].all.attrs['aria-label']], ['Tick all', 'Tick all in Canada']);
  assert.deepEqual([groups[4].all.textContent, groups[4].all.attrs['aria-label']], ['Tick all', 'Tick all in Banks in Canada']);
  assert.deepEqual([groups[2].all.textContent, groups[2].all.attrs['aria-label']], ['Untick all', 'Untick all in Stores in Australia']);
  assert.deepEqual([byId['be-src-add'].textContent, byId['be-src-add'].disabled], ['Add 2 sources', false]);
  // The filters: the countries the adapters name, by name, "Any country" last; the types they have, in order.
  assert.deepEqual(byId['be-add-country'].children.map((o) => [o.value, o.textContent]), [['', 'All countries'], ['AU', 'Australia'], ['CA', 'Canada'], ['IT', 'Italy'], ['-', 'Any country']]);
  assert.deepEqual(byId['be-add-type'].children.map((o) => o.value), ['', 'bank', 'card', 'investments', 'pension', 'stock_plan', 'store']);
  assert.equal(byId['be-add-shown'].textContent, '');
  assert.equal(byId['be-add-clear'].hidden, true);
});

test('Tick all ticks the group, then unticks it; a store of two countries is one tick in both; its start page shows once ticked, typed in either', () => {
  const { byId, list } = page();
  list.set(CHOICES);
  const canada = () => groupsOf(byId).find((g) => g.id === 'CA');
  canada().all.fire('click');
  assert.deepEqual([canada().count, canada().all.textContent, canada().all.attrs['aria-label']], ['4 of 4 ticked', 'Untick all', 'Untick all in Canada']);
  assert.equal(byId['be-src-add'].textContent, 'Add 4 sources');
  // The rows' boxes and start pages follow, the nodes kept (no redraw).
  const rows = rowsOf(byId['be-add-list']);
  assert.deepEqual(rows.map((r) => [r.key.split('.')[1], r.box.checked, r.page.hidden]), [
    ['reef-broker', false, true], ['both-store', true, false], ['maple-bank', true, false], ['north-bank', true, false], ['leaf-card', true, false], ['both-store', true, false], ['fondo', false, true], ['nowhere', false, true],
  ]);
  canada().all.fire('click');
  assert.equal(canada().count, '0 of 4 ticked');
  assert.equal(byId['be-src-add'].disabled, true);
  assert.equal(byId['be-src-add'].textContent, 'Add 0 sources');
  // The store ticked under Australia: ticked under Canada too; its page typed in one is the other's.
  const [, store, , , , other] = rowsOf(byId['be-add-list']);
  tick(store, true);
  assert.deepEqual([other.box.checked, other.page.hidden], [true, false]);
  typeIn(store.url, 'https://both.example/orders');
  assert.equal(other.url.value, 'https://both.example/orders');
  assert.equal(list.pageOf(CHOICES[4]), 'https://both.example/orders');
  assert.deepEqual(list.chosen().map((c) => c.id), ['example.both-store']);
  // Added: forgotten, back to as suggested.
  list.forget(CHOICES[4]);
  assert.equal(list.pageOf(CHOICES[4]), 'https://both.example/');
});

test('the search and the filters narrow the list as one types, every group open; ticks stay, those hidden still counted and said', () => {
  const { byId, focused, list } = page();
  list.set(CHOICES);
  // The person folds Canada: kept folded when drawn again.
  const canada = groupsOf(byId).find((g) => g.id === 'CA').node;
  canada.open = false;
  canada.fire('toggle');
  const reef = rowsOf(byId['be-add-list']).find((r) => r.key === 'bundled:example.reef-broker');
  tick(reef, true);
  // By an institution's other name, without its accents, as one types.
  typeIn(byId['be-add-search'], 'banque');
  assert.deepEqual(keys(byId), ['bundled:example.north-bank']);
  assert.deepEqual(groupsOf(byId).map((g) => [g.id, g.open]), [['CA', true], ['CA:bank', true]]);
  // A toggle while narrowed isn't kept.
  groupsOf(byId)[0].node.fire('toggle');
  // Three ticked (Maple's tab, the store's receipts, Reef by hand) aren't shown: still added, and said.
  assert.equal(byId['be-add-shown'].textContent, "Site scripts shown: 1 of 7. 3 ticked site scripts aren't shown: they are still added.");
  assert.equal(byId['be-src-add'].textContent, 'Add 3 sources');
  assert.equal(byId['be-add-clear'].hidden, false);
  // Ticking the one shown counts it too; the hidden ones come after it in the order added.
  tick(rowsOf(byId['be-add-list'])[0], true);
  assert.equal(byId['be-src-add'].textContent, 'Add 4 sources');
  assert.deepEqual(list.chosen().map((c) => c.id), ['example.north-bank', 'example.maple-bank', 'example.reef-broker', 'example.both-store']);
  // Each word must be found: a domain, a country's name, a type's.
  typeIn(byId['be-add-search'], 'reef.example');
  assert.deepEqual(keys(byId), ['bundled:example.reef-broker']);
  typeIn(byId['be-add-search'], 'italy');
  assert.deepEqual(keys(byId), ['bundled:example.fondo']);
  // A store of two countries matches in both.
  typeIn(byId['be-add-search'], 'stores canada');
  assert.deepEqual(keys(byId), ['bundled:example.both-store', 'bundled:example.both-store']);
  assert.equal(byId['be-add-shown'].textContent, "Site scripts shown: 1 of 7. 3 ticked site scripts aren't shown: they are still added.");
  typeIn(byId['be-add-search'], 'citta');
  assert.deepEqual(keys(byId), ['bundled:example.fondo']);
  typeIn(byId['be-add-search'], 'nothing like it');
  assert.deepEqual(keys(byId), []);
  assert.equal(byId['be-add-shown'].textContent, "No site script matches: change the search, or clear it. 4 ticked site scripts aren't shown: they are still added.");
  // A country: only its group, a store of several countries in it.
  typeIn(byId['be-add-search'], '');
  typeIn(byId['be-add-country'], 'AU');
  assert.deepEqual(groupsOf(byId).map((g) => g.id), ['AU', 'AU:investments', 'AU:store']);
  assert.equal(byId['be-add-shown'].textContent, "Site scripts shown: 2 of 7. 2 ticked site scripts aren't shown: they are still added.");
  // The adapters naming none.
  typeIn(byId['be-add-country'], '-');
  assert.deepEqual(keys(byId), ['community:local.nowhere']);
  // A type, in every country.
  typeIn(byId['be-add-country'], '');
  typeIn(byId['be-add-type'], 'store');
  assert.deepEqual(groupsOf(byId).map((g) => g.id), ['AU', 'AU:store', 'CA', 'CA:store']);
  // Unticked where shown, by search: one hidden ticked left, said in the singular.
  typeIn(byId['be-add-type'], '');
  for (const name of ['maple', 'north', 'both']) {
    typeIn(byId['be-add-search'], name);
    tick(rowsOf(byId['be-add-list'])[0], false);
  }
  typeIn(byId['be-add-search'], 'fondo');
  assert.equal(byId['be-add-shown'].textContent, "Site scripts shown: 1 of 7. 1 ticked site script isn't shown: it is still added.");
  assert.deepEqual(list.chosen().map((c) => c.id), ['example.reef-broker']);
  // Clear: every adapter again, the search focused, Canada folded as the person left it.
  byId['be-add-clear'].fire('click');
  assert.deepEqual([byId['be-add-search'].value, byId['be-add-country'].value, byId['be-add-type'].value, focused.at], ['', '', '', byId['be-add-search']]);
  assert.deepEqual([byId['be-add-shown'].textContent, byId['be-add-clear'].hidden], ['', true]);
  assert.equal(groupsOf(byId).find((g) => g.id === 'CA').open, false);
  list.clear();
  assert.equal(keys(byId).length, 8);
});

test('drawn again only when the choices changed; a filter chosen kept while it still has adapters; one country open by itself; none offered said', () => {
  const { byId, list } = page('fr');
  list.set(CHOICES);
  typeIn(byId['be-add-country'], 'IT');
  const before = rowsOf(byId['be-add-list'])[0].box;
  list.set(JSON.parse(JSON.stringify(CHOICES)));
  assert.equal(rowsOf(byId['be-add-list'])[0].box, before, 'the same rows');
  // Italy gone: the filter back to every country.
  list.set(CHOICES.filter((c) => c.id !== 'example.fondo'));
  assert.equal(byId['be-add-country'].value, '');
  typeIn(byId['be-add-type'], 'card');
  list.set(CHOICES.filter((c) => c.id !== 'example.fondo').map((c) => ({ ...c })));
  assert.equal(byId['be-add-type'].value, 'card');
  // In French: the groups' and the counts' words.
  typeIn(byId['be-add-type'], '');
  list.set([CHOICES[0]]);
  assert.deepEqual(groupsOf(byId).map((g) => [g.name, g.count, g.open]), [['Canada', '0 sur 1 cochés', true], ['Banques', '0 sur 1 cochés', true]]);
  assert.equal(groupsOf(byId)[0].all.attrs['aria-label'], 'Tout cocher, Canada');
  list.set([]);
  assert.deepEqual([byId['be-add-none'].hidden, byId['be-add-box'].hidden, keys(byId)], [false, true, []]);
});

test('"Yours" first (Il Conto\'s ADR-1353): the adapters that brought the person\'s data, ticked, each with its last day and "Stop suggesting this"; "Stopped suggesting (n)" last, each with "Suggest again"', () => {
  const calls = [];
  const { byId, list } = page('en', calls);
  const mine = [
    { ...CHOICES[0], why: 'yours', last_used: '2026-12-01' },
    { ...CHOICES[3], why: 'yours', last_used: '2026-11-20' },
    CHOICES[1], CHOICES[2],
    { ...CHOICES[5], stopped: true },
    { ...CHOICES[6], stopped: true },
  ];
  list.set(mine);
  const groups = groupsOf(byId);
  // Yours first and open, by name; then the countries; the stopped last, folded.
  assert.deepEqual(groups.slice(0, 2).map((g) => [g.id, g.name, g.count, g.open]), [['yours', 'Yours', '2 of 2 ticked', true], ['AU', 'Australia', '1 of 1 ticked', true]]);
  const yours = rowsOf(groups[0].node);
  assert.deepEqual(yours.map((r) => [r.key, r.box.checked]), [['bundled:example.north-bank', true], ['bundled:example.reef-broker', true]]);
  const north = groups[0].node.children[1].children[1].children[0];
  const [, , why, stop] = north.children;
  assert.equal(why.textContent, 'It brought your data: last used 2026-12-01');
  assert.deepEqual([stop.textContent, stop.attrs['aria-label'], stop.attrs.lang], ['Stop suggesting this', 'Stop suggesting this: North Bank', 'en']);
  // Its row in its country shares its tick: unticked in Yours, unticked there.
  tick(yours[0], false);
  const inCanada = rowsOf(groups.find((g) => g.id === 'CA:bank').node).find((r) => r.key === 'bundled:example.north-bank');
  assert.equal(inCanada.box.checked, false);
  // Only those counted once: Maple's tab and the broker.
  assert.equal(byId['be-src-add'].textContent, 'Add 2 sources');
  stop.fire('click');
  const stopped = byId['be-add-list'].children.at(-1);
  assert.deepEqual([stopped.tag, stopped.attrs['data-group'], stopped.open, stopped.children[0].textContent], ['details', 'stopped', false, 'Stopped suggesting (2)']);
  const items = stopped.children[1].children;
  assert.deepEqual(items.map((i) => [i.attrs['data-key'], i.children[0].textContent, i.children[1].textContent, i.children[1].attrs['aria-label']]), [
    ['bundled:example.fondo', 'Fondo Pensione', 'Suggest again', 'Suggest again: Fondo Pensione'],
    ['community:local.nowhere', 'Nowhere (local)', 'Suggest again', 'Suggest again: Nowhere (local)'],
  ]);
  items[0].children[1].fire('click');
  assert.deepEqual(calls, [['stop', 'example.north-bank'], ['again', 'example.fondo']]);
  // Folded or opened by the person: kept when drawn again; a stopped one is still offered, unticked, in its country.
  stopped.open = true;
  stopped.fire('toggle');
  groups[0].node.open = false;
  groups[0].node.fire('toggle');
  list.set(mine.map((c) => ({ ...c })).concat([CHOICES[4]]));
  const again = groupsOf(byId);
  assert.deepEqual([again[0].id, again[0].open, byId['be-add-list'].children.at(-1).open], ['yours', false, true]);
  assert.equal(rowsOf(again.find((g) => g.id === 'IT:pension').node)[0].box.checked, false);
  // The search narrows Yours too: none of it shown, no Yours.
  typeIn(byId['be-add-search'], 'maple');
  assert.deepEqual(groupsOf(byId).map((g) => g.id), ['CA', 'CA:bank', 'stopped']);
  typeIn(byId['be-add-search'], 'reef');
  assert.deepEqual(groupsOf(byId).map((g) => [g.id, g.open]), [['yours', true], ['AU', true], ['AU:investments', true], ['stopped', true]]);
  // Without the callbacks (an older page): nothing happens.
  const quiet = page();
  quiet.list.set(mine);
  const row = groupsOf(quiet.byId)[0].node.children[1].children[1].children[0];
  row.children[3].fire('click');
  quiet.byId['be-add-list'].children.at(-1).children[1].children[0].children[1].fire('click');
  // None of the person's, none stopped: neither shows.
  list.set(CHOICES);
  assert.deepEqual(groupsOf(byId).filter((g) => g.id === 'yours' || g.id === 'stopped'), []);
});

test("a store's first export starts a week before the newest Il Conto has of it, said under its start page; everything only when Il Conto has nothing", () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const t = I18n.words('en');
  assert.equal(ui.dayText('2026-11-27', 'en', now), 'Nov 27');
  assert.equal(ui.dayText('2025-11-27', 'fr', now), '27 nov. 2025');
  assert.equal(ui.dayText('2026-11-27', 'not a language!', now), '2026-11-27', "a language Intl can't say: the day as it is");
  assert.equal(ui.startText(null, 'Amazon.ca', t, now), null);
  assert.equal(ui.startText({ day: null, basis: 'undated' }, 'Amazon.ca', t, now), null);
  assert.deepEqual(ui.startText({ day: '2026-11-27', basis: 'order' }, 'Amazon.ca', t, now), ['From Nov 27, a week before your newest Amazon.ca order in Il Conto', 'sources_start_store']);
  assert.deepEqual(ui.startText({ day: '2026-11-27', basis: 'imported' }, 'Amazon.ca', t, now), ['From Nov 27, a week before Il Conto last got your Amazon.ca orders', 'sources_start_store_imported']);
  assert.deepEqual(ui.startText({ day: null, basis: 'nothing' }, 'Amazon.ca', t, now), ['Everything: Il Conto has no Amazon.ca orders yet', 'sources_start_everything']);
  assert.equal(ui.startText({ day: '2026-11-27', basis: 'order' }, 'Amazon.ca', I18n.words('it'), now)[0], 'Dal 27 nov, una settimana prima del tuo ordine Amazon.ca più recente in Il Conto');
  // In the checklist: under the store's start page, in its words' language.
  const { byId, list } = page('fr');
  list.set([{ ...CHOICES[4], start: { day: '2026-11-27', basis: 'order' } }]);
  const [row] = rowsOf(byId['be-add-list']);
  const said = row.page.children.at(-1);
  assert.deepEqual([said.textContent, said.attrs.lang], [I18n.say('fr', 'sources_start_store', { day: '27 nov.', store: 'Both Store' }), 'fr']);
});
