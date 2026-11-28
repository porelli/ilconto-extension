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
// change at once. Never says who sent a request: the run is guarded whole
// (ADR-1002).
//
// While the person browses a supported site (ADR-1021), the popup and the
// side panel also show the tab's domains, live (`createTabUi`): Allowed,
// Outside the list (not blocked) and Blocked (the guard's, during a run),
// each with its counts and "Who owns it?"; or why there are none (not a
// supported site, paused there, nothing yet).
//
// The export page and the side panel show a Network section under their
// log (`createNetworkUi`, decision 17): the same groups for the run of the
// adapter chosen there (one part per adapter when "Export all" runs
// several), each domain with a "Who owns it?" that asks the domain's
// registry over RDAP through the background (runner/rdap.js), only when
// the person clicks, saying first, once, whom it asks; and in Firefox what
// a contacted domain's certificate is issued to. The popup and the adapters
// page look nothing up and link nowhere outside the extension.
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

  /** A blocked write the manifest knows the page sends (ADR-1011's amendment of 2026-11-27), as its row says it. */
  const knownWriteText = (k) => `${k.method} ${k.url}: ${k.note} (${k.count} time${k.count === 1 ? '' : 's'}, stopped nothing)`;

  /** What a blocked domain's row says of its requests. */
  function blockedText(e) {
    const known = (e.known_writes || []).reduce((n, k) => n + k.count, 0);
    const pages = known > 0 ? `, ${known} of them known to the adapter as the page's own` : '';
    const writes = e.writes > 0 ? `, ${e.writes} of them a write${pages}` : '';
    const method = e.unknown === e.count ? ' (method not seen)' : '';
    return `${requests(e.count)} blocked${writes}${method}, ${when(e.first, e.last)}`;
  }

  /** The summary line: the run, when, and the counts. */
  function summary(v) {
    const span = v.ended === null ? `from ${clock(v.started)}, still running` : `${clock(v.started)} to ${clock(v.ended)}`;
    const writes = v.blocked.reduce((n, e) => n + (e.writes - (e.known_writes || []).reduce((k, w) => k + w.count, 0) > 0 ? 1 : 0), 0);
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

  /** An element of `doc`: `props` as attributes (`text` its text, `class` its class), then `kids`. */
  function maker(doc) {
    return (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
  }

  /** What a contacted domain's certificate is issued to (Firefox), as its row says it. */
  const certificateText = (organisation) => `Certificate issued to ${organisation}`;

  /**
   * Each group's heading (`h<level>`, with its count), note and list (or
   * "None."), into `node`; a row gets `lookup.node(row)` when there is one.
   * `spec` is the groups (a run's, GROUPS; a tab's, TAB_GROUPS: then
   * `view` holds each one's rows by its id).
   */
  function groups(doc, node, view, prefix, level = 4, lookup = null, spec = GROUPS) {
    const el = maker(doc);
    const lists = spec === GROUPS ? { contacted: view.contacted, 'not-contacted': view.notContacted, blocked: view.blocked } : view;
    for (const [id, heading, note, text] of spec) {
      const rows = lists[id];
      const head = `${prefix}-${id}-title`;
      node.appendChild(el(`h${level}`, { class: 'be-activity-group', id: head, text: `${heading} (${rows.length})` }));
      node.appendChild(el('p', { class: 'be-note', text: note }));
      if (rows.length === 0) {
        node.appendChild(el('p', { class: 'be-activity-none', id: `${prefix}-${id}`, text: 'None.' }));
        continue;
      }
      const row = (r) => el('li', { class: 'be-activity-row' },
        el('span', { class: 'be-activity-host', text: r.host }),
        ...(text === null ? [] : [el('span', { class: 'be-activity-count', text: text(r) })]),
        el('span', { class: `be-activity-what be-what-${r.what.kind}`, text: r.what.text }),
        ...(r.certificate === undefined ? [] : [el('span', { class: 'be-activity-certificate', text: certificateText(r.certificate) })]),
        ...(r.known_writes || []).map((k) => el('span', { class: 'be-activity-known', text: knownWriteText(k) })),
        ...(lookup === null ? [] : [lookup.node(r, `${prefix}-${id}`)]));
      node.appendChild(el('ul', { class: 'be-activity-list', id: `${prefix}-${id}`, 'aria-labelledby': head }, ...rows.map(row)));
    }
    return node;
  }

  /** The adapter's name, a link to its Details page (in a tab of its own). */
  function adapterLink(doc, view, link, id, text = view.name) {
    const name = maker(doc)('a', { class: 'be-activity-adapter', id, href: link.href, 'aria-label': `Details of ${view.name}`, text });
    name.addEventListener('click', (event) => {
      event.preventDefault();
      link.open();
    });
    return name;
  }

  /**
   * The section for `view` (runner/activity.js's), ids from `prefix`: a
   * heading, the summary (the adapter's name a link to `link`, its Details
   * page, unless null), and each group's heading, note and list.
   */
  function section(doc, view, prefix, link = null) {
    const el = maker(doc);
    const said = summary(view);
    const line = el('p', { class: 'be-activity-summary', id: `${prefix}-summary`, role: 'status' });
    if (link === null) line.textContent = said;
    else {
      line.appendChild(adapterLink(doc, view, link, `${prefix}-adapter`));
      line.appendChild(el('span', { text: said.slice(view.name.length) }));
    }
    const node = el('section', { class: 'be-panel be-activity', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: title(view) })),
      line);
    return groups(doc, node, view, prefix);
  }

  /** What a lookup's answer says, line by line (runner/rdap.js's result). */
  function ownerLines(result) {
    let who;
    if (result.registrant !== null) who = `Registered to ${result.registrant}`;
    else if (result.withheld === 'redacted') who = 'Who registered it is hidden: the registry redacts it, as most do for privacy';
    else who = "Who registered it isn't published by the registry";
    return [
      who,
      result.registrar === null ? 'Registrar: not given' : `Registrar: ${result.registrar}`,
      result.registered === null ? 'Registration date: not given' : `Registered on ${result.registered}`,
      `Asked ${result.server} about ${result.domain} at ${clock(result.at)}`,
    ];
  }

  /** What a failed lookup says, by its code (never the error's own words). */
  const FAILED = {
    no_domain: "This isn't a domain a registry holds, so there is no one to ask.",
    no_registry: "No registry publishes who registered domains like this one: IANA's list names none for its ending.",
    not_found: 'The registry has no record of this domain.',
    busy: 'Ask again once the run has ended: the extension sends nothing of its own while a run goes on.',
    timeout: "The registry didn't answer within 10 seconds. Try again later.",
    too_large: "The registry's answer was too large to read.",
    not_rdap: "The registry's answer couldn't be read.",
    not_allowed: "That server isn't one IANA's list names, so it wasn't asked.",
    bootstrap_invalid: "IANA's list of registries couldn't be read. Try again later.",
    bootstrap_unreachable: "IANA's list of registries couldn't be read. Try again later.",
    unreachable: "The registry couldn't be reached. Try again later.",
    failed: 'The registry answered with an error. Try again later.',
  };
  const failedText = (code) => FAILED[code] || 'The lookup failed. Try again later.';

  /**
   * The "Who owns it?" of each domain row, over `api` (the background's
   * `rdap-lookup`): what each domain's lookup is at, kept across redraws;
   * `changed()` draws again. `focused()` and `restore(key)` keep the focus
   * on the same control through a redraw.
   */
  function createLookups(doc, api, changed) {
    const el = maker(doc);
    const states = new Map();
    let controls = new Map();
    let version = 0;
    const set = (domain, state) => {
      states.set(domain, state);
      version += 1;
      changed();
    };

    /** The control to focus after the next redraw (the consent's "Ask"), or null. */
    let want = null;

    async function ask(row, consent, where = '') {
      if ((states.get(row.domain) || {}).phase === 'asking') return states.get(row.domain);
      set(row.domain, { phase: 'asking' });
      let answer;
      try {
        answer = await api.runtime.sendMessage({ action: 'rdap-lookup', host: row.domain, hint: row.hint, consent });
      } catch {
        answer = null;
      }
      if (!answer || !answer.ok) {
        set(row.domain, { phase: 'failed', code: answer && answer.error ? answer.error.code : 'failed' });
        return states.get(row.domain);
      }
      const { value } = answer;
      if (value.status === 'ask') want = `${where} ${row.domain} yes`;
      set(row.domain, value.status === 'ask' ? { phase: 'consent', server: value.server, domain: value.domain } : { phase: 'done', result: value.result });
      return states.get(row.domain);
    }

    /** A control of the row, found again after a redraw by `key`. */
    const control = (key, node) => {
      node.setAttribute('data-focus', key);
      controls.set(key, node);
      return node;
    };
    const button = (key, text, label, onClick, className = 'be-link be-owner-button') => {
      const b = control(key, el('button', { type: 'button', class: className, 'aria-label': label, text }));
      b.addEventListener('click', onClick);
      return b;
    };

    /** The row's lookup in list `where`: its button, and what the lookup said (a status). */
    function node(row, where) {
      const key = (what) => `${where} ${row.domain} ${what}`;
      const state = states.get(row.domain) || { phase: 'idle' };
      const said = el('div', { class: 'be-owner-said', role: 'status' });
      if (state.phase === 'asking') said.appendChild(el('p', { text: 'Asking the registry…' }));
      if (state.phase === 'consent') {
        said.appendChild(el('p', { class: 'be-owner-consent', text: `This asks ${state.server} who registered ${state.domain}. The bank isn't told.` }));
        said.appendChild(button(key('yes'), `Ask ${state.server}`, `Ask ${state.server} who registered ${state.domain}`, () => ask(row, true, where), 'be-action-btn secondary be-owner-yes'));
        said.appendChild(button(key('no'), 'Not now', `Don't ask about ${state.domain}`, () => set(row.domain, { phase: 'idle' }), 'be-link be-owner-no'));
      }
      if (state.phase === 'done') {
        said.appendChild(el('ul', { class: 'be-owner-lines' }, ...ownerLines(state.result).map((line) => el('li', { text: line }))));
        said.appendChild(el('a', { class: 'be-owner-raw', href: state.result.url, target: '_blank', rel: 'noopener noreferrer', text: `The registry's answer for ${state.result.domain} (RDAP)` }));
      }
      if (state.phase === 'failed') said.appendChild(el('p', { class: 'be-owner-failed', text: failedText(state.code) }));
      const asking = button(key('ask'), 'Who owns it?', `Who owns ${row.domain}?`, () => ask(row, false, where));
      if (state.phase === 'asking') asking.setAttribute('aria-busy', 'true');
      return el('div', { class: 'be-owner' }, asking, said);
    }

    return {
      node,
      ask,
      get version() {
        return version;
      },
      /** Before a redraw: the key of the control that has the focus, or null. */
      focused() {
        const active = doc.activeElement;
        const key = active && typeof active.getAttribute === 'function' ? active.getAttribute('data-focus') : null;
        controls = new Map();
        return key;
      },
      /** After a redraw: the focus back on the control `key` names, or its row's button. */
      restore(key) {
        const wanted = want === null ? undefined : controls.get(want);
        want = null;
        if (wanted !== undefined) {
          wanted.focus();
          return;
        }
        if (key === null) return;
        const found = controls.get(key) || controls.get(`${key.slice(0, key.lastIndexOf(' '))} ask`);
        if (found !== undefined) found.focus();
      },
      state: (domain) => states.get(domain) || { phase: 'idle' },
    };
  }

  /** An id part from an adapter's id. */
  const slug = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '-');

  /**
   * The Network section of `views` (runner/activity.js's), ids from
   * `prefix`: one adapter's groups (its summary, and a "Details of" link),
   * or a part per adapter, each headed by its name (a link to its Details
   * page); `empty` when there is none.
   */
  function network(doc, views, prefix, { api, lookup = null, empty }) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-section be-activity be-network', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: 'Network' })),
      el('p', { class: 'be-note', text: "The domains each run reached, didn't reach and the guard blocked. \"Who owns it?\" asks the domain's registry, only when you click it." }));
    if (views.length === 0) {
      node.appendChild(el('p', { class: 'be-note be-network-empty', id: `${prefix}-empty`, text: empty }));
      return node;
    }
    if (views.length === 1) {
      const [view] = views;
      node.appendChild(el('p', { class: 'be-activity-summary', id: `${prefix}-summary`, role: 'status', text: summary(view) }));
      node.appendChild(el('p', { class: 'be-network-details' }, adapterLink(doc, view, detailsLink(api, view.id), `${prefix}-details`, `Details of ${view.name}`)));
      return groups(doc, node, view, prefix, 4, lookup);
    }
    for (const view of views) {
      const part = `${prefix}-${slug(view.id)}`;
      const head = el('h4', { class: 'be-network-adapter-title', id: `${part}-title` }, adapterLink(doc, view, detailsLink(api, view.id), `${part}-adapter`));
      const said = summary(view);
      const sub = el('section', { class: 'be-network-adapter', id: part, 'aria-labelledby': `${part}-title` },
        head, el('p', { class: 'be-activity-summary', id: `${part}-summary`, role: 'status', text: said }));
      node.appendChild(groups(doc, sub, view, part, 5, lookup));
    }
    return node;
  }

  /**
   * The Network section in `host` of `doc`, from `api.storage.local`'s kept
   * runs: `select(kept)` answers the records to show (the export's
   * adapters, the side panel's site's), set again with `select(fn)`.
   * Drawn again only when what it shows changed, the focus kept.
   */
  function createNetworkUi(doc, host, api, { prefix = 'be-network', empty = 'Nothing has run yet.', select = () => [], lookups = true, activity = globalThis.IlContoActivity } = {}) {
    const { KEY, view } = activity;
    let kept = null;
    let chosen = select;
    let drawn = null;
    let shown = [];
    let lookup = null;

    function draw() {
      const records = chosen(kept) || [];
      shown = records.map((r) => view(r));
      const signature = JSON.stringify([shown, empty, lookup === null ? 0 : lookup.version]);
      if (signature === drawn) return shown;
      drawn = signature;
      const focus = lookup === null ? null : lookup.focused();
      host.replaceChildren(network(doc, shown, prefix, { api, lookup, empty }));
      host.hidden = false;
      if (lookup !== null) lookup.restore(focus);
      return shown;
    }
    if (lookups) lookup = createLookups(doc, api, draw);

    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, KEY)) {
        kept = changes[KEY].newValue;
        draw();
      }
    });
    return {
      /** Shows `value` (the background's {latest, runs}, or none). */
      render(value) {
        kept = value;
        return draw();
      },
      /** What is shown from now on: `fn(kept)` answers the records; `text` when there are none. */
      select(fn, text = empty) {
        chosen = fn;
        empty = text;
        return draw();
      },
      async refresh() {
        kept = (await api.storage.local.get(KEY))[KEY];
        return draw();
      },
      get shown() {
        return shown;
      },
      get lookups() {
        return lookup;
      },
    };
  }

  /** The kept runs of adapters `ids` (in that order) that started at or after `since` (ISO). */
  function runsOf(kept, ids, since = null) {
    if (!kept) return [];
    return ids.map((id) => kept.runs[id]).filter((r) => r !== undefined && (since === null || r.started >= since));
  }

  /** The kept run of the adapter for `host` (its institutions' or its hosts'), the latest if several. */
  function runFor(kept, host, activity = globalThis.IlContoActivity) {
    if (!kept || !host) return [];
    const mine = Object.values(kept.runs).filter((r) => r.institutions.some((i) => activity.under(host, i.domain)) || r.hosts.some((p) => activity.covers(p, host)));
    mine.sort((a, b) => (a.started < b.started ? 1 : -1));
    return mine.slice(0, 1);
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

  /** What an allowed domain's row says of its requests, on a tab while browsing. */
  function allowedText(e) {
    const writes = e.writes > 0 ? `, ${e.writes} of them a write` : '';
    const method = e.unknown === e.count ? ' (method not seen)' : '';
    return `${requests(e.count)}${writes}${method}, ${when(e.first, e.last)}`;
  }

  /** What an outside domain's row says of its requests (the page's timing: no method). */
  const outsideText = (e) => `${requests(e.count)}, not blocked, ${when(e.first, e.last)}`;

  /** A tab's groups while the person browses (ADR-1021), in order: id, heading, what the group is, its rows' text. */
  const TAB_GROUPS = [
    ['allowed', 'Allowed', "Domains this site's adapters list (during a run, the running adapter's), reached on this tab.", allowedText],
    ['outside', 'Outside the list', 'Domains no adapter of this site lists. Not blocked: outside a run the list only explains.', outsideText],
    ['blocked', 'Blocked', 'Domains the guard refused on this tab during a run.', blockedText],
  ];

  /** A tab's summary line: its site, since when, the counts. */
  const tabSummary = (v) => `${v.site}, since ${clock(v.started)}: ${v.allowed.length} allowed, ${v.outside.length} outside the list, ${v.blocked.length} blocked.`;

  /** What a tab with no domains to show says: off a supported site, paused there, or nothing yet. */
  function tabEmpty(state) {
    if (state === null) return "The extension didn't say what this tab reached. Open this again to see it.";
    if (state.site === null) return "This tab isn't on a site an installed adapter supports, so nothing is recorded here. \"Adapters and their details\" lists the sites they support.";
    if (state.paused) return `Paused on ${state.site}: nothing is recorded here while the extension is paused. Resume to see this tab's domains.`;
    return `Nothing recorded on ${state.site} yet: its domains show here as the page loads.`;
  }

  /** What a tab says when the page's timing was full before the watcher went in (ADR-1021's known limits). */
  const TAB_FULL = 'This page loaded more than its timing keeps before the extension looked: domains it reached early may be missing here.';

  /**
   * A tab's section (runner/activity.js's `tabView`), ids from `prefix`: a
   * heading, the summary as a status, that domains may be missing (when
   * the page's timing was full), the three groups.
   */
  function tabSection(doc, view, prefix, lookup = null) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-activity be-browsing', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: "This tab's domains" })),
      el('p', { class: 'be-activity-summary', id: `${prefix}-summary`, role: 'status', text: tabSummary(view) }));
    if (view.full) node.appendChild(el('p', { class: 'be-note', id: `${prefix}-full`, text: TAB_FULL }));
    return groups(doc, node, view, prefix, 4, lookup, TAB_GROUPS);
  }

  /**
   * A tab's domains while the person browses (ADR-1021) in `host` of `doc`,
   * over `api`: `show(tabId)` asks the background for the tab's state
   * (`browsing-state`), then the section follows `storage.session` as the
   * background writes it, live; drawn again only when what it shows
   * changed, the focus kept. Each row has a "Who owns it?" unless `lookups`
   * is false.
   */
  function createTabUi(doc, host, api, { prefix = 'be-browsing', lookups = true, activity = globalThis.IlContoActivity } = {}) {
    let tabId = null;
    let state = null;
    let record = null;
    let asked = 0;
    let drawn = null;
    let shown = null;
    let lookup = null;

    function draw() {
      shown = record === null ? null : activity.tabView(record);
      const signature = JSON.stringify([shown, shown === null ? tabEmpty(state) : null, lookup === null ? 0 : lookup.version]);
      if (signature === drawn) return shown;
      drawn = signature;
      const focus = lookup === null ? null : lookup.focused();
      if (shown === null) host.replaceChildren(maker(doc)('p', { class: 'be-note be-browsing-empty', id: `${prefix}-empty`, text: tabEmpty(state) }));
      else host.replaceChildren(tabSection(doc, shown, prefix, lookup));
      host.hidden = false;
      if (lookup !== null) lookup.restore(focus);
      return shown;
    }
    if (lookups) lookup = createLookups(doc, api, draw);

    /** Shows tab `id`'s domains: what it shows (null if a newer ask came first). */
    async function show(id) {
      tabId = id;
      asked += 1;
      const mine = asked;
      let answer;
      try {
        answer = await api.runtime.sendMessage({ action: 'browsing-state', tabId: id });
      } catch {
        answer = null;
      }
      if (mine !== asked) return null;
      state = answer && answer.ok ? answer.value : null;
      record = state === null ? null : state.record;
      return draw();
    }

    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'session' || tabId === null || !Object.prototype.hasOwnProperty.call(changes, activity.BROWSING)) return;
      const value = changes[activity.BROWSING].newValue;
      record = (value && value.tabs && value.tabs[tabId]) || null;
      draw();
    });
    return {
      show,
      get tabId() {
        return tabId;
      },
      get shown() {
        return shown;
      },
      get lookups() {
        return lookup;
      },
    };
  }

  /**
   * In a page: the active tab's domains in `#be-browsing-host`; with
   * `follow`, the window's active tab as it changes (never `own`'s, the
   * page's own tab when the panel is opened in one), shown again when it
   * goes to another page.
   */
  function mountTab(root, { follow = false } = {}) {
    const api = root.browser || root.chrome;
    const ui = createTabUi(root.document, root.document.getElementById('be-browsing-host'), api);
    const ready = (async () => {
      const own = follow && api.tabs.getCurrent ? await api.tabs.getCurrent() : undefined;
      if (follow) {
        const windowId = api.windows ? (await api.windows.getCurrent()).id : null;
        api.tabs.onActivated.addListener((info) => {
          if ((windowId === null || info.windowId === windowId) && (!own || info.tabId !== own.id)) ui.show(info.tabId);
        });
        api.tabs.onUpdated.addListener((tabId, info) => {
          if (tabId === ui.tabId && (typeof info.url === 'string' || info.status === 'complete')) ui.show(tabId);
        });
      }
      const [active] = await api.tabs.query({ active: true, currentWindow: true });
      return active && (!own || active.id !== own.id) ? ui.show(active.id) : null;
    })().catch(() => null);
    return { ui, ready };
  }

  /** In a page: the latest run's domains in `#be-activity-host`. */
  function mount(root) {
    const api = root.browser || root.chrome;
    const ui = createActivityUi(root.document, root.document.getElementById('be-activity-host'), api);
    return { ui, ready: ui.refresh().catch(() => null) };
  }

  return {
    GROUPS, TAB_GROUPS, TAB_FULL, FAILED, clock, when, contactedText, knownWriteText, blockedText, allowedText, outsideText, summary, tabSummary, tabEmpty, title, detailsLink, maker, certificateText,
    groups, adapterLink, section, tabSection, ownerLines, failedText, createLookups, slug, network, createNetworkUi, runsOf, runFor, createActivityUi, createTabUi, mountTab, mount,
  };
});
