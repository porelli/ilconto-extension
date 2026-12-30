// Il Conto extension: the side panel (ADR-1041), by source (the redesign of
// 2026-12-19, step 2).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The panel's home and each source's screen are runner/panel-sources.js's,
// over the sources' engine (runner/export-page.js, loaded first): "Export
// all" and each source's own export, followed as they go. Around them: the
// theme, the connection beside the panel's short name (S29), Settings (its
// own page in a tab, runner/settings.html: connecting, adding and removing
// sources, where Export all sends; step 5 of the redesign), the same panel
// in a tab, the catalogue updates waiting for approval
// (runner/waiting-ui.js), and on the screen of the tab's site its pause
// (runner/pause-ui.js) and its live domains (ADR-1021).
//
// The panel follows the window's active tab (never the panel's own, when it
// is opened in a tab): its source's screen, else the home (until the person
// chose a screen; going to another tab is choosing it, but going to a page the
// panel opened, Settings say, and coming back from it is not: the screen
// stays as it was, home staying home). The pause, the tab's
// domains and the screen follow one tab together, so they never say
// different things of two; when it closes (a run's copy of the person's
// tab), the window's active tab, else the last one followed still open
// (the usability review of 2026-12-17, S16).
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
  // Chosen in Settings › Look (or another panel): applied here at once.
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.theme) applyTheme(['light', 'dark'].includes(changes.theme.newValue) ? changes.theme.newValue : 'system');
  });
  PanelTheme.onSystemChange(() => { if (theme === 'system') PanelTheme.apply('system'); });
  applyTheme(PanelTheme.readCache());
  ext.storage.local.get('theme').then((got) => applyTheme(['light', 'dark'].includes(got.theme) ? got.theme : 'system'), () => null);

  // The catalogue updates waiting for approval, with Review (runner/waiting-ui.js, Design C).
  globalThis.IlContoPanelWaiting = IlContoWaitingUi.mount(globalThis).ui;
  // The pause, on the screen of the tab's site: its controls alone (the screen has the rest).
  const pause = IlContoPauseUi.mount(globalThis, { embedded: true, bare: true, say: (text) => globalThis.IlContoExportPage.tell(text, { error: true }) }).ui;
  globalThis.IlContoPanelPause = pause;
  // The active tab's domains while you browse a supported site, live (ADR-1021): "This tab now".
  // Its summary and the network's counts are no status: the screen's own says the run's state, and what
  // "Who owns it?" and "Copy log" answered (one status region).
  const page = globalThis.IlContoExportPage;
  const say = (text) => page.tell(text);
  const browsing = IlContoActivityUi.mountTab(globalThis, { say }).ui;
  globalThis.IlContoPanelBrowsing = browsing;

  // A source's last run's network, on its screen (ADR-1002 decision 17).
  const network = IlContoActivityUi.createNetworkUi(document, document.getElementById('be-history-network'), ext, { prefix: 'be-network', empty: words('screen_history_none'), say });
  network.refresh().catch(() => null);
  globalThis.IlContoPanelNetwork = network;
  const screens = IlContoPanelSources.createPanelSources(document, {
    page,
    pages: IlContoSourcePages,
    pagesUi: IlContoSourcePagesUi,
    activity: IlContoActivity,
    activityUi: IlContoActivityUi,
    network,
    storage: ext.storage,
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
  globalThis.IlContoPanelScreens = screens;

  /** Settings (runner/settings.html) in a tab, at its part `part` (ilconto, sources, add, updating, ...; none: its top). */
  const openSettings = (part = null) => ext.tabs.create({ url: ext.runtime.getURL(part === null ? 'runner/settings.html' : `runner/settings.html#${part}`), active: true });
  // Getting started's steps: connect and add in Settings, Export all here.
  for (const step of document.querySelectorAll('#be-setup [data-go]')) {
    step.addEventListener('click', () => {
      const go = step.getAttribute('data-go');
      if (go.startsWith('settings:')) return openSettings(go.slice('settings:'.length));
      const node = document.getElementById(go);
      node.scrollIntoView({ block: 'center' });
      node.focus();
      return null;
    });
  }
  document.getElementById('be-settings').addEventListener('click', () => openSettings());
  document.getElementById('be-home-add').addEventListener('click', () => openSettings('add'));
  document.getElementById('be-ex-change').addEventListener('click', () => openSettings('updating'));
  document.getElementById('be-screen-manage').addEventListener('click', () => openSettings('sources'));
  // The connection, one chip beside the panel's name: it opens Settings, at Your Il Conto.
  const chip = document.getElementById('be-ic-chip');
  function renderChip(now) {
    const state = words(now.connect ? 'panel_chip_connected' : 'panel_chip_not_connected');
    chip.textContent = state;
    chip.className = `be-chip ${now.connect ? 'be-chip-on' : 'be-chip-off'}`;
    chip.setAttribute('aria-label', words('panel_chip_label', { state }));
    chip.hidden = false;
  }
  page.onSteps(renderChip);
  chip.addEventListener('click', () => openSettings('ilconto'));

  /**
   * The panel's start: its listeners, then the tab it follows first (the
   * window's active one, or none). Kept as IlContoPageStarted, which the
   * tests' page() waits on: a tab followed before it ends is replaced by
   * the start's own (accepted.e2e.mjs lost its screen so, 2026-12-30).
   */
  globalThis.IlContoPageStarted = (async () => {
    const own = ext.tabs.getCurrent ? await ext.tabs.getCurrent() : undefined;
    // The same panel in a tab, from the side panel or sidebar (none in a tab already).
    const inTab = document.getElementById('be-panel-tab');
    inTab.hidden = Boolean(own);
    inTab.addEventListener('click', () => ext.tabs.create({ url: ext.runtime.getURL('sidepanel/panel.html'), active: true }));
    const windowId = ext.windows ? (await ext.windows.getCurrent()).id : null;
    let followed = null;
    /** The tabs followed or shown, the latest last: where the panel goes back to when the one it follows closes. */
    let trail = [];
    /**
     * Follows tab `tabId`: the pause, the sites it reached and its site's
     * screen, all of that one tab (S16); `activated`: the person went to it.
     */
    const follow = async (tabId, activated = false, stay = false) => {
      if (typeof followed === 'number' && followed !== tabId) trail = [...trail.filter((id) => id !== followed), followed];
      followed = tabId;
      const tab = await ext.tabs.get(tabId).catch(() => null);
      if (tab && followed === tabId) {
        trail = [...trail.filter((id) => id !== tabId), tabId].slice(-20);
        pause.showFrom({ id: tab.id, windowId: tab.windowId });
        browsing.show(tab.id);
        await screens.followTab(tabId, { activated, stay });
      }
    };
    /** None to follow (the panel opened in a tab of its own, alone): nothing said of any tab's site. */
    const none = async () => {
      followed = null;
      await screens.followTab(null);
    };
    /**
     * The pages the panel opened (Settings, a Details page, Il Conto's review, a report: any tab
     * made just after a press on the panel, and the extension's own pages), and the tab active in
     * the panel's window before the one active now. Going to one of those pages, or coming back
     * from one (closing it, or leaving it for another tab), leaves the panel on the screen it
     * was on (the usability run of 2026-12-20: after Settings closed, the panel jumped to the
     * site's screen, so the person pressed "All sources" again). Going to another tab is the
     * person choosing it: the panel follows it, as it does when the tab goes to another site.
     */
    const opened = new Set();
    const gone = new Set();
    let pressedAt = -Infinity;
    let lastActive = null;
    const PRESSED_MS = 3000;
    for (const type of ['click', 'keydown']) document.addEventListener(type, () => { pressedAt = Date.now(); }, true);
    const extensionPage = (url) => typeof url === 'string' && url.startsWith(ext.runtime.getURL(''));
    ext.tabs.onCreated.addListener((tab) => {
      const mine = windowId === null || tab.windowId === windowId;
      if (mine && (Date.now() - pressedAt < PRESSED_MS || extensionPage(tab.pendingUrl) || extensionPage(tab.url))) opened.add(tab.id);
    });
    const exists = (id) => ext.tabs.get(id).then(() => true, () => false);
    /** How many of its window's tab activations the panel has handled (what the tests wait on). */
    let seen = 0;
    globalThis.IlContoPanelTabs = { get seen() { return seen; } };
    const activated = async (info) => {
      const before = lastActive;
      lastActive = info.tabId;
      if (own && info.tabId === own.id) return;
      const tab = await ext.tabs.get(info.tabId).catch(() => null);
      if (opened.has(info.tabId) || (tab && (extensionPage(tab.url) || extensionPage(tab.pendingUrl)))) {
        opened.add(info.tabId);
        return;
      }
      const back = before !== null && (opened.has(before) || gone.has(before) || !(await exists(before)));
      if (lastActive === info.tabId) await follow(info.tabId, !back, back);
    };
    ext.tabs.onActivated.addListener((info) => {
      if (windowId !== null && info.windowId !== windowId) return;
      activated(info).catch(() => null).finally(() => { seen += 1; });
    });
    ext.tabs.onUpdated.addListener((tabId, info) => {
      if (tabId !== followed) return;
      if (typeof info.url === 'string' || info.status === 'complete') {
        pause.refresh();
        browsing.show(tabId);
        // Its site again once the page is there too (the address it reports may still be the last page's before).
        screens.followTab(tabId).catch(() => null);
      }
    });
    // The tab it follows closed (a run's copy of the person's tab, once the run ended): the window's
    // active tab, else the last one followed still open, rather than a tab that is gone.
    ext.tabs.onRemoved.addListener(async (tabId) => {
      gone.add(tabId);
      trail = trail.filter((id) => id !== tabId);
      if (tabId !== followed) return;
      const [active] = await ext.tabs.query(windowId === null ? { active: true, currentWindow: true } : { active: true, windowId }).catch(() => []);
      if (followed !== tabId) return;
      const open = (id) => ext.tabs.get(id).then(() => true, () => false);
      if (active && active.id !== tabId && (!own || active.id !== own.id) && !opened.has(active.id)) return follow(active.id, false, true);
      for (const id of [...trail].reverse()) if (await open(id)) return follow(id, false, true);
      return none();
    });
    const [active] = await ext.tabs.query({ active: true, currentWindow: true });
    lastActive = active ? active.id : null;
    if (active && (!own || active.id !== own.id)) await follow(active.id);
    else await none();
  })().catch(() => null);
})();
