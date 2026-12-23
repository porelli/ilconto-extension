// Il Conto extension: the toolbar popup, about the tab it opened over only
// (the redesign of 2026-12-19, docs/superpowers/specs/2026-12-19-extension-ux-redesign.md,
// step 3).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Its three states, with the connection beside its name in words:
// - over a supported site: the site's source by name (the side panel's lead
//   site script, runner/panel-sources.js), its last run in the shared
//   pages' words and what that run blocked (one muted folded line, or a
//   warning for a host its site script doesn't expect), and its one main
//   action, "Export <name>"; a site that isn't a source yet gets "Add and
//   export" with a quiet "Just this once" (the user's choice of
//   2026-12-19). While it runs, the live line (runner/live-line.js) in the
//   popup's one status region, the rows read so far and for how long, "Go to
//   its tab", and for a run in the person's own tab "Reading in your tab";
//   while it waits for the person, "Go to its tab". Its pause folds under
//   "Pause..." (runner/pause-ui.js, as on the panel's screen), with Resume
//   where something is paused;
// - on a page it doesn't run on, once connected: "Nothing to do on this
//   page", how many sources there are and how many need the person, and
//   "Open the panel" (no pause, no domains, nothing of another site, but
//   Resume when it is paused everywhere);
// - not connected, there: "Connect to your Il Conto first" and "Set up",
//   which opens Settings at Your Il Conto (runner/settings.html, step 5).
// No Export all here (the user's choice of 2026-12-19): the panel's home has
// it, one click away from "Open the panel". An export started anywhere (here,
// a panel, in its window or a tab) is followed here from the background's word
// (runner/live-line.js's EXPORT_KEY). Showing the site's last run is seeing
// its notice: the badge's "!" goes. Above it all, when the popup and the
// background run different builds, "Reload the extension"
// (runner/stale-ui.js).
(function (root, factory) {
  const api = factory(root.IlContoI18n, root.IlContoLiveLine, root.IlContoPanelSources);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n, LiveLine, Screens) => {
  'use strict';

  /** How often the popup asks how an export goes while one runs (runner/export-page.js's FOLLOW_MS). */
  const FOLLOW_MS = 700;
  /** Where Export all's choice of where it sends is kept, for the panel and Settings (runner/export-page.js's OUTPUTS_KEY). */
  const OUTPUTS_KEY = 'ilconto.outputs';

  /**
   * The popup over `doc`, talking to the background through `api`, with
   * the pause's controls `pause` (runner/pause-ui.js); `env`: { pages (the
   * shared pages), pagesUi (runner/source-pages-ui.js), activity
   * (runner/activity.js), language (its words': the browser's by default),
   * now(), setTimeout, outputs() (where Export all sends, as kept: {ilconto,
   * files}, or null) }.
   */
  function createPopup(doc, api, firefox, pause, env) {
    const { pages, pagesUi, activity } = env;
    const $ = (id) => doc.getElementById(id);
    const t = I18n.words(I18n.language(env.language || I18n.here()));
    const language = () => pagesUi.languageOf();
    const clock = () => (env.now ? env.now() : Date.now());
    const later = env.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    /** A button saying the words of `key` (with `params`), doing `fn`, its failure said in the status region. */
    const button = (key, fn, cls, props = {}, params = {}) => {
      const b = el('button', { type: 'button', class: cls, lang: t.langOf(key), text: t(key, params), ...props });
      b.addEventListener('click', tried(fn));
      return b;
    };
    /** `node` says `text` in `lang`, set only when it changed (nothing announced again). */
    function put(node, text, lang) {
      if (node.textContent !== text) node.textContent = text;
      if (node.getAttribute('lang') !== lang) node.setAttribute('lang', lang);
    }
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      if (!answer || !answer.error) throw I18n.fail('no_answer', 'sources_no_answer');
      throw Object.assign(new Error(answer.error.message), { code: answer.error.code, word: answer.error.word, params: answer.error.params });
    };

    let tab = null;
    let here = { tabId: null, url: null, adapters: [] };
    let server = { connected: false };
    let sources = [];
    let state = null;
    let kept = null;
    /** What the status region says for a moment (a failure, how a run here ended), until the popup shows another tab. */
    let note = null;
    /** Whether an export is followed (asked again every FOLLOW_MS while it runs). */
    let following = false;
    /** What the popup's now was drawn from, its parts drawn again only when it changed (a button keeps its focus). */
    let nowFrom = null;
    let readLine = null;
    /** Which tab's show is the latest (an older answer draws nothing). */
    let asked = 0;

    /** Runs `fn`, saying what failed in the status region. */
    function tried(fn) {
      return async () => {
        note = null;
        try {
          await fn();
        } catch (error) {
          say(t.word(error));
        }
      };
    }
    function say(text) {
      note = text;
      draw();
    }

    /** Where an export from here sends: where Export all's two boxes say (To Il Conto alone when nothing was chosen, only while connected), files when nothing else. */
    function destinations() {
      const chosen = env.outputs ? env.outputs() : null;
      const ilconto = server.connected === true && (chosen === null || chosen.ilconto === true);
      return { ilconto, files: (chosen !== null && chosen.files === true) || !ilconto };
    }

    /** The site script the popup is about: the tab's lead (a source first), or none. */
    const leadOf = () => Screens.leadOf(here, kept);
    /** Its result in the export going on, if it is in it. */
    const liveOf = (key) => (state !== null && state.running ? state.results.find((r) => r.key === key) : undefined);

    /** How many sources need the person: signed out last time, or waiting for them in the export going on. */
    function needing() {
      return sources.filter((s) => {
        const r = liveOf(s.key);
        if (r !== undefined) return r.waiting === true;
        return Boolean(pages.sourceRow(language(), s.row, pagesUi.timeZone(), { context: 'extension' }).signIn);
      }).length;
    }

    /** The panel: Chrome's side panel for the tab's window, Firefox's sidebar. */
    async function openPanel() {
      if (firefox) await api.sidebarAction.open();
      else await api.sidePanel.open({ windowId: tab.windowId });
    }

    /** "Set up": Settings in a tab, at Your Il Conto (where it connects). */
    async function openSettings() {
      await api.tabs.create({ url: api.runtime.getURL('runner/settings.html#ilconto'), active: true });
    }

    /** "Export <name>": the source exported alone, where Export all sends. */
    async function exportSource(a) {
      await ask({ action: 'export-all', keys: [a.key], ...destinations() });
      await follow();
    }

    /** "Add and export": the tab's site script a source on this tab's page, then exported now as one. */
    async function addAndExport(a) {
      await ask({ action: 'export-source-add', adapter: { kind: a.kind, id: a.id }, url: here.url });
      await loadHere();
      await exportSource(a);
    }

    /** "Just this once": the tab's site script run on this tab, not added. */
    async function once(a) {
      await ask({ action: 'export-here', tabId: here.tabId, adapter: { kind: a.kind, id: a.id }, ...destinations() });
      await follow();
    }

    /** What the popup's now holds of idle site script `a`: its one main action, where it sends. */
    function idleParts(a, out) {
      if (a.replaced_by) {
        out.push(el('p', { class: 'be-note', lang: t.langOf('here_replaced'), text: t('here_replaced') }));
        return;
      }
      const busy = state !== null && state.running;
      const go = a.source
        ? button('screen_export', () => exportSource(a), 'be-action-btn primary', { id: 'be-popup-go' }, { name: a.name })
        : button('screen_add_and_export', () => addAndExport(a), 'be-action-btn primary', { id: 'be-popup-go', 'aria-label': t('screen_add_and_export_label', { name: a.name }) });
      go.disabled = busy;
      if (!a.source) out.push(el('p', { class: 'be-note', lang: t.langOf('screen_not_source'), text: t('screen_not_source', { name: a.name }) }));
      out.push(go);
      if (!a.source) {
        const one = button('screen_just_once', () => once(a), 'be-action-btn be-quiet', { id: 'be-popup-once', 'aria-label': t('screen_just_once_label', { name: a.name }) });
        one.disabled = busy;
        out.push(el('div', { class: 'be-screen-quiet' }, one));
      }
      const to = destinations();
      const where = busy ? 'screen_busy' : to.ilconto && to.files ? 'screen_goes_both' : to.ilconto ? 'screen_goes_ilconto' : 'screen_goes_files';
      out.push(el('p', { class: 'be-note be-screen-goes', lang: t.langOf(where), text: t(where) }));
    }

    /** "Go to its tab": the tab source `r` runs in, or waits on, to the front. */
    const goButton = (r, cls) => button('sources_go_tab', () => ask({ action: 'export-front', key: r.key }), cls, { id: 'be-popup-front', 'aria-label': t('sources_go_tab_label', { name: r.name }) });

    /** The popup over the tab's site: its name, last run, what it blocked, its now. */
    function drawSite(a) {
      put($('be-popup-name'), a.name, language());
      const last = pages.lastRun(language(), a.last_run, pagesUi.timeZone());
      put($('be-popup-last'), last.text, language());
      $('be-popup-last').setAttribute('class', `be-adapter-meta be-source-last be-tone-${last.tone}`);
      const blocked = Screens.blockedNode(doc, kept, a.id, t, activity);
      const was = $('be-popup-blocked').children[0];
      // Drawn again only when what it says changed (a fold opened stays open).
      if (blocked === null) $('be-popup-blocked').replaceChildren();
      else if (!was || was.textContent !== blocked.textContent) $('be-popup-blocked').replaceChildren(blocked);
      const r = liveOf(a.key);
      const kind = Screens.kindOf(r);
      const from = JSON.stringify([a, kind, kind === 'idle' ? [state !== null && state.running, server.connected, destinations()] : [Number.isInteger(r.tab_id), LiveLine.inOwnTab(r)]]);
      if (from !== nowFrom) {
        nowFrom = from;
        readLine = null;
        const out = [];
        if (kind === 'running') {
          readLine = el('p', { class: 'be-now-read' });
          out.push(readLine);
          if (LiveLine.inOwnTab(r)) out.push(Screens.ownTabNote(doc, t));
          else if (Number.isInteger(r.tab_id)) out.push(el('div', { class: 'be-now-actions' }, goButton(r, 'be-action-btn be-quiet')));
        } else if (kind === 'you') {
          if (Number.isInteger(r.tab_id)) out.push(goButton(r, 'be-action-btn primary'));
        } else if (kind === 'idle') {
          idleParts(a, out);
        }
        $('be-popup-now').replaceChildren(...out);
      }
      if (readLine !== null) put(readLine, LiveLine.readText(r, t, clock()), t.langOf('pinned_read_none'));
      if (kind === 'running') return [LiveLine.nowText(r, t, clock()), t.lang];
      if (kind === 'you') return [t('screen_waiting', { what: t.word(r.detail) }), t.langOf('screen_waiting')];
      if (kind === 'next') return [t('screen_next', { n: state.results.indexOf(r) + 1, total: state.results.length }), t.langOf('screen_next')];
      return null;
    }

    /** The popup on a page it doesn't run on: connected, how its sources stand; else, connect first. */
    function drawOff() {
      const connected = server.connected === true;
      const said = connected ? 'popup_nothing_here' : 'popup_connect_first';
      put($('be-popup-off-text'), t(said), t.langOf(said));
      const need = needing();
      const count = sources.length === 0 ? t('popup_no_sources') : [t.plural('popup_sources', sources.length), ...(need > 0 ? [t.plural('popup_needs_you', need)] : [])].join(' · ');
      put($('be-popup-count'), connected ? count : '', t.langOf('popup_no_sources'));
      $('be-popup-count').hidden = !connected;
      const from = JSON.stringify(['off', connected]);
      if (from !== nowFrom) {
        nowFrom = from;
        readLine = null;
        // Not connected: "Set up" opens Settings, where Your Il Conto connects.
        $('be-popup-now').replaceChildren(...(connected ? [] : [button('popup_set_up', () => openSettings(), 'be-action-btn primary', { id: 'be-popup-setup', 'aria-label': t('popup_set_up_label') })]));
      }
      $('be-open-panel').hidden = !connected;
      $('be-open-panel').setAttribute('class', 'be-action-btn primary');
      return null;
    }

    /** The popup as things are now. */
    function draw() {
      const chip = $('be-popup-chip');
      const on = server.connected === true ? 'panel_chip_connected' : 'panel_chip_not_connected';
      put(chip, t(on), t.langOf(on));
      chip.setAttribute('class', `be-chip ${server.connected === true ? 'be-chip-on' : 'be-chip-off'}`);
      chip.hidden = false;
      const a = leadOf();
      $('be-popup-site').hidden = a === null;
      $('be-popup-off').hidden = a !== null;
      let said;
      if (a !== null) {
        said = drawSite(a);
        $('be-open-panel').hidden = false;
        $('be-open-panel').setAttribute('class', 'be-action-btn be-quiet');
      } else {
        // Nothing of the site it was over last.
        $('be-popup-blocked').replaceChildren();
        said = drawOff();
      }
      // Off a site it runs on, the pause (the kill switch) unless the pause knows nothing runs on the
      // tab and nothing is paused: a site it runs on that the popup can't name (the adapters' read
      // failed), a tab it can't tell, or Resume.
      const ps = pause.state;
      $('be-popup-pause').hidden = a === null && ps !== null && ps.site === null && !ps.paused;
      // The one status region: what changed, in words (never the clock's ticks).
      const [text, lang] = note !== null ? [note, t.lang] : said || ['', t.lang];
      const status = $('be-popup-status');
      put(status, text, lang);
      status.setAttribute('class', text === '' ? 'be-now-line be-sr-only' : 'be-now-line');
    }

    /** What serves the tab now. */
    async function loadHere() {
      const mine = tab;
      const got = tab === null ? null : await ask({ action: 'export-here-state', tabId: tab.id }).catch(() => null);
      if (mine !== tab) return;
      here = got || { tabId: null, url: null, adapters: [] };
    }

    /** The ask of the export's state going on, and whether the next one is set (one at a time, one timer). */
    let inFlight = null;
    let timer = false;
    /** The export's state, followed while it runs: after the ask going on (it may have asked before it started), again unless the timer asks next. */
    function follow() {
      const now = () => {
        inFlight = followOnce().finally(() => {
          inFlight = null;
        });
        return inFlight;
      };
      return inFlight === null ? now() : inFlight.catch(() => null).then(() => (timer ? state : now()));
    }

    /** One ask of the export's state; once it ended, the tab's site's last run again, and how it ended said. */
    async function followOnce() {
      const was = state;
      state = await ask({ action: 'export-state' });
      const a = leadOf();
      const mine = was !== null && was.running && a !== null && was.results.some((r) => r.key === a.key);
      if (!state.running && mine) {
        await Promise.all([loadHere(), loadSources()]);
        // How it ended, in the panel's words (the shared progress model's line).
        const i = state.results.findIndex((r) => r.key === a.key);
        if (i >= 0) note = `${a.name}: ${pages.progress(language(), LiveLine.progressInput(state)).lines[i].text}`;
      }
      draw();
      following = state.running;
      if (following && !timer) {
        timer = true;
        later(() => {
          timer = false;
          follow().catch(() => null);
        }, FOLLOW_MS);
      }
      return state;
    }

    async function loadSources() {
      sources = await ask({ action: 'export-sources' }).catch(() => sources);
    }

    /**
     * Shows tab `forTab` (the one it opened over): its pause, what serves
     * it, the connection, the sources, the export going on and the kept
     * runs, then its state; its site's last run shown, its notice is seen.
     */
    async function show(forTab) {
      tab = forTab;
      asked += 1;
      const mine = asked;
      note = null;
      nowFrom = null;
      const shown = pause.show(forTab);
      await Promise.all([
        shown.catch(() => null),
        loadHere(),
        ask({ action: 'ilconto-state' }).then((s) => { server = s; }, () => null),
        loadSources(),
        api.storage.local.get(activity.KEY).then((got) => { kept = got[activity.KEY] || null; }, () => null),
      ]);
      if (mine !== asked) return null;
      await follow().catch(() => draw());
      const a = leadOf();
      const notice = pause.state && pause.state.notice;
      if (a !== null && notice && !notice.seen) await ask({ action: 'notice-seen', adapter: notice.adapter.id }).catch(() => null);
      return shown;
    }

    $('be-open-panel').addEventListener('click', tried(openPanel));
    api.storage.onChanged.addListener((changes, area) => {
      // An export started or ended elsewhere: followed here too.
      if (area === 'session' && Object.prototype.hasOwnProperty.call(changes, LiveLine.EXPORT_KEY) && !following) follow().catch(() => null);
      // The adapters' kept runs: what the last run blocked.
      if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, activity.KEY)) {
        kept = changes[activity.KEY].newValue || null;
        draw();
      }
    });
    // A pause or a notice changed (from the panel, a run): where the pause shows may change too.
    api.storage.onChanged.addListener((changes) => {
      if (tab !== null && Object.keys(changes).some((k) => k.startsWith('ilconto.pause'))) pause.refresh().then(() => draw(), () => null);
    });

    return {
      show,
      draw,
      follow,
      destinations,
      openPanel,
      openSettings,
      say,
      render: pause.render,
      pause: pause.pause,
      resume: pause.resume,
      get tab() {
        return tab;
      },
      get state() {
        return state;
      },
      get here() {
        return here;
      },
    };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  function start(root) {
    const api = root.browser || root.chrome;
    const language = root.IlContoI18n.here();
    // The popup's static words (its data-i18n keys).
    root.IlContoI18n.localize(root.document, language);
    // The pause, folded under "Pause..." as on the panel's screen: its controls alone (the popup has the rest), no Details (the panel's).
    const pause = root.IlContoPauseUi.createPauseUi(root.document, root.document.getElementById('be-pause-host'), api, { embedded: true, bare: true, details: false, language, say: (text) => root.IlContoPopup.say(text) });
    // "Reload the extension" when the background runs another build (finding #15 of 2026-11-29).
    const stale = root.IlContoStaleUi.mount(root);
    root.IlContoPopupStale = stale.ui;
    root.IlContoPopup = createPopup(root.document, api, isFirefox(root), pause, {
      pages: root.IlContoSourcePages,
      pagesUi: root.IlContoSourcePagesUi,
      activity: root.IlContoActivity,
      language,
      setTimeout: (fn, ms) => root.setTimeout(fn, ms),
      outputs: () => {
        try {
          return JSON.parse(root.localStorage.getItem(OUTPUTS_KEY));
        } catch {
          return null;
        }
      },
    });
    const shown = api.tabs.query({ active: true, currentWindow: true }).then(([active]) => root.IlContoPopup.show(active));
    return Promise.all([shown.catch(() => null), stale.ready]);
  }

  return { FOLLOW_MS, OUTPUTS_KEY, createPopup, isFirefox, start };
});
