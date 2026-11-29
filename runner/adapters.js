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
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  /** Where the background keeps each adapter's last run's domains (runner/activity.js's KEY). */
  const KEY = 'ilconto.activity';
  /** The first Chrome with a switch of its own for an extension's user scripts. */
  const SWITCH_CHROME = 138;

  /** Chrome's major version from its user agent, or null. */
  function chromeVersion(userAgent) {
    const found = /Chrome\/(\d+)/.exec(String(userAgent));
    return found ? Number(found[1]) : null;
  }

  /** What the page says of the user-script state, and the steps to change it. */
  function guide(state, firefox, extensionId, chrome) {
    if (state === 'on') {
      return {
        text: firefox
          ? 'Firefox runs local adapters as user scripts: there is nothing to switch on.'
          : 'User scripts are allowed: local adapters can run.',
        steps: [],
        open: false,
      };
    }
    if (state === 'unsupported') {
      return {
        text: firefox
          ? "This version of Firefox can't run user scripts, so local adapters can't run: update Firefox."
          : "This version of Chrome can't run user scripts, so local adapters can't run: update Chrome (135 or later).",
        steps: [],
        open: false,
      };
    }
    if (chrome !== null && chrome !== undefined && chrome < SWITCH_CHROME) {
      return {
        text: `Local adapters run as user scripts, which Chrome ${chrome} allows only in Developer mode.`,
        steps: [
          'Press Open the extensions page (or open chrome://extensions).',
          'Switch on Developer mode, at the top right.',
          'Come back here and press Check again.',
        ],
        open: 'Open the extensions page',
        url: 'chrome://extensions/',
      };
    }
    return {
      text: 'Local adapters run as user scripts, which Chrome asks you to allow once for the extension.',
      steps: [
        "Press Open Il Conto's details (or open chrome://extensions and choose Details under Il Conto).",
        'Switch on Allow User Scripts.',
        'Come back here and press Check again.',
      ],
      open: "Open Il Conto's details",
      url: `chrome://extensions/?id=${extensionId}`,
    };
  }

  /** The adapter.json and adapter.js among `files` ({name, text}), or why not. */
  function chosen(files) {
    const json = files.filter((f) => f.name.endsWith('.json'));
    const js = files.filter((f) => f.name.endsWith('.js'));
    if (json.length !== 1 || js.length !== 1) return { error: 'Choose one adapter.json and one adapter.js.' };
    let manifest;
    try {
      manifest = JSON.parse(json[0].text);
    } catch {
      return { error: `${json[0].name} isn't JSON.` };
    }
    if (!manifest || !Array.isArray(manifest.hosts)) return { error: `${json[0].name} declares no hosts.` };
    return { manifest, source: js[0].text, json: json[0].text };
  }

  const origins = (hosts) => hosts.map((h) => `https://${h}/*`);

  const TRUST = { page_script: 'runs code in the page', capture_header: 'reads headers the page sends' };
  /** What the pdf capability lets an adapter do, as the approval says it. */
  const PDF = 'reads the PDF statements this run saved; makes no request';

  /** The calls a write is narrowed to (ADR-1009), in plain words. */
  const callsText = (w) => (Array.isArray(w.aura_actions) ? ` (only the Aura actions ${w.aura_actions.join(', ')})`
    : Array.isArray(w.server_actions) ? ` (only the server actions ${w.server_actions.join(', ')})` : '');

  /** What the approval says above the known blocked hosts (ADR-1011). */
  const KNOWN_BLOCKED = "Hosts the site's pages are known to load that it doesn't need, each with its note. They stay blocked: listing them allows nothing.";
  /** What the approval says above the known page writes (ADR-1011's amendment of 2026-11-27). */
  const KNOWN_WRITES = "Writes the site's pages are known to send on their own that it doesn't need, each with its note. They stay blocked, and don't stop a run: listing them allows nothing.";

  /** What a third party may let the page fetch, in words (ADR-1002 decision 31). */
  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ... */
  const MAY_WORDS = { scripts: 'scripts', styles: 'style sheets', fonts: 'fonts', reads: 'reads' };
  const mayList = (may) => {
    const words = ['scripts', 'styles', 'fonts', 'reads'].filter((m) => may.includes(m)).map((m) => MAY_WORDS[m]);
    return words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  };
  const mayText = (may) => `its ${mayList(may)} (GET only)`;
  /** A third party the site can't run without, as the approval says it: "Allowed by the adapter: <purpose>". */
  const partyText = (p) => `Allowed by the adapter: ${p.purpose}. During a run the page may load ${mayText(p.may)} from ${p.host}; nothing else, no frame, no write.`;

  /** A declared write, in plain words. */
  const writeText = (w) => `${w.method} ${w.url}${w.graphql ? ' (GraphQL queries only)' : ''}${w.refresh ? ' (token refresh)' : ''}${callsText(w)}`;

  /**
   * What the person approves before adding an adapter (the background's
   * `adapter-review`), as plain lines: what it may reach, send and do, and
   * for an update the domains it adds.
   */
  function approval(review) {
    const lines = [];
    if (review.update !== null) {
      lines.push(`This updates ${review.name} ${review.update.version} to ${review.version}.`);
      lines.push(review.update.added.length > 0
        ? `It adds domains or third parties, which need your approval: ${review.update.added.join(', ')}.`
        : 'It adds no domain.');
    }
    lines.push(`${review.name} may reach only: ${review.hosts.join(', ')}.`);
    for (const said of review.host_purposes) lines.push(`${said.host}: ${said.purpose}.`);
    // The third parties the site can't run without (ADR-1002 decision 31).
    for (const party of review.third_parties) lines.push(partyText(party));
    if (review.known_blocked.length > 0) {
      lines.push(KNOWN_BLOCKED);
      for (const k of review.known_blocked) lines.push(`${k.host}: ${k.note}`);
    }
    if ((review.known_page_writes || []).length > 0) {
      lines.push(KNOWN_WRITES);
      for (const k of review.known_page_writes) lines.push(`${k.method} ${k.url}: ${k.note}`);
    }
    lines.push(review.writes.length > 0 ? `It may send: ${review.writes.map(writeText).join('; ')}.` : 'It sends nothing: it only reads.');
    for (const cap of review.trust) lines.push(`It ${TRUST[cap]}: this needs your trust.`);
    if (review.storage.length > 0) lines.push(`It reads the page's storage: ${review.storage.join(', ')}.`);
    if (review.reads.includes('download')) lines.push('It downloads files from those domains.');
    if (review.reads.includes('pdf')) lines.push(`It ${PDF}.`);
    return { lines, button: review.update !== null ? 'Approve and update' : 'Approve and add' };
  }

  /** Where an adapter comes from and how far it was reviewed, in words. */
  function reviewText(adapter) {
    if (adapter.review === 'shipped') return 'Shipped with the extension';
    if (adapter.review === 'local') return 'Local, unreviewed';
    if (adapter.review === 'recipe') return `Recipe from ${adapter.repository}`;
    if (adapter.review === 'reviewed') return `From ${adapter.repository}, reviewed by ${adapter.reviewers.join(', ')}`;
    return `From ${adapter.repository}, unreviewed`;
  }

  /** What an adapter's domains say before it ran. */
  const NOT_RUN = 'It has not run in this browser yet.';

  /**
   * One adapter's entry in the list; `domains(host, adapter)` puts its last
   * run's domains in `host`, if the page shows them.
   */
  function entry(doc, adapter, onRemove, domains = null) {
    const li = doc.createElement('li');
    li.className = 'be-adapter';
    li.dataset.id = adapter.id;
    const name = doc.createElement('div');
    name.className = 'be-adapter-name';
    name.textContent = `${adapter.name} ${adapter.version}`;
    for (const cap of adapter.trust) {
      const flag = doc.createElement('span');
      flag.className = 'be-trust';
      flag.textContent = `${TRUST[cap]}: needs trust`;
      name.appendChild(flag);
    }
    const meta = doc.createElement('div');
    meta.className = 'be-adapter-meta';
    const review = reviewText(adapter);
    meta.textContent = `${review} · by ${adapter.maintainer} · reaches only ${adapter.hosts.join(', ')}`;
    const sends = doc.createElement('div');
    sends.className = 'be-adapter-meta';
    sends.textContent = adapter.writes.length > 0 ? `Sends ${adapter.writes.map(writeText).join('; ')}` : 'Only reads';
    const more = doc.createElement('a');
    // A button's look, so it is seen (the user's request of 2026-11-25); still a link.
    more.className = 'be-action-btn secondary be-adapter-details';
    more.setAttribute('href', `adapter-details.html?id=${encodeURIComponent(adapter.id)}`);
    more.setAttribute('aria-label', `Details of ${adapter.name}`);
    more.textContent = 'Details';
    li.append(name, meta, sends, more);
    if (domains !== null) {
      const details = doc.createElement('details');
      details.className = 'be-adapter-activity';
      const summary = doc.createElement('summary');
      summary.textContent = `Domains in ${adapter.name}'s last run`;
      const host = doc.createElement('div');
      details.append(summary, host);
      li.appendChild(details);
      domains(host, adapter);
    }
    if (adapter.origin !== 'bundled') {
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'be-link';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${adapter.name}`);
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
  function createPage(doc, api, firefox, chrome, activityUi = null) {
    const $ = (id) => doc.getElementById(id);
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      throw new Error((answer && answer.error && answer.error.message) || 'the extension didn\'t answer');
    };
    let picked = null;
    // Each listed adapter's domains, and the runs as last read.
    let shown = [];
    let kept;
    const domains = activityUi === null ? null : (host, adapter) => {
      const ui = activityUi.createActivityUi(doc, host, api, { adapter: adapter.id, prefix: `be-activity-${shown.length}`, empty: NOT_RUN, listen: false });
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

    function status(text, kind) {
      const el = $('be-add-status');
      el.textContent = text;
      el.className = `be-status ${kind}`;
      // An error is said at once; the rest when the reader is ready.
      el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    }

    /** Shows what the person approves, or hides it. */
    function showApproval(review) {
      const box = $('be-approve');
      box.hidden = review === null;
      if (review === null) {
        $('be-add').textContent = 'Add';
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
      shown = [];
      list.replaceChildren(...listed.adapters.map((a) => entry(doc, a, remove, domains)));
      $('be-list-empty').hidden = listed.adapters.length > 0;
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
          picked = { error: `Not added: ${error.message}` };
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
        status(`The adapter needs to reach ${picked.review.hosts.join(', ')}: allow it to add the adapter.`, 'error');
        return false;
      }
      try {
        const id = await ask({ action: 'adapter-install', manifest: picked.manifest, source: picked.source, json: picked.json, approved: [...picked.review.hosts, ...picked.review.grants] });
        status(`${picked.review.update !== null ? 'Updated' : 'Added'} ${id}.`, 'success');
        showApproval(null);
      } catch (error) {
        status(`Not added: ${error.message}`, 'error');
        return false;
      }
      await refresh();
      return true;
    }

    $('be-us-check').addEventListener('click', () => refresh());
    $('be-us-open').addEventListener('click', () => api.tabs.create({ url: $('be-us-open').dataset.url }));
    $('be-add-files').addEventListener('change', (event) => pick(event.target.files));
    $('be-add').addEventListener('click', () => add());
    return { refresh, pick, add, remove };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  function start(root) {
    const firefox = isFirefox(root);
    const chrome = firefox ? null : chromeVersion(root.navigator.userAgent);
    const page = createPage(root.document, root.browser || root.chrome, firefox, chrome, root.IlContoActivityUi);
    root.IlContoAdaptersPage = page;
    page.refresh();
  }

  return { SWITCH_CHROME, NOT_RUN, KEY, KNOWN_BLOCKED, KNOWN_WRITES, chromeVersion, guide, chosen, origins, writeText, approval, reviewText, entry, createPage, isFirefox, start };
});
