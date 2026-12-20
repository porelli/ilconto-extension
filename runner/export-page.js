// Il Conto extension: the sources page, in the export page and the side
// panel (ADR-1005, ADR-1041).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Connects the extension to the person's Il Conto (the device grant: a code
// to approve on the instance's own page, runner/ilconto.js), keeps the
// person's sources (the adapters "Export all" runs, each with the page it
// starts on), and does the three things (Il Conto's ADR-1038): "Export all"
// over every source (the extension's "Export all", ADR-1005), "To Il Conto",
// and "Save files", the choices in the shared words (their outputsChoice).
//
// The sources list and a run's progress are Il Conto's shared source pages
// (`@ilconto/source-pages`, vendor/ilconto/source-pages.js): each source's
// row (its name, what it is and reads, where it runs, for which countries,
// its last run, "Sign in", "Details" and "Run") and the progress of the run
// of one source or all, to Il Conto or to files, in the shared words, drawn
// by runner/source-pages-ui.js. What only the extension has follows each
// row (the page a run starts on, when it last reached each destination,
// "Export everything again" (ADR-1052), confirmed first, and "Remove") and
// each progress line (only what the shared line doesn't say: the accounts a
// partial run didn't read, what to do, what Il Conto did with it, why it
// wasn't sent, a notice, "Sign in" and "Export again" where the site signed
// the person out, and "Save files"; for a site that changed, the ways on
// its adapter really has, and no "Export again" until a newer one came, the
// usability review of 2026-12-17, S11), each line one sentence, the rest
// folded under "Details". While an export goes on, each source's row says
// where it stands (up next, running, waiting for the person to sign in; one
// that ended, its last run and exports read again, S13), and no row's "Run"
// can be pressed, said once above the rows. Its progress is pinned under the page's
// header (`#be-pinned`, one status region): the source running (under it,
// what it reads now as its adapter says, from which day, the rows read so
// far, how long it has been running, and "Go to its tab"; that it waits
// for the person in its tab when its adapter says so, or that nothing new
// came of it for a while, said in the status region once), those
// waiting for the person with "Go to its tab" and "Skip this one", how many
// are done, failed and skipped, and Stop; once it ended, how it ended with
// "See results" and each source that didn't end well, until the person dismisses it (kept, `env.dismissed`, so
// another page of the extension doesn't show it again). Sources are
// added in one screen, "Add sources" (ADR-1350): every adapter not yet a
// source, those the person's Il Conto or this browser says they use ticked
// (a tab open on its site in this window, an account with it in Il Conto,
// receipts from its stores, a run here), each with its start page filled in
// and its first export from the day after the last Il Conto has, then "Add N
// sources"; another first day under "Change the start". Sources ticked in the list are removed at
// once ("Remove N sources"), with one Undo.
//
// The files are saved from this page (the background has no downloads of
// its own), each asked for in parts. While an export is followed, only a
// source whose line changed is drawn again, so a button the person is on
// keeps its focus. Under it, the Network section (runner/activity-ui.js,
// ADR-1002 decision 17): the domains of the export's runs, live, one part
// per adapter when several ran; before any, the page's own (the side
// panel's: the active tab's site's last run). Above everything, when the
// background runs another build than the page's (their ids differ, or the
// background knows no `build-id`), "Reload the extension", which reloads it
// (ADR-1002, amendment of 2026-11-29). The page's own words are the
// extension's tables' (runner/i18n.js), in the page's language.
(function (root, factory) {
  // runner/stale-ui.js, runner/add-sources-ui.js and runner/live-line.js load before it, as runner/i18n.js does.
  const api = factory(root.IlContoI18n, root.IlContoStaleUi, root.IlContoAddSources, root.IlContoLiveLine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n, Stale, AddSources, LiveLine) => {
  'use strict';

  /** How often the page asks how the export goes. */
  const FOLLOW_MS = 700;
  /** How long a running source goes without news (progress, or rows read) before the pinned line says it may need the person in its tab (runner/live-line.js). */
  const { QUIET_MS } = LiveLine;
  /** What the pinned line says of a source whose adapter waits for the person in its tab (its progress's `needs_you`). */
  const NEEDS_KEYS = { sign_in: 'pinned_running_needs_sign_in', check: 'pinned_running_needs_check', you: 'pinned_running_needs_you' };
  /** What the Network section says before any export, and before the export's first run (their words' keys). */
  const NO_EXPORT = 'sources_network_none';
  const NOT_RUN = 'sources_network_not_run';
  /** Where the page keeps the ended export the person dismissed from the pinned bar (its `started_at`). */
  const DISMISSED = 'ilconto.pinned.dismissed';
  /** Export all's choice of where it sends, one for the side panel and the sources page (the usability review of 2026-12-11). */
  const OUTPUTS_KEY = 'ilconto.outputs';
  /** Why "Add sources" ticks an adapter (ADR-1350), its words' key (runner/add-sources-ui.js). */
  const { WHY } = AddSources;
  /** The outputs a run's count of rows adds up, and the shared progress model's input (runner/live-line.js). */
  const { ROWS, rowsOf, progressInput } = LiveLine;

  /** The words of a language (`t`), English when none is given. */
  const english = () => I18n.words(I18n.BASE);

  /** When a source last reached each destination, said plainly. */
  function lastText(last, t = english()) {
    const ilconto = last.ilconto ? last.ilconto.slice(0, 10) : null;
    const files = last.files ? last.files.slice(0, 10) : null;
    if (ilconto && files) return t('sources_last_both', { ilconto, files });
    if (ilconto) return t('sources_last_ilconto', { date: ilconto });
    return files ? t('sources_last_files', { date: files }) : t('sources_last_none');
  }

  /** What "Export everything again" does to a source, said before the person confirms it (ADR-1052). */
  function againText(name, from, t = english()) {
    return from ? t('sources_again_from', { name, from }) : t('sources_again_all', { name });
  }

  /**
   * The page over `doc`, talking to the background through `api`; `env` is
   * { setTimeout, Blob, createObjectURL, revokeObjectURL, baseUrl, originPattern,
   * pages (vendor/ilconto/source-pages.js), pagesUi (runner/source-pages-ui.js),
   * network (runner/activity-ui.js's Network section, or none), runsOf,
   * buildId() (the page's build's id, or null), language() (the extension's
   * words': the browser's by default) }.
   */
  function createPage(doc, api, env) {
    const outputs = env.outputs || { get: () => null, set: () => {} };
    /** Now (ms): the year a day is said with, when it isn't this one's. */
    const now = env.now || Date.now;
    const { pages, pagesUi } = env;
    const $ = (id) => doc.getElementById(id);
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
    let server = { connected: false, url: null, pending: null };
    /** "Add sources" (ADR-1350): the adapters offered, as last asked, in its checklist (runner/add-sources-ui.js). */
    let choices = [];
    let list = null;
    const checklist = () => (list ||= AddSources.checklist(doc, { $, el, button, words, inWords, onStop: guarded(stopSuggesting), onAgain: guarded((c) => suggestAgain(c, true)), now }));
    /** The sources ticked in the list, for "Remove N sources" (ADR-1350). */
    const picked = new Set();
    const saved = new Set();
    let following = false;
    /** The progress drawn: its sources' keys, its parts, and each line with what it was drawn from. */
    let drawn = null;
    /** What the Network section shows when no export is followed here (the side panel's own), or none. */
    let idle = null;
    /** Whether an export goes on, or one was asked for from this page: the Network section shows its runs. */
    let exporting = false;
    let askedHere = false;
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
    /** Asks the background to start an export (`message`), kept as this page's own. */
    /** Whether export `state` is this page's own, or was going on when it opened (not one started in another view). */
    const ours = (state) => mine.has(state.started_at) || !heard.has(state.started_at);
    const start = async (message) => {
      const started = await ask(message);
      if (started && typeof started.started_at === 'string') mine.add(started.started_at);
      return started;
    };
    /** The sources listed, and each row drawn with what it was drawn from. */
    let listed = [];
    let rows = new Map();
    /** Called with where getting started stands each time it may have changed (the side panel's chip). */
    const changed = [];
    /** Where the export shown sent (its destinations), for its lines' "Export again". */
    let sentTo;
    /** Whether an export goes on, and the source it runs now (its key), as last followed. */
    let busy = { running: false, key: null };
    /** Who is told of each export state drawn (`state`) and each list of sources (`sources`): the side panel's screens. */
    const watchers = { state: [], sources: [] };
    /** Whether the person pressed Stop on the export followed (ADR-1351). */
    let stopping = false;
    /** Where each source of the export followed stands (its result), by key, while it runs: the rows' live states. */
    let live = new Map();
    /** The export whose ended summary the person dismissed (its `started_at`), kept by the page's host. */
    const dismissed = env.dismissed || { at: null, get() { return this.at; }, set(v) { this.at = v; } };

    function said(text) {
      $('be-ex-status').textContent = text;
      $('be-ex-status').className = text ? 'be-status error' : 'be-status';
    }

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

    function renderServer() {
      const { connected, url, pending } = server;
      if (pending !== null) {
        $('be-ic-state').textContent = words()('sources_waiting', { url });
        inWords($('be-ic-state'), 'sources_waiting');
      } else {
        const key = connected ? 'sources_connected' : 'sources_not_connected';
        $('be-ic-state').textContent = words()(key, { url });
        inWords($('be-ic-state'), key);
      }
      // Connected: Your Il Conto folds into one line at the page's foot, with Disconnect (Design D, 2026-11-29).
      $('be-ic').hidden = connected;
      $('be-ic-foot').hidden = !connected;
      $('be-ic-foot-text').textContent = connected ? words()('sources_connected_short', { url }) : '';
      inWords($('be-ic-foot-text'), 'sources_connected_short');
      $('be-ic-connect').hidden = connected || pending !== null;
      $('be-ic-pending').hidden = pending === null;
      $('be-ic-code').textContent = pending === null ? '' : pending.user_code;
      $('be-ic-disconnect').hidden = !connected;
      if (url && !$('be-ic-url').value) $('be-ic-url').value = url;
      renderWill();
      redrawRows();
      const box = $('be-to-ilconto');
      box.disabled = !connected;
      if (!connected) box.checked = false;
      // Off: the hint says why, and where it is turned on.
      const hint = $('be-to-ilconto-hint');
      hint.textContent = connected ? pages.say(language(), 'outputsChoice.ilcontoHint') : words()('sources_connect_first');
      hint.setAttribute('lang', connected ? language() : words().langOf('sources_connect_first'));
      applyOutputs();
      // Told once the boxes say where things go (the side panel's screens say it too).
      renderSteps();
    }

    /** Where Export all sends, as last chosen here or on the extension's other page (To Il Conto only while connected). */
    function applyOutputs() {
      const kept = outputs.get();
      if (kept === null) return;
      $('be-to-files').checked = kept.files;
      $('be-to-ilconto').checked = kept.ilconto && !$('be-to-ilconto').disabled;
    }

    /** The choice kept, for the next time and the other page. */
    function keepOutputs() {
      outputs.set({ ilconto: $('be-to-ilconto').checked, files: $('be-to-files').checked });
    }

    async function loadServer() {
      server = await ask({ action: 'ilconto-state' });
      renderServer();
      return server;
    }

    /** Whether a sign-in waits for the person's approval, followed here. */
    let connecting = false;

    /** Asks the background whether the person approved; again after the interval it says while not. */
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
        await loadServer();
        $('be-to-ilconto').checked = true;
        keepOutputs();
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
     * Source `s`'s row: the shared one (running now while the export runs
     * it; its "Run" not to be pressed while any export goes on: one at a
     * time), then what only the extension has.
     */
    function sourceItem(s) {
      const t = words();
      const updating = busy.running && busy.key === s.key;
      // In the extension each is a code adapter that runs here, so what it
      // is, where it runs and its countries say nothing (the usability
      // review of 2026-12-11; source-pages' extension context, Il Conto's
      // ADR-1038 amendment); Details, Export everything again and Remove in
      // its "..." menu.
      const compact = { menu: true, removable: true };
      const row = pages.sourceRow(language(), { ...s.row, ...compact, updating }, pagesUi.timeZone(), { context: 'extension' });
      if (busy.running) row.run = { ...row.run, disabled: true };
      const stands = liveTag(live.get(s.key), t);
      const menu = runMenu(s);
      const extra = inWords(el('div', { className: 'be-adapter-meta be-source-extra', textContent: `${s.url} · ${lastText(s.last, t)}` }), 'sources_last_none');
      // Before its first export to Il Conto, a store's says where it starts (the operator's finding of 2026-12-19).
      const start = AddSources.startText(s.start, s.name, t, now());
      const first = start === null ? [] : [inWords(el('div', { className: 'be-adapter-meta be-source-start', textContent: start[0] }), start[1])];
      // What its run read that Il Conto hasn't taken: kept here, with "Send again".
      const unsent = s.unsent ? [el('div', { className: 'be-source-unsent' }, unsentNote(s.unsent), ...(busy.running ? [] : [sendAgainButton(s)]))] : [];
      // Ticked for "Remove N sources": its box named for the source, its visible word in the name (WCAG 2.5.3).
      const pick = el('input', { type: 'checkbox', checked: picked.has(s.key) });
      pick.setAttribute('aria-label', t('sources_pick_label', { name: s.name }));
      pick.addEventListener('change', () => {
        if (pick.checked) picked.add(s.key);
        else picked.delete(s.key);
        renderBulk();
      });
      const pickBox = inWords(el('label', { className: 'be-source-pick' }, pick, el('span', { textContent: t('sources_pick') })), 'sources_pick');
      const node = pagesUi.rowNode(doc, row, {
        signIn: guarded(() => ask({ action: 'export-sign-in', key: s.key })),
        details: guarded(() => openDetails(s)),
        remove: guarded(() => remove(s)),
        run: (_, b) => menu.toggle(b),
      }, [
        menu.node,
        extra,
        ...first,
        ...unsent,
        el('div', { className: 'be-source-more' }, pickBox),
      ], { lang: language(), menu: menu.id, more: [{ text: t('sources_again_button', { name: s.name }), onClick: () => askAgain(s) }] });
      // Where it stands in the export going on, beside its name (the shared badge says "Running now" itself).
      if (stands !== null) node.children[0].appendChild(stands);
      // Its Run off: why, said where the pointer and a screen reader find it.
      if (busy.running) {
        const run = Array.from(Array.from(node.children).find((kid) => kid.className === 'be-source-actions').children).find((kid) => kid.className.includes('be-source-run'));
        run.setAttribute('title', t('sources_run_busy'));
        run.setAttribute('aria-label', `${run.getAttribute('aria-label')} (${t('sources_run_busy')})`);
      }
      return node;
    }

    /**
     * A source's live state in the export going on (its `result`), as a tag
     * beside its name: up next, or waiting for the person to sign in; none
     * while it runs (the shared badge says it), once it ended (its row says
     * how) or outside one.
     */
    function liveTag(result, t) {
      if (!busy.running || result === undefined || result.status === 'running') return null;
      let text;
      let key;
      if (result.waiting === true) [text, key] = [t('sources_live_sign_in'), 'sources_live_sign_in'];
      else if (result.status === 'waiting') [text, key] = [t('sources_live_next'), 'sources_live_next'];
      // Ended: its row's last run and last exports say how (the usability review of 2026-12-17, S13), not a tag beside them.
      else return null;
      return inWords(el('span', { className: `be-tag be-live be-live-${result.waiting === true ? 'sign-in' : result.status}`, textContent: text }), key);
    }

    /**
     * Source `s`'s "Run" menu (Design D, decided with the user 2026-11-29):
     * where this one run sends, chosen before it runs, "To Il Conto" (off,
     * saying why and where it is turned on, until the extension is
     * connected) or "Save files", in the shared words. "Run" opens and
     * closes it; Escape closes it, the focus back on "Run".
     */
    function runMenu(s) {
      const t = words();
      const id = `be-run-${s.key.replace(/[^A-Za-z0-9]/g, '-')}`;
      const node = el('div', { className: 'be-run-menu', hidden: true });
      node.setAttribute('id', id);
      node.setAttribute('role', 'group');
      node.setAttribute('aria-label', t('sources_run_where', { name: s.name }));
      inWords(node, 'sources_run_where');
      let opener = null;
      const close = () => {
        node.hidden = true;
        if (opener) opener.setAttribute('aria-expanded', 'false');
      };
      const to = (destinations) => guarded(async () => {
        close();
        await exportThese([s.key], destinations);
      });
      const choice = (name, destinations) => {
        const b = button(pages.say(language(), `outputsChoice.${name}`), to(destinations), 'be-action-btn secondary be-run-to');
        b.setAttribute('lang', language());
        b.setAttribute('data-to', name);
        return b;
      };
      const ilconto = choice('ilconto', { ilconto: true, files: false });
      const files = choice('files', { ilconto: false, files: true });
      node.replaceChildren(ilconto, files);
      if (!server.connected) {
        ilconto.disabled = true;
        const why = inWords(el('p', { className: 'be-note', textContent: t('sources_connect_first') }), 'sources_connect_first');
        why.setAttribute('id', `${id}-off`);
        ilconto.setAttribute('aria-describedby', `${id}-off`);
        node.appendChild(why);
      }
      node.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        close();
        opener.focus();
      });
      /** Opens the menu from its "Run" `b` (its first choice that can be pressed focused), or closes it. */
      function toggle(b) {
        opener = b;
        if (!node.hidden) {
          close();
          return false;
        }
        node.hidden = false;
        b.setAttribute('aria-expanded', 'true');
        (ilconto.disabled ? files : ilconto).focus();
        return true;
      }
      return { id, node, toggle };
    }

    /** What source `s`'s row is drawn from (its menu's "To Il Conto" follows the connection). */
    const rowFrom = (s) => {
      const r = busy.running ? live.get(s.key) : undefined;
      return JSON.stringify([s, busy.running, busy.running && busy.key === s.key, server.connected, r === undefined ? null : [r.status, r.waiting === true]]);
    };

    /** What the list was last drawn from: the same sources aren't drawn again (a button keeps its focus). */
    let sourcesFrom = null;

    function renderSources(sources) {
      const from = JSON.stringify([sources, busy, server.connected]);
      if (from === sourcesFrom) return;
      sourcesFrom = from;
      listed = sources;
      $('be-src-empty').hidden = sources.length > 0;
      for (const key of [...picked]) if (!sources.some((s) => s.key === key)) picked.delete(key);
      // The side panel lists its sources itself (one line each, runner/panel-sources.js): no rows here.
      if ($('be-src-list') !== null) {
        const items = sources.map(sourceItem);
        rows = new Map(sources.map((s, i) => [s.key, { node: items[i], from: rowFrom(s) }]));
        $('be-src-list').replaceChildren(...items);
        renderBulk();
      }
      renderSteps();
      for (const fn of watchers.sources) fn(sources);
    }

    /** The buttons of getting started's steps, in their order: the next one undone is the page's one primary. */
    const STEPS = [['connect', 'be-ic-go'], ['add', 'be-src-add'], ['update', 'be-export-all']];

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
     * primary action on the page: Export all once there is a source (it can
     * save files unconnected), else Connect until connected, then Add.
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
      const next = now.add ? 'be-export-all' : now.connect ? 'be-src-add' : 'be-ic-go';
      for (const [, id] of STEPS) $(id).className = `be-action-btn ${id === next ? 'primary' : 'secondary'}`;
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

    /** The adapters offered, each with why it is ticked once "Add sources" is open (Il Conto is asked only then). */
    async function loadChoices() {
      const open = $('be-add').open === true;
      choices = await ask(open ? { action: 'export-choices', suggest: true, windowId: await windowId() } : { action: 'export-choices' });
      checklist().set(choices);
      return choices;
    }

    /** Whether the sources were asked for once: with none then, "Add sources" opens by itself. */
    let first = true;

    /**
     * The sources, and the adapters offered. `suggest` false keeps an open
     * "Add sources" as it is rather than asking Il Conto again: the end of
     * an export started in another view, which each open page follows
     * (Il Conto is asked by the page that started it).
     */
    async function loadSources(suggest = true) {
      const sources = await ask({ action: 'export-sources' });
      if (first && sources.length === 0) $('be-add').open = true;
      first = false;
      if (suggest || $('be-add').open !== true) await loadChoices();
      renderSources(sources);
      await loadSignIns(sources);
      return sources;
    }

    /**
     * Above Export all, how many of the sources may ask the person to sign
     * in (ADR-1351): they go first. Said only while nothing runs; a
     * background that can't tell says nothing.
     */
    async function loadSignIns(sources) {
      const note = $('be-ex-ask');
      let asks = { asks: 0, of: 0 };
      try {
        if (sources.length > 0 && !busy.running) asks = await ask({ action: 'export-sign-ins' });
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
      $('be-ex-state').textContent = words()('sources_stopping');
      inWords($('be-ex-state'), 'sources_stopping');
    }

    /**
     * "Add N sources": each ticked row as a source on its page, its first
     * export from the day under "Change the start" if one is set, else
     * from the day after the last Il Conto has of its accounts, if it has
     * one; said once they are in. Those added before a refused one stay.
     */
    async function addSource() {
      const t = words();
      const from = $('be-src-from').value;
      let added = 0;
      try {
        for (const c of checklist().chosen()) {
          await ask({ action: 'export-source-add', adapter: { kind: c.kind, id: c.id }, url: checklist().pageOf(c), from: from || c.from || '' });
          checklist().forget(c);
          added += 1;
        }
      } finally {
        if (added > 0) {
          $('be-src-from').value = '';
          await loadSources();
          $('be-src-status').replaceChildren(inWords(el('span', { textContent: t.plural('sources_added_n', added) }), 'sources_added_n_other'));
        }
      }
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
      $('be-again-text').textContent = againText(source.name, source.from, words());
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
      $('be-ex-state').textContent = words()('sources_again_done', { name: source.name });
      inWords($('be-ex-state'), 'sources_again_done');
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
      const undo = button(t('sources_add_stop_undo', { name: c.name }), guarded(() => suggestAgain(c, false)));
      $('be-src-status').replaceChildren(inWords(el('span', { textContent: `${t('sources_add_stopped_done', { name: c.name })} ` }), 'sources_add_stopped_done'), inWords(undo, 'sources_add_stop_undo'));
      undo.focus();
    }

    /** "Suggest again" (`say`: said so), and the stop's Undo: adapter `c` back in "Yours". */
    async function suggestAgain(c, say) {
      $('be-src-status').replaceChildren();
      await ask({ action: 'export-adapter-again', id: c.id });
      await loadChoices();
      if (say) $('be-src-status').replaceChildren(inWords(el('span', { textContent: words()('sources_add_again_done', { name: c.name }) }), 'sources_add_again_done'));
    }

    /** Removes source `s`, saying so with an Undo that puts it back as it was. */
    async function remove(s) {
      await ask({ action: 'export-source-remove', key: s.key });
      picked.delete(s.key);
      await loadSources();
      const t = words();
      const undo = button(t('sources_undo', { name: s.name }), guarded(() => restore(s)));
      $('be-src-status').replaceChildren(inWords(el('span', { textContent: `${t('sources_removed', { name: s.name })} ` }), 'sources_removed'), inWords(undo, 'sources_undo'));
      undo.focus();
    }

    /** Undo: source `s` back, its page, first day and last exports as they were. */
    async function restore(s) {
      $('be-src-status').replaceChildren();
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
      const undo = button(t.plural('sources_undo_n', gone.length), guarded(() => restoreAll(gone)));
      $('be-src-status').replaceChildren(inWords(el('span', { textContent: `${t.plural('sources_removed_n', gone.length)} ` }), 'sources_removed_n_other'), inWords(undo, 'sources_undo_n_other'));
      undo.focus();
    }

    /** Undo of "Remove N sources": each back in its place, the last removed first. */
    async function restoreAll(gone) {
      $('be-src-status').replaceChildren();
      for (const s of [...gone].reverse()) await ask({ action: 'export-source-restore', key: s.key });
      await loadSources();
    }

    /**
     * The rows of an export as it goes on: the source it runs now says so,
     * and every "Run" is off until it ends; only a row that changed is
     * drawn again, in place.
     */
    async function renderRows(state) {
      const now = state.running ? state.results.find((r) => r.status === 'running') : undefined;
      busy = { running: state.running === true, key: now === undefined ? null : now.key };
      live = new Map(state.running ? state.results.map((r) => [r.key, r]) : []);
      if ($('be-src-busy') !== null) $('be-src-busy').hidden = !busy.running || listed.length === 0;
      // A source that ended while the export goes on: its row's last run and exports as the background
      // wrote them, so it says one thing (the usability review of 2026-12-17, S13).
      const over = state.running ? JSON.stringify(state.results.filter((r) => !TO_GO.includes(r.status)).map((r) => [r.key, r.status])) : null;
      if (over !== null && over !== endedFrom) {
        endedFrom = over;
        renderSources(await ask({ action: 'export-sources' }));
      }
      if (over === null) endedFrom = null;
      redrawRows();
    }
    /** The sources that had ended when the rows were last read again. */
    let endedFrom = null;

    /** Each row that changed (an export going on, the connection), drawn again in place. */
    function redrawRows() {
      if ($('be-src-list') === null) return;
      for (const s of listed) {
        const drawnRow = rows.get(s.key);
        const from = rowFrom(s);
        if (drawnRow.from === from) continue;
        const node = sourceItem(s);
        drawnRow.node.replaceWith(node);
        rows.set(s.key, { node, from });
      }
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
      $('be-ex-state').textContent = '';
      askedHere = true;
      await start({ action: 'export-send-again', key });
      if (!following) await track();
    }

    /**
     * What the extension adds under a source's progress line: what to do
     * next, as buttons on one row, and folded under "Details" (one line per
     * source, usability review of 2026-12-11) what the shared line doesn't
     * say (the accounts not read, what to do), what Il Conto did or why it
     * wasn't sent, and the run's notice. An error stays in sight.
     */
    function resultExtra(r) {
      const more = [];
      const shown = [];
      const actions = [];
      const lines = more;
      // The background's lines are coded (runner/i18n.js): worded here, in the page's language.
      const said = (value) => words().word(value);
      // A run the extension stopped: what happened, in sight, with "Report it" (its blocked hosts stay below, under Details).
      const stopped = r.status === 'failed' && typeof r.stopped === 'string';
      // A partial run: "Done, except: <account>: <what to do>", in sight too (the user's retest of
      // 2026-12-19 read a partial run as done, the missing card only guessed).
      const partial = r.status === 'partial';
      if (r.detail) (stopped || partial ? shown : lines).push(el('div', { className: stopped ? 'be-adapter-meta be-error' : 'be-adapter-meta', textContent: said(r.detail) }));
      if (stopped) stoppedReport(r, actions);
      // Read, and on its way to Il Conto: not complete before Il Conto took it (ADR-1005, amended 2026-12-19).
      if (r.status === 'running' && r.reading && r.reading.sending === true) {
        lines.push(inWords(el('div', { className: 'be-adapter-meta be-sending', textContent: words()('sources_sending') }), 'sources_sending'));
      }
      if (r.sent_line) lines.push(el('div', { className: 'be-adapter-meta', textContent: said(r.sent_line) }));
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
      const changed = r.status === 'site_changed' ? siteChanged(r, shown, actions) : null;
      if (changed !== null) lines.push(inWords(el('div', { className: 'be-adapter-meta', textContent: t('sources_site_changed', { name: r.name }) }), 'sources_site_changed'));
      if (r.notice) lines.push(el('div', { className: 'be-adapter-meta', textContent: said(r.notice) }));
      // Waiting for the person to sign in, or running (ADR-1351): its tab, a click away; one waiting may be skipped.
      if (Number.isInteger(r.tab_id) && (r.waiting === true || r.status === 'running')) {
        actions.push(goButton(r));
      }
      if (r.waiting === true) actions.push(skipButton(r));
      if (r.status === 'signed_out') actions.push(inWords(button(t('sources_sign_in', { name: r.name }), guarded(() => ask({ action: 'export-sign-in', key: r.key }))), 'sources_sign_in'));
      // Again where that export sent it; a changed site only once a newer adapter came (it would fail the same way).
      if (kept) actions.push(sendAgainButton(r));
      if (['signed_out', 'failed', 'partial'].includes(r.status) || r.send_error || (changed !== null && changed.updated)) {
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
    /** The progress drawn again, its lines that changed only (an answer about a changed site came). */
    const redrawProgress = () => {
      if (shownState === null) return;
      renderPinned(shownState, renderProgress(shownState));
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
      const skip = inWords(button(t('sources_skip_one'), guarded(async () => renderState(await ask({ action: 'export-skip', key: r.key })))), 'sources_skip_one');
      skip.setAttribute('aria-label', t('sources_skip_label', { name: r.name }));
      return skip;
    }

    /** What a result's line is drawn from. */
    const drawnFrom = (line, r) => JSON.stringify([line, r.detail, Boolean(r.reading && r.reading.sending), r.sent_line, r.review_url, r.send_error, r.send_code, r.unsent, r.notice, r.files, r.tab_id, r.waiting,
      r.status === 'site_changed' || r.stopped ? [changedHelp.get(adapterOf(r.key)), changedChecks.get(adapterOf(r.key))] : null, r.stopped]);

    /**
     * The export's progress, the shared view: drawn again whole when its
     * sources changed (another export), else its title, count and end set
     * and only the lines that changed drawn again, in place.
     */
    function renderProgress(state) {
      const host = $('be-results');
      // The side panel shows each source's line on its own screen (runner/panel-sources.js).
      if (host === null) return null;
      if (state.results.length === 0) {
        drawn = null;
        host.replaceChildren();
        return null;
      }
      const model = pages.progress(language(), progressInput(state));
      const fresh = pagesUi.progressNode(doc, model, { prefix: 'be-progress', lang: language(), live: false, ilconto: server.url || null, extra: (line, i) => resultExtra(state.results[i]) });
      // Taken out before any moves (an element's children are live).
      const [title, counted, list, ended] = Array.from(fresh.children);
      const lines = Array.from(list.children);
      const keys = JSON.stringify(state.results.map((r) => r.key));
      const froms = model.lines.map((line, i) => drawnFrom(line, state.results[i]));
      if (drawn === null || drawn.keys !== keys) {
        host.replaceChildren(fresh);
        drawn = { keys, section: fresh, title, counted, ended: ended || null, lines: lines.map((node, i) => ({ node, from: froms[i] })) };
        return model;
      }
      drawn.title.textContent = model.title;
      drawn.counted.textContent = model.counted;
      if (drawn.ended !== null) drawn.ended.remove();
      drawn.ended = ended || null;
      if (ended) drawn.section.appendChild(ended);
      froms.forEach((from, i) => {
        if (drawn.lines[i].from === from) return;
        const node = lines[i];
        drawn.lines[i].node.replaceWith(node);
        drawn.lines[i] = { node, from };
      });
      return model;
    }

    /** How the export's ended sources stand, by the pinned bar's three words, and how many are still to go. */
    const DONE = ['complete'];
    const PARTIAL = ['partial'];
    const SKIPPED = ['skipped', 'left_for_you'];
    const TO_GO = ['running', 'waiting'];

    /**
     * The pinned bar (`#be-pinned`, under the header): while the export
     * runs, the source running ("Updating 2 of 5: Example Bank", else how
     * many are done), each source waiting for the person to sign in with
     * "Go to its tab" and "Skip this one", how many are done, failed,
     * skipped and still to go, and Stop; once it ended, how it ended (the
     * shared words), "See results" and "Dismiss", until dismissed. Hidden
     * with no export to show.
     */
    function renderPinned(state, model) {
      const t = words();
      const bar = $('be-pinned');
      if (bar === null) return;
      if (model === null || (!state.running && dismissed.get() === state.started_at)) {
        bar.hidden = true;
        return;
      }
      bar.hidden = false;
      const text = $('be-pinned-text');
      const now = state.results.findIndex((r) => r.status === 'running');
      if (!state.running) {
        text.textContent = model.ended || model.counted;
        text.setAttribute('lang', language());
      } else if (now >= 0) {
        // Said again only when it changed: the status region announces a change, never the clock's ticks.
        const key = runningKey(state.results[now]);
        put(text, t(key, { n: now + 1, total: state.results.length, name: state.results[now].name }), key);
      }
      renderNow(state.running && now >= 0 ? state.results[now] : null);
      const count = (list) => state.results.filter((r) => list.includes(r.status)).length;
      const parts = [['pinned_done', count(DONE)], ['pinned_partial', count(PARTIAL)], ['pinned_failed', state.results.length - count(DONE) - count(PARTIAL) - count(SKIPPED) - count(TO_GO)], ['pinned_skipped', count(SKIPPED)], ['pinned_to_go', count(TO_GO)]];
      const counted = parts.filter(([key, n]) => n > 0 || key === 'pinned_done').map(([key, n]) => t.plural(key, n)).join(' · ');
      const counts = $('be-pinned-counts');
      // One count (S13): with none running, the counts are the line itself.
      if (state.running && now < 0) {
        text.textContent = counted;
        inWords(text, 'pinned_done_other');
      }
      counts.hidden = !state.running || now < 0;
      counts.textContent = counted;
      inWords(counts, 'pinned_done_other');
      // Once it ended, each source that didn't end well named with how (S16), its way on under See results.
      // A partial one says which accounts it didn't read and what to do ("Done, except: ..."), not just "partial".
      const unwell = state.running ? [] : model.lines.map((line, i) => [line, state.results[i]]).filter(([line]) => line.tone !== 'ok');
      $('be-pinned-unwell').replaceChildren(...unwell.map(([line, r]) => el('li', { lang: language(), textContent: `${line.name}: ${r && r.status === 'partial' && r.detail ? words().word(r.detail) : line.text}` })));
      $('be-pinned-unwell').hidden = unwell.length === 0;
      // Waiting for the person, each with its tab and its skip (the strip on the site says the same, ADR-1351).
      const waits = state.running ? state.results.filter((r) => r.waiting === true) : [];
      $('be-pinned-waits').replaceChildren(...waits.map((r) => el('div', { className: 'be-pinned-wait' },
        el('span', { textContent: words().word(r.detail) }),
        ...(Number.isInteger(r.tab_id) ? [goButton(r)] : []),
        skipButton(r))));
      $('be-pinned-see').hidden = state.running;
      $('be-pinned-dismiss').hidden = state.running;
    }

    /** The page's clock (ms). */
    const clock = () => (env.now ? env.now() : Date.now());

    /** `node` says `text`, in the words of `key`: only when it changed, so nothing flickers or is announced again. */
    function put(node, text, key) {
      if (node.textContent !== text) node.textContent = text;
      if (node.getAttribute('lang') !== words().langOf(key)) inWords(node, key);
    }

    /**
     * What the pinned line says of running source `r`: that it waits for
     * the person in its tab (its adapter said so: a sign-in, a check the
     * site shows, or something else), that nothing new came of it for a
     * while (QUIET_MS: maybe the site shows something there), else only
     * which source runs.
     */
    function runningKey(r) {
      const reading = r.reading || null;
      const needs = reading && reading.step ? reading.step.needs_you : null;
      if (needs !== null) return NEEDS_KEYS[needs] || NEEDS_KEYS.you;
      // Sending what it read: Il Conto's import takes its time, nothing to answer in the tab.
      if (reading && reading.sending === true) return 'pinned_running';
      if (reading && clock() - Date.parse(reading.news_at) >= QUIET_MS) return 'pinned_running_quiet';
      return 'pinned_running';
    }

    /** How long source `r` has been running, in the page's words (runner/live-line.js). */
    const elapsed = (r, t) => LiveLine.elapsed(r, t, clock());
    /** What running source `r` reads now, from which day: the words and their key (runner/live-line.js). */
    const stepText = (reading, t) => LiveLine.stepText(reading, t);

    /** The running source's part of the pinned bar, as last drawn: its key, whether it had a tab, its two lines. */
    let nowDrawn = null;

    /**
     * Under the pinned line, of source `r` running now (none: hidden): what
     * it reads now and from which day, how many rows it read so far and how
     * long it has been running, and "Go to its tab". Its nodes kept while
     * the same source runs, their words set only when they changed (no
     * flicker, and "Go to its tab" keeps its focus); not a status region
     * (the time changes each second), the line above says what changed.
     */
    function renderNow(r) {
      const box = $('be-pinned-now');
      if (r === null || !r.reading || !r.started_at) {
        box.hidden = true;
        if (nowDrawn !== null) box.replaceChildren();
        nowDrawn = null;
        return;
      }
      const t = words();
      const tab = Number.isInteger(r.tab_id);
      if (nowDrawn === null || nowDrawn.key !== r.key || nowDrawn.tab !== tab) {
        const step = el('p', { className: 'be-pinned-step' });
        const read = el('p', { className: 'be-pinned-read' });
        box.replaceChildren(step, read, ...(tab ? [el('div', { className: 'be-pinned-go' }, goButton(r))] : []));
        nowDrawn = { key: r.key, tab, step, read };
      }
      box.hidden = false;
      const [said, key] = stepText(r.reading, t);
      put(nowDrawn.step, said, key);
      const rows = r.reading.rows;
      const read = rows > 0 ? t.plural('pinned_read', rows) : t('pinned_read_none');
      put(nowDrawn.read, `${read} · ${elapsed(r, t)}`, 'pinned_read_none');
    }

    /** "See results": the progress view in sight, its title focused. */
    function seeResults() {
      const { title } = drawn;
      title.scrollIntoView({ block: 'start' });
      title.focus();
    }

    /** "Dismiss": the ended export's summary goes, and stays gone on the extension's other pages. */
    function dismiss() {
      const state = shownState;
      dismissed.set(state.started_at);
      $('be-pinned').hidden = true;
    }

    /** The export state last drawn. */
    let shownState = null;

    /**
     * The Network section: the runs of the export's adapters, from its
     * start; with the page's own (`idle`), that unless an export goes on or
     * was asked for here.
     */
    function showNetwork(state) {
      if (!env.network) return;
      exporting = state.running || askedHere;
      if (idle !== null && !exporting) {
        idle();
        return;
      }
      const ids = state.results.map((r) => r.key.slice(r.key.indexOf(':') + 1));
      const empty = words()(state.results.length === 0 ? NO_EXPORT : NOT_RUN);
      env.network.select((kept) => env.runsOf(kept, ids, state.started_at), empty);
    }

    async function renderState(state) {
      $('be-export-all').disabled = state.running;
      $('be-ex-stop').hidden = !state.running;
      if (state.running) $('be-ex-ask').hidden = true;
      sentTo = state.destinations || undefined;
      shownState = state;
      await renderRows(state);
      // A newer state came while the rows were read again: it draws the rest, never this older one after it.
      if (shownState !== state) return;
      renderPinned(state, renderProgress(state));
      showNetwork(state);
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
    /** Follows an export said to have started elsewhere: after the ask going on (it may have asked before it started), again unless that one follows it. */
    function trackFresh() {
      return (tracking || Promise.resolve()).catch(() => null).then(() => (following ? null : track()));
    }

    async function trackOnce() {
      const state = await ask({ action: 'export-state' });
      await renderState(state);
      if (state.running) {
        following = true;
        env.setTimeout(guarded(track), FOLLOW_MS);
      } else {
        following = false;
        if (stopping) $('be-ex-state').textContent = '';
        stopping = false;
        await loadSources(ours(state));
        for (const fn of ended) await fn(state);
      }
      return state;
    }

    /** What is told when an export followed here has ended (the side panel's "On this site"). */
    const ended = [];

    /**
     * "Export now" of `adapter` on the person's tab `tabId` (the side
     * panel's "On this site", ADR-1002 decision 28), to `ilconto` and
     * `files`: followed here as any export is.
     */
    async function exportHere({ tabId, adapter, ilconto, files }) {
      $('be-ex-state').textContent = '';
      askedHere = true;
      await start({ action: 'export-here', tabId, adapter, ilconto, files });
      if (!following) await track();
    }

    /**
     * Exports sources `keys` (all: none given) to `to` ({ ilconto, files }:
     * a row's Run menu's choice, an export's own again), else where Update
     * all's two boxes say.
     */
    async function exportThese(keys, to = { ilconto: $('be-to-ilconto').checked, files: $('be-to-files').checked }) {
      $('be-ex-state').textContent = '';
      $('be-ex-state').setAttribute('lang', words().lang);
      askedHere = true;
      const message = { action: 'export-all', ilconto: to.ilconto === true, files: to.files === true };
      if (keys !== undefined) message.keys = keys;
      await start(message);
      if (following) return;
      const state = await track();
      // Nothing to update: said, with where sources come from.
      if (keys === undefined && state.results.length === 0) {
        $('be-ex-state').textContent = words()('sources_no_sources');
        inWords($('be-ex-state'), 'sources_no_sources');
      }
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

    $('be-ic-go').addEventListener('click', guarded(connect));
    $('be-ic-url').addEventListener('input', renderWill);
    $('be-ic-open').addEventListener('click', guarded(openApproval));
    $('be-ic-cancel').addEventListener('click', guarded(disconnect));
    $('be-ic-disconnect').addEventListener('click', guarded(disconnect));
    $('be-src-add').addEventListener('click', guarded(addSource));
    $('be-add-start').addEventListener('click', changeStart);
    // Opened: the adapters again, with why each is ticked.
    $('be-add').addEventListener('toggle', guarded(() => ($('be-add').open ? loadChoices() : undefined)));
    // The side panel has no rows to tick, and no pinned bar (runner/panel-sources.js).
    if ($('be-src-remove-picked') !== null) $('be-src-remove-picked').addEventListener('click', guarded(removePicked));
    $('be-export-all').addEventListener('click', guarded(() => exportThese(undefined)));
    $('be-ex-stop').addEventListener('click', guarded(stopAll));
    if ($('be-pinned') !== null) {
      $('be-pinned-see').addEventListener('click', seeResults);
      $('be-pinned-dismiss').addEventListener('click', dismiss);
    }
    // An export started or ended elsewhere (the popup, the panel of another window, the sources page): followed here too.
    if (api.storage && api.storage.onChanged) {
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== 'session' || !Object.prototype.hasOwnProperty.call(changes, LiveLine.EXPORT_KEY) || following) return;
        const said = changes[LiveLine.EXPORT_KEY].newValue;
        if (said && said.running === true) heard.add(said.started_at);
        guarded(trackFresh)();
      });
    }
    $('be-again-yes').addEventListener('click', guarded(confirmAgain));
    $('be-again-no').addEventListener('click', closeAgain);
    $('be-to-files').checked = true;
    for (const choice of ['ilconto', 'files']) $(`be-to-${choice}`).addEventListener('change', keepOutputs);
    if (outputs.onChange) outputs.onChange(applyOutputs);
    // Where it goes, in the shared words and their language.
    for (const choice of ['ilconto', 'files']) {
      for (const [id, key] of [[`be-to-${choice}-label`, `outputsChoice.${choice}`], [`be-to-${choice}-hint`, `outputsChoice.${choice}Hint`]]) {
        $(id).textContent = pages.say(language(), key);
        $(id).setAttribute('lang', language());
      }
    }

    return {
      checkBuild, loadServer, loadSources, loadChoices, stopSuggesting, suggestAgain, stopAll, connect, follow, disconnect, addSource, remove, restore, removePicked, restoreAll, askAgain, exportThese, track, saveFiles, renderState, seeResults, dismiss,
      exportHere: guarded(exportHere),
      sendAgain: guarded(sendAgain),
      /**
       * For the side panel's screens (runner/panel-sources.js): what the
       * extension adds under a source's result, a source's "Go to its tab"
       * and "Skip this one", what it reads now and for how long, "Export
       * everything again" (confirmed in `#be-again`), Remove with its Undo,
       * Sign in, a source's Details and when it last reached each destination.
       */
      resultExtra,
      goButton,
      skipButton,
      stepText: (reading) => stepText(reading, words()),
      elapsed: (r) => elapsed(r, words()),
      runningKey,
      removeSource: guarded(remove),
      signIn: guarded((key) => ask({ action: 'export-sign-in', key })),
      openDetails: guarded(openDetails),
      lastText: (last) => lastText(last, words()),
      /** What result `r`'s line is drawn from: drawn again when it changed. */
      resultFrom: (r) => drawnFrom(null, r),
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
      /** Where Export all sends, as kept for the panel and the sources page (`get()`: {ilconto, files}, or null). */
      outputs,
      /** Where a store's first export starts, in this page's words ([text, key], or null). */
      startText: (start, name) => AddSources.startText(start, name, words(), now()),
      /** What waits to be sent (a node), and its "Send again" (`s`: its key and name). */
      unsentNote,
      sendAgainButton,
      /** Asks the background for `message`'s answer (the extension's own actions). */
      ask,
      /** Says `text` in the page's status line, as an error ('' clears it). */
      said,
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
      /** What the Network section shows when no export is followed here (`fn()` shows it): the side panel's own. */
      setIdle(fn) {
        idle = fn;
      },
      /** Whether the Network section shows an export's runs (one goes on, or was asked for here). */
      get exported() {
        return exporting;
      },
      /** Everything, as the page opens; an export going on is followed. */
      async show() {
        // First: a background of another build may not answer the rest.
        await checkBuild();
        await loadServer();
        if (server.pending) {
          connecting = true;
          env.setTimeout(guarded(follow), server.pending.interval * 1000);
        }
        await loadSources();
        return track();
      },
    };
  }

  function start(root) {
    const api = root.browser || root.chrome;
    // The page's own static words (its data-i18n keys), in its language.
    root.IlContoI18n.localize(root.document, root.IlContoI18n.here());
    // The sources page's Network section; the side panel has each source's on its screen (runner/panel-sources.js).
    const networkHost = root.document.getElementById('be-network-host');
    const network = networkHost === null ? null : root.IlContoActivityUi.createNetworkUi(root.document, networkHost, api, { prefix: 'be-network', empty: root.IlContoI18n.words()(NO_EXPORT) });
    if (network !== null) network.refresh().catch(() => null);
    const page = createPage(root.document, api, {
      setTimeout: (fn, ms) => root.setTimeout(fn, ms),
      Blob: root.Blob,
      createObjectURL: (blob) => root.URL.createObjectURL(blob),
      revokeObjectURL: (url) => root.setTimeout(() => root.URL.revokeObjectURL(url), 10_000),
      baseUrl: root.IlContoServer.baseUrl,
      originPattern: root.IlContoServer.originPattern,
      pages: root.IlContoSourcePages,
      pagesUi: root.IlContoSourcePagesUi,
      network,
      runsOf: root.IlContoActivityUi.runsOf,
      // The ended export the person dismissed, kept for the extension's other pages (the panel, the sources page).
      dismissed: {
        get: () => root.localStorage.getItem(DISMISSED),
        set: (at) => root.localStorage.setItem(DISMISSED, at),
      },
      // Where Export all sends, the same on the panel and the sources page (each sees the other's change at once).
      outputs: {
        get: () => JSON.parse(root.localStorage.getItem(OUTPUTS_KEY)),
        set: (o) => root.localStorage.setItem(OUTPUTS_KEY, JSON.stringify(o)),
        onChange: (fn) => root.addEventListener('storage', (event) => { if (event.key === OUTPUTS_KEY) fn(); }),
      },
      // This page's build, from its build-info.json (scripts/build-info.mjs): its id, none if it has no stamp.
      buildId: () => Stale.pageBuild(api, (url) => root.fetch(url)),
    });
    root.IlContoExportPage = page;
    root.IlContoExportNetwork = network;
    return page.show();
  }

  return { FOLLOW_MS, QUIET_MS, NO_EXPORT, NOT_RUN, WHY, ROWS, OUTPUTS_KEY, lastText, againText, rowsOf, progressInput, createPage, start };
});
