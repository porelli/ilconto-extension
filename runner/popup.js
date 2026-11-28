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

  /** The popup over `doc`: the pause's controls `pause` (runner/pause-ui.js), the panel and the export page through `api`. */
  function createPopup(doc, api, firefox, pause) {
    const $ = (id) => doc.getElementById(id);

    /** The panel: Chrome's side panel for the window, Firefox's sidebar. */
    async function openPanel() {
      if (firefox) await api.sidebarAction.open();
      else await api.sidePanel.open({ windowId: pause.tab.windowId });
    }
    /** The sources page: "Update all", to Il Conto or as files (ADR-1005, ADR-1041). */
    const openExport = () => api.tabs.create({ url: api.runtime.getURL('runner/export.html') });

    $('be-open-panel').addEventListener('click', () => openPanel());
    $('be-open-export').addEventListener('click', () => openExport());
    return { show: pause.show, render: pause.render, pause: pause.pause, resume: pause.resume, seen: pause.seen, openPanel, openExport };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  function start(root) {
    const { ui, ready } = root.IlContoPauseUi.mount(root);
    const domains = root.IlContoActivityUi.mount(root);
    const tab = root.IlContoActivityUi.mountTab(root);
    root.IlContoPopup = createPopup(root.document, root.browser || root.chrome, isFirefox(root), ui);
    root.IlContoPopupActivity = domains.ui;
    root.IlContoPopupBrowsing = tab.ui;
    return Promise.all([ready, domains.ready, tab.ready]);
  }

  return { createPopup, isFirefox, start };
});
