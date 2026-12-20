// Il Conto extension: "Add sources", the checklist of every adapter not yet
// a source (ADR-1350), in Settings (the panel's "Add sources" opens it).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The adapters are grouped by country (each it names; one naming none under
// "Any country", last), then by type (bank, credit card, investments,
// pension, stock plan, crypto, store: its catalogue entry's, else told from
// what it outputs). Each group folds, says how many of its rows are ticked
// ("2 of 9 ticked") and has "Tick all" (or "Untick all" once all are). The
// countries with a suggested row come first and open; the others are
// folded. A search box (its name, its institutions' names and aliases, its
// domains, its countries and type) and a country and a type filter narrow
// the list as the person types; every group is open while they do, and a
// tick survives any filter: "Add N sources" counts the ticked rows the
// filter hides too, and the status under the filter says how many it hides.
// An adapter naming several countries is listed under each; its rows share
// one tick. A ticked row shows its start page, filled in and editable.
// Above the countries, "Yours" (Il Conto's ADR-1353): every adapter that
// brought the person's data and that they didn't stop suggesting, ticked,
// each with the last day it did and "Stop suggesting this" (its row in its
// country shares its tick). Below them, "Stopped suggesting (n)", folded,
// each with "Suggest again". Against an Il Conto that doesn't keep them,
// neither shows.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoAddSources = api;
})(globalThis, () => {
  'use strict';

  /** The types, in the checklist's order, each with its words' key (scripts/build-adapters.mjs TYPES is this list). */
  const NAMES = {
    bank: 'sources_add_type_bank',
    card: 'sources_add_type_card',
    investments: 'sources_add_type_investments',
    pension: 'sources_add_type_pension',
    stock_plan: 'sources_add_type_stock_plan',
    crypto: 'sources_add_type_crypto',
    benefits: 'sources_add_type_benefits',
    store: 'sources_add_type_store',
  };
  const TYPES = Object.keys(NAMES);
  /** Why a row is ticked (ADR-1350), its words' key: a tab open on its site, an account in Il Conto, receipts in Il Conto, a run in this browser. */
  const WHY = { yours: 'sources_add_why_yours', open: 'sources_add_why_open', account: 'sources_add_why_account', receipts: 'sources_add_why_receipts', ran: 'sources_add_why_ran' };
  /** The group of the person's own adapters, by its id. */
  const YOURS = 'yours';
  /** The country filter's value for the adapters naming no country. */
  const ANY = '-';

  /** Choice `c`'s type: its catalogue entry's, else from its outputs (receipts alone: a store; investments; grants: a stock plan; claims: benefits; else a bank). */
  function typeOf(c) {
    if (TYPES.includes(c.type)) return c.type;
    const outputs = c.outputs || [];
    if (outputs.length > 0 && outputs.every((o) => o === 'receipts')) return 'store';
    if (outputs.includes('investments')) return 'investments';
    if (outputs.includes('grants')) return 'stock_plan';
    return outputs.includes('claims') ? 'benefits' : 'bank';
  }

  /** Day `day` (YYYY-MM-DD) in language `lang`, short ("Nov 27"), with its year when it isn't this year's (`now`, ms). */
  function dayText(day, lang, now = Date.now()) {
    const at = new Date(`${day}T00:00:00Z`);
    const year = at.getUTCFullYear() === new Date(now).getUTCFullYear() ? {} : { year: 'numeric' };
    try {
      return new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', timeZone: 'UTC', ...year }).format(at);
    } catch {
      return day;
    }
  }

  /**
   * Where a store's first export to Il Conto starts (`start`, the
   * background's: a day and what it was found from), said with the store's
   * `name` in `t`'s words: [text, key]; null when Il Conto said nothing.
   */
  function startText(start, name, t, now = Date.now()) {
    if (!start) return null;
    if (start.basis === 'nothing') return [t('sources_start_everything', { store: name }), 'sources_start_everything'];
    if (!start.day) return null;
    const key = start.basis === 'order' ? 'sources_start_store' : 'sources_start_store_imported';
    return [t(key, { day: dayText(start.day, t.lang, now), store: name }), key];
  }

  /** `text` as the search compares it: lower case, without accents. */
  const fold = (text) => String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  /** Country `code`'s name in `lang` (the code itself where the browser has none). */
  function countryName(lang, code) {
    try {
      return String(new Intl.DisplayNames([lang], { type: 'region', fallback: 'code' }).of(code));
    } catch {
      return code;
    }
  }

  /** The countries choice `c` is listed under: those it names, else "Any country". */
  const countriesOf = (c) => (c.countries && c.countries.length > 0 ? [...new Set(c.countries)] : [ANY]);

  /** Whether `filter` ({text, country, type}) narrows the list. */
  const narrowed = (filter) => Boolean(String(filter.text || '').trim() || filter.country || filter.type);

  /** Whether choice `c` shows under `filter`, in the words `t`: each word searched for is in its name, terms, countries or type. */
  function matches(c, filter, t) {
    if (filter.country && !countriesOf(c).includes(filter.country)) return false;
    if (filter.type && typeOf(c) !== filter.type) return false;
    const wanted = fold(filter.text || '').split(/\s+/).filter(Boolean);
    if (wanted.length === 0) return true;
    const countries = (c.countries || []).flatMap((code) => [code, countryName(t.lang, code)]);
    const hay = fold([c.name, ...(c.terms || []), ...countries, t(NAMES[typeOf(c)])].join(' '));
    return wanted.every((w) => hay.includes(w));
  }

  /**
   * `choices` as the checklist lists them under `filter`, in the words `t`:
   * [{ code, name, types: [{ type, name, choices }] }], the countries with a
   * suggested row first, then by name, "Any country" last; the types in
   * TYPES' order; in each, the suggested rows first, then by name.
   */
  function grouped(choices, filter, t) {
    const shown = choices.filter((c) => matches(c, filter, t));
    const byName = (a, b) => a.name.localeCompare(b.name, t.lang);
    const out = [];
    for (const code of new Set(shown.flatMap(countriesOf))) {
      if (filter.country && code !== filter.country) continue;
      const theirs = shown.filter((c) => countriesOf(c).includes(code));
      const types = TYPES.map((type) => {
        const list = theirs.filter((c) => typeOf(c) === type);
        return { type, name: t(NAMES[type]), choices: [...list.filter((c) => c.why).sort(byName), ...list.filter((c) => !c.why).sort(byName)] };
      }).filter((g) => g.choices.length > 0);
      out.push({ code, name: code === ANY ? t('sources_add_country_any') : countryName(t.lang, code), suggested: theirs.some((c) => c.why), types });
    }
    const rank = (g) => (g.code === ANY ? 2 : g.suggested ? 0 : 1);
    return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, t.lang));
  }

  /**
   * The checklist over the page's elements (`$` by id), drawn with `el` and
   * `button`, in the words `words()`, each node marked by `inWords`.
   * `set(choices)` lists them (drawn again only when they changed);
   * `chosen()` answers the ticked ones, each once, in the order listed (the
   * hidden ones last); `pageOf(c)` a choice's start page; `forget(c)` drops
   * what the person ticked and typed of one once it is added. `onStop(c)`
   * and `onAgain(c)` are its "Stop suggesting this" and "Suggest again".
   */
  function checklist(doc, { $, el, button, words, inWords, onStop = () => {}, onAgain = () => {}, now = Date.now }) {
    let choices = [];
    const ticks = new Map();
    const typed = new Map();
    /** Groups the person folded or opened, by id: kept while the list isn't narrowed. */
    const opened = new Map();
    /** The rows drawn (several per choice of several countries) and the groups, for their ticks and counts. */
    let rows = [];
    let groups = [];
    /** Every choice once, in the order listed, those the filter hides last; the ones it shows. */
    let order = [];
    let visible = new Set();
    let drawnFrom = null;

    const keyOf = (c) => `${c.kind}:${c.id}`;
    /** Whether choice `c` is ticked: as the person left it, else as suggested. */
    const ticked = (c) => (ticks.has(keyOf(c)) ? ticks.get(keyOf(c)) : c.why !== null && c.why !== undefined);
    const pageOf = (c) => (typed.has(keyOf(c)) ? typed.get(keyOf(c)) : c.url);
    const filterOf = () => ({ text: $('be-add-search').value, country: $('be-add-country').value, type: $('be-add-type').value });

    /** One row of choice `c`, its ids from `id`: its box, name, why, `extra` (none, or a node), and its start page once ticked. */
    function rowOf(c, id, extra = null) {
      const t = words();
      const box = el('input', { type: 'checkbox', id, checked: ticked(c) });
      const name = el('label', { textContent: c.name });
      name.setAttribute('for', id);
      const url = el('input', { type: 'url', id: `${id}-url`, value: pageOf(c) });
      const urlLabel = inWords(el('label', { className: 'be-note', textContent: t('sources_add_page_of', { name: c.name }) }), 'sources_add_page_of');
      urlLabel.setAttribute('for', `${id}-url`);
      const page = el('div', { className: 'be-add-page', hidden: !box.checked }, urlLabel, url);
      // Its first export after the last day Il Conto has of its accounts (Il Conto's ADR-1352).
      if (c.from) page.appendChild(inWords(el('p', { className: 'be-note', textContent: t('sources_add_starts', { day: c.from }) }), 'sources_add_starts'));
      // A store's: a week before the newest Il Conto has of it, else everything (the operator's finding of 2026-12-19).
      const start = startText(c.start, c.name, t, now());
      if (start !== null) page.appendChild(inWords(el('p', { className: 'be-note be-add-first', textContent: start[0] }), start[1]));
      box.addEventListener('change', () => {
        ticks.set(keyOf(c), box.checked);
        refresh();
      });
      url.addEventListener('input', () => {
        typed.set(keyOf(c), url.value);
        for (const r of rows) if (r.c === c && r.url !== url) r.url.value = url.value;
      });
      const item = el('li', { className: 'be-add-item' }, box, name);
      item.setAttribute('data-key', keyOf(c));
      if (c.why) {
        const why = inWords(el('p', { className: 'be-note', id: `${id}-why`, textContent: t(WHY[c.why], { day: c.last_used || '' }) }), WHY[c.why]);
        box.setAttribute('aria-describedby', `${id}-why`);
        item.appendChild(why);
      }
      if (extra !== null) item.appendChild(extra);
      item.appendChild(page);
      rows.push({ c, box, page, url });
      return item;
    }

    /**
     * A group, folding, named `name` (its words' key `key`, or none for a
     * country's name): its count of ticked rows and "Tick all" (named for
     * `label`, the group in full), then `body`; `id` keeps it folded or open.
     */
    function groupOf(id, className, name, key, label, list, body, open) {
      const t = words();
      const count = el('span', { className: 'be-add-count' });
      const title = el('span', { className: 'be-add-group-name', textContent: name });
      if (key) inWords(title, key);
      else title.setAttribute('lang', t.lang);
      const all = button('', () => {
        const on = !list.every(ticked);
        for (const c of list) ticks.set(keyOf(c), on);
        refresh();
      }, 'be-link be-add-all');
      const node = el('details', { className: `be-add-group ${className}`, open }, el('summary', {}, title, count), el('div', { className: 'be-add-group-body' }, all, ...body));
      node.setAttribute('data-group', id);
      node.addEventListener('toggle', () => {
        if (!narrowed(filterOf())) opened.set(id, node.open);
      });
      groups.push({ list, count, all, label });
      return node;
    }

    /** "Yours": the person's own adapters the filter shows, each a row with "Stop suggesting this"; none, nothing. */
    function yoursOf(next, narrow) {
      const t = words();
      const byName = (a, b) => a.name.localeCompare(b.name, t.lang);
      const list = choices.filter((c) => c.why === YOURS && matches(c, filterOf(), t)).sort(byName);
      if (list.length === 0) return [];
      const items = list.map((c) => {
        const stop = button(t('sources_add_stop'), () => onStop(c), 'be-link be-add-stop');
        stop.setAttribute('aria-label', t('sources_add_stop_label', { name: c.name }));
        return rowOf(c, next(), inWords(stop, 'sources_add_stop_label'));
      });
      return [groupOf(YOURS, 'be-add-yours', t('sources_add_yours'), 'sources_add_yours', t('sources_add_yours'), list, [el('ul', { className: 'be-add-list' }, ...items)], narrow || opened.get(YOURS) !== false)];
    }

    /** "Stopped suggesting (n)", folded, each with "Suggest again"; none, nothing. Not narrowed by the filter. */
    function stoppedOf() {
      const t = words();
      const list = choices.filter((c) => c.stopped === true).sort((a, b) => a.name.localeCompare(b.name, t.lang));
      if (list.length === 0) return [];
      const items = list.map((c) => {
        const again = button(t('sources_add_again'), () => onAgain(c), 'be-link be-add-again');
        again.setAttribute('aria-label', t('sources_add_again_label', { name: c.name }));
        const item = el('li', { className: 'be-add-stopped-item' }, el('span', { textContent: c.name }), inWords(again, 'sources_add_again_label'));
        item.setAttribute('data-key', keyOf(c));
        return item;
      });
      const title = inWords(el('summary', { textContent: t('sources_add_stopped', { n: String(list.length) }) }), 'sources_add_stopped');
      const node = el('details', { className: 'be-add-group be-add-stopped', open: opened.get('stopped') === true }, title, el('ul', { className: 'be-add-list' }, ...items));
      node.setAttribute('data-group', 'stopped');
      node.addEventListener('toggle', () => opened.set('stopped', node.open));
      return [node];
    }

    /** The groups and rows for the filter as it stands. */
    function draw() {
      const t = words();
      const filter = filterOf();
      const narrow = narrowed(filter);
      rows = [];
      groups = [];
      let n = 0;
      const yours = yoursOf(() => `be-add-${n++}`, narrow);
      const listed = grouped(choices, filter, t);
      const one = listed.length === 1 && yours.length === 0;
      $('be-add-list').replaceChildren(...yours, ...listed.map((country) => {
        const types = country.types.map((g) => {
          const id = `${country.code}:${g.type}`;
          const items = g.choices.map((c) => rowOf(c, `be-add-${n++}`));
          const label = t('sources_add_type_in', { type: g.name, country: country.name });
          return groupOf(id, 'be-add-type', g.name, NAMES[g.type], label, g.choices, [el('ul', { className: 'be-add-list' }, ...items)], narrow || opened.get(id) !== false);
        });
        const all = [...new Set(country.types.flatMap((g) => g.choices))];
        const open = narrow || (opened.has(country.code) ? opened.get(country.code) : country.suggested || one);
        return groupOf(country.code, 'be-add-country', country.name, country.code === ANY ? 'sources_add_country_any' : null, country.name, all, types, open);
      }), ...stoppedOf());
      visible = new Set(listed.flatMap((country) => country.types.flatMap((g) => g.choices)));
      order = [...visible, ...choices.filter((c) => !visible.has(c))];
      refresh();
    }

    /** Under the filter: how many show, and the ticked ones it hides (still added). */
    function say() {
      const t = words();
      const status = $('be-add-shown');
      $('be-add-clear').hidden = !narrowed(filterOf());
      if (!narrowed(filterOf())) {
        status.textContent = '';
        return;
      }
      const hidden = choices.filter((c) => ticked(c) && !visible.has(c)).length;
      const parts = [visible.size === 0 ? inWords(el('span', { textContent: t('sources_add_filter_none') }), 'sources_add_filter_none')
        : inWords(el('span', { textContent: t('sources_add_filter_count', { shown: String(visible.size), total: String(choices.length) }) }), 'sources_add_filter_count')];
      if (hidden > 0) parts.push(inWords(el('span', { textContent: ` ${t.plural('sources_add_hidden_ticked', hidden)}` }), 'sources_add_hidden_ticked_other'));
      status.replaceChildren(...parts);
    }

    /** Each row's box and page, each group's count and "Tick all", and "Add N sources", as the ticks stand. */
    function refresh() {
      const t = words();
      for (const r of rows) {
        r.box.checked = ticked(r.c);
        r.page.hidden = !r.box.checked;
      }
      for (const g of groups) {
        const on = g.list.filter(ticked).length;
        g.count.textContent = t('sources_add_group_count', { ticked: String(on), total: String(g.list.length) });
        inWords(g.count, 'sources_add_group_count');
        const every = on === g.list.length;
        g.all.textContent = t(every ? 'sources_add_untick_all' : 'sources_add_tick_all');
        g.all.setAttribute('aria-label', t(every ? 'sources_add_untick_all_in' : 'sources_add_tick_all_in', { group: g.label }));
        inWords(g.all, every ? 'sources_add_untick_all_in' : 'sources_add_tick_all_in');
      }
      const n = choices.filter(ticked).length;
      $('be-src-add').textContent = t.plural('sources_add_n', n);
      inWords($('be-src-add'), 'sources_add_n_other');
      $('be-src-add').disabled = n === 0;
      say();
    }

    /** The filters' options for `choices`: the countries and types they have, a choice made kept while it still has adapters. */
    function options() {
      const t = words();
      const fill = (select, first, list) => {
        const was = select.value;
        select.replaceChildren(el('option', { value: '', textContent: t(first) }), ...list.map((o) => el('option', { value: o.value, textContent: o.label })));
        select.value = list.some((o) => o.value === was) ? was : '';
      };
      const codes = [...new Set(choices.flatMap(countriesOf))];
      const countries = codes.filter((c) => c !== ANY).map((code) => ({ value: code, label: countryName(t.lang, code) })).sort((a, b) => a.label.localeCompare(b.label, t.lang));
      if (codes.includes(ANY)) countries.push({ value: ANY, label: t('sources_add_country_any') });
      fill($('be-add-country'), 'sources_add_country_all', countries);
      const types = TYPES.filter((type) => choices.some((c) => typeOf(c) === type)).map((type) => ({ value: type, label: t(NAMES[type]) }));
      fill($('be-add-type'), 'sources_add_type_all', types);
    }

    /** Back to every adapter, the search box focused. */
    function clear() {
      $('be-add-search').value = '';
      $('be-add-country').value = '';
      $('be-add-type').value = '';
      draw();
      $('be-add-search').focus();
    }

    $('be-add-search').addEventListener('input', draw);
    $('be-add-country').addEventListener('change', draw);
    $('be-add-type').addEventListener('change', draw);
    $('be-add-clear').addEventListener('click', clear);

    return {
      /** Lists `list`, drawn again only when it changed (a typed page keeps its focus). */
      set(list) {
        choices = list;
        const from = JSON.stringify(choices);
        if (from === drawnFrom) return;
        drawnFrom = from;
        $('be-add-none').hidden = choices.length > 0;
        $('be-add-box').hidden = choices.length === 0;
        options();
        draw();
      },
      chosen: () => order.filter(ticked),
      pageOf,
      forget(c) {
        ticks.delete(keyOf(c));
        typed.delete(keyOf(c));
      },
      clear,
    };
  }

  return { TYPES, WHY, ANY, YOURS, typeOf, dayText, startText, fold, countryName, matches, grouped, checklist };
});
