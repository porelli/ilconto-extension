// Il Conto extension: the adapters page (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lists the adapters (shipped with the extension, and the person's local
// ones, local and unreviewed, with what each may reach and send and the
// capabilities that need trust flagged, each with a link to its Details
// page, runner/adapter-details.html), adds a local adapter from its
// adapter.json and adapter.js once the person approved, in plain text, the
// domains it may reach, its writes and its capabilities (an update shows
// the domains it adds; the user's addition of 2026-11-24), then asks the
// browser for its hosts, and guides the person, the first time, through
// allowing user scripts, which local adapters run as (design, Decision 1):
// Chrome asks for it once per extension (from Chrome 138 a switch on its
// details page, before that Developer mode); Firefox needs nothing. Each
// adapter shows the domains of its last run (runner/activity-ui.js), live
// while it runs.
//
// It also has the switch for building and repairing adapters with the
// household's AI (ADR-1180 decision 1): off until the person turns it on,
// offered once the extension is connected to an Il Conto; on, it connects
// again for the `adapters:build` scope when the connection lacks it (the
// code to approve shown here). And a repair of the person's own adapter,
// waiting as an update (ADR-1181 decision 1), is approved here
// (`?update=<id>`), its diff shown.
//
// Above the list, a filter (usability finding #23 of 2026-11-29: 31
// adapters in one list): by name or domain (its hosts), by where it comes
// from (bundled, Il Conto's catalogue, each of someone's repositories, the
// person's local ones), and only those that need an update (one waits for
// approval, or its last run found the site changed), each such adapter
// flagged so. It hides entries, never draws them again, so their domains
// keep following a run.
//
// What waits comes first (S30 of Il Conto's 2026-12-17 usability notes: the
// one waiting for approval was lost in 6,000 px of bundled adapters): the
// adapters with an update waiting for approval, each with "Review the
// update", then those whose last run found the site changed, then the rest.
// The list shows the person's own (one they added, installed, ran, or that
// needs an update) unless they ask for every one; with none of their own, it
// shows every one. What an adapter sends is on its Details page.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n) => {
  'use strict';

  /** Where the background keeps each adapter's last run's domains (runner/activity.js's KEY). */
  const KEY = 'ilconto.activity';
  /** The first Chrome with a switch of its own for an extension's user scripts. */
  const SWITCH_CHROME = 138;

  /** The page's words (runner/i18n.js), in its language. */
  const t = () => I18n.words(I18n.here());

  /** Chrome's major version from its user agent, or null. */
  function chromeVersion(userAgent) {
    const found = /Chrome\/(\d+)/.exec(String(userAgent));
    return found ? Number(found[1]) : null;
  }

  /** What the page says of the user-script state, and the steps to change it. */
  function guide(state, firefox, extensionId, chrome) {
    if (state === 'on') {
      return {
        text: firefox ? t()('adapters_us_on_firefox') : t()('adapters_us_on'),
        steps: [],
        open: false,
      };
    }
    if (state === 'unsupported') {
      return {
        text: firefox ? t()('adapters_us_unsupported_firefox') : t()('adapters_us_unsupported_chrome'),
        steps: [],
        open: false,
      };
    }
    if (chrome !== null && chrome !== undefined && chrome < SWITCH_CHROME) {
      return {
        text: t()('adapters_us_developer', { chrome }),
        steps: [t()('adapters_us_step_open_extensions'), t()('adapters_us_step_developer'), t()('adapters_us_step_back')],
        open: t()('adapters_us_open_extensions'),
        url: 'chrome://extensions/',
      };
    }
    return {
      text: t()('adapters_us_allow'),
      steps: [t()('adapters_us_step_open_details'), t()('adapters_us_step_allow'), t()('adapters_us_step_back')],
      open: t()('adapters_us_open_details'),
      url: `chrome://extensions/?id=${extensionId}`,
    };
  }

  /** The adapter.json and adapter.js among `files` ({name, text}), or why not. */
  function chosen(files) {
    const json = files.filter((f) => f.name.endsWith('.json'));
    const js = files.filter((f) => f.name.endsWith('.js'));
    if (json.length !== 1 || js.length !== 1) return { error: t()('adapters_choose_files') };
    let manifest;
    try {
      manifest = JSON.parse(json[0].text);
    } catch {
      return { error: t()('adapters_not_json', { file: json[0].name }) };
    }
    if (!manifest || !Array.isArray(manifest.hosts)) return { error: t()('adapters_no_hosts', { file: json[0].name }) };
    return { manifest, source: js[0].text, json: json[0].text };
  }

  const origins = (hosts) => hosts.map((h) => `https://${h}/*`);

  /** What each capability needing trust lets an adapter do (its words' key). */
  const TRUST = { page_script: 'adapters_trust_page_script', capture_header: 'adapters_trust_capture_header', read_cookie: 'adapters_trust_read_cookie' };

  /** The calls a write is narrowed to (ADR-1009), in plain words. */
  const callsText = (w) => (Array.isArray(w.aura_actions) ? t()('adapters_calls_aura', { actions: w.aura_actions.join(', ') })
    : Array.isArray(w.server_actions) ? t()('adapters_calls_server', { actions: w.server_actions.join(', ') }) : '');

  /** What the approval says above the known blocked hosts (ADR-1011): its key. */
  const KNOWN_BLOCKED = 'adapters_known_blocked';
  /** What the approval says above the known page writes (ADR-1011's amendment of 2026-11-27): its key. */
  const KNOWN_WRITES = 'adapters_known_writes';

  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ... */
  const MAY_WORDS = { scripts: 'activity_may_scripts', styles: 'activity_may_styles', fonts: 'activity_may_fonts', images: 'activity_may_images', reads: 'activity_may_reads' };
  const mayList = (may) => {
    const words = ['scripts', 'styles', 'fonts', 'images', 'reads'].filter((m) => may.includes(m)).map((m) => t()(MAY_WORDS[m]));
    return words.length === 1 ? words[0] : t()('activity_and', { list: words.slice(0, -1).join(', '), last: words.at(-1) });
  };
  /** A third party the site can't run without, as the approval says it: "Allowed by the site script: <purpose>". */
  const partyText = (p) => t()('adapters_party', { purpose: p.purpose, may: mayList(p.may), host: p.host });

  /**
   * What Il Conto tells an adapter it already has (its manifest's `known`,
   * Il Conto's ADR-1283, ADR-1329), each kind its key: the sentence of the
   * approval, and its name in an update's additions (a grant `known <kind>`).
   */
  const KNOWN = { receipts: 'adapters_known_receipts', item_details: 'adapters_known_item_details' };
  const KNOWN_NAMES = { receipts: 'adapters_known_name_receipts', item_details: 'adapters_known_name_item_details' };
  /** A grant of an update's additions in words: a `known <kind>` its name, a domain or third party as it is. */
  const grantText = (grant) => {
    const kind = /^known (.+)$/.exec(grant);
    return kind && Object.prototype.hasOwnProperty.call(KNOWN_NAMES, kind[1]) ? t()(KNOWN_NAMES[kind[1]]) : grant;
  };

  /** A declared write, in plain words. */
  const writeText = (w) => [
    `${w.method} ${w.url}`,
    w.graphql ? t()('adapters_write_graphql') : '',
    w.refresh ? t()('adapters_write_refresh') : '',
    callsText(w),
  ].join('');

  /**
   * What the person approves before adding an adapter (the background's
   * `adapter-review`), as plain lines: what it may reach, send and do, and
   * for an update the domains it adds.
   */
  function approval(review) {
    const w = t();
    const lines = [];
    if (review.update !== null) {
      lines.push(w('adapters_updates', { name: review.name, from: review.update.version, to: review.version }));
      lines.push(review.update.added.length > 0 ? w('adapters_adds', { added: review.update.added.map(grantText).join(', ') }) : w('adapters_adds_none'));
    }
    lines.push(w('adapters_reaches', { name: review.name, hosts: review.hosts.join(', ') }));
    for (const said of review.host_purposes) lines.push(w('adapters_host_purpose', said));
    // The third parties the site can't run without (ADR-1002 decision 31).
    for (const party of review.third_parties) lines.push(partyText(party));
    const known = (review.known || []).filter((k) => Object.prototype.hasOwnProperty.call(KNOWN, k));
    for (const kind of known) lines.push(w(KNOWN[kind], { stores: review.stores.join(', ') }));
    if (known.length > 0) lines.push(w('adapters_known_hint'));
    if (review.known_blocked.length > 0) {
      lines.push(w(KNOWN_BLOCKED));
      for (const k of review.known_blocked) lines.push(`${k.host}: ${k.note}`);
    }
    if ((review.known_page_writes || []).length > 0) {
      lines.push(w(KNOWN_WRITES));
      for (const k of review.known_page_writes) lines.push(`${k.method} ${k.url}: ${k.note}`);
    }
    lines.push(review.writes.length > 0 ? w('adapters_may_send', { writes: review.writes.map(writeText).join('; ') }) : w('adapters_sends_nothing'));
    for (const cap of review.trust) lines.push(w('adapters_trust_line', { what: w(TRUST[cap]) }));
    if (review.storage.length > 0) lines.push(w('adapters_storage', { keys: review.storage.join(', ') }));
    if ((review.cookies || []).length > 0) lines.push(w('adapters_cookies', { names: review.cookies.join(', ') }));
    if (review.reads.includes('download')) lines.push(w('adapters_downloads'));
    if (review.reads.includes('pdf')) lines.push(w('adapters_pdf'));
    if (review.reads.includes('navigate')) lines.push(w('adapters_navigate'));
    return { lines, button: review.update !== null ? w('adapters_approve_update') : w('adapters_approve_add') };
  }

  /** Where an adapter comes from and how far it was reviewed, in words. */
  function reviewText(adapter) {
    const w = t();
    if (adapter.built) return w('adapters_review_built');
    if (adapter.review === 'shipped') return w('adapters_review_shipped');
    if (adapter.review === 'local') return w('adapters_review_local');
    if (adapter.review === 'recipe') return w('adapters_review_recipe', { repository: adapter.repository });
    if (adapter.review === 'reviewed') return w('adapters_review_reviewed', { repository: adapter.repository, reviewers: adapter.reviewers.join(', ') });
    return w('adapters_review_unreviewed', { repository: adapter.repository });
  }

  /**
   * Where an adapter comes from, as the filter knows it: `bundled`, `catalogue`
   * (Il Conto's own, a recipe of it too), `repository:<address>` (someone's,
   * ADR-1182) or `local` (the person's, built with the AI or not).
   */
  function originOf(adapter) {
    if (adapter.origin === 'bundled') return 'bundled';
    if (adapter.origin === 'catalogue' || adapter.origin === 'recipe') {
      return adapter.official === false ? `repository:${adapter.repository_url}` : 'catalogue';
    }
    return 'local';
  }

  /** The filter's choices of origin for `adapters`, labelled: anywhere, then only those one of them has, in a fixed order. */
  function originOptions(adapters) {
    const w = t();
    const options = [{ value: '', label: w('adapters_filter_origin_all') }];
    const has = new Set(adapters.map(originOf));
    if (has.has('bundled')) options.push({ value: 'bundled', label: w('adapters_filter_origin_bundled') });
    if (has.has('catalogue')) options.push({ value: 'catalogue', label: w('adapters_filter_origin_catalogue') });
    const repositories = new Map();
    for (const a of adapters) if (originOf(a).startsWith('repository:')) repositories.set(originOf(a), a.repository);
    for (const [value, name] of [...repositories].sort((x, y) => x[1].localeCompare(y[1]))) {
      options.push({ value, label: w('adapters_filter_origin_repository', { repository: name }) });
    }
    if (has.has('local')) options.push({ value: 'local', label: w('adapters_filter_origin_local') });
    return options;
  }

  /**
   * Why adapter `id` needs an update, else null: an update of it waits for
   * the person's approval (`waiting`, the background's `updates-waiting`),
   * or its last run (`kept`, runner/activity.js's) found the site changed.
   */
  function needsUpdate(id, waiting, kept) {
    if (waiting.some((u) => u.id === id)) return 'adapters_needs_update_waiting';
    const run = kept && kept.runs ? kept.runs[id] : undefined;
    if (run && run.outcome && run.outcome.outcome === 'site_changed') return 'adapters_needs_update_changed';
    return null;
  }

  /**
   * Whether `adapter` shows under `filter` ({text, origin, update, all}):
   * `needs` says whether it needs an update, `own` whether it is the
   * person's (shown without `all`).
   */
  function matches(adapter, filter, needs, own = true) {
    const text = String(filter.text || '').trim().toLowerCase();
    if (text !== '' && ![adapter.name, adapter.id, ...adapter.hosts].some((v) => String(v).toLowerCase().includes(text))) return false;
    if (filter.origin && originOf(adapter) !== filter.origin) return false;
    if (filter.all === false && !own) return false;
    return !filter.update || needs;
  }

  /**
   * Whether adapter `adapter` is the person's: one they added or installed
   * (not bundled), that ran (`kept`, runner/activity.js's), or that needs an
   * update (`needs`).
   */
  function ownOf(adapter, kept, needs) {
    return adapter.origin !== 'bundled' || needs !== null || Boolean(kept && kept.runs && kept.runs[adapter.id]);
  }

  /** The order of the list: what waits for approval, then what found its site changed, then the rest. */
  const RANK = { adapters_needs_update_waiting: 0, adapters_needs_update_changed: 1 };
  const rank = (needs) => (needs === null ? 2 : RANK[needs]);

  /** Where an update waiting for approval, `u`, is reviewed from this page: as runner/waiting-ui.js's reviewPath. */
  const reviewHref = (u) => (u.local
    ? `adapters.html?update=${encodeURIComponent(u.id)}`
    : `catalogue.html?repository=${encodeURIComponent(u.repository)}&review=${encodeURIComponent(u.id)}`);

  /** What an adapter's domains say before it ran. */
  const NOT_RUN = 'adapters_not_run';

  /**
   * One adapter's entry in the list; `domains(host, adapter)` puts its last
   * run's domains in `host`, if the page shows them; `needs`, why it needs
   * an update (its words' key), flags it; `waits`, the update waiting for
   * approval, links to where it is reviewed.
   */
  function entry(doc, adapter, onRemove, domains = null, needs = null, waits = null) {
    const li = doc.createElement('li');
    li.className = 'be-adapter';
    li.dataset.id = adapter.id;
    const name = doc.createElement('div');
    name.className = 'be-adapter-name';
    name.textContent = `${adapter.name} ${adapter.version}`;
    for (const cap of adapter.trust) {
      const flag = doc.createElement('span');
      flag.className = 'be-trust';
      flag.textContent = t()('adapters_trust_flag', { what: t()(TRUST[cap]) });
      name.appendChild(flag);
    }
    if (needs !== null) {
      const flag = doc.createElement('span');
      flag.className = 'be-needs-update';
      flag.textContent = t()(needs);
      name.appendChild(flag);
    }
    const meta = doc.createElement('div');
    meta.className = 'be-adapter-meta';
    const review = reviewText(adapter);
    meta.textContent = t()('adapters_meta', { review, maintainer: adapter.maintainer, hosts: adapter.hosts.join(', ') });
    // From someone's repository: whose, and "Not reviewed by Il Conto" (ADR-1182 decision 6).
    if (adapter.official === false) meta.textContent += ` ${t()('label_not_reviewed', { repository: adapter.repository, url: adapter.repository_url, key: adapter.key_id || '' })}.`;
    if (adapter.repairs) meta.textContent += ` ${t()('adapters_repairs', { id: adapter.repairs.id, version: adapter.repairs.version })}`;
    const more = doc.createElement('a');
    // A button's look, so it is seen (the user's request of 2026-11-25); still a link.
    more.className = 'be-action-btn secondary be-adapter-details';
    more.setAttribute('href', `adapter-details.html?id=${encodeURIComponent(adapter.id)}`);
    more.setAttribute('aria-label', t()('activity_details_of', { name: adapter.name }));
    more.textContent = t()('adapters_details');
    li.append(name, meta);
    if (waits !== null) {
      const go = doc.createElement('a');
      go.className = 'be-action-btn primary be-adapter-details';
      go.setAttribute('href', reviewHref(waits));
      go.setAttribute('aria-label', t()('adapters_review_update_of', { name: adapter.name }));
      go.textContent = t()('adapters_review_update');
      li.appendChild(go);
    }
    li.appendChild(more);
    if (domains !== null) {
      const details = doc.createElement('details');
      details.className = 'be-adapter-activity';
      const summary = doc.createElement('summary');
      summary.textContent = t()('adapters_last_run_domains', { name: adapter.name });
      const host = doc.createElement('div');
      details.append(summary, host);
      li.appendChild(details);
      domains(host, adapter);
    }
    if (adapter.origin !== 'bundled') {
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'be-link';
      remove.textContent = t()('adapters_remove');
      remove.setAttribute('aria-label', t()('adapters_remove_label', { name: adapter.name }));
      remove.addEventListener('click', () => onRemove(adapter.id));
      li.appendChild(remove);
    }
    return li;
  }

  /**
   * The page over `doc`, talking to the background through `api`; `chrome`
   * is Chrome's version; `activityUi` (runner/activity-ui.js) shows each
   * adapter's last run's domains.
   */
  function createPage(doc, api, firefox, chrome, activityUi = null, { sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) } = {}) {
    const $ = (id) => doc.getElementById(id);
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      // The background's error, with its words' key and values for this page to word.
      const error = new Error((answer && answer.error && answer.error.message) || t()('adapters_no_answer'));
      if (answer && answer.error && answer.error.word) Object.assign(error, { word: answer.error.word, params: answer.error.params });
      throw error;
    };
    let picked = null;
    // Each listed adapter's domains, and the runs as last read.
    let shown = [];
    let kept;
    // The listed adapters with their entries and whether each needs an update, for the filter.
    let entries = [];
    const domains = activityUi === null ? null : (host, adapter) => {
      const ui = activityUi.createActivityUi(doc, host, api, { adapter: adapter.id, prefix: `be-activity-${shown.length}`, empty: t()(NOT_RUN), listen: false, say: (text) => tell(text) });
      ui.render(kept);
      shown.push(ui);
    };
    if (activityUi !== null) {
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !Object.prototype.hasOwnProperty.call(changes, KEY)) return;
        kept = changes[KEY].newValue;
        for (const ui of shown) ui.render(kept);
      });
    }

    /** What the filter's fields say: every adapter unless the person has some of their own and didn't ask for every one. */
    const filterOf = () => ({
      text: $('be-filter-text').value,
      origin: $('be-filter-origin').value,
      update: $('be-filter-update').checked === true,
      all: $('be-filter-all-row').hidden || $('be-filter-all').checked === true,
    });

    /** Hides the entries the filter leaves out, and says how many show; answers that count. */
    function applyFilter() {
      const filter = filterOf();
      let count = 0;
      for (const { adapter, li, needs, own } of entries) {
        li.hidden = !matches(adapter, filter, needs !== null, own);
        if (!li.hidden) count += 1;
      }
      const narrowed = Boolean(String(filter.text || '').trim() || filter.origin || filter.update);
      $('be-filter-count').textContent = !narrowed && filter.all ? '' : count === 0 ? t()('adapters_filter_none') : t()('adapters_filter_count', { shown: String(count), total: String(entries.length) });
      $('be-filter-clear').hidden = !narrowed;
      return count;
    }

    /** Back to every adapter. */
    function clearFilter() {
      $('be-filter-text').value = '';
      $('be-filter-origin').value = '';
      $('be-filter-update').checked = false;
      return applyFilter();
    }

    /** The filter's origins for the listed adapters, the one chosen kept while it still has adapters. */
    function showOrigins(adapters) {
      const select = $('be-filter-origin');
      const was = select.value;
      const options = originOptions(adapters);
      select.replaceChildren(...options.map((o) => Object.assign(doc.createElement('option'), { value: o.value, textContent: o.label })));
      select.value = options.some((o) => o.value === was) ? was : '';
    }

    /** The page's one status region says `text` (what the person's last step did, also said beside it). */
    const tell = (text) => {
      $('be-status').textContent = text;
    };

    /** Says `text` under Add a site script, and in the status region (`kind`: 'error', 'success' or ''). */
    function status(text, kind) {
      const el = $('be-add-status');
      el.textContent = text;
      el.className = `be-status ${kind}`;
      tell(text);
    }

    /** Shows what the person approves, or hides it. */
    function showApproval(review) {
      const box = $('be-approve');
      box.hidden = review === null;
      if (review === null) {
        $('be-add').textContent = t()('adapters_add');
        return;
      }
      const said = approval(review);
      $('be-approve-lines').replaceChildren(...said.lines.map((l) => Object.assign(doc.createElement('li'), { textContent: l })));
      $('be-add').textContent = said.button;
    }

    async function refresh() {
      const listed = await ask({ action: 'adapters-list' });
      const said = guide(listed.userScripts, firefox, api.runtime.id, chrome);
      $('be-us-state').textContent = said.text;
      const steps = $('be-us-steps');
      steps.replaceChildren(...said.steps.map((s) => Object.assign(doc.createElement('li'), { textContent: s })));
      steps.hidden = said.steps.length === 0;
      $('be-us-open').hidden = !said.open;
      $('be-us-open').textContent = said.open || '';
      $('be-us-open').dataset.url = said.url || '';
      const list = $('be-list');
      if (activityUi !== null) kept = (await api.storage.local.get(KEY))[KEY];
      // The updates waiting for approval: none when the background can't say.
      const answered = await ask({ action: 'updates-waiting' }).catch(() => []);
      const waiting = Array.isArray(answered) ? answered : [];
      shown = [];
      // What waits first, the rest in the background's order (a stable sort).
      const ranked = listed.adapters.map((adapter) => ({ adapter, needs: needsUpdate(adapter.id, waiting, kept) }))
        .sort((a, b) => rank(a.needs) - rank(b.needs));
      entries = ranked.map(({ adapter, needs }) => {
        const review = waiting.find((u) => u.id === adapter.id) || null;
        return { adapter, needs, own: ownOf(adapter, kept, needs), li: entry(doc, adapter, remove, domains, needs, review) };
      });
      list.replaceChildren(...entries.map((e) => e.li));
      $('be-list-empty').hidden = listed.adapters.length > 0;
      $('be-filter').hidden = listed.adapters.length === 0;
      // Every one, or only the person's: offered when they have some of their own and others.
      const own = entries.filter((e) => e.own).length;
      $('be-filter-all-row').hidden = own === 0 || own === entries.length;
      $('be-filter-all-label').textContent = t().plural('adapters_filter_all', entries.length - own);
      showOrigins(listed.adapters);
      applyFilter();
      return listed;
    }

    async function remove(id) {
      await ask({ action: 'adapter-remove', id });
      await refresh();
    }

    async function pick(fileList) {
      const files = await Promise.all([...fileList].map(async (f) => ({ name: f.name, text: await f.text() })));
      picked = chosen(files);
      if (!picked.error) {
        try {
          picked.review = await ask({ action: 'adapter-review', manifest: picked.manifest });
        } catch (error) {
          picked = { error: t()('adapters_not_added', { why: t().word(error) }) };
        }
      }
      $('be-add').disabled = picked.error !== undefined;
      showApproval(picked.error ? null : picked.review);
      if (picked.error) status(picked.error, 'error');
      else status('', '');
      return picked;
    }

    async function add() {
      if (!picked || picked.error) return false;
      const wanted = { origins: origins(picked.review.hosts) };
      const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
      if (!granted) {
        status(t()('adapters_needs_permission', { hosts: picked.review.hosts.join(', ') }), 'error');
        return false;
      }
      try {
        const id = await ask({ action: 'adapter-install', manifest: picked.manifest, source: picked.source, json: picked.json, approved: [...picked.review.hosts, ...picked.review.grants] });
        status(t()(picked.review.update !== null ? 'adapters_updated' : 'adapters_added', { id }), 'success');
        showApproval(null);
      } catch (error) {
        status(t()('adapters_not_added', { why: t().word(error) }), 'error');
        return false;
      }
      await refresh();
      return true;
    }

    /** The AI switch and what it says (ADR-1180 decision 1). */
    async function ai() {
      const state = await ask({ action: 'ai-state' });
      const box = $('be-ai-on');
      box.checked = state.on;
      box.disabled = !state.connected && !state.on;
      const said = !state.connected ? 'ai_connect_first' : !state.on ? 'ai_state_off' : state.scope ? 'ai_state_on' : 'ai_needs_scope';
      $('be-ai-state').textContent = t()(said);
      $('be-ai-connect-page').hidden = state.connected;
      $('be-ai-connect').hidden = !(state.on && state.connected && !state.scope);
      return state;
    }

    /** Connects again for the scope building adapters needs: the code to approve, then waits for the approval. */
    async function connectAgain() {
      const code = $('be-ai-code');
      try {
        const current = await ask({ action: 'ilconto-state' });
        const started = await ask({ action: 'ilconto-connect', url: current.url, build: true });
        code.hidden = false;
        code.textContent = t()('ai_code', { code: started.user_code });
        tell(code.textContent);
        await api.tabs.create({ url: started.verification_uri_complete || started.verification_uri });
        for (;;) {
          const polled = await ask({ action: 'ilconto-poll' });
          if (polled.status === 'connected') break;
          await sleep(Number(polled.interval || 5) * 1000);
        }
        code.textContent = t()('ai_connected_again');
        tell(code.textContent);
      } catch (error) {
        code.hidden = false;
        code.textContent = t()('ai_connect_failed', { why: t().word(error) });
        tell(code.textContent);
      }
      return ai();
    }

    async function switched(on) {
      let state;
      try {
        state = await ask({ action: 'ai-set', on });
      } catch (error) {
        $('be-ai-state').textContent = t().word(error);
        tell(t().word(error));
        return ai();
      }
      // On, it connects again for the scope when the connection lacks it.
      if (state.on && !state.scope) return connectAgain();
      return ai();
    }

    /** A waiting repair of the person's own adapter `id` (ADR-1181 decision 1): what it adds and its diff. */
    async function update(id) {
      const box = $('be-update');
      let said;
      try {
        said = await ask({ action: 'build-update', id });
      } catch (error) {
        box.hidden = false;
        $('be-update-status').textContent = t().word(error);
        tell(t().word(error));
        $('be-update-approve').hidden = true;
        return null;
      }
      box.hidden = false;
      const lines = approval({ ...said, update: { version: said.from, added: said.added }, review: 'local' }).lines;
      $('be-update-lines').replaceChildren(...lines.map((l) => Object.assign(doc.createElement('li'), { textContent: l })));
      $('be-update-diff').textContent = said.diff.map((d) => `${d.op} ${d.line}`).join('\n');
      $('be-update-approve').onclick = async () => {
        const wanted = { origins: origins(said.hosts) };
        const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
        if (!granted) {
          $('be-update-status').textContent = t()('adapters_needs_permission', { hosts: said.hosts.join(', ') });
          tell($('be-update-status').textContent);
          return;
        }
        await ask({ action: 'build-update-approve', id });
        $('be-update-status').textContent = t()('adapters_updated', { id });
        tell($('be-update-status').textContent);
        $('be-update-approve').hidden = true;
        await refresh();
      };
      return said;
    }

    $('be-ai-on').addEventListener('change', (event) => switched(event.target.checked));
    $('be-ai-connect').addEventListener('click', () => connectAgain());
    $('be-us-check').addEventListener('click', () => refresh());
    $('be-us-open').addEventListener('click', () => api.tabs.create({ url: $('be-us-open').dataset.url }));
    $('be-add-files').addEventListener('change', (event) => pick(event.target.files));
    $('be-add').addEventListener('click', () => add());
    $('be-filter-text').addEventListener('input', () => applyFilter());
    $('be-filter-origin').addEventListener('change', () => applyFilter());
    $('be-filter-update').addEventListener('change', () => applyFilter());
    $('be-filter-all').addEventListener('change', () => applyFilter());
    $('be-filter-clear').addEventListener('click', () => {
      clearFilter();
      $('be-filter-text').focus();
    });
    return { refresh, pick, add, remove, ai, switched, connectAgain, update, applyFilter, clearFilter };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  function start(root) {
    const firefox = isFirefox(root);
    const chrome = firefox ? null : chromeVersion(root.navigator.userAgent);
    // The page's own words (its data-i18n), in its language.
    I18n.localize(root.document, I18n.here());
    const page = createPage(root.document, root.browser || root.chrome, firefox, chrome, root.IlContoActivityUi);
    root.IlContoAdaptersPage = page;
    page.refresh();
    page.ai().catch(() => null);
    // A waiting repair's approval, opened from "Review" (runner/waiting-ui.js).
    const waiting = root.location ? new URL(root.location.href).searchParams.get('update') : null;
    if (waiting) page.update(waiting);
  }

  return { SWITCH_CHROME, NOT_RUN, KEY, KNOWN_BLOCKED, KNOWN_WRITES, chromeVersion, guide, chosen, origins, writeText, grantText, approval, reviewText, originOf, originOptions, needsUpdate, ownOf, reviewHref, matches, entry, createPage, isFirefox, start };
});
