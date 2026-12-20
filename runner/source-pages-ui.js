// Il Conto extension: the shared source pages, drawn with the DOM (ADR-1041).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Il Conto's `@ilconto/source-pages` (its ADR-1038, pinned as
// vendor/ilconto/source-pages.js, IlContoSourcePages) gives the view models
// of a source's row, a run's progress (of one source or all, to Il Conto or
// to files) and a run's network report, with their wording in Il Conto's six
// languages. The web app draws them with React; this file draws them with the
// extension's DOM, for the export page, the side panel, the popup and the
// adapters page. Each line a model gives is one element marked `data-line`,
// in the model's order, so the conformance fixtures (the same cases Il
// Conto's web app is held to) hold this renderer too: what a page adds of
// its own (a control, a time, a badge) carries no `data-line`. Each line
// says its language (`lang`, the model's: the browser's when the shared
// pages speak it), so a screen reader reads each line in its own language
// beside the extension's words (WCAG 3.1.2). A row's picture is its
// package's icon, else its monogram (Il Conto's ADR-1282): the model's
// letters on the model's colours, as the web app draws it.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoSourcePagesUi = api;
})(globalThis, (root) => {
  'use strict';

  /** The shared pages' module (vendor/ilconto/source-pages.js), loaded first. */
  const shared = () => root.IlContoSourcePages;

  /** The language the shared pages speak here: the browser's, when they speak it, else English. */
  function languageOf(nav = root.navigator) {
    return shared().language((nav && nav.language) || 'en');
  }

  /** The person's time zone, for the dates the shared pages write. */
  const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  /**
   * An element of `doc`: `props` as attributes (`text` its text, `class`
   * its class), then `kids`; `lang`, the language of the lines it makes
   * (`line`), if given.
   */
  function maker(doc, lang = null) {
    const make = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null) continue;
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    make.lang = lang;
    return make;
  }

  /** A line of a model's: `tag` with `text`, marked as a line, in the model's language. */
  const line = (el, tag, text, props = {}) => el(tag, { ...props, 'data-line': '', lang: el.lang, text });

  /** A model's button: its label a line; `onClick(button)` on a click; `label` its accessible name, when given. */
  function lineButton(el, text, onClick, { className = 'be-link', label, disabled = false } = {}) {
    const b = line(el, 'button', text, { type: 'button', class: className, 'aria-label': label });
    if (disabled) b.setAttribute('disabled', '');
    b.addEventListener('click', () => onClick(b));
    return b;
  }

  /**
   * A monogram (the model's `monogram`: letters and colours) as `el` makes
   * it: its letters a line, on its background, in its foreground; hidden
   * from assistive technology, which reads the name beside it.
   */
  function monogramNode(el, m) {
    const node = line(el, 'span', m.letters, { class: 'be-source-monogram', 'aria-hidden': 'true' });
    node.style.backgroundColor = m.background;
    node.style.color = m.foreground;
    return node;
  }

  /**
   * Source `row`'s item (the model's `sourceRow`), its lines in
   * `rowLines`' order: its icon (or its monogram), name, badge, what it
   * is, what it reads, where it runs, for which countries, its last run,
   * then "Sign in", "Details" and "Run", each a button calling `actions`'
   * `signIn(row)`, `details(row)` and `run(row, button)`; `extra` (nodes)
   * after; `lang` the model's language (the browser's, by default); `menu`,
   * the id of the page's own menu "Run" opens (the extension's: where the
   * run sends, Design D), which "Run" then says it opens and controls.
   * A row the model gives a "..." menu (`row.menu`, the usability review of
   * 2026-12-11) has "Run", then "...": its entries Details and Remove
   * (`actions.remove(row)`, drawn destructive), with the page's own
   * entries (`more`: `{ text, onClick, destructive }`, in the page's
   * words) between them.
   */
  function rowNode(doc, row, actions = {}, extra = [], { lang = languageOf(), menu = null, more = [] } = {}) {
    const el = maker(doc, lang);
    const none = () => {};
    const head = el('div', { class: 'be-source-head' },
      row.icon
        ? el('img', { class: 'be-source-icon', src: row.icon, alt: row.iconAlt, lang })
        : monogramNode(el, row.monogram),
      line(el, 'span', row.name, { class: 'be-adapter-name' }));
    if (row.badge) head.appendChild(line(el, 'span', row.badge, { class: 'be-tag' }));
    const meta = (text, more = '') => line(el, 'div', text, { class: `be-adapter-meta${more}` });
    // The lines the host left out (the model's null) aren't drawn.
    const lines = [row.about, row.reads, row.runsIn, row.countries].filter((text) => text !== null).map((text) => meta(text));
    lines.push(meta(row.last.text, ` be-source-last be-tone-${row.last.tone}`));
    const buttons = el('div', { class: 'be-source-actions' });
    if (row.signIn) {
      buttons.appendChild(lineButton(el, row.signIn.label, () => (actions.signIn || none)(row), { label: `${row.signIn.label}: ${row.name}` }));
    }
    if (!row.menu) buttons.appendChild(lineButton(el, row.details.label, () => (actions.details || none)(row), { label: `${row.details.label}: ${row.name}` }));
    const run = lineButton(el, row.run.label, (b) => (actions.run || none)(row, b), {
      className: 'be-action-btn secondary be-source-run',
      label: `${row.run.label}: ${row.name}`,
      disabled: row.run.disabled,
    });
    if (menu !== null) {
      run.setAttribute('aria-expanded', 'false');
      run.setAttribute('aria-controls', menu);
    }
    buttons.appendChild(run);
    if (row.menu) buttons.appendChild(moreNode(doc, el, row, actions, more));
    return el('li', { class: 'be-adapter be-source', 'data-key': row.key }, head, ...lines, buttons, ...extra);
  }

  /**
   * Row `row`'s "..." menu (the model's `row.menu`): a button named for the
   * row that opens and closes a menu of its entries, the shared ones lines
   * (Details first, Remove last and destructive), the page's own (`more`)
   * between them. Opening it focuses its first entry; Escape closes it, the
   * focus back on "..."; choosing an entry closes it.
   */
  function moreNode(doc, el, row, actions, more) {
    const id = `be-more-${row.key.replace(/[^A-Za-z0-9]/g, '-')}`;
    const opener = el('button', {
      type: 'button',
      class: 'be-action-btn secondary be-quiet be-more-btn',
      'aria-label': row.menu.label,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      'aria-controls': id,
      lang: el.lang,
      text: '\u2026',
    });
    const box = el('div', { class: 'be-more-menu', id, role: 'menu', 'aria-label': row.menu.label });
    box.hidden = true;
    const close = (focus) => {
      box.hidden = true;
      opener.setAttribute('aria-expanded', 'false');
      if (focus) opener.focus();
    };
    // A shared entry is named for the row; the page's own say their name already.
    const entry = (text, onClick, destructive, shared) => {
      const props = { type: 'button', role: 'menuitem', class: `be-more-item${destructive ? ' be-destructive' : ''}`, 'aria-label': shared ? `${text}: ${row.name}` : null };
      const b = shared ? line(el, 'button', text, props) : el('button', { ...props, text });
      b.addEventListener('click', () => {
        close(false);
        return onClick(row, b);
      });
      return b;
    };
    const none = () => {};
    const [first, ...rest] = row.menu.items;
    const items = [
      entry(first.label, actions.details || none, first.destructive, true),
      ...more.map((m) => entry(m.text, m.onClick, m.destructive === true, false)),
      ...rest.map((item) => entry(item.label, actions[item.id] || none, item.destructive, true)),
    ];
    for (const item of items) box.appendChild(item);
    opener.addEventListener('click', () => {
      const open = box.hidden;
      box.hidden = !open;
      opener.setAttribute('aria-expanded', String(open));
      if (open) items[0].focus();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close(true);
    });
    return el('span', { class: 'be-more' }, opener, box);
  }

  /**
   * Run `progress`'s view (the model's `progress`), its lines in
   * `progressLines`' order: its title (`h<level>`), how many are done (a
   * status), each source's name and how it stands (its tone a class),
   * then how they ended; `extra(line, i)` answers nodes of the page's own
   * under source `i`'s line; `lang` the model's language (the browser's,
   * by default); `live` false when the page announces the progress itself
   * (the extension's pinned bar: one status region, not one per view);
   * `ilconto` the Il Conto the run sent to (its address), which a source's
   * rows waiting for an account link to ("Map them", on Il Conto's page).
   */
  function progressNode(doc, progress, { level = 3, prefix = 'be-progress', extra = () => [], lang = languageOf(), live = true, ilconto = null } = {}) {
    const el = maker(doc, lang);
    const items = progress.lines.map((l, i) => lineItem(el, l, ilconto, extra(l, i), true));
    return el('section', { class: 'be-progress-view', id: prefix, 'aria-labelledby': `${prefix}-title` },
      line(el, `h${level}`, progress.title, { class: 'be-progress-title', id: `${prefix}-title`, tabindex: '-1' }),
      line(el, 'p', progress.counted, { class: 'be-note', id: `${prefix}-counted`, role: live ? 'status' : null, 'aria-live': live ? 'polite' : null }),
      el('ul', { class: 'be-adapter-list', id: `${prefix}-lines` }, ...items),
      ...(progress.ended ? [line(el, 'p', progress.ended, { class: 'be-note be-progress-ended', id: `${prefix}-ended` })] : []));
  }

  /**
   * Progress line `l`'s item as `el` makes it: the source's name (`named`),
   * how it stands (its tone a class), its rows waiting for an account, then
   * `extra` (the page's own nodes).
   */
  function lineItem(el, l, ilconto, extra, named) {
    return el('li', { class: `be-adapter be-progress-line be-tone-${l.tone}`, 'data-key': l.key },
      ...(named ? [line(el, 'div', l.name, { class: 'be-adapter-name' })] : []),
      line(el, 'div', l.text, { class: `be-adapter-meta be-outcome-${l.outcome}` }),
      ...(l.map ? [mapNode(el, l.map, ilconto)] : []),
      ...extra);
  }

  /**
   * One source's progress line (a model's `lines[i]`) without its name, for
   * a page about that source alone (the side panel's screen of a source):
   * how it stands, its rows waiting for an account, then `extra` (nodes).
   */
  function progressLineNode(doc, l, { lang = languageOf(), ilconto = null, extra = [] } = {}) {
    return lineItem(maker(doc, lang), l, ilconto, extra, false);
  }

  /**
   * A source's rows waiting for an account in Il Conto (its line's `map`):
   * how many, and "Map them", a link to Il Conto's page for it on
   * `ilconto` (opened in a tab of its own); without an address, the words
   * alone.
   */
  function mapNode(el, map, ilconto) {
    const to = ilconto
      ? line(el, 'a', map.label, { class: 'be-link', href: `${String(ilconto).replace(/\/+$/, '')}${map.path}`, target: '_blank', rel: 'noopener' })
      : line(el, 'span', map.label, { class: 'be-map-label' });
    return el('div', { class: 'be-adapter-meta be-map' }, line(el, 'span', map.text, {}), el('span', { text: ' ' }), to);
  }

  /** How each group of a network report looks: Contacted green, Not contacted grey, Blocked red (never colour alone: each its icon). */
  const TONES = { contacted: 'ok', not_contacted: 'idle', blocked: 'bad', requests: 'own' };

  /**
   * One group of a network report (the model's `networkGroups`), its lines
   * in `networkLines`' order: its title with its count (`h<level>`), each
   * line's title, what it is and its detail, then what past the caps, or
   * that it has none; `extra(line, i)` answers nodes of the page's own
   * under line `i` (a time, a badge, "Who owns it?"), `rowClass(line, i)`
   * a class of its own for the line's row; `lang` the model's language (the
   * browser's, by default).
   */
  function groupNode(doc, group, { level = 4, prefix = 'be-network', extra = () => [], rowClass = () => '', lang = languageOf() } = {}) {
    const el = maker(doc, lang);
    const id = `${prefix}-${group.id.replace('_', '-')}`;
    const head = `${id}-title`;
    const box = el('section', { class: `be-group be-tone-${TONES[group.id]}`, 'data-group': group.id, 'aria-labelledby': head },
      line(el, `h${level}`, `${group.title} (${group.count})`, { class: 'be-activity-group', id: head }));
    if (group.lines.length > 0) {
      const rows = group.lines.map((l, i) => el('li', { class: `be-activity-row${rowClass(l, i) ? ` ${rowClass(l, i)}` : ''}` },
        line(el, 'span', l.title, { class: group.id === 'requests' ? 'be-request-line' : 'be-activity-host' }),
        ...(l.what ? [line(el, 'span', l.what, { class: 'be-activity-what' })] : []),
        ...(l.detail ? [line(el, 'span', l.detail, { class: 'be-activity-count' })] : []),
        // A blocked host's writes, each by method, host and path (ADR-1002 decision 27).
        ...(l.writes || []).map((w) => line(el, 'span', w, { class: 'be-activity-write' })),
        ...extra(l, i)));
      box.appendChild(el('ul', { class: 'be-activity-list', id, 'aria-labelledby': head }, ...rows));
    }
    if (group.more) box.appendChild(line(el, 'p', group.more, { class: 'be-note', id: `${id}-more` }));
    if (group.empty) box.appendChild(line(el, 'p', group.empty, { class: 'be-activity-none', id }));
    return box;
  }

  /** A whole network report's groups (the conformance fixtures' "network" part), each its box. */
  function networkNode(doc, groups, options = {}) {
    const el = maker(doc);
    return el('div', { class: 'be-groups' }, ...groups.map((g) => groupNode(doc, g, options)));
  }

  /** The lines `node` shows (its `data-line` elements' texts, in order): what the conformance fixtures compare. */
  function linesOf(node) {
    const out = [];
    const visit = (n) => {
      if (n.getAttribute && n.getAttribute('data-line') !== null) {
        out.push(n.textContent);
        return;
      }
      for (const kid of n.children || []) visit(kid);
    };
    visit(node);
    return out;
  }

  /** A CSS colour as `#rrggbb`: as set, or as a browser reads it back (`rgb(r, g, b)`). */
  function hexOf(colour) {
    if (colour.startsWith('#')) return colour.toLowerCase();
    return `#${(colour.match(/\d+/g) || []).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
  }

  /**
   * What a drawn case shows, as the conformance fixtures hold it: a
   * monogram's letters, background and foreground (`monogramLines`), else
   * its lines (`linesOf`).
   */
  function shownOf(node, part) {
    if (part === 'monogram') return [node.textContent, hexOf(node.style.backgroundColor), hexOf(node.style.color)];
    return linesOf(node);
  }

  /**
   * One case of the conformance fixtures (`{part, language, timeZone,
   * input}`) drawn by this renderer, from the shared models.
   */
  function drawCase(doc, c) {
    const pages = shared();
    const lang = c.language;
    if (c.part === 'monogram') return monogramNode(maker(doc, lang), pages.monogram(c.input.name, c.input.id));
    if (c.part === 'source') return rowNode(doc, pages.sourceRow(lang, c.input, c.timeZone, { context: c.context }), {}, [], { lang });
    if (c.part === 'progress') return progressNode(doc, pages.progress(lang, c.input), { lang });
    return networkNode(doc, pages.networkGroups(lang, c.input), { lang });
  }

  return { shared, languageOf, timeZone, maker, monogramNode, rowNode, progressNode, progressLineNode, groupNode, networkNode, linesOf, hexOf, shownOf, drawCase, TONES };
});
