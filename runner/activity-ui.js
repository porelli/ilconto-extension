// Il Conto extension: a run's domains, as the toolbar popup, the side panel
// and the adapters page show them (ADR-1002, decision 14; the user's
// request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Three lists with headings that carry their counts: Contacted (the allowed
// domains reached during the run, with how many requests), Not contacted
// (the adapter's allowed domains nothing reached) and Blocked (what the
// guard refused, how many, and whether any was a write), each domain with
// what it is (runner/activity.js). A summary line, a status, says the
// counts, the adapter's name a link to its Details page
// (runner/adapter-details.html). Live while a run goes on, then the last
// run, as the background keeps them (`storage.local`): every copy shows a
// change at once. Nothing links outside the extension, and nothing is
// looked up: the domains are shown as they are. Never says who sent a
// request: the run is guarded whole (ADR-1002).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoActivityUi = api;
})(globalThis, () => {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');
  /** A time of the run, as the person's clock says it. */
  function clock(iso) {
    const at = new Date(iso);
    return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }
  /** When something happened: once, or from its first to its last time. */
  const when = (first, last) => (first === last ? `at ${clock(first)}` : `${clock(first)} to ${clock(last)}`);
  const requests = (n) => `${n} request${n === 1 ? '' : 's'}`;

  /** What a contacted domain's row says of its requests. */
  function contactedText(e) {
    const writes = e.writes > 0 ? `, ${e.writes} of them a write the manifest allows` : '';
    return `${requests(e.count)}${writes}, ${when(e.first, e.last)}`;
  }

  /** What a blocked domain's row says of its requests. */
  function blockedText(e) {
    const writes = e.writes > 0 ? `, ${e.writes} of them a write` : '';
    const method = e.unknown === e.count ? ' (method not seen)' : '';
    return `${requests(e.count)} blocked${writes}${method}, ${when(e.first, e.last)}`;
  }

  /** The summary line: the run, when, and the counts. */
  function summary(v) {
    const span = v.ended === null ? `from ${clock(v.started)}, still running` : `${clock(v.started)} to ${clock(v.ended)}`;
    const writes = v.blocked.reduce((n, e) => n + (e.writes > 0 ? 1 : 0), 0);
    const blocked = `${v.blocked.length} blocked${writes > 0 ? `, ${writes} with a write` : ''}`;
    return `${v.name}, ${span}: ${v.contacted.length} contacted, ${v.notContacted.length} not contacted, ${blocked}.`;
  }

  /** The three groups, in order: id, heading, what the group is, its rows' text. */
  const GROUPS = [
    ['contacted', 'Contacted', 'Allowed domains reached during the run.', contactedText],
    ['not-contacted', 'Not contacted', 'Allowed domains nothing reached during the run.', null],
    ['blocked', 'Blocked', 'Domains the guard refused during the run.', blockedText],
  ];

  /** The section's title. */
  const title = (v) => (v.live ? 'Domains during this run' : 'Domains during the last run');

  /** Where adapter `id`'s Details page is: its address and how it opens (a tab of its own), over `api`. */
  function detailsLink(api, id) {
    const href = api.runtime.getURL(`runner/adapter-details.html?id=${encodeURIComponent(id)}`);
    return { href, open: () => api.tabs.create({ url: href }) };
  }

  /**
   * The section for `view` (runner/activity.js's), ids from `prefix`: a
   * heading, the summary (the adapter's name a link to `link`, its Details
   * page, unless null), and each group's heading, note and list.
   */
  function section(doc, view, prefix, link = null) {
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    const lists = { contacted: view.contacted, 'not-contacted': view.notContacted, blocked: view.blocked };
    const said = summary(view);
    const line = el('p', { class: 'be-activity-summary', id: `${prefix}-summary`, role: 'status' });
    if (link === null) line.textContent = said;
    else {
      const name = el('a', { class: 'be-activity-adapter', id: `${prefix}-adapter`, href: link.href, 'aria-label': `Details of ${view.name}`, text: view.name });
      name.addEventListener('click', (event) => {
        event.preventDefault();
        link.open();
      });
      line.appendChild(name);
      line.appendChild(el('span', { text: said.slice(view.name.length) }));
    }
    const node = el('section', { class: 'be-panel be-activity', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: title(view) })),
      line);
    for (const [id, heading, note, text] of GROUPS) {
      const rows = lists[id];
      const head = `${prefix}-${id}-title`;
      node.appendChild(el('h4', { class: 'be-activity-group', id: head, text: `${heading} (${rows.length})` }));
      node.appendChild(el('p', { class: 'be-note', text: note }));
      if (rows.length === 0) {
        node.appendChild(el('p', { class: 'be-activity-none', id: `${prefix}-${id}`, text: 'None.' }));
        continue;
      }
      const row = (r) => el('li', { class: 'be-activity-row' },
        el('span', { class: 'be-activity-host', text: r.host }),
        ...(text === null ? [] : [el('span', { class: 'be-activity-count', text: text(r) })]),
        el('span', { class: `be-activity-what be-what-${r.what.kind}`, text: r.what.text }));
      node.appendChild(el('ul', { class: 'be-activity-list', id: `${prefix}-${id}`, 'aria-labelledby': head }, ...rows.map(row)));
    }
    return node;
  }

  /**
   * A run's domains in `host` of `doc`, read from `api.storage.local`: the
   * latest run's (the popup, the side panel), or `adapter`'s last one (the
   * adapters page). `empty` is what is said when there is none (null: the
   * place stays hidden). `activity` is runner/activity.js, loaded first.
   * With `listen` false the page passes on the storage's changes itself
   * (`render`), as the adapters page does for all its adapters at once.
   * With `details` false the adapter's name links nowhere (its own Details
   * page shows its last run).
   */
  function createActivityUi(doc, host, api, { adapter = null, prefix = 'be-activity', empty = null, listen = true, details = true, activity = globalThis.IlContoActivity } = {}) {
    const { KEY, view } = activity;
    let shown = null;

    /** Shows `kept` (the background's {latest, runs}, or none). */
    function render(kept) {
      const id = adapter === null ? kept && kept.latest : adapter;
      const record = kept && id !== null && id !== undefined ? kept.runs[id] : undefined;
      shown = record === undefined ? null : view(record);
      if (shown === null) {
        host.replaceChildren(...(empty === null ? [] : [Object.assign(doc.createElement('p'), { className: 'be-note', textContent: empty })]));
        host.hidden = empty === null;
        return null;
      }
      host.replaceChildren(section(doc, shown, prefix, details ? detailsLink(api, shown.id) : null));
      host.hidden = false;
      return shown;
    }

    async function refresh() {
      return render((await api.storage.local.get(KEY))[KEY]);
    }

    if (listen) {
      api.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, KEY)) render(changes[KEY].newValue);
      });
    }
    return { render, refresh, get shown() { return shown; } };
  }

  /** In a page: the latest run's domains in `#be-activity-host`. */
  function mount(root) {
    const api = root.browser || root.chrome;
    const ui = createActivityUi(root.document, root.document.getElementById('be-activity-host'), api);
    return { ui, ready: ui.refresh().catch(() => null) };
  }

  return { GROUPS, clock, when, contactedText, blockedText, summary, title, detailsLink, section, createActivityUi, mount };
});
