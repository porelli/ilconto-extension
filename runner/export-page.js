// Il Conto extension: the sources' engine, under the side panel and the
// Settings page (ADR-1005, ADR-1041; the redesign of 2026-12-19, step 5).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One engine, two pages: each part works where the page has its elements.
//
// The Settings page (runner/settings.html) has the person's setup: Your Il
// Conto (the device grant: a code to approve on the instance's own page,
// runner/ilconto.js, then "Connected to <address>" with this browser's name
// and Disconnect), Sources (each source with its start page and when it
// last reached each destination, "Export everything again" (ADR-1052),
// confirmed first, "Remove" with an Undo, "Select" for "Remove N sources"
// with one Undo, then "Add sources" (ADR-1350): every adapter not yet a
// source, those the person's Il Conto or this browser says they use ticked
// (a tab open on its site in this window, an account with it in Il Conto,
// receipts from its stores, a run here), each with its start page and its
// first export from the day after the last Il Conto has, then "Add N
// sources"; another first day under "Change the start"), and Updating
// (where Export all sends: "To Il Conto" and "Save files", the shared
// pages' outputsChoice, kept for every page of the extension).
//
// The side panel (sidepanel/panel.html, its home and screens drawn by
// runner/panel-sources.js) runs the exports: "Export all" over every source
// (ADR-1005), a source's own, followed to their end (every view open follows
// an export started in any of them); how many may ask the person to sign in,
// said before it starts (ADR-1351); Stop; and under a source's result what
// only the extension has (`resultExtra`: what Il Conto did with it, why it
// wasn't sent, Review in Il Conto, Report, Export again, Send again, Save
// files; for a site that changed, the ways on its adapter really has, the
// usability review of 2026-12-17, S11). The files are saved from the page
// that started the export (the background has no downloads of its own),
// each asked for in parts.
//
// Each page has one status region (the redesign's constraints): what the
// person's last step did or why it failed, with its Undo where it has one.
// The side panel routes it to the screen shown (`setStatus`); the Settings
// page has its own `#be-status`. Above everything, when the background runs
// another build than the page's, "Reload the extension" (ADR-1002,
// amendment of 2026-11-29). The words are the extension's tables'
// (runner/i18n.js), in the page's language.
(function (root, factory) {
  // runner/stale-ui.js, runner/add-sources-ui.js and runner/live-line.js load before it, as runner/i18n.js does.
  const api = factory(root.IlContoI18n, root.IlContoStaleUi, root.IlContoAddSources, root.IlContoLiveLine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n, Stale, AddSources, LiveLine) => {
  'use strict';

  /** How often the page asks how the export goes. */
  const FOLLOW_MS = 700;
  /** How long a running source goes without news before its screen says it may need the person in its tab (runner/live-line.js). */
  const { QUIET_MS } = LiveLine;
  /** Export all's choice of where it sends, one for every page of the extension (the usability review of 2026-12-11). */
  const OUTPUTS_KEY = 'ilconto.outputs';
  /** Why "Add sources" ticks an adapter (ADR-1350), its words' key (runner/add-sources-ui.js). */
  const { WHY } = AddSources;
  /** The outputs a run's count of rows adds up, and the shared progress model's input (runner/live-line.js). */
  const { ROWS, rowsOf, progressInput } = LiveLine;
  /**
   * Where Export all sends while the person chose nothing: To Il Conto alone (the user's
   * decision of 2026-12-23, ADR-1005 decision 14), files only while not connected, the one
   * place there is then.
   */
  const DEFAULT_OUTPUTS = { ilconto: true, files: false };

  /** The words of a language (`t`), English when none is given. */
  const english = () => I18n.words(I18n.BASE);

  /** The outcomes of a run that read: one shown beside "Not exported yet" would contradict it (the operator's nit of 2026-12-25). */
  const READ_OUTCOMES = new Set(['complete', 'partial']);

  /**
   * When a source last reached each destination, said plainly. Reaching
   * none, it agrees with its last run shown beside it (`run`, {outcome}):
   * after "Export everything again" (`again`) its whole history goes on its
   * next export; after a run that read, that run was read but not sent or
   * saved; only before any run is it "Not exported yet".
   */
  function lastText(last, t = english(), { run = null, again = false } = {}) {
    const ilconto = last.ilconto ? last.ilconto.slice(0, 10) : null;
    const files = last.files ? last.files.slice(0, 10) : null;
    if (ilconto && files) return t('sources_last_both', { ilconto, files });
    if (ilconto) return t('sources_last_ilconto', { date: ilconto });
    if (files) return t('sources_last_files', { date: files });
    if (again) return t('sources_last_again');
    return run !== null && READ_OUTCOMES.has(run.outcome) ? t('sources_last_unsent') : t('sources_last_none');
  }

  /** What "Export everything again" does to a source, said before the person confirms it (ADR-1052). */
  function againText(name, t = english()) {
    // Everything the site gives, the first day the person chose aside (ADR-1052, amended 2026-12-21).
    return t('sources_again_all', { name });
  }

  /** Where Export all sends (`kept`, the person's last choice, or null), To Il Conto only while `connected`: files when nothing else. */
  function outputsOf(kept, connected) {
    const chosen = kept === null ? DEFAULT_OUTPUTS : kept;
    const ilconto = connected && chosen.ilconto === true;
    return { ilconto, files: chosen.files === true || !ilconto };
  }

  /**
   * The engine over `doc`, talking to the background through `api`; `env`
   * is { setTimeout, Blob, createObjectURL, revokeObjectURL, baseUrl,
   * originPattern, pages (vendor/ilconto/source-pages.js), pagesUi
   * (runner/source-pages-ui.js), outputs ({get, set, onChange}), buildId()
   * (the page's build's id, or null), language() (the extension's words':
   * the browser's by default), now() }.
   */
  function createPage(doc, api, env) {
    const outputs = env.outputs || { get: () => null, set: () => {} };
    /** Now (ms): the year a day is said with, when it isn't this one's. */
    const now = env.now || Date.now;
    const { pages, pagesUi } = env;
    const $ = (id) => doc.getElementById(id);
    /** Whether the page has element `id` (each part works where its page has it). */
    const has = (id) => Boolean($(id));
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      // The background's error: its code, and its words' key and values for this page to word.
      if (!answer || !answer.error) throw I18n.fail('no_answer', 'sources_no_answer');
      throw Object.assign(new Error(answer.error.message), { code: answer.error.code, word: answer.error.word, params: answer.error.params });
    };
    const el = (tag, props = {}, ...kids) => {
      const node = Object.assign(doc.createElement(tag), props);
      if (kids.length > 0) node.replaceChildren(...kids);
      return node;
    };
    const button = (text, onClick, className = 'be-link') => {
      const b = el('button', { type: 'button', className, textContent: text });
      b.addEventListener('click', onClick);
      return b;
    };
    const language = () => pagesUi.languageOf();
    const words = () => I18n.words(env.language ? env.language() : I18n.here());
    /** `node` says the words of `key`, in their language. */
    const inWords = (node, key) => {
      node.setAttribute('lang', words().langOf(key));
      return node;
    };
    /** Whether this page runs and follows exports (the side panel), or only sets things up (the Settings page). */
    const exports = has('be-export-all');
    let server = { connected: false, url: null, pending: null };
    /** "Add sources" (ADR-1350): the adapters offered, as last asked, in its checklist (runner/add-sources-ui.js). */
    let choices = [];
    let list = null;
    const checklist = () => (list ||= AddSources.checklist(doc, { $, el, button, words, inWords, onStop: guarded(stopSuggesting), onAgain: guarded((c) => suggestAgain(c, true)), now }));
    /** The sources ticked in the list, for "Remove N sources" (ADR-1350). */
    const picked = new Set();
    const saved = new Set();
    let following = false;
    /**
     * The exports this page started (their `started_at`, from the
     * background's answer), and those it only heard of from elsewhere (the
     * popup, another window's panel): it follows both, but saves files by
     * itself only of its own or one going on when it opened, never one the
     * person started in another view (a sidebar in another window would
     * download them unasked).
     */
    const mine = new Set();
    const heard = new Set();
    /** Whether export `state` is this page's own, or was going on when it opened (not one started in another view). */
    const ours = (state) => mine.has(state.started_at) || !heard.has(state.started_at);
    /** Asks the background to start an export (`message`), kept as this page's own. */
    const start = async (message) => {
      const started = await ask(message);
      if (started && typeof started.started_at === 'string') mine.add(started.started_at);
      return started;
    };
    /** The sources listed. */
    let listed = [];
    /** Called with where getting started stands each time it may have changed (the side panel's chip and screens). */
    const changed = [];
    /** Where the export shown sent (its destinations), for its lines' "Export again". */
    let sentTo;
    /** Whether an export goes on, as last followed. */
    let busy = false;
    /** Who is told of each export state drawn (`state`) and each list of sources (`sources`): the side panel's screens. */
    const watchers = { state: [], sources: [] };
    /** Whether the person pressed Stop on the export followed (ADR-1351). */
    let stopping = false;
    /** Where the page's one status region is, when the page routes it (the side panel: the screen shown). */
    let statusTo = null;

    /**
     * The page's one status region says `text` (in `lang`), as an error or
     * not, with `action` after it (an Undo); '' clears it. Routed where the
     * page says (`setStatus`), else its `#be-status`.
     */
    function tell(text, { lang = words().lang, error = false, action = null } = {}) {
      if (statusTo !== null) {
        statusTo({ text, lang, error, action });
        return;
      }
      const node = $('be-status');
      if (!node) return;
      node.replaceChildren(...(text ? [el('span', { textContent: action ? `${text} ` : text, lang })] : []), ...(action ? [action] : []));
      node.className = error && text ? 'be-status error' : 'be-status';
    }
    /** What failed, said in the status region ('' clears it). */
    const said = (text) => tell(text, { error: text !== '' });
    /** The words of `key` (with `params`) said in the status region, in their language, with `action` after them. */
    const sayKey = (key, params, action = null) => tell(words()(key, params), { lang: words().langOf(key), action });

    /** Runs `fn`, saying its error instead of throwing. */
    const guarded = (fn) => async (...args) => {
      try {
        said('');
        return await fn(...args);
      } catch (error) {
        said(words().word(error));
        return undefined;
      }
    };

    /**
     * Whether the background runs this page's build: its id (`env.buildId()`,
     * the page's build-info.json; none in a page not built) against the one
     * the background says (runner/stale-ui.js). When they differ, "Reload
     * the extension".
     */
    const stale = Stale.createStale(doc, api, { buildId: env.buildId, words });
    const checkBuild = () => stale.check();

    /** Your Il Conto (the Settings page): what it is connected to and as which browser, the code waiting, the field and Connect. */
    function renderConnection() {
      const { connected, url, pending } = server;
      const t = words();
      let key = 'sources_not_connected';
      if (pending !== null) key = 'sources_waiting';
      else if (connected) key = 'sources_connected';
      $('be-ic-state').textContent = t(key, { url });
      inWords($('be-ic-state'), key);
      const named = connected && typeof server.installation_name === 'string';
      $('be-ic-name').hidden = !named;
      $('be-ic-name').textContent = named ? t('settings_browser_name', { name: server.installation_name }) : '';
      inWords($('be-ic-name'), 'settings_browser_name');
      $('be-ic-connect').hidden = connected || pending !== null;
      $('be-ic-pending').hidden = pending === null;
      $('be-ic-code').textContent = pending === null ? '' : pending.user_code;
      $('be-ic-disconnect').hidden = !connected;
      if (url && !$('be-ic-url').value) $('be-ic-url').value = url;
      renderWill();
    }

    function renderServer() {
      if (has('be-ic')) renderConnection();
      if (has('be-to-ilconto')) {
        const box = $('be-to-ilconto');
        box.disabled = !server.connected;
        // Off: the hint says why, and where it is turned on.
        const hint = $('be-to-ilconto-hint');
        hint.textContent = server.connected ? pages.say(language(), 'outputsChoice.ilcontoHint') : words()('sources_connect_first');
        hint.setAttribute('lang', server.connected ? language() : words().langOf('sources_connect_first'));
      }
      applyOutputs();
      // Told once the boxes say where things go (the side panel's screens say it too).
      renderSteps();
    }

    /** Where Export all sends now (To Il Conto only while connected; files when nothing else). */
    const chosen = () => outputsOf(outputs.get(), server.connected === true);

    /**
     * Where Export all sends, as last chosen on any page of the extension:
     * the Settings page's two boxes, the side panel's line under Export all.
     */
    function applyOutputs() {
      const to = chosen();
      if (has('be-to-files')) {
        $('be-to-files').checked = to.files;
        $('be-to-ilconto').checked = to.ilconto;
      }
      if (has('be-ex-goes')) {
        const key = to.ilconto && to.files ? 'home_goes_both' : to.ilconto ? 'home_goes_ilconto' : 'home_goes_files';
        $('be-ex-goes').textContent = words()(key);
        inWords($('be-ex-goes'), key);
      }
    }

    /** The Settings page's choice kept, for the next time and the other pages: only while connected (files alone are no choice before). */
    function keepOutputs() {
      if (server.connected === true) outputs.set({ ilconto: $('be-to-ilconto').checked, files: $('be-to-files').checked });
      applyOutputs();
      renderSteps();
    }

    async function loadServer() {
      server = await ask({ action: 'ilconto-state' });
      renderServer();
      return server;
    }

    /** Whether a sign-in waits for the person's approval, followed here. */
    let connecting = false;

    /** Asks the background whether the person approved; again after the interval it says while not. Connected: To Il Conto chosen, and said. */
    async function follow() {
      if (!connecting) return 'stopped';
      let answer;
      try {
        answer = await ask({ action: 'ilconto-poll' });
      } catch (error) {
        connecting = false;
        await loadServer();
        throw error;
      }
      if (answer.status === 'connected') {
        connecting = false;
        // To Il Conto alone (ADR-1005 decision 14): files while not connected were where it went
        // for want of anything else, not a choice, so Export all needs no trip to Settings ›
        // Updating after connecting. A choice made while connected before (To Il Conto in it)
        // stays as it was.
        const kept = outputs.get();
        if (kept === null || kept.ilconto !== true) outputs.set({ ...DEFAULT_OUTPUTS });
        await loadServer();
        sayKey('sources_connected_short', { url: server.url });
        return 'connected';
      }
      env.setTimeout(guarded(follow), answer.interval * 1000);
      return 'pending';
    }

    /**
     * The address Connect will use, said under the field while what was
     * typed isn't it already (a bare host taken as https, a trailing slash
     * dropped); nothing while it isn't an address yet.
     */
    function renderWill() {
      const typed = $('be-ic-url').value.trim();
      let base = null;
      try {
        base = env.baseUrl(typed);
      } catch {
        base = null;
      }
      const will = $('be-ic-will');
      will.hidden = base === null || base === typed;
      will.textContent = will.hidden ? '' : words()('sources_will_use', { url: base });
      inWords(will, 'sources_will_use');
    }

    /** Connect: the browser's permission for the instance first (it needs this click), then the code. */
    async function connect() {
      const base = env.baseUrl($('be-ic-url').value);
      const granted = await api.permissions.request({ origins: [env.originPattern(base)] });
      if (!granted) throw I18n.fail('permission', 'sources_permission', { origin: new URL(base).origin });
      const pending = await ask({ action: 'ilconto-connect', url: base });
      server = { ...server, url: base, pending };
      renderServer();
      await openApproval();
      connecting = true;
      env.setTimeout(guarded(follow), pending.interval * 1000);
    }

    /** The instance's approval page, with the code filled in. */
    async function openApproval() {
      if (server.pending) await api.tabs.create({ url: server.pending.verification_uri_complete });
    }

    async function disconnect() {
      connecting = false;
      await ask({ action: 'ilconto-disconnect' });
      await loadServer();
    }

    /** Source `s`'s Details page (its adapter's, runner/adapter-details.html), else the adapters page. */
    function openDetails(s) {
      const page = s.adapter_id ? `runner/adapter-details.html?id=${encodeURIComponent(s.adapter_id)}` : 'runner/adapters.html';
      return api.tabs.create({ url: api.runtime.getURL(page) });
    }

    /**
     * Source `s` on the Settings page: its name with "Select" (for "Remove N
     * sources"), its start page and when it last reached each destination,
     * where a store's first export starts, what waits to be sent, then
     * "Export everything again" and "Remove <name>".
     */
    function manageItem(s) {
      const t = words();
      // Ticked for "Remove N sources": its box named for the source, its visible word beside it (WCAG 2.5.3).
      const pick = el('input', { type: 'checkbox', checked: picked.has(s.key) });
      pick.setAttribute('aria-label', t('sources_pick_label', { name: s.name }));
      pick.addEventListener('change', () => {
        if (pick.checked) picked.add(s.key);
        else picked.delete(s.key);
        renderBulk();
      });
      const head = el('div', { className: 'be-manage-head' },
        el('span', { className: 'be-adapter-name', textContent: s.name }),
        inWords(el('label', { className: 'be-source-pick' }, pick, el('span', { textContent: t('sources_pick') })), 'sources_pick'));
      const where = inWords(el('p', { className: 'be-adapter-meta be-source-extra', textContent: t('settings_source_page', { url: s.url }) }), 'settings_source_page');
      const last = inWords(el('p', { className: 'be-adapter-meta', textContent: lastText(s.last, t, { run: s.row.last_run, again: s.again === true }) }), 'sources_last_none');
      // Before its first export to Il Conto, a store's says where it starts (the operator's finding of 2026-12-19).
      const start = AddSources.startText(s.start, s.name, t, now());
      const first = start === null ? [] : [inWords(el('p', { className: 'be-adapter-meta be-source-start', textContent: start[0] }), start[1])];
      const unsent = s.unsent ? [unsentNote(s.unsent)] : [];
      const again = inWords(button(t('sources_again_button', { name: s.name }), guarded(() => askAgain(s)), 'be-action-btn secondary'), 'sources_again_button');
      const gone = inWords(button(t('screen_remove', { name: s.name }), guarded(() => remove(s)), 'be-action-btn be-destructive'), 'screen_remove');
      const item = el('li', { className: 'be-adapter-item be-manage-item' }, head, where, last, ...first, ...unsent, el('div', { className: 'be-manage-actions' }, again, gone));
      item.setAttribute('data-key', s.key);
      return item;
    }

    /** What the list was last drawn from: the same sources aren't drawn again (a button keeps its focus). */
    let sourcesFrom = null;

    /** The sources as listed: the same sources aren't drawn again. */
    function renderSources(sources) {
      const from = JSON.stringify(sources);
      if (from === sourcesFrom) return;
      sourcesFrom = from;
      listed = sources;
      for (const key of [...picked]) if (!sources.some((s) => s.key === key)) picked.delete(key);
      if (has('be-src-list')) {
        $('be-src-empty').hidden = sources.length > 0;
        $('be-src-list').replaceChildren(...sources.map(manageItem));
        renderBulk();
      }
      renderSteps();
      for (const fn of watchers.sources) fn(sources);
    }

    /** Getting started's steps, in their order, and each one's buttons on the pages: the next one undone is a page's one primary. */
    const STEPS = [['connect', ['be-ic-go']], ['add', ['be-src-add', 'be-home-add']], ['update', ['be-export-all']]];

    /**
     * Where getting started stands (the usability review of 2026-12-11):
     * connected, a source added, one updated (sent to Il Conto or saved as
     * files); `sources`, how many.
     */
    function steps() {
      return {
        connect: server.connected === true,
        add: listed.length > 0,
        update: listed.some((s) => Boolean(s.last && (s.last.ilconto || s.last.files))),
        sources: listed.length,
      };
    }

    /**
     * Getting started's card, where the page has one (the side panel's):
     * each step ticked once done, the card gone once all are. And one
     * primary action on each page: Export all once there is a source (it
     * can save files unconnected), else Connect until connected (where the
     * page has it), then Add sources.
     */
    function renderSteps() {
      const now = steps();
      const card = $('be-setup');
      if (card) {
        card.hidden = now.connect && now.add && now.update;
        for (const [step] of STEPS) {
          const item = $(`be-setup-${step}`);
          item.className = `be-setup-step${now[step] ? ' be-done' : ''}`;
          item.setAttribute('data-done', String(now[step]));
          // Done said in words too, not by the tick alone.
          const go = item.children[0];
          go.setAttribute('aria-label', now[step] ? `${go.textContent} (${words()('panel_setup_done')})` : go.textContent);
        }
      }
      let next = 'update';
      if (!now.add) next = now.connect || !has('be-ic-go') ? 'add' : 'connect';
      for (const [step, ids] of STEPS) {
        for (const id of ids) if (has(id)) $(id).className = `be-action-btn ${step === next ? 'primary' : 'secondary'}`;
      }
      for (const fn of changed) fn(now);
      return now;
    }

    /** "Remove N sources", shown while some are ticked. */
    function renderBulk() {
      const n = picked.size;
      $('be-src-bulk').hidden = n === 0;
      $('be-src-remove-picked').textContent = words().plural('sources_remove_n', n);
      inWords($('be-src-remove-picked'), 'sources_remove_n_other');
    }

    /** The window this page is in, for the tabs open in it (none where the browser has no windows). */
    async function windowId() {
      return api.windows ? (await api.windows.getCurrent()).id : undefined;
    }

    /**
     * The adapters offered, each with why it is ticked: asked only while
     * "Add sources" is open (opening it asks), so a closed checklist asks
     * nothing, of the background or Il Conto.
     */
    async function loadChoices() {
      if ($('be-add').open !== true) return choices;
      choices = await ask({ action: 'export-choices', suggest: true, windowId: await windowId() });
      checklist().set(choices);
      return choices;
    }

    /** Whether the sources were asked for once: with none then, "Add sources" opens by itself. */
    let first = true;

    /**
     * The sources, and (where the page adds them, while "Add sources" is
     * open) the adapters offered again. `suggest` false keeps an open
     * "Add sources" as it is rather than asking Il Conto again: the end of
     * an export started in another view, which each open page follows (Il
     * Conto is asked by the page that started it).
     */
    async function loadSources(suggest = true) {
      const sources = await ask({ action: 'export-sources' });
      if (has('be-add')) {
        if (first && sources.length === 0) $('be-add').open = true;
        if (suggest) await loadChoices();
      }
      first = false;
      renderSources(sources);
      if (has('be-ex-ask')) await loadSignIns(sources);
      return sources;
    }

    /**
     * Under Export all, how many of the sources may ask the person to sign
     * in (ADR-1351): they go first. Said only while nothing runs; a
     * background that can't tell says nothing.
     */
    async function loadSignIns(sources) {
      const note = $('be-ex-ask');
      let asks = { asks: 0, of: 0 };
      try {
        if (sources.length > 0 && !busy) asks = await ask({ action: 'export-sign-ins' });
      } catch {
        // Nothing said.
      }
      note.hidden = asks.asks === 0;
      note.textContent = asks.asks === 0 ? '' : words().plural('sources_sign_ins', asks.asks, { total: asks.of });
      note.setAttribute('lang', words().langOf('sources_sign_ins_other'));
    }

    /** "Stop": nothing more starts; what runs ends first (ADR-1351). */
    async function stopAll() {
      await ask({ action: 'export-stop' });
      stopping = true;
      sayKey('sources_stopping');
    }

    /**
     * "Add N sources": each ticked row as a source on its page, its first
     * export from the day under "Change the start" if one is set (the
     * person's own bound), else where Il Conto says when it runs (the day
     * after the last it has of its accounts, asked then: never kept here,
     * as it goes stale); said once they are in. Those added before a refused one stay,
     * said with the refusal after them (the page's one status region).
     */
    async function addSource() {
      const t = words();
      const from = $('be-src-from').value;
      let added = 0;
      let refused = null;
      for (const c of checklist().chosen()) {
        try {
          await ask({ action: 'export-source-add', adapter: { kind: c.kind, id: c.id }, url: checklist().pageOf(c), from: from || '' });
        } catch (error) {
          refused = error;
          break;
        }
        checklist().forget(c);
        added += 1;
      }
      if (added === 0 && refused !== null) throw refused;
      if (added === 0) return;
      $('be-src-from').value = '';
      await loadSources();
      const done = t.plural('sources_added_n', added);
      tell(refused === null ? done : `${done} ${t.word(refused)}`, { lang: t.langOf('sources_added_n_other'), error: refused !== null });
    }

    /** "Change the start": the first day's field, shown or folded. */
    function changeStart() {
      const box = $('be-add-from-box');
      box.hidden = !box.hidden;
      $('be-add-start').setAttribute('aria-expanded', String(!box.hidden));
      if (!box.hidden) $('be-src-from').focus();
    }

    /** The source "Export everything again" waits to be confirmed for. */
    let again = null;

    /** "Export everything again": what it does, said, for the person to confirm. */
    function askAgain(source) {
      again = source.key;
      $('be-again-text').textContent = againText(source.name, words());
      inWords($('be-again-text'), 'sources_again_all');
      $('be-again').hidden = false;
      $('be-again-yes').focus();
    }

    function closeAgain() {
      again = null;
      $('be-again').hidden = true;
    }

    /** Confirmed: the source's last exports forgotten. */
    async function confirmAgain() {
      const key = again;
      closeAgain();
      const source = await ask({ action: 'export-source-again', key });
      await loadSources();
      sayKey('sources_again_done', { name: source.name });
    }

    /**
     * "Stop suggesting this" (Il Conto's ADR-1353): adapter `c` leaves
     * "Yours" and is ticked by nothing, said with an Undo, the way back Il
     * Conto keeps. It removes no source and nothing imported.
     */
    async function stopSuggesting(c) {
      await ask({ action: 'export-adapter-stop', id: c.id });
      await loadChoices();
      const t = words();
      const undo = inWords(button(t('sources_add_stop_undo', { name: c.name }), guarded(() => suggestAgain(c, false))), 'sources_add_stop_undo');
      sayKey('sources_add_stopped_done', { name: c.name }, undo);
      undo.focus();
    }

    /** "Suggest again" (`say`: said so), and the stop's Undo: adapter `c` back in "Yours". */
    async function suggestAgain(c, say) {
      await ask({ action: 'export-adapter-again', id: c.id });
      await loadChoices();
      if (say) sayKey('sources_add_again_done', { name: c.name });
    }

    /** Removes source `s`, saying so with an Undo that puts it back as it was. */
    async function remove(s) {
      await ask({ action: 'export-source-remove', key: s.key });
      picked.delete(s.key);
      await loadSources();
      const t = words();
      const undo = inWords(button(t('sources_undo', { name: s.name }), guarded(() => restore(s))), 'sources_undo');
      sayKey('sources_removed', { name: s.name }, undo);
      undo.focus();
    }

    /** Undo: source `s` back, its page, first day and last exports as they were. */
    async function restore(s) {
      await ask({ action: 'export-source-restore', key: s.key });
      await loadSources();
    }

    /** "Remove N sources": every ticked one, in the list's order, said with one Undo that puts them all back (ADR-1350). */
    async function removePicked() {
      const gone = listed.filter((s) => picked.has(s.key));
      for (const s of gone) {
        await ask({ action: 'export-source-remove', key: s.key });
        picked.delete(s.key);
      }
      await loadSources();
      const t = words();
      const undo = inWords(button(t.plural('sources_undo_n', gone.length), guarded(() => restoreAll(gone))), 'sources_undo_n_other');
      tell(t.plural('sources_removed_n', gone.length), { lang: t.langOf('sources_removed_n_other'), action: undo });
      undo.focus();
    }

    /** Undo of "Remove N sources": each back in its place, the last removed first. */
    async function restoreAll(gone) {
      for (const s of [...gone].reverse()) await ask({ action: 'export-source-restore', key: s.key });
      await loadSources();
    }

    /** The sources that had ended when the list was last read again. */
    let endedFrom = null;

    /**
     * While an export goes on: a source that ended has its last run and
     * exports read again, as the background wrote them, so its line says
     * one thing (the usability review of 2026-12-17, S13).
     */
    async function followSources(state) {
      busy = state.running === true;
      const over = state.running ? JSON.stringify(state.results.filter((r) => !TO_GO.includes(r.status)).map((r) => [r.key, r.status])) : null;
      if (over !== null && over !== endedFrom) {
        endedFrom = over;
        renderSources(await ask({ action: 'export-sources' }));
      }
      if (over === null) endedFrom = null;
    }

    /** That what a run read (`unsent`, the background's) waits in this browser to be sent, from when. */
    function unsentNote(unsent) {
      const t = words();
      return inWords(el('div', { className: 'be-adapter-meta be-unsent', textContent: t('sources_unsent', { day: AddSources.dayText(String(unsent.at).slice(0, 10), t.lang, now()) }) }), 'sources_unsent');
    }

    /** "Send again" of source `s` (a source, or an export's line: its `key` and `name`): what its run read, sent without reading the site again. */
    function sendAgainButton(s) {
      return inWords(button(words()('sources_send_again', { name: s.name }), guarded(() => sendAgain(s.key)), 'be-action-btn secondary be-send-again'), 'sources_send_again');
    }

    /** Sends what source `key`'s run read and Il Conto didn't take, followed as any export is. */
    async function sendAgain(key) {
      await start({ action: 'export-send-again', key });
      await trackFresh();
    }

    /**
     * What the extension adds under a source's result line: what to do
     * next, as buttons on one row, and folded under "Details" what the
     * shared line doesn't say (the accounts not read, what to do), what Il
     * Conto did or why it wasn't sent, and the run's notice. An error stays
     * in sight.
     */
    function resultExtra(r) {
      const more = [];
      const shown = [];
      const actions = [];
      const lines = more;
      // The background's lines are coded (runner/i18n.js): worded here, in the page's language.
      const coded = (value) => words().word(value);
      // A run the extension stopped: what happened, in sight, with "Report it" (its blocked hosts stay below, under Details).
      const stopped = r.status === 'failed' && typeof r.stopped === 'string';
      // A partial run: "Done, except: <account>: <what to do>", in sight too (the user's retest of
      // 2026-12-19 read a partial run as done, the missing card only guessed).
      const partial = r.status === 'partial';
      if (r.detail) (stopped || partial ? shown : lines).push(el('div', { className: stopped ? 'be-adapter-meta be-error' : 'be-adapter-meta', textContent: coded(r.detail) }));
      if (stopped) stoppedReport(r, actions);
      // Read, and on its way to Il Conto: not complete before Il Conto took it (ADR-1005, amended 2026-12-19).
      if (r.status === 'running' && r.reading && r.reading.sending === true) {
        lines.push(inWords(el('div', { className: 'be-adapter-meta be-sending', textContent: words()('sources_sending') }), 'sources_sending'));
      }
      if (r.sent_line) lines.push(el('div', { className: 'be-adapter-meta', textContent: coded(r.sent_line) }));
      // Receipts waiting in the person's Inbox: a way there, on the Il Conto they went to.
      if (r.sent && r.sent.receipts && r.sent.receipts.held > 0 && server.url) {
        actions.push(inWords(button(words()('sources_open_inbox'), guarded(() => api.tabs.create({ url: `${server.url}/inbox` }))), 'sources_open_inbox'));
      }
      // Where Il Conto shows the run (its `review_path`, ADR-1391), on the Il Conto it went to: once it ended.
      if (r.review_url && r.status !== 'running' && r.status !== 'waiting') {
        const review = inWords(button(words()('sources_review_in_ilconto'), guarded(() => api.tabs.create({ url: r.review_url }))), 'sources_review_in_ilconto');
        review.setAttribute('aria-label', words()('sources_review_in_ilconto_label', { name: r.name }));
        actions.push(review);
      }
      // What it read kept to send again: "Send again" in place of running the site again.
      const kept = Boolean(r.unsent) && r.status === 'failed';
      if (r.send_error && r.send_code === 'unreachable') {
        const key = kept ? 'sources_unreachable_kept' : 'sources_unreachable';
        shown.push(inWords(el('div', { className: 'be-adapter-meta be-error', textContent: words()(key, { url: server.url || 'Il Conto', name: r.name }) }), key));
      } else if (r.send_error) {
        shown.push(el('div', { className: 'be-adapter-meta be-error', textContent: words()('sources_not_sent', { why: r.send_error }) }));
      }
      if (kept) shown.push(unsentNote(r.unsent));
      const t = words();
      const siteWent = r.status === 'site_changed' ? siteChanged(r, shown, actions) : null;
      if (siteWent !== null) lines.push(inWords(el('div', { className: 'be-adapter-meta', textContent: t('sources_site_changed', { name: r.name }) }), 'sources_site_changed'));
      if (r.notice) lines.push(el('div', { className: 'be-adapter-meta', textContent: coded(r.notice) }));
      // Waiting for the person to sign in, or running (ADR-1351): its tab, a click away; one waiting may be skipped.
      if (Number.isInteger(r.tab_id) && (r.waiting === true || r.status === 'running')) {
        actions.push(goButton(r));
      }
      // A step-up's wait (the site asks for a code in its page, which loads nothing): Run again, at the person's press.
      if (r.waiting === true && r.step_up === true) actions.push(retryButton(r));
      // A page of its site to load in its tab (its adapter's, on its hosts): "Open <page>", loaded at the person's press.
      if (r.waiting === true && typeof r.page === 'string') actions.push(openPageButton(r));
      if (r.waiting === true) actions.push(skipButton(r));
      if (r.status === 'signed_out' && r.step_up !== true) actions.push(inWords(button(t('sources_sign_in', { name: r.name }), guarded(() => ask({ action: 'export-sign-in', key: r.key }))), 'sources_sign_in'));
      // Again where that export sent it; a changed site only once a newer adapter came (it would fail the same way).
      if (kept) actions.push(sendAgainButton(r));
      if (['signed_out', 'failed', 'partial'].includes(r.status) || r.send_error || (siteWent !== null && siteWent.updated)) {
        actions.push(inWords(button(t('sources_export_again', { name: r.name }), guarded(() => exportThese([r.key], sentTo))), 'sources_export_again'));
      }
      if (r.files > 0) actions.push(inWords(button(t('sources_save_files', { name: r.name }), guarded(() => saveFiles(r.key))), 'sources_save_files'));
      const out = [...shown];
      if (actions.length > 0) out.push(el('div', { className: 'be-result-actions' }, ...actions));
      if (more.length > 0) {
        const summary = inWords(el('summary', { textContent: t('sources_result_more') }), 'sources_result_more');
        summary.setAttribute('aria-label', t('sources_result_more_label', { name: r.name }));
        out.push(el('details', { className: 'be-result-more' }, summary, ...more));
      }
      return out;
    }

    /** What the background said a source whose site changed may go on with (S11), by its adapter's id; null while asked. */
    const changedHelp = new Map();
    /** Each such adapter's "Check for an updated adapter": 'checking', then the background's answer. */
    const changedChecks = new Map();
    const adapterOf = (key) => key.slice(key.indexOf(':') + 1);
    /** The export shown told again (an answer about a changed site came): the screens draw what changed. */
    const redrawProgress = () => {
      if (shownState === null) return;
      for (const fn of watchers.state) fn(shownState);
    };

    /** What it may go on with, asked of the background once per adapter (drawn again when it answers). */
    function helpOf(id) {
      if (changedHelp.has(id)) return changedHelp.get(id);
      changedHelp.set(id, null);
      ask({ action: 'export-site-changed', id }).catch(() => null).then((help) => {
        changedHelp.set(id, help || { origin: null, version: null, report: null, repository: null, repair: false });
        redrawProgress();
      });
      return null;
    }

    async function checkUpdate(id) {
      changedChecks.set(id, 'checking');
      redrawProgress();
      let answer;
      try {
        answer = await ask({ action: 'export-site-changed-check', id });
      } catch (error) {
        answer = { status: 'failed', said: words().word(error) };
      }
      changedChecks.set(id, answer);
      redrawProgress();
    }

    /** "Repair it with the AI" (ADR-1181): the source's page in a tab of its own, the build page beside it repairing its adapter. */
    async function repairChanged(source, id) {
      const tab = await api.tabs.create({ url: source.url, active: true });
      await api.tabs.create({ url: api.runtime.getURL(`runner/build.html?tab=${encodeURIComponent(tab.id)}&repair=${encodeURIComponent(id)}`), active: true });
    }

    /**
     * A source whose site changed (the usability review of 2026-12-17,
     * S11): what changed, in sight, and only the ways on that exist for its
     * adapter: a check for a newer version where one may come (a catalogue
     * repository's), what a fix of one of the extension's own comes with,
     * "Report it" to its maintainers, "Repair it with the AI" with AI on,
     * and its Details. Answers whether a newer adapter came (`updated`):
     * only then is it exported again.
     */
    function siteChanged(r, shown, actions) {
      const t = words();
      const id = adapterOf(r.key);
      const help = helpOf(id);
      const check = changedChecks.get(id);
      const line = (key, params = {}) => shown.push(inWords(el('div', { className: 'be-adapter-meta be-site-changed', textContent: t(key, params) }), key));
      line('sources_changed_what', { name: r.name });
      if (help !== null && help.origin === 'bundled') line('sources_changed_bundled');
      if (check === 'checking') line('sources_changed_checking');
      else if (check !== undefined && check.status === 'updated') line('sources_changed_updated', { name: r.name, version: check.version });
      else if (check !== undefined && check.status === 'waiting') line('sources_changed_waiting');
      else if (check !== undefined && check.status === 'none') line('sources_changed_none');
      else if (check !== undefined) shown.push(el('div', { className: 'be-adapter-meta be-error', textContent: check.said }));
      const updated = check !== undefined && check !== 'checking' && check.status === 'updated';
      if (help !== null && help.repository !== null && !updated && check !== 'checking') {
        actions.push(inWords(button(t('sources_changed_check'), guarded(() => checkUpdate(id))), 'sources_changed_check'));
      }
      if (check !== undefined && check.status === 'waiting') {
        const review = `runner/catalogue.html?repository=${encodeURIComponent(check.repository)}&review=${encodeURIComponent(id)}`;
        actions.push(inWords(button(t('sources_changed_review'), guarded(() => api.tabs.create({ url: api.runtime.getURL(review) }))), 'sources_changed_review'));
      }
      if (help !== null && help.report !== null) {
        const report = inWords(button(t('sources_changed_report'), guarded(() => api.tabs.create({ url: help.report }))), 'sources_changed_report');
        report.setAttribute('aria-label', t('sources_changed_report_label', { name: r.name }));
        actions.push(report);
      }
      const source = listed.find((x) => x.key === r.key);
      if (help !== null && help.repair && source !== undefined) {
        actions.push(inWords(button(t('sources_changed_repair'), guarded(() => repairChanged(source, id))), 'sources_changed_repair'));
      }
      actions.push(inWords(button(t('sources_details', { name: r.name }), guarded(() => openDetails(source || { adapter_id: id }))), 'sources_details'));
      return { updated };
    }

    /**
     * "Report it" of a run the extension stopped (`r.stopped`, its code):
     * where its site script's maintainers hear of it, as a site that changed
     * reports (S11), the issue naming the code and the field (never a value);
     * opened only on the person's press, and only where there is somewhere.
     */
    function stoppedReport(r, actions) {
      const t = words();
      const id = adapterOf(r.key);
      const help = helpOf(id);
      if (help === null || help.report === null) return;
      const open = async () => {
        const url = await ask({ action: 'export-stopped-report', id, code: r.stopped, field: r.field || null });
        if (url) await api.tabs.create({ url });
      };
      const report = inWords(button(t('sources_changed_report'), guarded(open)), 'sources_changed_report');
      report.setAttribute('aria-label', t('sources_stopped_report_label', { name: r.name }));
      actions.push(report);
    }

    /** "Go to its tab" of result `r`: its run's tab, or the sign-in tab it waits on, to the front. */
    function goButton(r) {
      const t = words();
      const go = inWords(button(t('sources_go_tab'), guarded(() => ask({ action: 'export-front', key: r.key }))), 'sources_go_tab');
      go.setAttribute('aria-label', t('sources_go_tab_label', { name: r.name }));
      return go;
    }

    /** "Skip this one" of result `r`, waiting for the person: it stops waiting, the export carries on. */
    function skipButton(r) {
      const t = words();
      const skip = inWords(button(t('sources_skip_one'), guarded(async () => {
        // Its answer is the state as the skip left it: drawn unless the export's end (or any state asked
        // after the skip) was drawn first, which an older "running" would undo (then nothing follows it).
        const mark = asked;
        const state = await ask({ action: 'export-skip', key: r.key });
        if (drawnAsk <= mark) await renderState(state);
        await trackFresh();
      })), 'sources_skip_one');
      skip.setAttribute('aria-label', t('sources_skip_label', { name: r.name }));
      return skip;
    }

    /** "Run again" of result `r`, waiting on a step-up: its run again from its tab, once the person did what it said. */
    function retryButton(r) {
      const t = words();
      const retry = inWords(button(t('sources_run_again'), guarded(async () => {
        const mark = asked;
        const state = await ask({ action: 'export-retry', key: r.key });
        if (drawnAsk <= mark) await renderState(state);
        await trackFresh();
      })), 'sources_run_again');
      retry.setAttribute('aria-label', t('sources_run_again_label', { name: r.name }));
      return retry;
    }

    /** "Open <page>" of result `r`, waiting for that page of its site: loaded in its tab, which then runs it again by itself. */
    function openPageButton(r) {
      const t = words();
      const open = inWords(button(t('sources_open_page', { page: r.page }), guarded(async () => {
        const mark = asked;
        const state = await ask({ action: 'export-open-page', key: r.key });
        if (drawnAsk <= mark) await renderState(state);
        await trackFresh();
      })), 'sources_open_page');
      open.setAttribute('aria-label', t('sources_open_page_label', { page: r.page, name: r.name }));
      return open;
    }

    /** What a result's line is drawn from. */
    const drawnFrom = (r) => JSON.stringify([r.detail, Boolean(r.reading && r.reading.sending), r.sent_line, r.review_url, r.send_error, r.send_code, r.unsent, r.notice, r.files, r.tab_id, r.waiting, r.step_up, r.page,
      r.status === 'site_changed' || r.stopped ? [changedHelp.get(adapterOf(r.key)), changedChecks.get(adapterOf(r.key))] : null, r.stopped]);

    /** A result still to come in the export going on. */
    const TO_GO = ['running', 'waiting'];

    /** The page's clock (ms). */
    const clock = () => (env.now ? env.now() : Date.now());
    /** How long source `r` has been running, in the page's words (runner/live-line.js). */
    const elapsed = (r, t) => LiveLine.elapsed(r, t, clock());

    /** The export state last drawn. */
    let shownState = null;

    async function renderState(state) {
      if (exports) {
        $('be-export-all').disabled = state.running;
        $('be-ex-stop').hidden = !state.running;
        if (state.running) $('be-ex-ask').hidden = true;
      }
      sentTo = state.destinations || undefined;
      shownState = state;
      await followSources(state);
      // A newer state came while the sources were read again: it draws the rest, never this older one after it.
      if (shownState !== state) return;
      for (const fn of watchers.state) fn(state);
      // Files saved as each source ends, when the person chose them; once (the background remembers); not of an export
      // started in another view.
      if (state.destinations && state.destinations.files && ours(state)) {
        for (const r of state.results) {
          const id = `${state.started_at} ${r.key}`;
          if (r.files > 0 && !r.saved && !saved.has(id)) {
            saved.add(id);
            const count = await guarded(saveFiles)(r.key);
            if (count !== undefined) await guarded(ask)({ action: 'export-files-saved', key: r.key, started_at: state.started_at });
          }
        }
      }
    }

    /** Follows the export until it ends: one ask at a time, whoever asks meanwhile told its answer. */
    let tracking = null;
    function track() {
      tracking ||= trackOnce().finally(() => {
        tracking = null;
      });
      return tracking;
    }
    /**
     * Follows an export that started after the ask going on, if any: one
     * started here (its start answered) or said to have started elsewhere.
     * That ask's answer may be from before the start, telling the export
     * before it ended (CI's Firefox, loaded, 2026-12-23: the panel stayed on
     * "Just this once"'s state after "Add and export" ended), so it is asked
     * again after it, unless that answer said one runs (the next look,
     * already set, comes after the start).
     */
    function trackFresh() {
      return (tracking || Promise.resolve()).catch(() => null).then(() => (following ? null : track()));
    }

    /** The next look at an export followed: none once its end was seen meanwhile. */
    const later = () => (following ? track() : null);

    /** The export states asked for so far, and the latest of them drawn (each asked after the one before was answered). */
    let asked = 0;
    let drawnAsk = 0;

    async function trackOnce() {
      asked += 1;
      const n = asked;
      let state;
      try {
        state = await ask({ action: 'export-state' });
      } catch (error) {
        // No answer while following (a busy or restarting background): asked again, so its end is still seen.
        if (following) env.setTimeout(guarded(later), FOLLOW_MS);
        throw error;
      }
      drawnAsk = n;
      // Whether it is followed, as its answer says, before it is drawn: drawing may wait (files saved, the sources read
      // again), and an export started or said meanwhile is judged by it. The next look is set even if drawing fails.
      following = state.running === true;
      try {
        await renderState(state);
      } finally {
        if (following) env.setTimeout(guarded(later), FOLLOW_MS);
      }
      if (!following) {
        if (stopping) said('');
        stopping = false;
        await loadSources(ours(state));
        for (const fn of ended) await fn(state);
      }
      return state;
    }

    /** What is told when an export followed here has ended (the side panel's screen of the tab's site). */
    const ended = [];

    /**
     * "Just this once" of `adapter` on the person's tab `tabId` (a supported
     * site that isn't a source, ADR-1002 decision 28), to `ilconto` and
     * `files`: followed here as any export is.
     */
    async function exportHere({ tabId, adapter, ilconto, files }) {
      await start({ action: 'export-here', tabId, adapter, ilconto, files });
      await trackFresh();
    }

    /**
     * Exports sources `keys` (all: none given) to `to` ({ ilconto, files }:
     * a screen's choice, an export's own again), else where the person
     * chose Export all sends.
     */
    async function exportThese(keys, to = chosen()) {
      const message = { action: 'export-all', ilconto: to.ilconto === true, files: to.files === true };
      if (keys !== undefined) message.keys = keys;
      await start(message);
      const state = await trackFresh();
      // Nothing to export: said, with where sources come from.
      if (keys === undefined && state !== null && state.results.length === 0) sayKey('sources_no_sources');
    }

    /** Saves source `key`'s files, one download each, each asked for part by part. */
    async function saveFiles(key) {
      const files = await ask({ action: 'export-files', key });
      for (const [index, file] of files.entries()) {
        const parts = [];
        for (let part = 0; part < file.parts; part += 1) parts.push(await ask({ action: 'export-file-part', key, index, part }));
        const content = parts.join('');
        const bytes = pages.bytesOf(file.encoding === 'base64' ? { base64: content } : { text: content });
        const url = env.createObjectURL(new env.Blob([bytes], { type: file.type }));
        const a = el('a', { href: url, download: file.name });
        doc.body.appendChild(a);
        a.click();
        a.remove();
        env.revokeObjectURL(url);
      }
      return files.length;
    }

    /** `fn` on `id`'s `type` event, where the page has it. */
    const on = (id, type, fn) => {
      if (has(id)) $(id).addEventListener(type, fn);
    };
    on('be-ic-go', 'click', guarded(connect));
    on('be-ic-url', 'input', renderWill);
    on('be-ic-open', 'click', guarded(openApproval));
    on('be-ic-cancel', 'click', guarded(disconnect));
    on('be-ic-disconnect', 'click', guarded(disconnect));
    on('be-src-add', 'click', guarded(addSource));
    on('be-add-start', 'click', changeStart);
    // Opened: the adapters again, with why each is ticked.
    on('be-add', 'toggle', guarded(() => ($('be-add').open ? loadChoices() : undefined)));
    on('be-src-remove-picked', 'click', guarded(removePicked));
    on('be-export-all', 'click', guarded(() => exportThese(undefined)));
    on('be-ex-stop', 'click', guarded(stopAll));
    on('be-again-yes', 'click', guarded(confirmAgain));
    on('be-again-no', 'click', closeAgain);
    // An export started or ended elsewhere (the popup, the panel of another window): followed here too;
    // on a page that only sets things up, the sources read again once it ended.
    if (api.storage && api.storage.onChanged) {
      // The connection or the sources changed on another page (connected or a source added in
      // Settings, the panel's chip and home then): shown here at once. Their keys are
      // runner/ilconto.js's KEY and runner/export-all.js's SOURCES.
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (Object.prototype.hasOwnProperty.call(changes, 'ilconto.server')) guarded(loadServer)();
        if (Object.prototype.hasOwnProperty.call(changes, 'ilconto.sources')) guarded(loadSources)(false);
      });
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== 'session' || !Object.prototype.hasOwnProperty.call(changes, LiveLine.EXPORT_KEY)) return;
        const word = changes[LiveLine.EXPORT_KEY].newValue;
        // The export followed here ended: its end asked for at once, not at the next look (its
        // screens said Export all still ran until then).
        if (following) {
          if (!(word && word.running === true)) guarded(track)();
          return;
        }
        if (!exports) {
          if (!(word && word.running === true)) guarded(loadSources)(false);
          return;
        }
        if (word && word.running === true) heard.add(word.started_at);
        guarded(trackFresh)();
      });
    }
    for (const choice of ['ilconto', 'files']) on(`be-to-${choice}`, 'change', keepOutputs);
    if (outputs.onChange) {
      outputs.onChange(() => {
        applyOutputs();
        renderSteps();
      });
    }
    // Where it goes, in the shared words and their language.
    if (has('be-to-files')) {
      for (const choice of ['ilconto', 'files']) {
        for (const [id, key] of [[`be-to-${choice}-label`, `outputsChoice.${choice}`], [`be-to-${choice}-hint`, `outputsChoice.${choice}Hint`]]) {
          $(id).textContent = pages.say(language(), key);
          $(id).setAttribute('lang', language());
        }
      }
    }

    return {
      checkBuild, loadServer, loadSources, loadChoices, stopSuggesting, suggestAgain, stopAll, connect, follow, disconnect, addSource, remove, restore, removePicked, restoreAll, askAgain, exportThese, track, saveFiles, renderState,
      exportHere: guarded(exportHere),
      sendAgain: guarded(sendAgain),
      /**
       * For the side panel's screens (runner/panel-sources.js): what the
       * extension adds under a source's result, a source's "Go to its tab"
       * and "Skip this one", what it reads now and for how long, Sign in, a
       * source's Details and when it last reached each destination.
       */
      resultExtra,
      goButton,
      skipButton,
      retryButton,
      openPageButton,
      stepText: (reading) => LiveLine.stepText(reading, words()),
      elapsed: (r) => elapsed(r, words()),
      signIn: guarded((key) => ask({ action: 'export-sign-in', key })),
      openDetails: guarded(openDetails),
      lastText: (last, more) => lastText(last, words(), more),
      /** What result `r`'s line is drawn from: drawn again when it changed. */
      resultFrom: (r) => drawnFrom(r),
      /** The shared progress model of export `state` (its sources' lines, in the shared words). */
      progressOf: (state) => pages.progress(language(), progressInput(state)),
      /** `fn(state)` is called with each export state drawn. */
      onState(fn) {
        watchers.state.push(fn);
      },
      /** `fn(sources)` is called with each list of sources drawn. */
      onSources(fn) {
        watchers.sources.push(fn);
      },
      /** The sources as last listed, and the export state as last drawn (null before the first). */
      get sources() {
        return listed;
      },
      get state() {
        return shownState;
      },
      /** The Il Conto connected to (its address), or null. */
      get url() {
        return server.connected ? server.url : null;
      },
      /** Where Export all sends, as kept for every page (`get()`: {ilconto, files}, or null). */
      outputs,
      /** Where Export all and a source's own export send now: {ilconto, files}. */
      chosen,
      /** Where a store's first export starts, in this page's words ([text, key], or null). */
      startText: (start, name) => AddSources.startText(start, name, words(), now()),
      /** What waits to be sent (a node), and its "Send again" (`s`: its key and name). */
      unsentNote,
      sendAgainButton,
      /** Asks the background for `message`'s answer (the extension's own actions). */
      ask,
      /** Says `text` in the page's status region, as an error ('' clears it). */
      said,
      /** Says `text` in the page's status region (`{lang, error, action}`); '' clears it. */
      tell,
      /** The page's one status region is `fn({ text, lang, error, action })` from now on (the side panel's screen shown). */
      setStatus(fn) {
        statusTo = fn;
      },
      /** `fn(state)` is called each time an export followed here has ended. */
      onEnded(fn) {
        ended.push(fn);
      },
      /** `fn(steps)` is called each time getting started may have moved on (`steps()`: connected, added, updated, sources). */
      onSteps(fn) {
        changed.push(fn);
      },
      steps,
      renderSteps,
      /** Whether the person may send to Il Conto (connected). */
      get connected() {
        return server.connected === true;
      },
      /** Everything, as the page opens; an export going on is followed where the page runs them. */
      async show() {
        // First: a background of another build may not answer the rest.
        await checkBuild();
        await loadServer();
        if (server.pending) {
          connecting = true;
          env.setTimeout(guarded(follow), server.pending.interval * 1000);
        }
        await loadSources();
        return exports ? track() : null;
      },
    };
  }

  function start(root) {
    const api = root.browser || root.chrome;
    // The page's own static words (its data-i18n keys), in its language.
    root.IlContoI18n.localize(root.document, root.IlContoI18n.here());
    const page = createPage(root.document, api, {
      setTimeout: (fn, ms) => root.setTimeout(fn, ms),
      Blob: root.Blob,
      createObjectURL: (blob) => root.URL.createObjectURL(blob),
      revokeObjectURL: (url) => root.setTimeout(() => root.URL.revokeObjectURL(url), 10_000),
      baseUrl: root.IlContoServer.baseUrl,
      originPattern: root.IlContoServer.originPattern,
      pages: root.IlContoSourcePages,
      pagesUi: root.IlContoSourcePagesUi,
      // Where Export all sends, the same on every page (each sees another's change at once).
      outputs: {
        get: () => JSON.parse(root.localStorage.getItem(OUTPUTS_KEY)),
        set: (o) => root.localStorage.setItem(OUTPUTS_KEY, JSON.stringify(o)),
        onChange: (fn) => root.addEventListener('storage', (event) => { if (event.key === OUTPUTS_KEY) fn(); }),
      },
      // This page's build, from its build-info.json (scripts/build-info.mjs): its id, none if it has no stamp.
      buildId: () => Stale.pageBuild(api, (url) => root.fetch(url)),
    });
    root.IlContoExportPage = page;
    return page.show();
  }

  return { FOLLOW_MS, QUIET_MS, WHY, ROWS, OUTPUTS_KEY, DEFAULT_OUTPUTS, lastText, againText, outputsOf, rowsOf, progressInput, createPage, start };
});
