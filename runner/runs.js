// Il Conto extension: adapter runs, as the background drives them (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One run at a time, in a tab the runner owns (a copy of the person's tab,
// with its session; or a new one at the adapter's page, for a scheduled
// run), or in the person's own tab for a bundled adapter that says
// `run_in: own_tab` (ADR-1002 decision 32: guarded for the run, its banner
// meanwhile, never loaded again nor closed; its capture listening before the
// banner shows, decision 39). A run closes only the tabs it opened, never
// one open when it started (decision 33):
//
// 1. the adapter is resolved and its manifest checked (Il Conto's runtime);
//    a run where the person paused the extension doesn't start (a scheduled
//    one is reported as skipped); the page must be on one of its hosts, and
//    the extension may reach them;
// 2. the network guard goes on (runner/guard.js) before the run's tab
//    exists, WebRTC and the browser's preconnects go off (runner/privacy.js),
//    then the tab opens under the guard; header capture for an adapter
//    declaring capture_header, whose page is then loaded again so the page's
//    own calls send the headers (never in the person's own tab, whose
//    banner asks for a click once a header is late: see `late`);
// 3. the agent goes into the tab (runner/agent.js), with the page-world
//    bridge for an adapter declaring page_script;
// 4. the adapter runs in a realm of its own (runner/realm.html), and every
//    operation it asks for comes here, is checked again against the manifest
//    and is done by the agent, the capture or kept as the run's outputs;
// 5. the run ends before the guard does: everything it took is given back in
//    the reverse order, the realm, the agent, the capture, then its tab and
//    the tabs opened from it close (so code planted in the page sends
//    nothing after the run), the browser's settings come back, and only
//    then the guard goes. A run that ends while it starts (a closed tab, the
//    timeout, a pause) gives back what it took so far, and whatever it was
//    waiting for as soon as that comes.
//
// While it goes on, the domains it reached and those the guard blocked are
// counted (runner/activity.js: host, read or write, counts, first and last
// time), with the adapter's own requests by method, host and path as the
// runtime tells of them (ADR-1037), and kept live for the person to see,
// then as the adapter's last run; its report holds them (`network`), for
// the export to send with what it read.
//
// An adapter declaring `navigate` opens pages of its hosts in the run's own
// tab, one at a time, as a person opens them (Il Conto's ADR-1228): the
// tab's navigation (no header of the adapter's), then, once it loaded, the
// agent goes in again and answers the page's markup, with the main
// document's status and headers as webRequest saw them. The run's tab is
// the runner's own copy, so the person's tab stays where it was; a local
// adapter's code, which runs in the tab, can't navigate it.
//
// An adapter declaring `pdf` reads the PDFs the run saved as text lines or
// positioned cells (runner/pdf.js): only the run's own files, within the
// reader's limits; a PDF that doesn't read fails the adapter's account, not
// the run.
//
// An adapter declaring `known` (Il Conto's ADR-1283, ADR-1329) is told what
// the person's Il Conto already has of its stores, for the kinds it
// declares: asked once, through the extension's connection, before the
// run's guard goes on (which holds every request of the extension's own),
// only for a run whose data goes to Il Conto alone (`known` in the run's
// request), kept in memory for that run, ids only. Any other run, and one
// whose question failed, is told nothing: the runtime's empty answer.
//
// A build's draft (ADR-1180 decision 5) runs as a local adapter does
// (`draft`: a recipe in the realm, code as a user script), never before its
// checks: its check run on the person's page (`check`) is read-only, the
// writes it declares blocked too (a GraphQL read, which Il Conto's runtime
// holds to queries, excepted), and stops at a rate limit, a busy answer or a
// robot check (ADR-1185 decision 4), with no further request; its run on
// its own synthetic site (`synthetic`) has every request answered by that
// site's pages, nothing reaching the network (a recipe's without a tab).
//
// What it read is the run's report (the outputs, the files, the outcome),
// with the run's notice of what the guard blocked: the extension's only way
// out for it is the person's Il Conto or files. A blocked request of the
// adapter's own (one the background sent for it, or a hop of it) fails the
// run, as a write the runtime refused does; the page's own writes to the
// manifest's hosts stay blocked and are listed with their method, host and
// path, and the run goes on (the user's decision of 2026-11-29, ADR-1002
// decision 26), as the page's requests to other hosts are listed only.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoRuns = api;
})(globalThis, (I18n) => {
  'use strict';

  /** How long a run may take, all in. */
  const RUN_MS = 10 * 60_000;
  /** The most an adapter keeps for its source (`ctx.extension.keep`), as JSON characters. */
  const KEPT_CHARS = 16 * 1024;
  /** The most a run's files may hold together. */
  const FILES_BYTES = 64 * 1024 * 1024;
  /**
   * How long a failed request of the adapter's waits for the guard to say it
   * blocked it: the browser tells the extension a little after the page.
   */
  const BLOCK_WAIT_MS = 1000;
  /** How often a run asks its tab's agent for what the page's timing lists, for the live domains. */
  const PAGE_POLL_MS = 2000;
  /**
   * How long a run in the person's own tab waits for a captured header
   * before its banner asks the person to open an account, with the seconds
   * left (ADR-1002 decision 39): none, but a header the capture already
   * holds answers first, and then the banner doesn't change.
   */
  const OWN_TAB_LATE_MS = 0;
  /** How often that banner's seconds left are told again. */
  const COUNTDOWN_MS = 1000;
  /** What stops a check run, in words (ADR-1185 decision 4). */
  const STOP_WORDS = { busy: 'build_stop_busy', robot_check: 'build_stop_robot_check', signed_out: 'build_stop_signed_out' };
  /** The recipe runner, wrapped as bundled adapters are (scripts/build-adapters.mjs). */
  const RECIPE_FILE = 'runner/adapters/recipe-runner.js';
  /**
   * Where a bundled adapter runs (its folder's extension.json, until Il
   * Conto's manifest can say it): a copy of the person's tab (the default),
   * or the person's own tab, for a site that ends its session when a second
   * tab of it loads or that keeps it in the page's memory only.
   */
  const COPY = 'copy';
  const OWN_TAB = 'own_tab';

  /**
   * A refusal of the background's: ends the run `failed` with its code;
   * `message` its words (a coded message, runner/i18n.js, which a page words
   * in its language; an adapter's or the runtime's text as it is), its
   * message English.
   */
  class Refusal extends Error {
    constructor(code, message) {
      super(I18n.word(I18n.BASE, message));
      this.name = 'Refusal';
      this.code = code;
      if (I18n.isCoded(message)) Object.assign(this, { word: message.word, params: message.params });
    }
  }

  /** A refusal as the run's report keeps it: its code and message, and its words' key and values when it has them. */
  const kept = (error) => ({ code: error.code, message: error.message, ...(error.word ? { word: error.word, params: error.params } : {}) });

  /** A run that ended while it was starting: what it took is already given back. */
  class Ended extends Error {
    constructor() {
      super('the run ended');
      this.name = 'Ended';
    }
  }

  /** A failed run's result; `words` what its reason says, coded, when it is the extension's own sentence. */
  const failedRun = (reason, words) => ({ outcome: 'failed', reason, accounts: [], refusals: [], counts: {}, ...(words ? { reason_words: words } : {}) });

  /**
   * A run whose tab the site sent to `host`, one `name`'s manifest doesn't
   * declare (a sign-in page elsewhere, the live Fidelity run of 2026-11-29):
   * signed out, with where it went and what to do, never the browser's
   * "Cannot access contents of url" (the extension may not reach the host).
   */
  /** The outcomes a run sent away ends signed out instead of: the adapter's failure, or its page that changed (a sign-in page). */
  const AWAY_OUTCOMES = new Set(['failed', 'site_changed']);
  const sentAway = (host, name) => ({
    outcome: 'signed_out',
    reason: `the site sent you to ${host}, which ${name} doesn't reach: sign in to ${name} in this browser, then run it again`,
    accounts: [],
    refusals: [],
    counts: {},
    reason_words: I18n.coded('run_sent_to_host', { host, name }),
  });

  /**
   * A run in the person's own tab whose page sent nothing while the capture
   * waited (ADR-1002 decision 39): not signed out, so no sign-in wait; it
   * fails, saying what to do.
   */
  const noSession = (name) => failedRun(
    `${name}'s page sent nothing while Il Conto waited: open any account in your ${name} tab, then run again`,
    I18n.coded('run_no_session', { name }),
  );

  /** What a run skipped for the person's pause reports. */
  const SKIPPED = 'paused by you in the extension';
  /** Its words, coded (runner/i18n.js). */
  const SKIPPED_WORDS = I18n.coded('run_skipped_paused');
  /** A run whose step the browser aborted (its page loaded again or closed under it), said plainly. */
  const ABORTED = "the run's page was loaded again or closed before the run was done";
  const ABORTED_WORDS = I18n.coded('run_aborted');
  /** Whether `error` is a browser's abort (an AbortError, or the agent's `aborted`). */
  const aborted = (error) => Boolean(error) && (error.name === 'AbortError' || error.code === 'aborted');

  /** A blocked write as the notice and the run's refusal say it: method, host, path, and "with a query" (never the query). */
  const writeText = (r) => `${r.method} ${r.host}${r.path}${r.query ? ' with a query' : ''}`;

  /**
   * The run's notice of what the guard blocked, or null: hosts, methods and
   * times (a write with its path and whether it had a query; never the
   * query, never a body); a host the manifest lists as known blocked with
   * its note (ADR-1011). `guarded` says which blocked requests were the
   * adapter's own (`own`); the notice never says who sent one, but a
   * blocked write of the adapter's own fails the run (`write`), and the
   * page's own writes to the manifest's hosts are said to have stopped
   * nothing (`page_writes`, ADR-1002 decision 26). `runtime` is Il Conto's
   * (its `hostAllowed` and `knownNote`).
   */
  function noticeOf(manifest, guarded, page, runtime) {
    const { hostAllowed, knownNote } = runtime;
    const seen = new Set();
    const hosts = [];
    for (const r of [...guarded, ...page.map((p) => ({ host: p.host, method: null, at: p.at, write: false }))]) {
      const key = `${r.host} ${r.method} ${r.known ? r.known.url : ''} ${r.path === undefined ? '' : `${r.path} ${r.query}`}`;
      if (seen.has(key) || (r.method === null && (hostAllowed(manifest.hosts, r.host) || guarded.some((g) => g.host === r.host)))) continue;
      seen.add(key);
      hosts.push(r);
    }
    if (hosts.length === 0) return null;
    const names = [...new Set(hosts.map((h) => h.host))];
    const allowed = hostNames(manifest);
    // A write the manifest knows the page sends stays blocked and fails
    // nothing (ADR-1011's amendment of 2026-11-27); nor does any other of
    // the page's own to the manifest's hosts (the user's decision of 2026-11-29).
    const knew = hosts.some((h) => h.known);
    const known = knew ? ` ${KNOWN_WRITES(manifest.name)}` : '';
    const pageWrites = hosts.filter((h) => h.write && !h.known && !h.own);
    const theirs = pageWrites.length > 0 ? ` ${PAGE_WRITES([...new Set(pageWrites.map((h) => h.host))])}` : '';
    const where = (r) => (r.path === undefined ? {} : { path: r.path, query: r.query });
    // The same, coded (runner/i18n.js), for each page to word in its language.
    const words = I18n.list([
      I18n.coded('run_notice_tried', { hosts: names.join(', ') }),
      knew ? I18n.coded('run_notice_known_writes', { name: manifest.name }) : null,
      pageWrites.length > 0 ? I18n.coded('run_notice_page_writes', { hosts: [...new Set(pageWrites.map((h) => h.host))].join(', ') }) : null,
      I18n.coded('run_notice_may_reach', { name: manifest.name, hosts: allowed.join(', ') }),
    ].filter(Boolean));
    return {
      text: `During this run, something on the page tried to reach ${names.join(', ')}. It was blocked.${known}${theirs} ${manifest.name} may reach only ${allowed.join(', ')}.`,
      words,
      allowed,
      blocked: hosts.map((r) => {
        const { host, method, at, known: entry } = r;
        if (entry) return { host, method, at, ...where(r), note: entry.note, known: { method: entry.method, url: entry.url } };
        const note = knownNote(manifest, host);
        return note === undefined ? { host, method, at, ...where(r) } : { host, method, at, ...where(r), note };
      }),
      write: hosts.some((h) => h.write && !h.known && h.own),
      page_writes: pageWrites.map(writeText),
      own: hosts.filter((h) => h.write && !h.known && h.own).map(writeText),
    };
  }

  /** What the notice says when a blocked write was one the manifest knows the page sends. */
  const KNOWN_WRITES = (name) => `Some of it was writes ${name} knows the page sends on its own and doesn't need: they stay blocked, and didn't stop the run.`;
  /** What the notice says of the page's own writes to the manifest's hosts (`hosts`): blocked, the run went on. */
  const PAGE_WRITES = (hosts) => `The page's own writes to ${hosts.join(', ')} stay blocked, and didn't stop the run.`;
  /** A request of the adapter's that failed with no block of the guard's of its own. */
  const FAILED_IN_PAGE = 'the request failed in the page (CORS or network)';
  const FAILED_IN_PAGE_WORDS = I18n.coded('run_failed_in_page');

  /** `text` (base64) decoded as UTF-8, or undefined for null. */
  function bodyOf(text) {
    if (text === null || text === undefined) return undefined;
    return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  }

  /** A host's match pattern for the permissions API. */
  const origin = (host) => `https://${host}/*`;

  /** The manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
  const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

  /** The kinds of `known` there are (Il Conto's ADR-1283), and the most of each an answer holds. */
  const KNOWN_LIMITS = { receipts: 20_000, item_details: 50_000 };

  /** The kinds `manifest`'s `known` declares, each once. */
  const declaredKnown = (manifest) => [...new Set((Array.isArray(manifest.known) ? manifest.known : []).filter((k) => Object.prototype.hasOwnProperty.call(KNOWN_LIMITS, k)))];

  /**
   * Il Conto's answer `got` (its `GET /api/v1/import/known`) for `kinds`
   * only: each entry's ids and flags, as the runtime reads them, nothing
   * else it might hold, at most KNOWN_LIMITS of each. A receipt's
   * `document` (whether Il Conto keeps the store's own document, from one
   * listing `import.known.documents`) and `date` (its purchase day, from
   * one listing `import.known.dates`) go on only as Il Conto sent them: an
   * older Il Conto's receipt has neither, so nothing is backfilled for it.
   */
  function knownAnswer(got, kinds) {
    const text = (v) => typeof v === 'string';
    const list = (kind) => (got !== null && typeof got === 'object' && Array.isArray(got[kind]) ? got[kind] : []);
    const out = {};
    if (kinds.includes('receipts')) {
      out.receipts = list('receipts').filter((r) => r && text(r.store) && text(r.id) && text(r.imported_at))
        .slice(0, KNOWN_LIMITS.receipts)
        .map((r) => ({
          store: r.store,
          id: r.id,
          complete: r.complete === true,
          imported_at: r.imported_at,
          ...(typeof r.document === 'boolean' ? { document: r.document } : {}),
          ...(text(r.date) ? { date: r.date } : {}),
        }));
    }
    if (kinds.includes('item_details')) {
      out.item_details = list('item_details').filter((i) => i && text(i.store) && text(i.code) && text(i.since))
        .slice(0, KNOWN_LIMITS.item_details)
        .map((i) => ({ store: i.store, code: i.code, department: i.department === true, seller: i.seller === true, picture: i.picture === true, since: i.since }));
    }
    return out;
  }

  function createRunner(env) {
    const { runtime, recipes, guard, capture } = env;
    let current = null;
    let seq = 0;

    /** The adapter a request names: its checked manifest, its file, the recipe. */
    async function resolve(adapter) {
      if (adapter && adapter.kind === 'bundled') {
        const registry = await env.bundled();
        const found = Object.prototype.hasOwnProperty.call(registry, adapter.id) ? registry[adapter.id] : undefined;
        if (found === undefined) throw new Refusal('adapter_unknown', I18n.coded('error_no_bundled_adapter', { id: adapter.id }));
        // Where it runs (its folder's extension.json): the person's own tab, or a copy of it.
        const runIn = found.run_in === OWN_TAB ? OWN_TAB : COPY;
        return { manifest: runtime.readManifest(found.manifest), file: found.file, page: found.page, kind: 'bundled', runIn };
      }
      if (adapter && adapter.kind === 'recipe') {
        // A recipe added from the catalogue, by its id; or one given whole.
        let entry = adapter.entry;
        if (adapter.id !== undefined) {
          const kept = await env.catalogue.recipe(adapter.id);
          if (kept === undefined) throw new Refusal('adapter_unknown', I18n.coded('error_no_recipe', { id: adapter.id }));
          entry = kept.entry;
        }
        let manifest;
        try {
          manifest = recipes.recipeManifest(entry);
        } catch (error) {
          throw new Refusal('recipe_invalid', error.message);
        }
        return { manifest, file: RECIPE_FILE, page: null, recipe: entry.recipe, kind: 'recipe' };
      }
      if (adapter && adapter.kind === 'draft') return draftOf(adapter.manifest, adapter.source, adapter.entry, 'ai');
      if (adapter && adapter.kind === 'community') {
        const kept = await env.community.get(adapter.id);
        if (kept === undefined) throw new Refusal('adapter_unknown', I18n.coded('error_no_local_adapter', { id: adapter.id }));
        // A recipe of the person's own (an AI-built one, ADR-1180): it runs on the recipe engine, under its own id.
        if (kept.entry) return draftOf(kept.manifest, null, kept.entry, kept.review);
        if ((await env.userScripts()) !== 'on') {
          throw new Refusal('user_scripts_off', I18n.coded('error_user_scripts_off'));
        }
        // Its review state goes with the report, for provenance: local, or the catalogue's.
        return { manifest: runtime.readManifest(kept.manifest), source: kept.source, page: null, kind: 'community', review: kept.review };
      }
      throw new Refusal('adapter_unknown', I18n.coded('error_run_names'));
    }

    /**
     * A local adapter given whole (a build's draft, or a recipe of the
     * person's): a recipe `entry` runs on the recipe engine under the
     * manifest's id; code (`source`) as a user script.
     */
    async function draftOf(manifest, source, entry, review) {
      if (entry) {
        let checked;
        try {
          checked = runtime.readManifest({ ...recipes.recipeManifest(entry), id: manifest.id });
        } catch (error) {
          throw new Refusal('recipe_invalid', error.message);
        }
        return { manifest: checked, file: RECIPE_FILE, page: null, recipe: entry.recipe, kind: 'recipe', review };
      }
      if ((await env.userScripts()) !== 'on') throw new Refusal('user_scripts_off', I18n.coded('error_user_scripts_off'));
      return { manifest: runtime.readManifest(manifest), source, page: null, kind: 'community', review };
    }

    /** A check run's manifest: its writes blocked, but for GraphQL reads (ADR-1180 decision 5). */
    function readOnly(manifest) {
      const reads = (manifest.writes || []).filter((w) => w.graphql === true);
      const copy = { ...manifest };
      if (reads.length > 0) copy.writes = reads;
      else delete copy.writes;
      return runtime.readManifest(copy);
    }

    /**
     * A check run's answer looked at (ADR-1185 decision 4): a rate limit, a
     * busy answer or a robot check stops the run, and no request goes after it.
     */
    function watched(run, answer, page = null) {
      if (!run.check) return answer;
      const text = page !== null ? page.slice(0, 200_000) : new TextDecoder().decode(Uint8Array.from(atob(String(answer.body || '')).slice(0, 200_000), (c) => c.charCodeAt(0)));
      const stop = env.draft.stopOf({ status: answer.status, url: answer.url, redirected: false, text }, (h) => runtime.hostAllowed(run.manifest.hosts, h));
      if (stop === null || stop === 'signed_out') return answer;
      run.stopped = stop;
      throw new Refusal('site_stopped', I18n.coded(STOP_WORDS[stop]));
    }

    /** A synthetic run's answer to `request` (its site's pages), as the agent answers a fetch. */
    function synthetic(run, request) {
      const answer = run.synthetic.respond(String(request.method), String(request.url), bodyOf(request.body));
      const bytes = new TextEncoder().encode(answer.text);
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      return { status: answer.status, url: answer.url, headers: answer.headers, body: btoa(binary) };
    }

    async function agent(run, op, fields) {
      const answer = await env.sendAgent(run.tabId, { ...fields, ilcontoAgent: op, run: run.id });
      if (!answer || !answer.ok) {
        const error = (answer && answer.error) || { code: 'page', message: 'the tab didn\'t answer' };
        throw Object.assign(new Error(error.message), { code: error.code });
      }
      return answer.value;
    }

    const capabilities = (run) => run.manifest.capabilities || {};

    /** The background's own check of a request the realm asks for. */
    function checked(run, request, read) {
      const method = String(request.method).toUpperCase();
      if (read && method !== 'GET') throw new Refusal('method_not_allowed', I18n.coded('error_download_get', { method }));
      const body = bodyOf(request.body);
      try {
        runtime.checkRequest(run.checks, method, String(request.url), request.headers || {}, body);
      } catch (error) {
        throw new Refusal(error.code || 'url_invalid', error.message);
      }
    }

    /**
     * The agent's request for the adapter: one the guard blocked (it, or a
     * hop it was redirected to) fails the run; one that failed otherwise is
     * the page's fetch() failing, a CORS refusal or the network, and says so
     * (ADR-1002, amendment of 2026-11-27). A GET the adapter asked to `stay`
     * on its hosts (`ctx.extension.stay`, decision 41) that was redirected to
     * a host the manifest doesn't declare, its hop blocked as any is, fails
     * only itself: `redirected_away`, naming that host (2026-12-28).
     */
    async function guarded(run, op, request) {
      const since = env.ms();
      // Known as the adapter's own if the guard blocks it (or a hop of it), whenever it says so.
      run.asked.add(askedKey(request.method, request.url));
      try {
        return await agent(run, op, { request });
      } catch (error) {
        let waited = 0;
        while (!run.guard.blockedFor(run.tabId, since, request.method, request.url)) {
          if (waited >= BLOCK_WAIT_MS) {
            if (aborted(error) || error.code !== 'network') throw error;
            throw Object.assign(new Error(FAILED_IN_PAGE), { code: 'network', word: FAILED_IN_PAGE_WORDS.word, params: {} });
          }
          await env.sleep(50);
          waited += 50;
        }
        const hop = run.guard.blockedHost(run.tabId, since, request.method, request.url);
        if (request.stay === true && String(request.method).toUpperCase() === 'GET'
          && hop !== new URL(request.url).hostname && !runtime.hostAllowed(run.manifest.hosts, hop)) {
          throw Object.assign(new Error(`redirected to ${hop}, a host the adapter doesn't declare`), { code: 'redirected_away', host: hop });
        }
        throw new Refusal('request_blocked', I18n.coded('error_request_blocked', { host: new URL(request.url).hostname }));
      }
    }

    /** A request the background sent for the adapter, as the guard knows it: method, and URL without its fragment. */
    function askedKey(method, url) {
      let bare = String(url);
      try {
        const parsed = new URL(bare);
        parsed.hash = '';
        bare = parsed.href;
      } catch {
        // Kept as given: the guard's record is as given too.
      }
      return `${String(method).toUpperCase()} ${bare}`;
    }

    /**
     * The hosts the page's documents sent requests to (the agent's
     * `blocked`), those of the documents the run's tab left (`run.earlier`)
     * and the current one's together, one entry a host.
     */
    function pageHosts(run, list) {
      const byHost = new Map();
      for (const h of [...run.earlier, ...(Array.isArray(list) ? list : [])]) {
        const seen = byHost.get(h.host);
        if (seen === undefined) {
          byHost.set(h.host, { ...h });
          continue;
        }
        for (const k of ['count', 'files', 'scripts', 'styles', 'fonts', 'images', 'reads', 'others']) seen[k] = (seen[k] || 0) + (h[k] || 0);
        if (h.at < seen.at) seen.at = h.at;
        if (h.last > seen.last) seen.last = h.last;
      }
      return [...byHost.values()];
    }

    /**
     * Opens `request.url` in the run's tab (ADR-1228): what the page's
     * document saw is kept first, its agent goes, the tab navigates and
     * loads, the agent (and the page's bridge) goes in again, and it answers
     * the page's markup with the document's status and headers.
     */
    async function opened(run, request) {
      run.asked.add(askedKey('GET', request.url));
      try {
        run.earlier = pageHosts(run, await agent(run, 'blocked', {}));
        await agent(run, 'end', {});
      } catch {
        // A page that went already has nothing to say.
      }
      run.agentIn = false;
      const loaded = await env.navigate(run.tabId, request.url);
      alive(run);
      // Sent off its hosts as it loaded (a sign-in elsewhere): the run ends signed out.
      await onHosts(run);
      // The person's own tab (ADR-1002 decision 43): its strip again on the page it opened.
      if (run.ownTab) await env.runBanner(run.tabId, run.manifest.name).catch(() => {});
      await env.injectAgent(run.tabId);
      run.agentIn = true;
      await agent(run, 'hello', { nonce: env.nonce(), page: run.bridge });
      const doc = await agent(run, 'document', {});
      return { status: loaded.status, url: doc.url, headers: loaded.headers, html: doc.html };
    }

    /**
     * A captured header `asked` in the person's own tab: counted while it
     * waits, and once one has waited OWN_TAB_LATE_MS, the run's `late` step
     * (once a run).
     */
    function waiting(run, asked) {
      run.waits += 1;
      let done = false;
      const settled = () => {
        done = true;
        run.waits -= 1;
      };
      asked.then(settled, settled);
      if (run.late) return;
      run.late = true;
      const timer = env.setTimeout(() => {
        if (!done && !run.ended) late(run).catch(() => {});
      }, OWN_TAB_LATE_MS);
      run.releases.push(() => env.clearTimeout(timer));
    }

    /** A line of the run's log, kept with its domains too. */
    function logged(run, line) {
      run.logs.push(line);
      if (run.activity) run.activity.log(line);
    }

    /**
     * The person's own tab, whose page sent no captured header within
     * OWN_TAB_LATE_MS (ADR-1002 decision 39): its banner says "Open any
     * account in this tab now", with the seconds left in the wait, told
     * again every COUNTDOWN_MS until no header waits, then the run's own
     * words again. The tab is never loaded again for it: a new document
     * of the person's tab is what a site that ends its session in a second
     * tab may take for one (its sessionStorage is the same in a reload as
     * in a copy), and BMO's token lives in the page's memory only.
     */
    async function late(run) {
      const name = run.manifest.name;
      const left = () => Math.max(0, Math.ceil((run.capture.deadline() - env.ms()) / 1000));
      const show = () => env.waitBanner(run.tabId, name, left()).catch(() => {});
      let counting = true;
      const tell = () => {
        if (!counting) return;
        if (run.waits > 0 && left() > 0) {
          show();
          return;
        }
        counting = false;
        env.runBanner(run.tabId, name).catch(() => {});
      };
      await show();
      await hold(run, async () => env.every(tell, COUNTDOWN_MS), (stop) => {
        counting = false;
        stop();
      });
      logged(run, 'Your tab: no captured header had come yet, so its banner asked you to open any account there, with the seconds left.');
    }

    /** How many bytes `base64` holds. */
    const bytesOf = (base64) => atob(String(base64)).length;

    /**
     * A request the background sent for the adapter, answered (`answer`)
     * or failed (null), for the run's network report (ADR-1037): by its own
     * method, URL, status and size, never the realm's word. It waits for the
     * runtime's `requested` (`told`) to say which of its path's segments
     * held a secret the adapter read; one the runtime never tells of is
     * kept as the run ends.
     */
    function brokered(run, kind, request, answer) {
      if (!run.activity) return;
      const url = new URL(String(request.url));
      let [status, size] = [null, null];
      if (answer !== null && kind === 'fetch') [status, size] = [answer.status, bytesOf(answer.body)];
      else if (answer !== null && kind === 'navigation') [status, size] = [answer.status, new TextEncoder().encode(answer.html).length];
      else if (answer !== null) [status, size] = [typeof answer.status === 'number' ? answer.status : 200, bytesOf(answer.bytes)];
      run.brokered.push({ kind, method: String(request.method).toUpperCase(), host: url.hostname, path: url.pathname, status, size });
    }

    /** `request` sent as `kind` by `send`, brokered once it answered or failed. */
    async function sent(run, kind, request, send) {
      let answer;
      try {
        answer = await send();
      } catch (error) {
        brokered(run, kind, request, null);
        throw error;
      }
      brokered(run, kind, request, answer);
      return answer;
    }

    /**
     * `path` (a brokered request's) with the segments the runtime's `said`
     * withheld as WITHHELD, or null when `said` isn't that path: the runtime
     * may only withhold, never name another path.
     */
    function withheldAs(said, path) {
      const WITHHELD = env.activity.WITHHELD;
      if (said === `/${WITHHELD}`) return said;
      const [ours, theirs] = [path.split('/'), String(said).split('/')];
      if (ours.length !== theirs.length || !ours.every((s, i) => theirs[i] === s || theirs[i] === WITHHELD)) return null;
      return ours.map((s, i) => (theirs[i] === WITHHELD ? WITHHELD : s)).join('/');
    }

    /** The background's own check of a header the run captured, for a path's segments. */
    const held = (run) => (text) => Boolean(run.capture) && run.capture.holds(text);

    /**
     * The runtime told of one of the adapter's requests (`message`): the
     * first brokered one of its kind, method and host whose path it names
     * is kept, with the segments it withheld. One the background never sent
     * is dropped.
     */
    function told(run, message) {
      const i = run.brokered.findIndex((b) => b.kind === message.kind && b.method === String(message.method).toUpperCase()
        && b.host === String(message.host).toLowerCase() && withheldAs(message.path, b.path) !== null);
      if (i < 0) return;
      const [b] = run.brokered.splice(i, 1);
      run.activity.requested({ ...b, path: withheldAs(message.path, b.path) }, held(run));
    }

    const OPS = {
      async fetch(run, m) {
        checked(run, m.request, false);
        if (run.stopped) throw new Refusal('site_stopped', I18n.coded(STOP_WORDS[run.stopped]));
        if (run.synthetic) return sent(run, 'fetch', m.request, async () => synthetic(run, m.request));
        return watched(run, await sent(run, 'fetch', m.request, () => guarded(run, 'fetch', m.request)));
      },
      async download(run, m) {
        if (!capabilities(run).download) throw new Refusal('capability_missing', I18n.coded('error_needs_download'));
        checked(run, m.request, true);
        if (run.stopped) throw new Refusal('site_stopped', I18n.coded(STOP_WORDS[run.stopped]));
        if (run.synthetic) {
          const got = synthetic(run, m.request);
          if (got.status !== 200) throw new Refusal('download_failed', I18n.coded('error_synthetic_download', { status: got.status }));
          const file = { name: new URL(got.url).pathname.split('/').pop() || 'download', media_type: String(got.headers['content-type']), bytes: got.body };
          run.downloaded.add(await env.sha256(Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0))));
          return file;
        }
        const file = await sent(run, 'download', m.request, () => guarded(run, 'download', m.request));
        // What the run downloaded, so a file saying it is a download is one.
        run.downloaded.add(await env.sha256(Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0))));
        return file;
      },
      async page(run, m) {
        if (!capabilities(run).page_script) throw new Refusal('capability_missing', I18n.coded('error_needs_page_script'));
        // A synthetic site has no page to run code in.
        if (run.synthetic) throw new Refusal('synthetic_page', I18n.coded('error_synthetic_page'));
        // A local adapter's page code isn't the extension's: Chrome runs it as
        // a user script in the page's world, past the page's policy.
        if (run.kind === 'community' && env.runInPage) return env.runInPage(run.tabId, String(m.source), m.args);
        return agent(run, 'page', { source: String(m.source), args: m.args });
      },
      /** A page of the adapter's hosts, opened in the run's tab (`ctx.page.navigate`, ADR-1228). */
      async navigate(run, m) {
        if (!capabilities(run).navigate) throw new Refusal('capability_missing', I18n.coded('error_needs_navigate'));
        const request = { method: 'GET', url: String(m.url), headers: {}, body: null };
        checked(run, request, true);
        if (run.stopped) throw new Refusal('site_stopped', I18n.coded(STOP_WORDS[run.stopped]));
        if (run.synthetic) {
          return sent(run, 'navigation', request, async () => {
            const answer = run.synthetic.respond('GET', request.url, undefined, true);
            return { status: answer.status, url: answer.url, headers: answer.headers, html: answer.text };
          });
        }
        // A local adapter's code runs in the tab: it can't navigate away from itself.
        if (run.kind === 'community') throw new Refusal('navigate_local', I18n.coded('error_navigate_local'));
        const page = await sent(run, 'navigation', request, () => opened(run, request));
        return watched(run, page, page.html);
      },
      async storage(run, m) {
        const keys = (capabilities(run).read_storage || { keys: [] }).keys;
        if (!keys.includes(m.key)) throw new Refusal('storage_key_not_declared', I18n.coded('error_storage_key', { key: String(m.key) }));
        if (run.synthetic) return run.synthetic.storage(m.key);
        return agent(run, 'storage', { key: m.key });
      },
      // A cookie of the page, by a name the manifest declares (Il Conto's
      // ADR-1246): the tab's `document.cookie`, so never an HttpOnly one.
      async cookie(run, m) {
        const names = (capabilities(run).read_cookie || { names: [] }).names;
        if (!names.includes(m.name)) throw new Refusal('cookie_not_declared', I18n.coded('error_cookie_name', { name: String(m.name) }));
        if (run.synthetic) return run.synthetic.cookie(m.name);
        return agent(run, 'cookie', { name: m.name });
      },
      async captured(run, m) {
        const declared = capabilities(run).capture_header;
        const hosts = Array.isArray(m.hosts) ? m.hosts : [];
        if (!declared || !declared.headers.includes(m.name) || hosts.some((h) => !declared.hosts.includes(h))) {
          throw new Refusal('header_not_declared', I18n.coded('error_header_hosts', { name: String(m.name) }));
        }
        // With capture paths one of them is named, without them none (ADR-1009).
        const paths = declared.paths || [];
        if (m.path === undefined ? paths.length > 0 : !paths.includes(m.path)) {
          throw new Refusal('header_not_declared', I18n.coded('error_header_path', { name: String(m.name) }));
        }
        if (run.synthetic) return run.synthetic.header(m.name, hosts[0]);
        const asked = run.capture.captured(m.name, hosts, m.path);
        if (run.ownTab) waiting(run, asked);
        return asked;
      },
      /** What the adapter keeps for its source (`ctx.extension.keep`, ADR-1002 decision 41): the last kept goes with the report. */
      async keep(run, m) {
        // The message came as JSON: its value is JSON, or none.
        const text = JSON.stringify(m.value);
        if (text === undefined || text.length > KEPT_CHARS) throw new Refusal('output_invalid', I18n.coded('error_kept_too_large', { most: KEPT_CHARS }));
        run.kept = JSON.parse(text);
        return null;
      },
      /** What the adapter keeps of its site's own answers (`ctx.extension.cache`, ADR-1002 decision 41 as amended 2026-12-27): the last cached goes with the report. */
      async cache(run, m) {
        const text = JSON.stringify(m.value);
        if (text === undefined || text.length > KEPT_CHARS) throw new Refusal('output_invalid', I18n.coded('error_kept_too_large', { most: KEPT_CHARS }));
        run.cached = JSON.parse(text);
        return null;
      },
      async output(run, m) {
        if (!run.manifest.outputs.includes(m.kind) || !Array.isArray(m.items)) {
          throw new Refusal('output_not_declared', I18n.coded('error_output_not_declared', { kind: String(m.kind) }));
        }
        (run.outputs[m.kind] ||= []).push(...m.items);
        return null;
      },
      async file(run, m) {
        const bytes = Uint8Array.from(atob(m.file.bytes), (c) => c.charCodeAt(0));
        const sha256 = await env.sha256(bytes);
        // A file is a download's only when its bytes are a download's this
        // run answered; any other is held to download_bytes, whatever it says
        // it is (ADR-1009).
        if (!(m.file.from === 'download' && run.downloaded.has(sha256))) {
          const declared = capabilities(run).download === true ? capabilities(run).download_bytes : undefined;
          if (!declared) throw new Refusal('capability_missing', I18n.coded('error_needs_download_bytes'));
          if (!declared.media_types.includes(String(m.file.media_type).toLowerCase())) {
            throw new Refusal('output_invalid', I18n.coded('error_media_type', { type: String(m.file.media_type) }));
          }
          if (bytes.length > declared.max_bytes) throw new Refusal('output_invalid', I18n.coded('error_file_too_large'));
        }
        run.fileBytes += bytes.length;
        if (run.fileBytes > FILES_BYTES) throw new Refusal('files_too_large', I18n.coded('error_files_too_large'));
        run.files.push({ id: m.file.id, name: m.file.name, media_type: m.file.media_type, size: bytes.length, sha256, bytes: m.file.bytes });
        return null;
      },
      /**
       * What Il Conto already has of the adapter's stores (`ctx.known`, Il
       * Conto's ADR-1283): only the kinds its manifest declares, from the
       * answer asked before the run (nothing when it wasn't asked or failed).
       */
      async known(run, m) {
        const declared = declaredKnown(run.manifest);
        const asked = Array.isArray(m.kinds) ? m.kinds : [];
        if (asked.length === 0 || asked.some((k) => !declared.includes(k))) throw new Refusal('known_not_declared', I18n.coded('error_known_not_declared'));
        return knownAnswer(run.known, asked);
      },
      /**
       * A PDF this run saved, read as text (`ctx.pdf.read`, runner/pdf.js):
       * no request, only the run's own files. A PDF that doesn't read is
       * answered as the reader's failure, for the adapter to fail that
       * account with: it never fails the run.
       */
      async pdf(run, m) {
        if (!capabilities(run).pdf) throw new Refusal('capability_missing', I18n.coded('error_needs_pdf'));
        if (m.layout !== 'lines' && m.layout !== 'cells') throw new Refusal('pdf_layout_unknown', I18n.coded('error_pdf_layout', { layout: String(m.layout) }));
        const file = run.files.find((f) => f.id === m.file);
        if (file === undefined) throw new Refusal('file_unknown', I18n.coded('error_file_unknown', { file: String(m.file) }));
        return env.readPdf(Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0)), m.layout);
      },
    };

    /** One message of the realm. */
    async function handle(run, message) {
      if (run.ended) return;
      if (message.op === 'progress') {
        run.progress.push(message.progress);
        if (run.onProgress) run.onProgress(message.progress);
        return;
      }
      if (message.op === 'log') {
        run.logs.push(String(message.line));
        // Live in the run's card too, where the person reads it (and copies it).
        if (run.activity) run.activity.log(String(message.line));
        return;
      }
      // The runtime refused a request of the adapter's own (it never left):
      // blocked in the run's domains, as the runtime tells it. Only the
      // runtime knows of it (the background never saw it), and a word of it
      // can only add a blocked domain, never hide a request that went out.
      if (message.op === 'refused') {
        if (run.activity) run.activity.refused(message.host, message.method, env.ms(), { path: message.path, query: message.query }, held(run));
        return;
      }
      // One of the adapter's own requests, for the run's network report
      // (ADR-1037): kept as the background brokered it, the runtime's word
      // only saying which segments held a secret.
      if (message.op === 'requested') {
        if (run.activity) told(run, message);
        return;
      }
      if (message.op === 'done') {
        await finish(run, message.result);
        return;
      }
      // A local adapter's run: the realm holds ctx, the user-script world the code.
      if (message.op === 'ready' && run.kind === 'community') {
        run.relayReady = true;
        beginWorld(run);
        return;
      }
      if (message.op === 'called' && run.worldPort) {
        run.worldPort.postMessage(JSON.stringify(message));
        return;
      }
      const op = Object.prototype.hasOwnProperty.call(OPS, message.op) ? OPS[message.op] : undefined;
      let reply;
      try {
        if (op === undefined) throw new Refusal('op_unknown', I18n.coded('error_op_unknown', { op: String(message.op) }));
        reply = { id: message.id, ok: true, value: await op(run, message) };
      } catch (error) {
        if (error instanceof Refusal && run.refusal === null) run.refusal = kept(error);
        reply = { id: message.id, ok: false, error: { code: error.code || 'failed', message: error.message, ...(typeof error.host === 'string' ? { host: error.host } : {}) } };
      }
      if (!run.ended) run.port.postMessage(JSON.stringify(reply));
    }

    /** Ends `run` with `result`: gives back what it took, in order, then answers its report. */
    async function finish(run, result) {
      if (run.ended) return;
      run.ended = true;
      env.clearTimeout(run.timer);
      // A run that failed with its tab on a host the manifest doesn't declare, or
      // kept from one by the guard: the site sent it there (signed out).
      if (AWAY_OUTCOMES.has(result.outcome) && run.refusal === null && !run.paused) {
        const stopped = run.guard && run.guard.sentAway ? run.guard.sentAway().find((h) => !runtime.hostAllowed(run.manifest.hosts, h)) : undefined;
        const away = (await awayHost(run)) || stopped || null;
        if (away !== null) result = sentAway(away, run.manifest.name);
      }
      // Signed out in the person's own tab only because its page sent nothing: said so, no sign-in to wait for.
      if (run.refusal === null && !run.paused && await sawNoSession(run, result)) result = noSession(run.manifest.name);
      // What the page's own document saw blocked, before the agent goes.
      let page = run.earlier;
      if (run.agentIn) {
        try {
          page = pageHosts(run, await agent(run, 'blocked', {}));
        } catch {
          // A tab that closed has nothing to say.
        }
      }
      while (run.releases.length > 0) {
        try {
          await run.releases.pop()();
        } catch {
          // Each on its own: a closed tab can't end its agent.
        }
      }
      current = null;
      const own = (method, url) => run.asked.has(askedKey(method, url));
      // The page's own files the guard let through aren't blocked (ADR-1002 decision 29).
      const timing = run.guard ? run.guard.split(page) : { blocked: [], files: [] };
      const notice = run.guard ? noticeOf(run.manifest, run.guard.blocked(own), timing.blocked, runtime) : null;
      let refusal = run.refusal;
      if (refusal === null && notice !== null && notice.write) {
        const words = I18n.coded('error_write_blocked', { writes: notice.own.join(', ') });
        refusal = { code: 'write_blocked', message: I18n.word(I18n.BASE, words), ...words };
      }
      const outcome = refusal === null
        ? result
        : { ...result, outcome: 'failed', reason: refusal.code, refusals: [...(result.refusals || []), refusal] };
      // The run's domains, as they ended (the guard's last events are in),
      // with how it ended; kept with its report, for the export to send.
      // A header the adapter asked for never came: which, under which path, and for a required one where the page's requests went, by name and count (decision 30).
      const caught = run.capture ? capture.summaryLine(run.capture.summary(), run.ownTab ? 'own' : run.from === undefined ? 'new' : 'copy') : null;
      if (caught !== null) {
        run.logs.push(caught);
        if (run.activity) run.activity.log(caught);
      }
      let network = null;
      if (run.activity && run.guard) {
        // The requests the runtime never told of, kept as the background sent them.
        for (const b of run.brokered.splice(0)) run.activity.requested(b, held(run));
        run.activity.page(timing.blocked, timing.files);
        run.activity.end(run.paused ? { outcome: 'skipped', reason: 'paused' } : outcome, run.outputs.accounts || []);
        network = run.activity.snapshot();
        env.onActivity(network, true);
      }
      const { outputs, files, progress, logs } = run;
      const report = run.paused
        ? { adapter: run.about, skipped: { reason: 'paused', message: SKIPPED, words: SKIPPED_WORDS }, result: null, outputs: {}, files: [], progress, logs, notice, network }
        : { adapter: run.about, result: outcome, outputs, files, progress, logs, notice, network, ...(run.check || run.synthetic ? { stopped: run.stopped || null } : {}), ...(run.ownTab ? { own_tab: run.tabId } : {}), ...(run.kept === undefined ? {} : { kept: run.kept }), ...(run.cached === undefined ? {} : { cached: run.cached }) };
      if (notice !== null && env.onNotice) env.onNotice(notice, run.about);
      run.resolve(report);
    }

    /** The adapter's start message, once the run is ready and its world connected. */
    function begin(run) {
      if (!run.ready || !run.port || run.begun || run.ended) return;
      run.begun = true;
      const start = { op: 'start', manifest: run.manifest, options: run.options };
      if (run.kind === 'community') start.relay = true;
      else start.file = run.file;
      if (run.recipe !== undefined) start.recipe = run.recipe;
      if (run.clock !== undefined) start.clock = run.clock;
      run.port.postMessage(JSON.stringify(start));
    }

    /** A local adapter's code, to its user-script world, once the realm holds ctx. */
    function beginWorld(run) {
      if (!run.relayReady || !run.worldPort || run.worldBegun || run.ended) return;
      run.worldBegun = true;
      const since = run.options.since;
      run.worldPort.postMessage(JSON.stringify({ op: 'start', manifest: run.manifest, source: run.source, since }));
    }

    /** One message of a local adapter's user-script world: its calls on ctx, its end. */
    function fromWorld(run, message) {
      if (run.ended || !run.port) return;
      if (message.op === 'call' || message.op === 'end') run.port.postMessage(JSON.stringify(message));
    }

    /** Whether a pause holds where `run` would go: the page's host, or one of its hosts. */
    function pausedFor(manifest, host) {
      for (const h of [host, ...hostNames(manifest).map((x) => x.replace(/^\*\./, ''))]) {
        const paused = env.pause.paused(h);
        if (paused !== null) return paused;
      }
      return null;
    }

    /**
     * Holds what `acquire` answers until the run ends (`release` it then),
     * or releases it at once if the run ended meanwhile (a closed tab, the
     * timeout, a pause): a run that ended keeps nothing.
     */
    async function hold(run, acquire, release) {
      const value = await acquire();
      if (run.ended) {
        await release(value);
        throw new Ended();
      }
      run.releases.push(() => release(value));
      return value;
    }

    /** The tabs created during `run` opened from its tab, or from one of them (a popup's popup), as its own. */
    function adopt(run) {
      if (run.tabId === undefined) return;
      for (let more = true; more;) {
        more = false;
        for (const c of run.created) {
          if (!run.opened.includes(c.id) && (c.opener === run.tabId || run.opened.includes(c.opener))) {
            run.opened.push(c.id);
            more = true;
          }
        }
      }
    }

    const alive = (run) => {
      if (run.ended) throw new Ended();
    };

    /**
     * The host `run`'s own tab is on when it is one the manifest doesn't
     * declare (the site sent the tab elsewhere: signed out), else null: no
     * tab yet, a tab gone, or not a web page.
     */
    async function awayHost(run) {
      if (run.tabId === undefined) return null;
      try {
        const url = new URL((await env.tab(run.tabId)).url);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        return runtime.hostAllowed(run.manifest.hosts, url.hostname) ? null : url.hostname;
      } catch {
        return null;
      }
    }

    /**
     * Whether `run`, in the person's own tab, ended signed out only because
     * its page sent nothing the capture saw (ADR-1002 decision 39): a header
     * asked for never came, no request to the capture hosts came from the
     * tab or the site's workers, and the tab isn't on the adapter's sign-in
     * page. The person isn't signed out there: their page sent nothing yet.
     */
    async function sawNoSession(run, result) {
      if (!run.ownTab || result.outcome !== 'signed_out' || !run.capture) return false;
      const seen = run.capture.summary();
      if (seen === null || seen.tab.requests > 0 || seen.workers.requests > 0) return false;
      return !(await onSignIn(run));
    }

    /** Whether `run`'s tab is on its adapter's sign-in page (its `sign_in_url`'s origin, under its path). */
    async function onSignIn(run) {
      const signIn = run.manifest.sign_in_url;
      if (typeof signIn !== 'string') return false;
      try {
        const [at, page] = [new URL((await env.tab(run.tabId)).url), new URL(signIn)];
        return at.origin === page.origin && at.pathname.startsWith(page.pathname);
      } catch {
        return false;
      }
    }

    /** Throws `run`'s end as signed out if its tab is off the manifest's hosts now. */
    async function onHosts(run) {
      const away = await awayHost(run);
      alive(run);
      if (away !== null) throw Object.assign(new Error('sent away'), { away });
    }

    /** Il Conto's answer for `run`'s declared kinds, or null: a run not to Il Conto alone, none declared, or a question that failed. */
    async function knownFor(run) {
      const kinds = declaredKnown(run.manifest);
      if (!run.knows || kinds.length === 0 || !env.known) return null;
      try {
        return knownAnswer(await env.known(run.manifest, kinds), kinds);
      } catch {
        return null;
      }
    }

    async function prepare(run) {
      // A recipe on its synthetic site needs no tab: its every request is answered here.
      if (run.synthetic && run.kind === 'recipe') {
        run.realm = await hold(run, () => env.openRealm(run.id), (realm) => realm.close());
        run.ready = true;
        begin(run);
        return;
      }
      const url = run.from === undefined ? run.url : (await env.tab(run.from)).url;
      alive(run);
      let host;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:') throw new Error('not https');
        host = parsed.hostname;
      } catch {
        throw new Refusal('url_invalid', I18n.coded('error_run_https', { name: run.manifest.name }));
      }
      if (!runtime.hostAllowed(run.manifest.hosts, host)) {
        throw new Refusal('tab_not_on_hosts', I18n.coded('error_tab_not_on_hosts', { host, name: run.manifest.name }));
      }
      // Its third parties (ADR-1002 decision 31): hosts, never a public suffix, a wildcard only over a registrable domain.
      const parties = guard.thirdPartyProblems(run.manifest, (env.guardEnv && env.guardEnv.registrable) || (() => null));
      if (parties.length > 0) throw new Refusal('manifest_invalid', I18n.coded('error_third_parties', { name: run.manifest.name, problems: guard.problemsText(parties) }));
      const origins = hostNames(run.manifest).map(origin);
      if (!(await env.permitted(origins))) {
        throw new Refusal('permission_missing', I18n.coded('error_run_permission', { hosts: hostNames(run.manifest).join(', ') }));
      }
      alive(run);
      // What Il Conto already has of its stores (ADR-1329): asked now, as the guard holds the extension's own requests.
      run.known = await knownFor(run);
      alive(run);
      // The guard first, before the run's tab exists: what the institution's
      // pages start anywhere but the tabs open now is held from the start.
      const open = await env.tabIds();
      alive(run);
      for (const id of open) run.before.add(id);
      if (run.from !== undefined) run.before.add(run.from);
      const first = guard.FIRST_ID + (run.seq % 1000) * guard.RUN_IDS;
      const record = run.activity || undefined;
      run.guard = await hold(run, () => guard.install({ ...env.guardEnv, first, record }, run.manifest, open), (g) => g.remove());
      if (run.activity) run.activity.own(run.guard.ownDomains);
      await hold(run, () => env.quiet(), (restore) => restore());
      // The run's own tab (a copy of the person's, with its session, or a new
      // one at `url`), guarded before it loads anything of the run's; it and
      // the tabs opened from it close when the run ends.
      // Only the tabs the run opened close: never the person's, nor any tab
      // open when it started, whatever the site or the browser says of them.
      const close = (ids) => Promise.all(ids.filter((id) => !run.before.has(id)).map((id) => env.closeTab(id).catch(() => {})));
      const caps = capabilities(run);
      const capturing = () => hold(run, () => capture.start(env.captureEnv, caps.capture_header, run.tabId, new URL(url).origin, run.ownTab ? capture.OWN_TAB_WAIT_MS : capture.WAIT_MS), (c) => c.stop());
      if (run.ownTab) {
        // The person's own tab (its page's memory with it), guarded now and
        // given back when the run ends, open, with the person told meanwhile:
        // the capture listens first, as the person may click once the banner shows.
        run.tabId = run.from;
        await hold(run, () => run.guard.addTab(run.from), () => {});
        if (caps.capture_header) run.capture = await capturing();
        await hold(run, () => env.runBanner(run.from, run.manifest.name).catch(() => {}), () => env.runBanner(run.from, null).catch(() => {}));
      } else {
        await env.ownTab(run.from === undefined ? { url } : run.behind ? { from: run.from, behind: true } : { from: run.from }, async (tabId) => {
          run.tabId = tabId;
          adopt(run);
          run.releases.push(() => close([tabId, ...run.opened]));
          alive(run);
          await run.guard.addTab(tabId);
        });
      }
      alive(run);
      if (caps.capture_header && !run.ownTab) run.capture = await capturing();
      // A local adapter's world (Firefox loads the page again for it), or a
      // fresh load of the page under the capture for captured headers.
      let reloaded = false;
      if (run.kind === 'community') {
        run.world = await hold(run, () => env.userWorld.before(run, { url }), (w) => w.close());
        reloaded = run.world.reloaded;
      }
      // Never in the person's own tab: its page already sends them, and a load would lose what it holds.
      if (caps.capture_header && !reloaded && !run.ownTab) await env.reloadTab(run.tabId);
      alive(run);
      // The site may have sent the tab elsewhere as it loaded (signed out): said so, not tried there.
      await onHosts(run);
      await hold(run, () => env.injectAgent(run.tabId), () => agent(run, 'end', {}));
      run.agentIn = true;
      // What the page's timing lists, every few seconds, for the live domains.
      if (run.activity && env.every) {
        const poll = () => agent(run, 'blocked', {}).then((list) => {
          if (!run.ended && Array.isArray(list)) {
            const timing = run.guard.split(pageHosts(run, list));
            run.activity.page(timing.blocked, timing.files);
          }
        }, () => {});
        await hold(run, async () => env.every(poll, PAGE_POLL_MS), (stop) => stop());
      }
      // The page-world bridge, with a bundled adapter's functions first; none
      // for a local adapter where Chrome runs its page code as a user script.
      const bridged = caps.page_script && !(run.kind === 'community' && env.runInPage);
      run.bridge = bridged ? (run.page ? [run.page] : []) : null;
      await agent(run, 'hello', { nonce: env.nonce(), page: run.bridge });
      alive(run);
      run.realm = await hold(run, () => env.openRealm(run.id), (realm) => realm.close());
      if (run.kind === 'community') {
        await env.userWorld.open(run, run.world);
        alive(run);
      }
      run.ready = true;
      begin(run);
    }

    return {
      /**
       * Runs `request` ({tabId or url, adapter, since, clock, trigger}):
       * answers its report. `tabId` is the person's tab, which the run copies;
       * `url` a page the run opens (a scheduled run). Where the person paused
       * the extension a run by hand is refused; a scheduled one, or one of
       * "Export all" (`trigger`), is reported as skipped. `known` (true for
       * a run whose data goes to Il Conto alone) tells it what Il Conto has.
       */
      async start(request, onProgress) {
        if (current !== null) throw new Refusal('busy', I18n.coded('error_another_running'));
        const resolved = await resolve(request.adapter);
        // A check run reads only (ADR-1180 decision 5).
        if (request.check === true) resolved.manifest = readOnly(resolved.manifest);
        const about = { kind: resolved.kind, id: resolved.manifest.id, version: resolved.manifest.version };
        if (resolved.review !== undefined) about.review = resolved.review;
        await env.pause.ready;
        const where = request.url !== undefined ? String(request.url) : (await env.tab(request.tabId)).url;
        let host = '';
        // The page it starts on (`ctx.extension.startedOn`): its host and path, never its query.
        let startedOn;
        try {
          const at = new URL(where);
          host = at.hostname;
          startedOn = { host, path: at.pathname };
        } catch {
          // Refused below, as a page off the adapter's hosts.
        }
        const paused = pausedFor(resolved.manifest, host);
        if (paused !== null) {
          if ((request.trigger || 'person') === 'person') {
            throw new Refusal('paused', paused.scope === 'everywhere'
              ? I18n.coded('error_paused_everywhere', { name: resolved.manifest.name })
              : I18n.coded('error_paused_on', { site: paused.label, name: resolved.manifest.name }));
          }
          return { adapter: about, skipped: { reason: 'paused', message: SKIPPED, words: SKIPPED_WORDS }, result: null, outputs: {}, files: [], progress: [], logs: [], notice: null };
        }
        if (current !== null) throw new Refusal('busy', I18n.coded('error_another_running'));
        seq += 1;
        const run = {
          id: `run-${seq}-${env.nonce()}`,
          seq,
          from: request.url === undefined ? request.tabId : undefined,
          // A bundled adapter whose site ends its session in a second tab runs in the person's own tab, never closed.
          ownTab: request.url === undefined && resolved.runIn === OWN_TAB && request.check !== true && !request.synthetic,
          // The tabs open when the run started: none of them is ever closed by it.
          before: new Set(),
          // Its copy opens behind the person's tab (a sign-in tab, ADR-1351).
          behind: request.url === undefined && request.behind === true,
          url: request.url === undefined ? undefined : String(request.url),
          host,
          tabId: undefined,
          opened: [],
          // Every tab created while it goes on, with its opener: those opened from its tab, or from one of them, are its own.
          created: [],
          releases: [],
          manifest: resolved.manifest,
          checks: { hosts: resolved.manifest.hosts, writes: runtime.writeRules(resolved.manifest) },
          kind: resolved.kind,
          file: resolved.file,
          source: resolved.source,
          page: resolved.page,
          recipe: resolved.recipe,
          about,
          // What its Il Conto takes that the adapter reads more for (`ctx.extension.takes`, ADR-1002 decision 41): capability names only.
          options: { ...(request.since === undefined ? {} : { since: request.since }), ...(request.kept === undefined ? {} : { kept: request.kept }), ...(request.cached === undefined ? {} : { cached: request.cached }), ...(Array.isArray(request.takes) ? { takes: request.takes.filter((c) => typeof c === 'string') } : {}), ...(startedOn === undefined ? {} : { startedOn }) },
          // Told what Il Conto has (ADR-1329): a run whose data goes to Il Conto alone.
          knows: request.known === true,
          known: null,
          clock: request.clock,
          outputs: {},
          files: [],
          fileBytes: 0,
          downloaded: new Set(),
          // The adapter's requests the background sent, until the runtime tells which segments to withhold.
          brokered: [],
          // Every request the background sent for the adapter (method and URL), so a blocked one is known as its own.
          asked: new Set(),
          // What the documents the run's tab left sent requests to (ADR-1228).
          earlier: [],
          bridge: null,
          // In the person's own tab: the captured headers waiting now, and the late step (`late`).
          waits: 0,
          late: false,
          progress: [],
          logs: [],
          refusal: null,
          ended: false,
          paused: false,
          check: request.check === true,
          synthetic: request.synthetic || null,
          stopped: null,
          onProgress,
        };
        // The run's domains, kept live while it goes on (once its guard is on).
        run.activity = env.activity && env.onActivity
          ? env.activity.createRecorder(resolved.manifest, about, {
            now: env.ms,
            onChange: () => env.onActivity(run.activity.snapshot(), false),
            knownNote: (host) => runtime.knownNote(resolved.manifest, host),
            // A blocked write's path segment holding a header the run captured is withheld.
            held: (text) => held(run)(text),
          })
          : null;
        current = run;
        const report = new Promise((done) => {
          run.resolve = done;
        });
        run.timer = env.setTimeout(() => finish(run, failedRun('timeout')), RUN_MS);
        // The report comes when the run ends, even one that ends while it
        // starts and is still waiting for a step.
        prepare(run).catch(async (error) => {
          if (error instanceof Ended) return undefined;
          // A step that failed because the site sent the tab elsewhere (the browser's "Cannot access contents of url"): signed out.
          const away = error.away !== undefined ? error.away : await awayHost(run);
          if (away !== null) return finish(run, sentAway(away, run.manifest.name));
          if (error instanceof Refusal || error.code === 'privacy_locked') run.refusal = kept(error);
          return finish(run, aborted(error) ? failedRun(ABORTED, ABORTED_WORDS) : failedRun(error.message, error.word ? I18n.coded(error.word, error.params) : undefined));
        });
        return report;
      },

      /**
       * A world connected: the realm page (`realm.html?run=<id>`) that runs
       * the adapter (a local adapter's ctx), or a local adapter's user-script
       * world (`ilconto-user-world:<id>`, from the run's tab), where its code
       * runs. Each once; JSON text both ways (runner/realm.js).
       */
      connect(port, from) {
        const run = current;
        const realm = run !== null && !run.ended && !run.port && port.name === 'ilconto-realm'
          && String(from.url).endsWith(`realm.html?run=${run.id}`);
        const world = run !== null && !run.ended && !run.worldPort && run.kind === 'community'
          && port.name === `ilconto-user-world:${run.id}` && from.tabId === run.tabId && from.frameId === 0;
        if (!realm && !world) {
          port.disconnect();
          return;
        }
        const receive = (deliver) => (text) => {
          let message;
          try {
            message = JSON.parse(text);
          } catch {
            return;
          }
          deliver(message);
        };
        if (realm) {
          run.port = port;
          port.onMessage.addListener(receive((message) => handle(run, message)));
          port.onDisconnect.addListener(() => finish(run, failedRun('the adapter\'s realm closed')));
          begin(run);
          return;
        }
        run.worldPort = port;
        // Firefox's script was registered for the page's origin: it goes as
        // soon as the run's tab has it, so no other tab gets it.
        if (run.world && run.world.connected) run.world.connected().catch(() => {});
        port.onMessage.addListener(receive((message) => fromWorld(run, message)));
        port.onDisconnect.addListener(() => {
          if (!run.ended && run.port) run.port.postMessage(JSON.stringify({ op: 'end', error: "the adapter's user script stopped" }));
        });
        beginWorld(run);
      },

      /** A tab closed: the run's own ends the run. */
      tabClosed(tabId) {
        if (current !== null && current.tabId === tabId && !current.ended) finish(current, failedRun('the tab closed'));
      },

      /**
       * A tab opened: one opened from the run's tab closes with it (the
       * guard's initiator rules hold it meanwhile).
       */
      tabOpened(tab) {
        const run = current;
        // In the person's own tab, what they open from it is theirs: held by the guard's initiator rules, never closed.
        if (run === null || run.ended || run.ownTab) return;
        // Kept from the run's start: the copy's page may open one as it first loads, before its id is known.
        run.created.push({ id: tab.id, opener: tab.openerTabId });
        adopt(run);
      },

      /** The person paused or resumed: a run where a pause now holds stops at once. */
      pauseChanged() {
        const run = current;
        if (run === null || run.ended || pausedFor(run.manifest, run.host) === null) return;
        run.paused = true;
        finish(run, failedRun('paused'));
      },

      get current() {
        return current;
      },
    };
  }

  return { KEPT_CHARS, KNOWN_LIMITS, COPY, OWN_TAB, OWN_TAB_LATE_MS, COUNTDOWN_MS, declaredKnown, knownAnswer, RUN_MS, FILES_BYTES, BLOCK_WAIT_MS, PAGE_POLL_MS, RECIPE_FILE, SKIPPED, ABORTED, KNOWN_WRITES, PAGE_WRITES, FAILED_IN_PAGE, writeText, aborted, Refusal, Ended, failedRun, sentAway, noSession, noticeOf, bodyOf, hostNames, createRunner };
});
