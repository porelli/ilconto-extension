// Il Conto extension: the toolbar popup (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opens the panel and the export page, and is the kill switch (the user's
// addition of 2026-11-24): the pause's controls (runner/pause-ui.js, the
// same as the side panel's), "Pause on <site>" and "Pause everywhere", with
// Resume and the last run's notice; the tab's domains while the person
// browses a supported site (ADR-1021), live; and the run's domains
// (runner/activity-ui.js), live while a run goes on.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  /**
   * The popup's own words, in the shared pages' languages: "Update all…"
   * opens the sources page (it updates nothing itself, so its name says it
   * leads on, the usability assessment of 2026-11-29).
   */
  const WORDS = {
    en: { update: 'Update all…', updateHint: 'Opens your sources in a tab, to update them all' },
    fr: { update: 'Tout mettre à jour…', updateHint: 'Ouvre vos sources dans un onglet, pour toutes les mettre à jour' },
  };

  /**
   * The popup over `doc`: the pause's controls `pause` (runner/pause-ui.js),
   * the panel and the export page through `api`, in `language`; `domains`
   * (runner/activity-ui.js's run card, or none) shows the last run of the
   * site of the tab it is over.
   */
  function createPopup(doc, api, firefox, pause, { language = 'en', domains = null } = {}) {
    const $ = (id) => doc.getElementById(id);
    const words = WORDS[language] || WORDS.en;
    const update = $('be-open-export');
    update.textContent = words.update;
    update.setAttribute('title', words.updateHint);
    update.setAttribute('lang', WORDS[language] ? language : 'en');

    /** The run card follows the tab's site (its address from the browser; none when it has gone). */
    async function follow(tab) {
      if (domains === null || !tab) return null;
      let host = null;
      try {
        host = new URL((await api.tabs.get(tab.id)).url).hostname || null;
      } catch {
        // No such tab, or no address: the latest run of any site.
      }
      await domains.forSite(host);
      return host;
    }
    /** The tab the popup is over: its pause and its site's last run. */
    async function show(tab) {
      try {
        return await pause.show(tab);
      } finally {
        await follow(tab);
      }
    }

    /** The panel: Chrome's side panel for the window, Firefox's sidebar. */
    async function openPanel() {
      if (firefox) await api.sidebarAction.open();
      else await api.sidePanel.open({ windowId: pause.tab.windowId });
    }
    /** The sources page: "Update all", to Il Conto or as files (ADR-1005, ADR-1041). */
    const openExport = () => api.tabs.create({ url: api.runtime.getURL('runner/export.html') });

    $('be-open-panel').addEventListener('click', () => openPanel());
    $('be-open-export').addEventListener('click', () => openExport());
    return { show, follow, render: pause.render, pause: pause.pause, resume: pause.resume, seen: pause.seen, openPanel, openExport };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  function start(root) {
    const { ui, ready } = root.IlContoPauseUi.mount(root);
    const domains = root.IlContoActivityUi.mount(root);
    const tab = root.IlContoActivityUi.mountTab(root);
    const language = root.IlContoSourcePagesUi.languageOf();
    root.IlContoPopup = createPopup(root.document, root.browser || root.chrome, isFirefox(root), ui, { language, domains: domains.ui });
    root.IlContoPopupActivity = domains.ui;
    root.IlContoPopupBrowsing = tab.ui;
    return Promise.all([ready.then(() => root.IlContoPopup.follow(ui.tab)), domains.ready, tab.ready]);
  }

  return { WORDS, createPopup, isFirefox, start };
});
