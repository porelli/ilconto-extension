// Il Conto extension: the toolbar popup (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opens the panel and the export page, and is the kill switch (the user's
// addition of 2026-11-24): the pause's controls (runner/pause-ui.js, the
// same as the side panel's), "Pause on <site>" and "Pause everywhere", with
// Resume and the last run's notice; the tab's domains while the person
// browses a supported site (ADR-1021), live, their groups folded; and the
// run's summary (runner/activity-ui.js), live while a run goes on, with "See
// in the panel" for its requests and domains. Above it all, when the
// popup and the background run different builds, "Reload the extension"
// (runner/stale-ui.js), as the side panel and the sources page say it.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n) => {
  'use strict';

  /**
   * The popup over `doc`: the pause's controls `pause` (runner/pause-ui.js),
   * the panel and the export page through `api`, in `language`; `domains`
   * (runner/activity-ui.js's run card, or none) shows the last run of the
   * site of the tab it is over, and `browsing` (runner/activity-ui.js's
   * tab section, or none) the sites that tab reached. Its words are the extension's tables'
   * (runner/i18n.js): "Update all…" opens the sources page (it updates
   * nothing itself, so its name says it leads on, the usability assessment
   * of 2026-11-29).
   */
  function createPopup(doc, api, firefox, pause, { language = 'en', domains = null, browsing = null } = {}) {
    const $ = (id) => doc.getElementById(id);
    const t = I18n.words(I18n.language(language));
    const update = $('be-open-export');
    update.textContent = t('popup_update');
    update.setAttribute('title', t('popup_update_hint'));
    update.setAttribute('lang', t.langOf('popup_update'));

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
    /**
     * The tab the popup is over: its pause, its site's last run and the
     * sites it reached, all of that one tab (one answer per tab, the
     * usability review of 2026-12-17, S16).
     */
    async function show(tab) {
      try {
        return await pause.show(tab);
      } finally {
        await follow(tab);
        if (browsing !== null && tab) await browsing.show(tab.id);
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
    // The last run's summary alone, with "See in the panel" (the usability review of 2026-12-11).
    const domains = root.IlContoActivityUi.mount(root, { panel: () => root.IlContoPopup.openPanel() });
    const tab = root.IlContoActivityUi.mountTab(root);
    const language = root.IlContoI18n.here();
    // The popup's static words (its data-i18n keys).
    root.IlContoI18n.localize(root.document, language);
    // The catalogue updates waiting for approval (Design C), right under the pause.
    const waiting = root.IlContoWaitingUi.mount(root);
    // "Reload the extension" when the background runs another build (finding #15 of 2026-11-29).
    const stale = root.IlContoStaleUi.mount(root);
    root.IlContoPopupStale = stale.ui;
    root.IlContoPopupWaiting = waiting.ui;
    root.IlContoPopup = createPopup(root.document, root.browser || root.chrome, isFirefox(root), ui, { language, domains: domains.ui, browsing: tab.ui });
    root.IlContoPopupActivity = domains.ui;
    root.IlContoPopupBrowsing = tab.ui;
    return Promise.all([ready.then(() => root.IlContoPopup.follow(ui.tab)), domains.ready, tab.ready, waiting.ready, stale.ready]);
  }

  return { createPopup, isFirefox, start };
});
