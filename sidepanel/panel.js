// Il Conto extension: the side panel (ADR-1041).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The panel is the sources page (runner/export-page.js, loaded first): the
// person's sources in the shared rows, "Update all" with "To Il Conto"
// and "Save files", the export's progress, their Il Conto. Around
// it: the pause on the active tab's site (runner/pause-ui.js), the active
// tab's domains while the person browses a supported site (ADR-1021), the
// theme, and the Network section, which shows the export's runs once one
// started, else the last run of the active tab's site's adapter (ADR-1002,
// decision 17), following the window's active tab (never the panel's own,
// when it is opened in a tab). At the top, "On this site" (runner/here-ui.js,
// ADR-1002 decision 28): the active tab's adapters, "Export now" and "Add as
// a source".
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

  // The catalogue updates waiting for approval, with Review (runner/waiting-ui.js, Design C).
  globalThis.IlContoPanelWaiting = IlContoWaitingUi.mount(globalThis).ui;
  // The pause, as in the toolbar popup, on the active tab as it changes: the
  // start of the panel's one "On this site" block (Design D, 2026-11-29).
  globalThis.IlContoPanelPause = IlContoPauseUi.mount(globalThis, { follow: true, embedded: true }).ui;
  // The active tab's domains while you browse a supported site, live (ADR-1021).
  globalThis.IlContoPanelBrowsing = IlContoActivityUi.mountTab(globalThis, { follow: true }).ui;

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
    const follow = async (tabId) => {
      followed = tabId;
      const tab = await ext.tabs.get(tabId).catch(() => null);
      if (tab && followed === tabId) {
        showNetworkFor(tab.url || '');
        await here.show(tabId);
      }
    };
    ext.tabs.onActivated.addListener((info) => {
      if ((windowId === null || info.windowId === windowId) && (!own || info.tabId !== own.id)) follow(info.tabId);
    });
    ext.tabs.onUpdated.addListener((tabId, info) => {
      if (tabId === followed && typeof info.url === 'string') {
        showNetworkFor(info.url);
        here.show(tabId).catch(() => null);
      }
    });
    const [active] = await ext.tabs.query({ active: true, currentWindow: true });
    if (active && (!own || active.id !== own.id)) await follow(active.id);
    else {
      showNetworkFor('');
      await here.show(null);
    }
  })().catch(() => null);
})();
