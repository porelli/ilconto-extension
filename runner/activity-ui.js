// Il Conto extension: a run's domains, as the toolbar popup, the side panel
// and the adapters page show them (ADR-1002, decision 14; the user's
// request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A run's groups and the adapter's own requests are the shared source
// pages' (Il Conto's network report model and its words, ADR-1038, drawn
// by runner/source-pages-ui.js, ADR-1041): the same lines Il Conto's pages
// show for the run's report; the card adds what only the extension knows
// (times, badges, certificates, "Who owns it?").
//
// Each run is a card (the user's feedback of 2026-11-27, ADR-1037): a
// header with the source (a link to its Details page,
// runner/adapter-details.html), when it ran and how it ended (or that it is
// running); one line of three counts, a status (not announced at each
// change while live); the adapter's own requests apart, by method, domain
// and path with their status and size ("GET bank.example/accounts · 200 ·
// 2.1 kB", never a query value); then every request of the run by domain
// in three separate boxes, Contacted (green), Not contacted (grey) and
// Blocked (red), each with an icon as well as its colour, each domain with
// what it is in one line (runner/activity.js), a write a badge of its own,
// a known page write or known blocked host "blocked, as expected", muted.
// The explanations are folded behind "What's this?". Live while a run goes
// on, then the last run, as the background keeps them (`storage.local`):
// every copy shows a change at once. The domains never say who sent a
// request: the run is guarded whole (ADR-1002).
//
// While the person browses a supported site (ADR-1021), the popup and the
// side panel also show the tab's domains, live (`createTabUi`): Allowed,
// Outside the list (not blocked) and Blocked (the guard's, during a run),
// each with its counts and "Who owns it?"; or why there are none (not a
// supported site, paused there, nothing yet).
//
// The export page and the side panel show a Network section under their
// log (`createNetworkUi`, decision 17): the same card for the run of the
// adapter chosen there (a card per adapter when "Export all" runs
// several), each domain with a small "Who owns it?" that asks the domain's
// registry over RDAP through the background (runner/rdap.js), only when
// the person clicks, saying first, once, whom it asks; and in Firefox what
// a contacted domain's certificate is issued to. The popup and the adapters
// page look nothing up and link nowhere outside the extension.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoActivityUi = api;
})(globalThis, (root) => {
  'use strict';

  /** The shared source pages' DOM renderer (runner/source-pages-ui.js), loaded first. */
  const pages = () => root.IlContoSourcePagesUi;

  const pad = (n) => String(n).padStart(2, '0');
  /** A time of the run, as the person's clock says it. */
  function clock(iso) {
    const at = new Date(iso);
    return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }
  /** When something happened: once, or from its first to its last time. */
  const when = (first, last) => (first === last ? `at ${clock(first)}` : `${clock(first)} to ${clock(last)}`);
  const requests = (n) => `${n} request${n === 1 ? '' : 's'}`;

  /** A blocked write the manifest knows the page sends (ADR-1011's amendment of 2026-11-27), as its row says it. */
  const knownWriteText = (k) => `${k.method} ${k.url}: ${k.note} (${k.count} time${k.count === 1 ? '' : 's'}, stopped nothing)`;

  /** What a blocked domain's row says of its requests (its writes are a badge of their own). */
  function blockedText(e) {
    const method = e.unknown === e.count ? ' (method not seen)' : '';
    return `${requests(e.count)}${method}, ${when(e.first, e.last)}`;
  }

  /** Of a blocked domain's writes, those the manifest knows the page sends. */
  const knownWrites = (e) => (e.known_writes || []).reduce((n, k) => n + k.count, 0);

  /** How a run ended, as its header says it: words and a tone. */
  const OUTCOMES = {
    complete: ['Complete', 'ok'],
    partial: ['Partial', 'warn'],
    signed_out: ['Signed out', 'warn'],
    site_changed: ['Site changed', 'warn'],
    skipped: ['Skipped', 'warn'],
    failed: ['Failed', 'bad'],
  };
  /** What the adapter's author does about a run it stopped. */
  const AUTHOR = "its author needs to update it";
  /**
   * A failed run's reason code (the runtime's or the runner's), in plain
   * words with what to do next (the actionable-states rule).
   */
  const REASONS = {
    host_not_declared: `the adapter asked for a domain its manifest doesn't list, and was stopped: ${AUTHOR}`,
    write_not_declared: `the adapter tried to send something its manifest doesn't allow, and was stopped: ${AUTHOR}`,
    write_blocked: `a write its manifest doesn't declare was sent during the run and blocked (see Blocked): ${AUTHOR}`,
    request_blocked: `the guard blocked one of the adapter's requests (see Blocked): ${AUTHOR}`,
    method_not_allowed: `the adapter asked for something its manifest doesn't declare: ${AUTHOR}`,
    capability_missing: `the adapter asked for something its manifest doesn't declare: ${AUTHOR}`,
    header_not_declared: `the adapter asked for something its manifest doesn't declare: ${AUTHOR}`,
    storage_key_not_declared: `the adapter asked for something its manifest doesn't declare: ${AUTHOR}`,
    output_not_declared: `the adapter gave data its manifest doesn't declare: ${AUTHOR}`,
    output_invalid: `the adapter gave data Il Conto can't read: ${AUTHOR}`,
    secret_in_output: `the adapter's data held a sign-in token, and the run was stopped: ${AUTHOR}`,
    files_too_large: 'the run saved more files than the extension keeps: export a shorter period',
    timeout: 'the run took too long and was stopped: run it again',
    network: 'a request failed in the page (the network or the site): run it again',
    tab_not_on_hosts: "the tab wasn't on the adapter's site: open the site, then run it again",
    user_scripts_off: 'user scripts are off: allow them on the adapters page, then run it again',
  };
  /** A reason in words: a known code's, an unknown code's generic, a message as said. */
  function reasonText(reason) {
    if (Object.prototype.hasOwnProperty.call(REASONS, reason)) return REASONS[reason];
    return /^[a-z][a-z0-9_]*$/.test(reason) ? `the adapter stopped with an error: run it again, and if it fails again ${AUTHOR}` : reason;
  }
  function outcomeOf(v) {
    if (v.live) return { text: 'Running', tone: 'live' };
    if (!v.outcome) return { text: 'Ended', tone: 'none' };
    const [text, tone] = OUTCOMES[v.outcome.outcome] || OUTCOMES.failed;
    return { text: tone === 'bad' && v.outcome.reason ? `${text}: ${reasonText(v.outcome.reason)}` : text, tone };
  }

  /** When the run went: from its start while it goes on, else from its start to its end. */
  const span = (v) => (v.ended === null ? `from ${clock(v.started)}` : `${clock(v.started)} to ${clock(v.ended)}`);

  /** The domains that had a write blocked the manifest doesn't know the page sends. */
  const writesBlocked = (v) => v.blocked.filter((e) => e.writes - knownWrites(e) > 0).length;

  /**
   * The one-line summary, three counts (each drawn in its group's colour,
   * with its icon): contacted, not contacted, blocked, and how many blocked
   * domains had a write.
   */
  function summary(v) {
    const writes = writesBlocked(v);
    return `${v.contacted.length} contacted · ${v.notContacted.length} not contacted · ${v.blocked.length} blocked${writes > 0 ? `, ${writes} with a write` : ''}`;
  }

  /**
   * The three groups of a run, in order: id, heading, what the group is
   * (behind "What's this?"). Their boxes are the shared pages' (Contacted
   * green, Not contacted grey, Blocked red, each with an icon as well:
   * never colour alone; the user's feedback of 2026-11-27).
   */
  const GROUPS = [
    ['contacted', 'Contacted', 'Allowed domains reached during the run.'],
    ['not-contacted', 'Not contacted', 'Allowed domains nothing reached during the run.'],
    ['blocked', 'Blocked', 'Domains the guard refused during the run, and requests of the adapter\'s own its manifest doesn\'t allow.'],
  ];

  /** What the adapter's own requests are, behind "What's this?". */
  const REQUESTS_NOTE = "What the adapter itself asked for (its ctx.fetch and downloads), by method, domain and path, with the answer's status and size. Never a query, a body, a header or a token: a part of a path holding one shows as {withheld}.";
  /** What the groups are together, behind "What's this?". */
  const DOMAINS_NOTE = "Every request of the run by domain, the page's and the adapter's alike: the guard can't tell them apart.";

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
   * "What's this?": the explanations, folded (the user's feedback: less
   * text), each `[term, what it is]`.
   */
  function explain(doc, id, items) {
    const el = maker(doc);
    const list = el('dl', { class: 'be-explain-list' });
    for (const [term, said] of items) {
      list.appendChild(el('dt', { text: term }));
      list.appendChild(el('dd', { text: said }));
    }
    return el('details', { class: 'be-explain', id }, el('summary', { text: "What's this?" }), list);
  }

  /** A row's badges: a write, a write blocked, or blocked as the manifest expects. */
  function badges(doc, r, group) {
    const el = maker(doc);
    const out = [];
    const plural = (n) => (n === 1 ? '' : 's');
    if (group === 'contacted' || group === 'allowed') {
      if (r.writes > 0) out.push(el('span', { class: 'be-badge be-badge-write', text: `${r.writes} write${plural(r.writes)}` }));
      return out;
    }
    if (group !== 'blocked') return out;
    const known = knownWrites(r);
    const unknown = r.writes - known;
    if (unknown > 0) out.push(el('span', { class: 'be-badge be-badge-write-blocked', text: `${unknown} write${plural(unknown)} blocked` }));
    if (known > 0 || (r.what && r.what.kind === 'known-blocked')) out.push(el('span', { class: 'be-badge be-badge-expected', text: 'blocked, as expected' }));
    return out;
  }

  /**
   * A tab's groups (TAB_GROUPS, ADR-1021), each a box of its own (a column
   * where there is room), its heading (`h<level>`, its icon by its tone,
   * its count) and list (or "None."), into `node`; `view` holds each one's
   * rows by its id; a row gets `lookup.node(row)` when there is one.
   */
  function groups(doc, node, view, prefix, level = 4, lookup = null, spec = TAB_GROUPS, owner = null) {
    const el = maker(doc);
    const boxes = el('div', { class: 'be-groups' });
    for (const [id, heading, , text, tone] of spec) {
      const rows = view[id];
      const head = `${prefix}-${id}-title`;
      const box = el('section', { class: `be-group be-tone-${tone}`, 'aria-labelledby': owner === null ? head : `${head} ${owner}` },
        el(`h${level}`, { class: 'be-activity-group', id: head, text: `${heading} (${rows.length})` }));
      if (rows.length === 0) {
        box.appendChild(el('p', { class: 'be-activity-none', id: `${prefix}-${id}`, text: 'None.' }));
        boxes.appendChild(box);
        continue;
      }
      const row = (r) => el('li', { class: 'be-activity-row' },
        el('span', { class: 'be-activity-host', text: r.host }),
        ...badges(doc, r, id),
        el('span', { class: `be-activity-what be-what-${r.what.kind}`, text: r.what.text }),
        el('span', { class: 'be-activity-count', text: text(r) }),
        ...(lookup === null ? [] : [lookup.node(r, `${prefix}-${id}`)]));
      box.appendChild(el('ul', { class: 'be-activity-list', id: `${prefix}-${id}`, 'aria-labelledby': head }, ...rows.map(row)));
      boxes.appendChild(box);
    }
    node.appendChild(boxes);
    return node;
  }

  /**
   * What the card adds to row `r` of run group `id` (the shared line says
   * the domain, what it is and its counts): its badges, when it was
   * reached, a certificate, the known writes, and "Who owns it?".
   */
  function rowExtra(doc, r, id, prefix, lookup) {
    const el = maker(doc);
    const times = r.first === undefined ? [] : [el('span', { class: 'be-activity-when', text: when(r.first, r.last) })];
    // What the shared line can't say of a domain no list of the adapter's
    // names, of one the guard let the page's own files come from (ADR-1002
    // decision 29), or of a third party the adapter allows (decision 31).
    const unnamed = ['unlisted', 'unknown', 'known', 'own-files', 'third-party-allowed'].includes(r.what.kind) ? [el('span', { class: `be-activity-what be-what-${r.what.kind}`, text: r.what.text })] : [];
    return [
      ...unnamed,
      ...badges(doc, r, id),
      ...times,
      ...(r.certificate === undefined ? [] : [el('span', { class: 'be-activity-certificate', text: certificateText(r.certificate) })]),
      ...(r.known_writes || []).map((k) => el('span', { class: 'be-activity-known', text: knownWriteText(k) })),
      ...(lookup === null ? [] : [lookup.node(r, `${prefix}-${id}`)]),
    ];
  }

  /**
   * `node` (a group's or the requests' box) named also by `owner`'s
   * heading (the run's or the tab's), so a page with several runs has no
   * two landmarks of one name ("Contacted (1)"); as it is with none.
   */
  function named(node, owner) {
    const by = node.getAttribute('aria-labelledby');
    if (owner !== null && by) node.setAttribute('aria-labelledby', `${by} ${owner}`);
    return node;
  }

  /** The view's rows of each shared group, in the report's order (runner/activity.js gives both from one record). */
  const VIEW_ROWS = { contacted: 'contacted', not_contacted: 'notContacted', blocked: 'blocked' };

  /**
   * A run's three groups by domain, the shared ones (Contacted, Not
   * contacted, Blocked: `networkGroups` of the run's report), each a box,
   * into `node`; each row with what the card adds.
   */
  function runGroups(doc, node, view, report, prefix, level, lookup, owner = null) {
    const el = maker(doc);
    const boxes = el('div', { class: 'be-groups' });
    for (const group of report.filter((g) => g.id !== 'requests')) {
      const rows = view[VIEW_ROWS[group.id]];
      const ids = { contacted: 'contacted', not_contacted: 'not-contacted', blocked: 'blocked' };
      boxes.appendChild(named(pages().groupNode(doc, group, {
        level,
        prefix,
        extra: (line, i) => rowExtra(doc, rows[i], ids[group.id], prefix, lookup),
        // A known blocked host, nothing else blocked with it: blocked as expected, muted.
        rowClass: (line, i) => (group.id === 'blocked' && rows[i].what.kind === 'known-blocked' && rows[i].writes - knownWrites(rows[i]) <= 0 ? 'be-row-expected' : ''),
      }), owner));
    }
    node.appendChild(boxes);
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
   * The summary line of `view`, ids from `prefix`: its three counts, each
   * in its group's colour with its icon, as a status; while the run goes
   * on, not announced at each change.
   */
  function countsLine(doc, view, prefix) {
    const el = maker(doc);
    const writes = writesBlocked(view);
    const line = el('p', { class: 'be-activity-summary be-counts', id: `${prefix}-summary`, role: 'status' },
      el('span', { class: 'be-count be-tone-ok', text: `${view.contacted.length} contacted` }),
      el('span', { class: 'be-count-sep', text: ' · ' }),
      el('span', { class: 'be-count be-tone-idle', text: `${view.notContacted.length} not contacted` }),
      el('span', { class: 'be-count-sep', text: ' · ' }),
      el('span', { class: 'be-count be-tone-bad', text: `${view.blocked.length} blocked` }),
      ...(writes > 0 ? [el('span', { class: 'be-count-writes', text: `, ${writes} with a write` })] : []));
    if (view.live) line.setAttribute('aria-live', 'off');
    return line;
  }

  /**
   * The adapter's own requests of `view` (ADR-1037), the shared group
   * (`group`), ids from `prefix`, apart from the domains: "GET
   * bank.example/api/accounts" with its status and size, a download said,
   * those past the cap counted.
   */
  function requestsPart(doc, view, group, prefix, level) {
    const el = maker(doc);
    const node = pages().groupNode(doc, group, {
      level,
      prefix,
      extra: (line, i) => (view.requests[i].kind === 'download' ? [el('span', { class: 'be-badge be-badge-download', text: 'download' })] : []),
    });
    node.className = `${node.className} be-requests`;
    return node;
  }

  /**
   * A run's card body into `node`: its counts, the adapter's own requests,
   * then every request by domain in three boxes, and "What's this?"; ids
   * from `prefix`, headings `h<level>`.
   */
  function runBody(doc, node, view, prefix, level, lookup, owner = null) {
    const el = maker(doc);
    const report = pages().shared().networkGroups(pages().languageOf(), view.report);
    node.appendChild(countsLine(doc, view, prefix));
    node.appendChild(named(requestsPart(doc, view, report.find((g) => g.id === 'requests'), prefix, level), owner));
    node.appendChild(el('p', { class: 'be-groups-title', text: 'Every request of the run, by domain' }));
    runGroups(doc, node, view, report, prefix, level, lookup, owner);
    node.appendChild(explain(doc, `${prefix}-explain`, [
      ["The adapter's own requests", REQUESTS_NOTE],
      ['By domain', DOMAINS_NOTE],
      ...GROUPS.map(([, heading, note]) => [heading, note]),
    ]));
    return node;
  }

  /**
   * The header line of a run's card: the source (a link to its Details page
   * unless `link` is null; left out when `link` is false, the card's heading
   * naming it), when, how it ended.
   */
  function metaLine(doc, view, id, link, linkId) {
    const el = maker(doc);
    const ended = outcomeOf(view);
    const source = link === false ? [] : [
      link === null ? el('span', { class: 'be-run-source', text: view.name }) : adapterLink(doc, view, link, linkId),
      el('span', { class: 'be-count-sep', text: ' · ' }),
    ];
    return el('p', { class: 'be-run-meta', id },
      ...source,
      el('span', { class: 'be-run-when', text: span(view) }),
      el('span', { class: 'be-count-sep', text: ' · ' }),
      el('span', { class: `be-outcome be-outcome-${ended.tone}`, text: ended.text }));
  }

  /**
   * The card for `view` (runner/activity.js's), ids from `prefix`: a
   * heading, its header line (the source, a link to `link`, its Details
   * page, unless null; when; how it ended), its counts, the adapter's own
   * requests, and each group.
   */
  function section(doc, view, prefix, link = null) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-activity be-run-card', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('header', { class: 'be-run-head' },
        el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: title(view) })),
        metaLine(doc, view, `${prefix}-meta`, link, `${prefix}-adapter`)));
    return runBody(doc, node, view, prefix, 4, null, `${prefix}-title`);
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
        said.appendChild(button(key('no'), 'Not now', `Not now: don't ask about ${state.domain}`, () => set(row.domain, { phase: 'idle' }), 'be-link be-owner-no'));
      }
      if (state.phase === 'done') {
        said.appendChild(el('ul', { class: 'be-owner-lines' }, ...ownerLines(state.result).map((line) => el('li', { text: line }))));
        said.appendChild(el('a', { class: 'be-owner-raw', href: state.result.url, target: '_blank', rel: 'noopener noreferrer', text: `The registry's answer for ${state.result.domain} (RDAP)` }));
      }
      if (state.phase === 'failed') said.appendChild(el('p', { class: 'be-owner-failed', text: failedText(state.code) }));
      const asking = button(key('ask'), 'Who owns it?', `Who owns it? ${row.domain}`, () => ask(row, false, where));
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
   * `prefix`: a card per run (one adapter's ids are the section's own; with
   * several, each its adapter's), each headed by the source's name (a link
   * to its Details page), when and how it ended; `empty` when there is none.
   */
  function network(doc, views, prefix, { api, lookup = null, empty }) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-section be-activity be-network', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h2', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: 'Network' })),
      explain(doc, `${prefix}-about`, [['Network', "Each run's requests: the adapter's own, and every domain it reached, didn't reach and the guard blocked. \"Who owns it?\" asks the domain's registry, only when you click it."]]));
    if (views.length === 0) {
      node.appendChild(el('p', { class: 'be-note be-network-empty', id: `${prefix}-empty`, text: empty }));
      return node;
    }
    for (const view of views) {
      const part = views.length === 1 ? prefix : `${prefix}-${slug(view.id)}`;
      const link = detailsLink(api, view.id);
      const card = el('article', { class: 'be-run-card be-network-adapter', id: `${part}-card`, 'aria-labelledby': `${part}-card-title` },
        el('header', { class: 'be-run-head' },
          el('h3', { class: 'be-network-adapter-title', id: `${part}-card-title` }, adapterLink(doc, view, link, `${part}-adapter`)),
          metaLine(doc, view, `${part}-meta`, false)));
      // Its headings one level under the card's (h2 Network, h3 the card, h4 its boxes: never a level skipped).
      node.appendChild(runBody(doc, card, view, part, 4, lookup, `${part}-card-title`));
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
    /** The site of the tab the popup is over (`forSite`): its adapter's last run first. */
    let site = null;

    /** The record to show of `kept`: `adapter`'s; else the last run on `site`, else the latest of any. */
    function pick(kept) {
      if (!kept) return undefined;
      if (adapter !== null) return kept.runs[adapter];
      const [mine] = site === null ? [] : runFor(kept, site, activity);
      if (mine !== undefined) return mine;
      return kept.latest === null || kept.latest === undefined ? undefined : kept.runs[kept.latest];
    }

    /** Shows `kept` (the background's {latest, runs}, or none). */
    function render(kept) {
      const record = pick(kept);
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
    /**
     * The popup over a tab of `host` (null: none): the last run of that
     * site's adapter, when it has one, rather than another site's (the
     * usability assessment of 2026-11-29); the latest of any otherwise.
     */
    function forSite(hostName) {
      site = hostName || null;
      return refresh();
    }

    return { render, refresh, forSite, get shown() { return shown; } };
  }

  /** What an allowed domain's row says of its requests, on a tab while browsing (its writes a badge). */
  function allowedText(e) {
    const method = e.unknown === e.count ? ' (method not seen)' : '';
    return `${requests(e.count)}${method}, ${when(e.first, e.last)}`;
  }

  /** What an outside domain's row says of its requests (the page's timing: no method). */
  const outsideText = (e) => `${requests(e.count)}, not blocked, ${when(e.first, e.last)}`;

  /** A tab's groups while the person browses (ADR-1021), in order: id, heading, what the group is, its rows' text, its tone. */
  const TAB_GROUPS = [
    ['allowed', 'Allowed', "Domains this site's adapters list (during a run, the running adapter's), reached on this tab.", allowedText, 'ok'],
    ['outside', 'Outside the list', 'Domains no adapter of this site lists. Not blocked: outside a run the list only explains.', outsideText, 'idle'],
    ['blocked', 'Blocked', 'Domains the guard refused on this tab during a run.', blockedText, 'bad'],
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
    groups(doc, node, view, prefix, 4, lookup, TAB_GROUPS, `${prefix}-title`);
    node.appendChild(explain(doc, `${prefix}-explain`, TAB_GROUPS.map(([, heading, note]) => [heading, note])));
    return node;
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
    GROUPS, TAB_GROUPS, TAB_FULL, FAILED, OUTCOMES, REQUESTS_NOTE, DOMAINS_NOTE, clock, when, knownWriteText, blockedText, allowedText, outsideText,
    REASONS, reasonText, outcomeOf, span, summary, tabSummary, tabEmpty, title, detailsLink, maker, certificateText, explain, badges, groups, rowExtra, runGroups, adapterLink, countsLine, requestsPart, runBody,
    metaLine, section, tabSection, ownerLines, failedText, createLookups, slug, network, createNetworkUi, runsOf, runFor, createActivityUi, createTabUi, mountTab, mount,
  };
});
