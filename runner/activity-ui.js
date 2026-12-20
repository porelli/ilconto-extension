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
// The explanations are folded behind "What's this?". A run shows its summary
// (how it ended, its counts) and folds the rest under "Requests and domains",
// a group with no domain left out (the usability review of 2026-12-11); a
// fold the person opened stays open as the card is drawn again. The popup
// adds "See in the panel" under the summary. Live while a run goes
// on, then the last run, as the background keeps them (`storage.local`):
// every copy shows a change at once. The domains never say who sent a
// request: the run is guarded whole (ADR-1002).
//
// While the person browses a supported site (ADR-1021), the popup and the
// side panel also show the tab's domains, live (`createTabUi`): one line of
// counts, and folded under it Allowed, Outside the list (not blocked) and
// Blocked (the guard's, during a run), only those with a domain, each with
// its counts and "Who owns it?"; or why there are none (not a supported
// site, paused there, nothing yet).
//
// The side panel shows a Network section under a source's
// log (`createNetworkUi`, decision 17): the same card for the run of the
// adapter chosen there (the source of its screen; a card per adapter when
// a page shows several), each domain with a small "Who owns it?" that asks the domain's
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
  /** The extension's words (runner/i18n.js), in the page's language. */
  const t = () => root.IlContoI18n.words(root.IlContoI18n.here());

  const pad = (n) => String(n).padStart(2, '0');
  /** A time of the run, as the person's clock says it. */
  function clock(iso) {
    const at = new Date(iso);
    return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }
  /** When something happened: once, or from its first to its last time. */
  const when = (first, last) => (first === last ? t()('activity_at', { time: clock(first) }) : t()('activity_span', { from: clock(first), to: clock(last) }));
  const requests = (n) => t().plural('activity_requests', n);

  /** A blocked write the manifest knows the page sends (ADR-1011's amendment of 2026-11-27), as its row says it. */
  const knownWriteText = (k) => t().plural('activity_known_write', k.count, { method: k.method, url: k.url, note: k.note });

  /** What a blocked domain's row says of its requests (its writes are a badge of their own). */
  function blockedText(e) {
    return t()(e.unknown === e.count ? 'activity_requests_when_no_method' : 'activity_requests_when', { requests: requests(e.count), when: when(e.first, e.last) });
  }

  /** Of a blocked domain's writes, those the manifest knows the page sends. */
  const knownWrites = (e) => (e.known_writes || []).reduce((n, k) => n + k.count, 0);

  /** How a run ended, as its header says it: words and a tone. */
  const OUTCOMES = {
    complete: ['activity_outcome_complete', 'ok'],
    partial: ['activity_outcome_partial', 'warn'],
    signed_out: ['activity_outcome_signed_out', 'warn'],
    site_changed: ['activity_outcome_site_changed', 'warn'],
    skipped: ['activity_outcome_skipped', 'warn'],
    failed: ['activity_outcome_failed', 'bad'],
  };
  /**
   * A failed run's reason code (the runtime's or the runner's), in plain
   * words with what to do next (the actionable-states rule).
   */
  const REASONS = {
    host_not_declared: 'activity_reason_host_not_declared',
    write_not_declared: 'activity_reason_write_not_declared',
    write_blocked: 'activity_reason_write_blocked',
    request_blocked: 'activity_reason_request_blocked',
    method_not_allowed: 'activity_reason_not_declared',
    capability_missing: 'activity_reason_not_declared',
    header_not_declared: 'activity_reason_not_declared',
    storage_key_not_declared: 'activity_reason_not_declared',
    cookie_not_declared: 'activity_reason_not_declared',
    output_not_declared: 'activity_reason_output_not_declared',
    output_invalid: 'activity_reason_output_invalid',
    secret_in_output: 'activity_reason_secret_in_output',
    files_too_large: 'activity_reason_files_too_large',
    timeout: 'activity_reason_timeout',
    network: 'activity_reason_network',
    tab_not_on_hosts: 'activity_reason_tab_not_on_hosts',
    user_scripts_off: 'activity_reason_user_scripts_off',
  };
  /** A reason in words: a known code's, an unknown code's generic, a message as said. */
  function reasonText(reason) {
    if (Object.prototype.hasOwnProperty.call(REASONS, reason)) return t()(REASONS[reason]);
    return /^[a-z][a-z0-9_]*$/.test(reason) ? t()('activity_reason_other') : reason;
  }
  /**
   * What a refusal said, as the run's record keeps it (`said`, runner/activity.js):
   * a token's field by its path ("Where: transactions[3].description"), else
   * its words as they are (the runtime's, which never hold a value it read).
   */
  function saidText(said) {
    const field = / holds a token the adapter read$/.exec(said);
    return field === null ? t()('activity_refusal_said', { said }) : t()('activity_refusal_field', { field: said.slice(0, field.index) });
  }
  /**
   * A partial run's accounts as its record keeps them (`{account, reason}`,
   * runner/activity.js): "Visa: open the card first, then run again; one of
   * your accounts".
   */
  function accountsText(accounts) {
    return accounts.map((a) => {
      const label = typeof a.account === 'string' && a.account !== '' ? a.account : t()('run_account_unnamed');
      return typeof a.reason === 'string' && a.reason !== '' ? t()('run_account_problem', { account: label, why: reasonText(a.reason) }) : label;
    }).join(t()('run_list_semicolon'));
  }
  function outcomeOf(v) {
    if (v.live) return { text: t()('activity_running'), tone: 'live' };
    if (!v.outcome) return { text: t()('activity_ended'), tone: 'none' };
    const [key, tone] = OUTCOMES[v.outcome.outcome] || OUTCOMES.failed;
    // A partial run: each account it didn't read, by its name, with what its site script said of it.
    if (v.outcome.outcome === 'partial' && Array.isArray(v.outcome.accounts) && v.outcome.accounts.length > 0) {
      return { text: t()('activity_outcome_why', { outcome: t()(key), why: accountsText(v.outcome.accounts) }), tone };
    }
    if (tone !== 'bad' || !v.outcome.reason) return { text: t()(key), tone };
    const why = t()('activity_outcome_why', { outcome: t()(key), why: reasonText(v.outcome.reason) });
    return { text: typeof v.outcome.said === 'string' && v.outcome.said !== '' ? `${why} ${saidText(v.outcome.said)}` : why, tone };
  }

  /** When the run went: from its start while it goes on, else from its start to its end. */
  const span = (v) => (v.ended === null ? t()('activity_since', { time: clock(v.started) }) : t()('activity_span', { from: clock(v.started), to: clock(v.ended) }));

  /** The domains that had a write blocked the manifest doesn't know the page sends. */
  const writesBlocked = (v) => v.blocked.filter((e) => e.writes - knownWrites(e) > 0).length;

  /**
   * The one-line summary, three counts (each drawn in its group's colour,
   * with its icon): contacted, not contacted, blocked, and how many blocked
   * domains had a write.
   */
  function summary(v) {
    const writes = writesBlocked(v);
    const refused = refusedOf(v).length;
    const counts = t()('activity_summary', { contacted: v.contacted.length, not: v.notContacted.length, blocked: v.blocked.length });
    const more = refused > 0 ? `${counts} · ${t()('activity_count_refused_network', { n: refused })}` : counts;
    return writes > 0 ? `${more}${t()('activity_with_writes', { n: writes })}` : more;
  }

  /** The domains the guard let a request through to that the person's network refused (none in a view kept before). */
  const refusedOf = (v) => v.refusedByNetwork || [];

  /**
   * The three groups of a run, in order: id, heading, what the group is
   * (behind "What's this?"). Their boxes are the shared pages' (Contacted
   * green, Not contacted grey, Blocked red, each with an icon as well:
   * never colour alone; the user's feedback of 2026-11-27).
   */
  const GROUPS = [
    ['contacted', 'activity_group_contacted', 'activity_group_contacted_note'],
    ['not-contacted', 'activity_group_not_contacted', 'activity_group_not_contacted_note'],
    ['blocked', 'activity_group_blocked', 'activity_group_blocked_note'],
  ];

  /** What the adapter's own requests are, behind "What's this?" (its key). */
  const REQUESTS_NOTE = 'activity_requests_note';
  /** What the groups are together, behind "What's this?" (its key). */
  const DOMAINS_NOTE = 'activity_domains_note';

  /** The section's title. */
  const title = (v) => (v.live ? t()('activity_title_live') : t()('activity_title_last'));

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
  const certificateText = (organisation) => t()('activity_certificate', { organisation });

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
    return el('details', { class: 'be-explain', id }, el('summary', { text: t()('activity_whats_this') }), list);
  }

  /**
   * A fold of `doc` (`details`, id `id`) under `label`, holding `kids`:
   * open when `opened` (a Set of the folds the person opened, kept by the
   * page across redraws) has it, and kept there as the person opens or
   * closes it.
   */
  function fold(doc, id, label, kids, opened = null) {
    const el = maker(doc);
    const node = el('details', { class: 'be-fold', id }, el('summary', { text: label }), ...kids);
    if (opened !== null && opened.has(id)) node.open = true;
    node.addEventListener('toggle', () => {
      if (opened === null) return;
      if (node.open) opened.add(id);
      else opened.delete(id);
    });
    return node;
  }

  /** A row's badges: a write, a write blocked, or blocked as the manifest expects. */
  function badges(doc, r, group) {
    const el = maker(doc);
    const out = [];
    if (group === 'contacted' || group === 'allowed') {
      if (r.writes > 0) out.push(el('span', { class: 'be-badge be-badge-write', text: t().plural('activity_badge_writes', r.writes) }));
      return out;
    }
    if (group !== 'blocked') return out;
    const known = knownWrites(r);
    const unknown = r.writes - known;
    if (unknown > 0) out.push(el('span', { class: 'be-badge be-badge-write-blocked', text: t().plural('activity_badge_writes_blocked', unknown) }));
    if (known > 0 || (r.what && r.what.kind === 'known-blocked')) out.push(el('span', { class: 'be-badge be-badge-expected', text: t()('activity_badge_expected') }));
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
        el(`h${level}`, { class: 'be-activity-group', id: head, text: t()('activity_group_count', { group: t()(heading), n: rows.length }) }));
      // A group with no domain is left out: the summary's count says it (the usability review of 2026-12-11).
      if (rows.length === 0) continue;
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
   * `said` is what the shared line says the domain is: never said twice.
   */
  function rowExtra(doc, r, id, prefix, lookup, said = null) {
    const el = maker(doc);
    const times = r.first === undefined ? [] : [el('span', { class: 'be-activity-when', text: when(r.first, r.last) })];
    // What the shared line can't say of a domain no list of the adapter's
    // names, of one the guard let the page's own files come from (ADR-1002
    // decision 29), or of a third party the adapter allows (decision 31).
    const unnamed = ['unlisted', 'unknown', 'known', 'own-files', 'third-party-allowed'].includes(r.what.kind) && r.what.text !== said ? [el('span', { class: `be-activity-what be-what-${r.what.kind}`, text: r.what.text })] : [];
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

  /**
   * The domains of `view` the guard let through that the person's network
   * refused (a refused connection, a name not resolved, a blocker's
   * `0.0.0.0`), a box of their own after the shared three, only when there
   * are some: neither contacted nor blocked, each said "refused by your
   * network" (ADR-1002 decision 31, amended 2026-11-29). Il Conto's report
   * has no such group: there such a host is in none of them, or not
   * contacted when it is one of the manifest's hosts.
   */
  function refusedPart(doc, view, prefix, level, lookup, owner = null) {
    const el = maker(doc);
    const rows = refusedOf(view);
    const id = `${prefix}-refused-network`;
    const head = `${id}-title`;
    const box = el('section', { class: 'be-group be-tone-idle', 'data-group': 'refused_network', 'aria-labelledby': owner === null ? head : `${head} ${owner}` },
      el(`h${level}`, { class: 'be-activity-group', id: head, text: t()('activity_group_count', { group: t()('activity_group_refused_network'), n: rows.length }) }));
    box.appendChild(el('ul', { class: 'be-activity-list', id, 'aria-labelledby': head }, ...rows.map((r) => el('li', { class: 'be-activity-row' },
      el('span', { class: 'be-activity-host', text: r.host }),
      el('span', { class: 'be-activity-what be-what-refused-network', text: t()('activity_refused_network') }),
      el('span', { class: `be-activity-what be-what-${r.what.kind}`, text: r.what.text }),
      el('span', { class: 'be-activity-count', text: requests(r.count) }),
      el('span', { class: 'be-activity-when', text: when(r.first, r.last) }),
      ...(lookup === null ? [] : [lookup.node(r, id)])))));
    return box;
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
    // A group with no domain is left out: the summary's counts say it.
    for (const group of report.filter((g) => g.id !== 'requests' && g.lines.length > 0)) {
      const rows = view[VIEW_ROWS[group.id]];
      const ids = { contacted: 'contacted', not_contacted: 'not-contacted', blocked: 'blocked' };
      boxes.appendChild(named(pages().groupNode(doc, group, {
        level,
        prefix,
        extra: (line, i) => rowExtra(doc, rows[i], ids[group.id], prefix, lookup, line.what),
        // A known blocked host, nothing else blocked with it: blocked as expected, muted.
        rowClass: (line, i) => (group.id === 'blocked' && rows[i].what.kind === 'known-blocked' && rows[i].writes - knownWrites(rows[i]) <= 0 ? 'be-row-expected' : ''),
      }), owner));
    }
    if (refusedOf(view).length > 0) boxes.appendChild(refusedPart(doc, view, prefix, level, lookup, owner));
    node.appendChild(boxes);
    return node;
  }

  /** The adapter's name, a link to its Details page (in a tab of its own). */
  function adapterLink(doc, view, link, id, text = view.name) {
    const name = maker(doc)('a', { class: 'be-activity-adapter', id, href: link.href, 'aria-label': t()('activity_details_of', { name: view.name }), text });
    name.addEventListener('click', (event) => {
      event.preventDefault();
      link.open();
    });
    return name;
  }

  /**
   * The summary line of `view`, ids from `prefix`: its three counts, each
   * in its group's colour with its icon, as a status (unless `say` is
   * given: the page's one status region says what changed); while the run
   * goes on, not announced at each change.
   */
  function countsLine(doc, view, prefix, say = null) {
    const el = maker(doc);
    const writes = writesBlocked(view);
    const line = el('p', { class: 'be-activity-summary be-counts', id: `${prefix}-summary`, ...(say === null ? { role: 'status' } : {}) },
      el('span', { class: 'be-count be-tone-ok', text: t()('activity_count_contacted', { n: view.contacted.length }) }),
      el('span', { class: 'be-count-sep', text: ' · ' }),
      el('span', { class: 'be-count be-tone-idle', text: t()('activity_count_not_contacted', { n: view.notContacted.length }) }),
      el('span', { class: 'be-count-sep', text: ' · ' }),
      el('span', { class: 'be-count be-tone-bad', text: t()('activity_count_blocked', { n: view.blocked.length }) }),
      ...(refusedOf(view).length > 0 ? [
        el('span', { class: 'be-count-sep', text: ' · ' }),
        el('span', { class: 'be-count be-tone-idle', text: t()('activity_count_refused_network', { n: refusedOf(view).length }) }),
      ] : []),
      ...(writes > 0 ? [el('span', { class: 'be-count-writes', text: t()('activity_with_writes', { n: writes }) })] : []));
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
      extra: (line, i) => {
        const kind = view.requests[i].kind;
        if (kind === 'download') return [el('span', { class: 'be-badge be-badge-download', text: t()('activity_badge_download') })];
        // A page the run's tab opened (ADR-1228).
        return kind === 'navigation' ? [el('span', { class: 'be-badge be-badge-download', text: t()('activity_badge_navigation') })] : [];
      },
    });
    node.className = `${node.className} be-requests`;
    return node;
  }

  /** The clipboard the page may write to (navigator.clipboard), or null. */
  const clipboard = () => (root.navigator && root.navigator.clipboard) || null;

  /** The text "Copy log" copies: the adapter, its version, the log's lines, and how many weren't kept. */
  const logText = (view) => [
    view.version === null ? `${view.name} (${view.id})` : `${view.name} ${view.version} (${view.id})`,
    ...view.logs,
    ...(view.logsMore > 0 ? [t().plural('activity_log_more', view.logsMore)] : []),
  ].join('\n');

  /**
   * The run's log (the adapter's lines, as the runtime let them through:
   * names and counts, never a value), ids from `prefix`, its heading
   * `h<level>`, with "Copy log"; null when it wrote none. What the copy
   * did is said beside it, and by `say` (the page's one status region)
   * when given; else that line is a status of its own.
   */
  function logPart(doc, view, prefix, level, say = null) {
    if (view.logs.length === 0 && view.logsMore === 0) return null;
    const el = maker(doc);
    const status = el('span', { class: 'be-log-status', id: `${prefix}-log-status`, ...(say === null ? { role: 'status' } : {}) });
    const answer = (text) => {
      status.textContent = text;
      if (say !== null) say(text);
    };
    const button = el('button', { type: 'button', class: 'be-copy-log', id: `${prefix}-copy-log`, text: t()('activity_copy_log') });
    button.addEventListener('click', async () => {
      const board = clipboard();
      try {
        if (board === null) throw new Error('no clipboard');
        await board.writeText(logText(view));
        answer(t()('activity_log_copied'));
      } catch {
        answer(t()('activity_log_copy_failed'));
      }
    });
    return el('section', { class: 'be-run-log', id: `${prefix}-log`, 'aria-labelledby': `${prefix}-log-title` },
      el(`h${level}`, { class: 'be-groups-title', id: `${prefix}-log-title`, text: t()('activity_log_title') }),
      el('ol', { class: 'be-log-lines', id: `${prefix}-log-lines` }, ...view.logs.map((line) => el('li', { class: 'be-log-line', 'data-line': 'log', text: line }))),
      ...(view.logsMore > 0 ? [el('p', { class: 'be-log-more', text: t().plural('activity_log_more', view.logsMore) })] : []),
      el('p', { class: 'be-log-actions' }, button, status));
  }

  /**
   * A run's card body into `node`: its counts (then `under`, nodes of the
   * page's own), and folded under them the adapter's own requests, its
   * log, every request by domain in a box per group that has one, and
   * "What's this?"; ids from `prefix`, headings `h<level>`; a fold kept
   * open in `opened`; its counts a status unless `say` (the page's one
   * status region) is given.
   */
  function runBody(doc, node, view, prefix, level, lookup, owner = null, opened = null, under = [], say = null) {
    const el = maker(doc);
    const report = pages().shared().networkGroups(pages().languageOf(), view.report);
    node.appendChild(countsLine(doc, view, prefix, say));
    for (const kid of under) node.appendChild(kid);
    // The rest folded under the summary (the usability review of 2026-12-11).
    const more = el('div', { class: 'be-run-more' });
    node.appendChild(fold(doc, `${prefix}-more`, t()('activity_more'), [more], opened));
    const own = report.find((g) => g.id === 'requests');
    if (own.lines.length > 0) more.appendChild(named(requestsPart(doc, view, own, prefix, level), owner));
    const log = logPart(doc, view, prefix, level, say);
    if (log !== null) more.appendChild(log);
    if (report.some((g) => g.id !== 'requests' && g.lines.length > 0) || refusedOf(view).length > 0) {
      more.appendChild(el('p', { class: 'be-groups-title', text: t()('activity_by_domain_title') }));
      runGroups(doc, more, view, report, prefix, level, lookup, owner);
    }
    more.appendChild(explain(doc, `${prefix}-explain`, [
      [t()('activity_own_requests'), t()(REQUESTS_NOTE)],
      ...(log !== null ? [[t()('activity_log_title'), t()('activity_log_note')]] : []),
      [t()('activity_by_domain'), t()(DOMAINS_NOTE)],
      ...GROUPS.map(([, heading, note]) => [t()(heading), t()(note)]),
      ...(refusedOf(view).length > 0 ? [[t()('activity_group_refused_network'), t()('activity_group_refused_network_note')]] : []),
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
  function section(doc, view, prefix, link = null, { opened = null, panel = null, say = null } = {}) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-activity be-run-card', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('header', { class: 'be-run-head' },
        el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: title(view) })),
        metaLine(doc, view, `${prefix}-meta`, link, `${prefix}-adapter`)));
    if (panel === null) return runBody(doc, node, view, prefix, 4, null, `${prefix}-title`, opened, [], say);
    // The popup: under the summary, the panel a click away (its Network shows the run whole).
    const see = el('button', { type: 'button', class: 'be-link be-see-panel', id: `${prefix}-see-panel`, text: t()('activity_see_panel') });
    see.addEventListener('click', () => panel());
    return runBody(doc, node, view, prefix, 4, null, `${prefix}-title`, opened, [see], say);
  }

  /** What a lookup's answer says, line by line (runner/rdap.js's result). */
  function ownerLines(result) {
    const w = t();
    let who;
    if (result.registrant !== null) who = w('activity_owner_registrant', { who: result.registrant });
    else if (result.withheld === 'redacted') who = w('activity_owner_redacted');
    else who = w('activity_owner_unpublished');
    return [
      who,
      result.registrar === null ? w('activity_owner_no_registrar') : w('activity_owner_registrar', { who: result.registrar }),
      result.registered === null ? w('activity_owner_no_date') : w('activity_owner_date', { date: result.registered }),
      w('activity_owner_asked', { server: result.server, domain: result.domain, time: clock(result.at) }),
    ];
  }

  /** What a failed lookup says, by its code (never the error's own words). */
  const FAILED = {
    no_domain: 'activity_lookup_no_domain',
    no_registry: 'activity_lookup_no_registry',
    not_found: 'activity_lookup_not_found',
    busy: 'activity_lookup_busy',
    timeout: 'activity_lookup_timeout',
    too_large: 'activity_lookup_too_large',
    not_rdap: 'activity_lookup_not_rdap',
    not_allowed: 'activity_lookup_not_allowed',
    bootstrap_invalid: 'activity_lookup_bootstrap',
    bootstrap_unreachable: 'activity_lookup_bootstrap',
    unreachable: 'activity_lookup_unreachable',
    failed: 'activity_lookup_failed',
  };
  const failedText = (code) => t()(FAILED[code] || 'activity_lookup_other');

  /** What a lookup at `state` says of `domain` in the page's one status region ('' when it is back at rest). */
  function lookupText(domain, state) {
    const w = t();
    let text = '';
    if (state.phase === 'asking') text = w('activity_lookup_asking');
    if (state.phase === 'consent') text = w('activity_lookup_consent', { server: state.server, domain: state.domain });
    if (state.phase === 'done') text = ownerLines(state.result).join(' ');
    if (state.phase === 'failed') text = failedText(state.code);
    return text === '' ? '' : `${domain}: ${text}`;
  }

  /**
   * The "Who owns it?" of each domain row, over `api` (the background's
   * `rdap-lookup`): what each domain's lookup is at, kept across redraws;
   * `changed()` draws again. `focused()` and `restore(key)` keep the focus
   * on the same control through a redraw. What each says is shown under
   * its row, and said by `say` (the page's one status region) when given;
   * else the row's answer is a status of its own.
   */
  function createLookups(doc, api, changed, say = null) {
    const el = maker(doc);
    const states = new Map();
    let controls = new Map();
    let version = 0;
    const set = (domain, state) => {
      states.set(domain, state);
      version += 1;
      changed();
      if (say !== null) say(lookupText(domain, state));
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
      const said = el('div', { class: 'be-owner-said', ...(say === null ? { role: 'status' } : {}) });
      const w = t();
      if (state.phase === 'asking') said.appendChild(el('p', { text: w('activity_lookup_asking') }));
      if (state.phase === 'consent') {
        const about = { server: state.server, domain: state.domain };
        said.appendChild(el('p', { class: 'be-owner-consent', text: w('activity_lookup_consent', about) }));
        said.appendChild(button(key('yes'), w('activity_lookup_ask', about), w('activity_lookup_ask_label', about), () => ask(row, true, where), 'be-action-btn secondary be-owner-yes'));
        said.appendChild(button(key('no'), w('activity_lookup_not_now'), w('activity_lookup_not_now_label', about), () => set(row.domain, { phase: 'idle' }), 'be-link be-owner-no'));
      }
      if (state.phase === 'done') {
        said.appendChild(el('ul', { class: 'be-owner-lines' }, ...ownerLines(state.result).map((line) => el('li', { text: line }))));
        said.appendChild(el('a', { class: 'be-owner-raw', href: state.result.url, target: '_blank', rel: 'noopener noreferrer', text: w('activity_lookup_raw', { domain: state.result.domain }) }));
      }
      if (state.phase === 'failed') said.appendChild(el('p', { class: 'be-owner-failed', text: failedText(state.code) }));
      const asking = button(key('ask'), w('activity_lookup_who'), w('activity_lookup_who_label', { domain: row.domain }), () => ask(row, false, where));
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
   * With `say` (the page's one status region), the counts are no status.
   */
  function network(doc, views, prefix, { api, lookup = null, empty, opened = null, say = null }) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-section be-activity be-network', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h2', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: t()('activity_network') })),
      explain(doc, `${prefix}-about`, [[t()('activity_network'), t()('activity_network_note')]]));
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
      node.appendChild(runBody(doc, card, view, part, 4, lookup, `${part}-card-title`, opened, [], say));
    }
    return node;
  }

  /**
   * The Network section in `host` of `doc`, from `api.storage.local`'s kept
   * runs: `select(kept)` answers the records to show (the export's
   * adapters, the side panel's site's), set again with `select(fn)`.
   * Drawn again only when what it shows changed, the focus kept.
   */
  function createNetworkUi(doc, host, api, { prefix = 'be-network', empty = t()('activity_nothing_yet'), select = () => [], lookups = true, say = null, activity = globalThis.IlContoActivity } = {}) {
    const { KEY, view } = activity;
    let kept = null;
    let chosen = select;
    let drawn = null;
    let shown = [];
    let lookup = null;
    /** The folds the person opened, open again when the section is drawn again. */
    const opened = new Set();

    function draw() {
      const records = chosen(kept) || [];
      shown = records.map((r) => view(r));
      const signature = JSON.stringify([shown, empty, lookup === null ? 0 : lookup.version]);
      if (signature === drawn) return shown;
      drawn = signature;
      const focus = lookup === null ? null : lookup.focused();
      host.replaceChildren(network(doc, shown, prefix, { api, lookup, empty, opened, say }));
      host.hidden = false;
      if (lookup !== null) lookup.restore(focus);
      return shown;
    }
    if (lookups) lookup = createLookups(doc, api, draw, say);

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
   * page shows its last run). With `panel` (a function opening the side
   * panel: the popup's) the card has "See in the panel" under its summary.
   * With `say` (the page's one status region), the card has no status of
   * its own: what its Copy log did is said there.
   */
  function createActivityUi(doc, host, api, { adapter = null, prefix = 'be-activity', empty = null, listen = true, details = true, panel = null, say = null, activity = globalThis.IlContoActivity } = {}) {
    const { KEY, view } = activity;
    let shown = null;
    const opened = new Set();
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
      host.replaceChildren(section(doc, shown, prefix, details ? detailsLink(api, shown.id) : null, { opened, panel, say }));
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
    return t()(e.unknown === e.count ? 'activity_requests_when_no_method' : 'activity_requests_when', { requests: requests(e.count), when: when(e.first, e.last) });
  }

  /** What an outside domain's row says of its requests (the page's timing: no method). */
  const outsideText = (e) => t()('activity_outside_text', { requests: requests(e.count), when: when(e.first, e.last) });

  /** A tab's groups while the person browses (ADR-1021), in order: id, heading, what the group is, its rows' text, its tone. */
  const TAB_GROUPS = [
    ['allowed', 'activity_tab_allowed', 'activity_tab_allowed_note', allowedText, 'ok'],
    ['outside', 'activity_tab_outside', 'activity_tab_outside_note', outsideText, 'idle'],
    ['blocked', 'activity_group_blocked', 'activity_tab_blocked_note', blockedText, 'bad'],
  ];

  /** A tab's summary line: its site, since when, the counts. */
  const tabSummary = (v) => t()('activity_tab_summary', { site: v.site, time: clock(v.started), allowed: v.allowed.length, outside: v.outside.length, blocked: v.blocked.length });

  /** What a tab with no domains to show says: off a supported site, paused there, or nothing yet. */
  function tabEmpty(state) {
    if (state === null) return t()('activity_tab_unknown');
    if (state.site === null) return t()('activity_tab_unsupported');
    if (state.paused) return t()('activity_tab_paused', { site: state.site });
    return t()('activity_tab_nothing', { site: state.site });
  }

  /** What a tab says when the page's timing was full before the watcher went in (ADR-1021's known limits). */
  const TAB_FULL = 'activity_tab_full';

  /**
   * A tab's section (runner/activity.js's `tabView`), ids from `prefix`: a
   * heading, the summary as a status (unless `say`, the page's one status
   * region, is given), that domains may be missing (when the page's timing
   * was full), the three groups.
   */
  function tabSection(doc, view, prefix, lookup = null, opened = null, say = null) {
    const el = maker(doc);
    const node = el('section', { class: 'be-panel be-activity be-browsing', id: prefix, 'aria-labelledby': `${prefix}-title` },
      el('h3', { class: 'be-section-title' }, el('span', { id: `${prefix}-title`, text: t()('activity_tab_title') })),
      el('p', { class: 'be-activity-summary', id: `${prefix}-summary`, ...(say === null ? { role: 'status' } : {}), text: tabSummary(view) }));
    if (view.full) node.appendChild(el('p', { class: 'be-note', id: `${prefix}-full`, text: t()(TAB_FULL) }));
    // Its groups folded under the summary, only those with a domain (the usability review of 2026-12-11).
    if (TAB_GROUPS.some(([id]) => view[id].length > 0)) {
      const more = groups(doc, el('div', { class: 'be-run-more' }), view, prefix, 4, lookup, TAB_GROUPS, `${prefix}-title`);
      more.appendChild(explain(doc, `${prefix}-explain`, TAB_GROUPS.map(([, heading, note]) => [t()(heading), t()(note)])));
      node.appendChild(fold(doc, `${prefix}-more`, t()('activity_tab_more'), [more], opened));
    }
    return node;
  }

  /**
   * A tab's domains while the person browses (ADR-1021) in `host` of `doc`,
   * over `api`: `show(tabId)` asks the background for the tab's state
   * (`browsing-state`), then the section follows `storage.session` as the
   * background writes it, live; drawn again only when what it shows
   * changed, the focus kept. Each row has a "Who owns it?" unless `lookups`
   * is false; what they say said by `say` (the page's one status region)
   * when given.
   */
  function createTabUi(doc, host, api, { prefix = 'be-browsing', lookups = true, say = null, activity = globalThis.IlContoActivity } = {}) {
    let tabId = null;
    let state = null;
    let record = null;
    let asked = 0;
    let drawn = null;
    let shown = null;
    let lookup = null;
    const opened = new Set();

    function draw() {
      shown = record === null ? null : activity.tabView(record);
      const signature = JSON.stringify([shown, shown === null ? tabEmpty(state) : null, lookup === null ? 0 : lookup.version]);
      if (signature === drawn) return shown;
      drawn = signature;
      const focus = lookup === null ? null : lookup.focused();
      if (shown === null) host.replaceChildren(maker(doc)('p', { class: 'be-note be-browsing-empty', id: `${prefix}-empty`, text: tabEmpty(state) }));
      else host.replaceChildren(tabSection(doc, shown, prefix, lookup, opened, say));
      host.hidden = false;
      if (lookup !== null) lookup.restore(focus);
      return shown;
    }
    if (lookups) lookup = createLookups(doc, api, draw, say);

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
   * goes to another page; with `say` (the page's one status region), its
   * summary is no status and its lookups are said there.
   */
  function mountTab(root, { follow = false, say = null } = {}) {
    const api = root.browser || root.chrome;
    const ui = createTabUi(root.document, root.document.getElementById('be-browsing-host'), api, { say });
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
  function mount(root, options = {}) {
    const api = root.browser || root.chrome;
    const ui = createActivityUi(root.document, root.document.getElementById('be-activity-host'), api, options);
    return { ui, ready: ui.refresh().catch(() => null) };
  }

  return {
    GROUPS, TAB_GROUPS, TAB_FULL, FAILED, OUTCOMES, REQUESTS_NOTE, DOMAINS_NOTE, clock, when, knownWriteText, blockedText, allowedText, outsideText,
    REASONS, reasonText, saidText, accountsText, outcomeOf, span, summary, tabSummary, tabEmpty, title, detailsLink, maker, certificateText, explain, fold, badges, groups, rowExtra, runGroups, adapterLink, countsLine, requestsPart, runBody,
    metaLine, section, tabSection, ownerLines, failedText, lookupText, createLookups, slug, network, createNetworkUi, runsOf, runFor, createActivityUi, createTabUi, mountTab, mount,
  };
});
