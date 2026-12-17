// Il Conto extension: the side panel (ADR-1041).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The panel is the sources page (runner/export-page.js, loaded first): the
// person's sources in the shared rows, "Export all" with "To Il Conto"
// and "Save files", the export's progress, their Il Conto. Around
// it: the pause on the active tab's site (runner/pause-ui.js), the active
// tab's domains while the person browses a supported site (ADR-1021), the
// theme, and the Network section, which shows the export's runs once one
// started, else the last run of the active tab's site's adapter (ADR-1002,
// decision 17), following the window's active tab (never the panel's own,
// when it is opened in a tab). At the top, "On this site" (runner/here-ui.js,
// ADR-1002 decision 28): the active tab's adapters, "Export now" and "Add as
// a source". The pause, the tab's domains, "On this site" and Network follow
// one tab together, so they never say different things of two; when it
// closes (a run's copy of the person's tab), the window's active tab, else
// the last one followed still open (the usability review of 2026-12-17, S16).
//
// Three views (the usability review of 2026-12-11), one shown at a time
// behind a tab bar under the header: This site, Sources and Network. The
// panel opens on This site when the active tab's site has an adapter, else
// on Sources, and keeps the person's choice once they chose. The connection
// is said beside the panel's short name (S29); getting started a card on Sources.
'use strict';

(function () {
  const ext = globalThis.browser || chrome;
  // The panel's words (runner/i18n.js); its static ones were worded by runner/export-page.js.
  const words = IlContoI18n.words();
  const themeButton = document.getElementById('be-theme');
  const THEME_ICON = { system: '◐', light: '☀', dark: '☾' };
  const THEME_WORDS = { system: 'panel_theme_system', light: 'panel_theme_light', dark: 'panel_theme_dark' };
  let theme = 'system';

  // theme.js applied the cached choice before first paint; this applies
  // (and caches) what the extension's storage holds.
  function applyTheme(t) {
    theme = t;
    PanelTheme.apply(t);
    PanelTheme.writeCache(t);
    themeButton.textContent = THEME_ICON[t];
    themeButton.title = words(THEME_WORDS[t]);
    themeButton.setAttribute('aria-label', words(THEME_WORDS[t]));
  }
  themeButton.addEventListener('click', () => {
    const next = { system: 'light', light: 'dark', dark: 'system' }[theme];
    applyTheme(next);
    ext.storage.local.set({ theme: next });
  });
  PanelTheme.onSystemChange(() => { if (theme === 'system') PanelTheme.apply('system'); });
  applyTheme(PanelTheme.readCache());
  ext.storage.local.get('theme').then((got) => applyTheme(['light', 'dark'].includes(got.theme) ? got.theme : 'system'), () => null);

  // The views: a tab bar (ARIA tabs, arrows move between them), one view at a time.
  const VIEWS = ['site', 'sources', 'network'];
  const tabs = new Map(VIEWS.map((v) => [v, document.getElementById(`be-view-${v}-tab`)]));
  let view = 'sources';
  let chosen = false;
  function showView(next, { focus = false, person = false } = {}) {
    view = next;
    if (person) chosen = true;
    for (const v of VIEWS) {
      const on = v === next;
      tabs.get(v).setAttribute('aria-selected', String(on));
      tabs.get(v).tabIndex = on ? 0 : -1;
      document.getElementById(`be-view-${v}`).hidden = !on;
    }
    if (focus) tabs.get(next).focus();
  }
  for (const [v, tab] of tabs) {
    tab.addEventListener('click', () => showView(v, { person: true }));
    tab.addEventListener('keydown', (event) => {
      const at = VIEWS.indexOf(v);
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: VIEWS.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      showView(VIEWS[(to + VIEWS.length) % VIEWS.length], { focus: true, person: true });
    });
  }
  globalThis.IlContoPanelViews = { show: showView, get view() { return view; } };
  // What lives in a view the person can't see is shown before it is used: the pinned bar's
  // "See the results" and getting started's steps go to Sources.
  document.addEventListener('click', (event) => {
    const target = event.target && event.target.closest ? event.target.closest('#be-pinned-see, [data-go]') : null;
    if (target) showView('sources', { person: true });
  }, true);
  for (const step of document.querySelectorAll('#be-setup [data-go]')) {
    step.addEventListener('click', () => {
      const go = step.getAttribute('data-go');
      if (go === 'be-add') {
        const add = document.getElementById('be-add');
        add.open = true;
        add.querySelector('summary').focus();
      } else {
        const node = document.getElementById(go);
        node.scrollIntoView({ block: 'center' });
        node.focus();
      }
    });
  }

  // The catalogue updates waiting for approval, with Review (runner/waiting-ui.js, Design C).
  globalThis.IlContoPanelWaiting = IlContoWaitingUi.mount(globalThis).ui;
  // The pause, as in the toolbar popup, on the active tab as it changes: the
  // start of the panel's one "On this site" block (Design D, 2026-11-29).
  // Followed below with the rest of "On this site", one tab for all of it (S16).
  const pause = IlContoPauseUi.mount(globalThis, { embedded: true }).ui;
  globalThis.IlContoPanelPause = pause;
  // The active tab's domains while you browse a supported site, live (ADR-1021).
  const browsing = IlContoActivityUi.mountTab(globalThis).ui;
  globalThis.IlContoPanelBrowsing = browsing;

  // Network: before any export, the active tab's site's adapter's last run.
  const page = globalThis.IlContoExportPage;
  const network = globalThis.IlContoExportNetwork;
  globalThis.IlContoPanelNetwork = network;
  const NO_SITE = words('panel_network_no_site');
  const NONE = words('panel_network_none');
  let networkHost = null;
  function showSite() {
    network.select((kept) => IlContoActivityUi.runFor(kept, networkHost), networkHost === null ? NO_SITE : NONE);
  }
  function showNetworkFor(url) {
    let host = null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') host = parsed.hostname;
    } catch { /* not a page's address */ }
    networkHost = host;
    if (!page.exported) showSite();
  }
  page.setIdle(showSite);
  // The connection, one chip beside the views: it opens Sources, at Your Il Conto.
  const chip = document.getElementById('be-ic-chip');
  function renderChip(now) {
    const state = words(now.connect ? 'panel_chip_connected' : 'panel_chip_not_connected');
    chip.textContent = state;
    chip.className = `be-chip ${now.connect ? 'be-chip-on' : 'be-chip-off'}`;
    chip.setAttribute('aria-label', words('panel_chip_label', { state }));
    chip.hidden = false;
  }
  page.onSteps(renderChip);
  chip.addEventListener('click', () => {
    showView('sources', { person: true });
    const target = page.connected ? document.getElementById('be-ic-disconnect') : document.getElementById('be-ic-url');
    target.scrollIntoView({ block: 'center' });
    target.focus();
  });
  // On this site: the active tab's adapters, followed as the Network section is.
  const here = IlContoHereUi.createHere(document, document.getElementById('be-here-host'), {
    page,
    pages: IlContoSourcePages,
    pagesUi: IlContoSourcePagesUi,
    timeZone: IlContoSourcePagesUi.timeZone,
    // The build page beside the tab (ADR-1180 decision 2); a check run's window (ADR-1185); a repair's files saved as a zip.
    open: (path) => ext.tabs.create({ url: ext.runtime.getURL(path), active: true }),
    since: () => IlContoAi.checkSince(Date.now()),
    save(name, files) {
      const bytes = Object.fromEntries(Object.entries(files).filter(([, text]) => typeof text === 'string').map(([file, text]) => [file, new TextEncoder().encode(text)]));
      const zip = IlContoLibs.zipSync(bytes, { level: 6 });
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([zip], { type: 'application/zip' })), download: name });
      document.body.appendChild(link);
      link.click();
      link.remove();
    },
  });
  globalThis.IlContoPanelHere = here;
  (async () => {
    const own = ext.tabs.getCurrent ? await ext.tabs.getCurrent() : undefined;
    const windowId = ext.windows ? (await ext.windows.getCurrent()).id : null;
    let followed = null;
    /** The tabs followed or shown, the latest last: where the panel goes back to when the one it follows closes. */
    let trail = [];
    // The tab's site drawn; until the person chose a view, This site when its site has an adapter, else Sources.
    const look = async (tabId) => {
      const shown = await here.show(tabId);
      if (!chosen && followed === tabId) showView(shown && shown.adapters && shown.adapters.length > 0 ? 'site' : 'sources');
    };
    /**
     * Follows tab `tabId`: the pause, the sites it reached, its export and
     * Network, all of that one tab, so they never say different things of
     * two (the usability review of 2026-12-17, S16).
     */
    const follow = async (tabId) => {
      // The tab "On this site" showed is one to go back to too, however it came to show it.
      const was = here.shown ? here.shown.tabId : null;
      if (typeof was === 'number' && was !== tabId) trail = [...trail.filter((id) => id !== was), was];
      followed = tabId;
      const tab = await ext.tabs.get(tabId).catch(() => null);
      if (tab && followed === tabId) {
        trail = [...trail.filter((id) => id !== tabId), tabId].slice(-20);
        pause.showFrom({ id: tab.id, windowId: tab.windowId });
        browsing.show(tab.id);
        showNetworkFor(tab.url || '');
        await look(tabId);
      }
    };
    /** None to follow (the panel opened in a tab of its own, alone): nothing said of any tab's site. */
    const none = async () => {
      followed = null;
      showNetworkFor('');
      await here.show(null);
    };
    ext.tabs.onActivated.addListener((info) => {
      if ((windowId === null || info.windowId === windowId) && (!own || info.tabId !== own.id)) follow(info.tabId);
    });
    ext.tabs.onUpdated.addListener((tabId, info) => {
      if (tabId !== followed) return;
      if (typeof info.url === 'string' || info.status === 'complete') {
        pause.refresh();
        browsing.show(tabId);
      }
      if (typeof info.url === 'string') {
        showNetworkFor(info.url);
        look(tabId).catch(() => null);
      }
    });
    // The tab it follows closed (a run's copy of the person's tab, once the run ended): the window's
    // active tab, else the last one followed still open, rather than a tab that is gone.
    ext.tabs.onRemoved.addListener(async (tabId) => {
      trail = trail.filter((id) => id !== tabId);
      if (tabId !== followed) return;
      const [active] = await ext.tabs.query(windowId === null ? { active: true, currentWindow: true } : { active: true, windowId }).catch(() => []);
      if (followed !== tabId) return;
      const open = (id) => ext.tabs.get(id).then(() => true, () => false);
      if (active && active.id !== tabId && (!own || active.id !== own.id)) return follow(active.id);
      for (const id of [...trail].reverse()) if (await open(id)) return follow(id);
      return none();
    });
    const [active] = await ext.tabs.query({ active: true, currentWindow: true });
    if (active && (!own || active.id !== own.id)) await follow(active.id);
    else await none();
  })().catch(() => null);
})();
