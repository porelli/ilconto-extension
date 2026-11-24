// Il Conto extension: the toolbar popup (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opens the panel and the export page, and is the kill switch (the user's addition of
// 2026-11-24): "Pause on <site>" (the institution's domains) and "Pause
// everywhere", until the person resumes, for an hour or until the browser
// restarts; while paused it says so ("Paused on <site>") with Resume. It
// shows the last run's notice of what the guard blocked, until dismissed.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');

  /** How long a pause lasts, said plainly. */
  function untilText(until) {
    if (until === 'resume') return 'until you resume';
    if (until === 'restart') return 'until the browser restarts';
    const at = new Date(until);
    return `until ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  }

  /** What the popup says of a tab's state (the background's `pause-state`). */
  function describe(state) {
    const { site, paused } = state;
    if (paused !== null && paused.scope === 'everywhere') {
      return { text: `Paused everywhere, ${untilText(paused.until)}. Nothing of the extension runs on any site.`, resume: 'everywhere', site: false, all: false };
    }
    if (paused !== null) {
      return { text: `Paused on ${paused.label}, ${untilText(paused.until)}. Nothing of the extension runs there.`, resume: paused.id, site: false, all: true };
    }
    if (site === null) return { text: "The extension doesn't run on this page.", resume: null, site: false, all: true };
    return { text: `The extension runs on ${site.label}.`, resume: null, site: `Pause on ${site.label}`, all: true };
  }

  /** One blocked host of a notice, as the popup lists it: host, method and time. */
  function blockedLine(b) {
    const at = new Date(b.at);
    return `${b.host}: ${b.method || 'a request'} at ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }

  /** The popup over `doc`, talking to the background through `api`. */
  function createPopup(doc, api, firefox) {
    const $ = (id) => doc.getElementById(id);
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      throw new Error((answer && answer.error && answer.error.message) || "the extension didn't answer");
    };
    let tab = null;

    function said(text) {
      const el = $('be-popup-status');
      el.textContent = text;
      el.className = text ? 'be-status error' : 'be-status';
    }

    function render(state) {
      const d = describe(state);
      $('be-pause-state').textContent = d.text;
      $('be-pause-site').hidden = d.site === false;
      $('be-pause-site').textContent = d.site || '';
      $('be-pause-all').hidden = !d.all;
      $('be-pause-choose').hidden = d.resume !== null && !d.all;
      $('be-resume').hidden = d.resume === null;
      $('be-resume').dataset.id = d.resume || '';
      const notice = state.notice;
      $('be-notice').hidden = notice === null || notice.seen;
      if (notice !== null) {
        $('be-notice-text').textContent = notice.notice.text;
        $('be-notice-hosts').replaceChildren(...notice.notice.blocked.map((b) => Object.assign(doc.createElement('li'), { textContent: blockedLine(b) })));
      }
      return d;
    }

    /** Shows `forTab`'s state. */
    async function show(forTab) {
      tab = forTab;
      return render(await ask({ action: 'pause-state', tabId: tab.id }));
    }

    async function act(message) {
      try {
        await ask(message);
        said('');
      } catch (error) {
        said(error.message);
      }
      return show(tab);
    }

    const pause = (scope) => act({ action: 'pause', scope, tabId: tab.id, until: $('be-until').value });
    const resume = () => act({ action: 'resume', id: $('be-resume').dataset.id });
    const seen = () => act({ action: 'notice-seen' });

    /** The panel: Chrome's side panel for the window, Firefox's sidebar. */
    async function openPanel() {
      if (firefox) await api.sidebarAction.open();
      else await api.sidePanel.open({ windowId: tab.windowId });
    }

    $('be-pause-site').addEventListener('click', () => pause('site'));
    $('be-pause-all').addEventListener('click', () => pause('everywhere'));
    $('be-resume').addEventListener('click', () => resume());
    $('be-notice-seen').addEventListener('click', () => seen());
    /** The export page: "Export all", "Export to Il Conto", "Save files" (ADR-1005). */
    const openExport = () => api.tabs.create({ url: api.runtime.getURL('runner/export.html') });

    $('be-open-panel').addEventListener('click', () => openPanel());
    $('be-open-export').addEventListener('click', () => openExport());
    return { show, render, pause, resume, seen, openPanel, openExport };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  async function start(root) {
    const api = root.browser || root.chrome;
    const popup = createPopup(root.document, api, isFirefox(root));
    root.IlContoPopup = popup;
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    return popup.show(tab);
  }

  return { untilText, describe, blockedLine, createPopup, isFirefox, start };
});
