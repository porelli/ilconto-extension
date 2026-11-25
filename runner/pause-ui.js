// Il Conto extension: the pause's controls, one component for the toolbar
// popup and the side panel (ADR-1002, the user's additions of 2026-11-24).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// For a tab it says whether the extension runs on the tab's site or is
// paused there or everywhere, and offers "Pause on <site>" and "Pause
// everywhere" (until the person resumes, for an hour or until the browser
// restarts) or Resume; and the last run's notice of what the guard blocked,
// until dismissed. The pause itself is the background's (runner/pause.js);
// this asks it and shows its answer. Every copy of it shows the change made
// from another at once: it listens for the pause's and the notice's storage
// changes. The side panel's copy follows the window's active tab.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPauseUi = api;
})(globalThis, () => {
  'use strict';

  /** The storage the background keeps the pause and the last notice in (runner/pause.js, runner/background.js). */
  const KEYS = ['ilconto.pause', 'ilconto.notice'];
  /** How long a pause lasts, as the person picks it (runner/pause.js's UNTIL). */
  const DURATIONS = [
    ['resume', 'Until I resume'],
    ['hour', 'For 1 hour'],
    ['restart', 'Until the browser restarts'],
  ];

  const pad = (n) => String(n).padStart(2, '0');

  /** How long a pause lasts, said plainly. */
  function untilText(until) {
    if (until === 'resume') return 'until you resume';
    if (until === 'restart') return 'until the browser restarts';
    const at = new Date(until);
    return `until ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  }

  /** What the controls say of a tab's state (the background's `pause-state`). */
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

  /** One blocked host of a notice, as the controls list it: host, method and time. */
  function blockedLine(b) {
    const at = new Date(b.at);
    return `${b.host}: ${b.method || 'a request'} at ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }

  /**
   * The controls' elements, made in `host`: the same in the popup and the
   * panel, in the order the keyboard reaches them (Resume first, then how
   * long, then what to pause; the notice's Dismiss last).
   */
  function build(doc, host) {
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k === 'hidden') node.hidden = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    const button = (id, kind, text, hidden = false) => el('button', { class: `be-action-btn ${kind}`, id, type: 'button', text, hidden });
    const els = {
      state: el('p', { id: 'be-pause-state', class: 'be-pause-state', role: 'status' }),
      resume: button('be-resume', 'primary', 'Resume', true),
      until: el('select', { id: 'be-until', class: 'be-until' }, ...DURATIONS.map(([value, text]) => el('option', { value, text }))),
      site: button('be-pause-site', 'secondary', '', true),
      all: button('be-pause-all', 'secondary', 'Pause everywhere'),
      status: el('p', { id: 'be-pause-status', class: 'be-status', role: 'alert' }),
      noticeText: el('p', { id: 'be-notice-text' }),
      hosts: el('ul', { id: 'be-notice-hosts', class: 'be-notice-hosts', 'aria-label': 'What was blocked' }),
      seen: el('button', { class: 'be-link', id: 'be-notice-seen', type: 'button', text: 'Dismiss' }),
    };
    els.choose = el('div', { id: 'be-pause-choose', class: 'be-pause-choose' },
      el('label', { class: 'be-note', for: 'be-until', text: 'For how long' }), els.until, els.site, els.all);
    els.notice = el('section', { class: 'be-panel be-pause', id: 'be-notice', 'aria-labelledby': 'be-notice-title', hidden: true },
      el('h3', { class: 'be-section-title' }, el('span', { id: 'be-notice-title', text: 'The last run' })),
      els.noticeText, els.hosts, els.seen);
    host.appendChild(el('section', { class: 'be-panel be-pause', id: 'be-pause', 'aria-labelledby': 'be-pause-title' },
      el('h3', { class: 'be-section-title' }, el('span', { id: 'be-pause-title', text: 'On this site' })),
      els.state, els.resume, els.choose, els.status));
    host.appendChild(els.notice);
    return els;
  }

  /**
   * The controls in `host` of `doc`, talking to the background through
   * `api`. `follow` (the side panel): show the window's active tab as it
   * changes.
   */
  function createPauseUi(doc, host, api, { follow = false } = {}) {
    const els = build(doc, host);
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      throw new Error((answer && answer.error && answer.error.message) || "the extension didn't answer");
    };
    let tab = null;
    let asked = 0;

    function said(text) {
      els.status.textContent = text;
      els.status.className = text ? 'be-status error' : 'be-status';
    }

    /** Whether a control is out of sight now. */
    const gone = (node) => node.hidden || (node === els.seen && els.notice.hidden) || ((node === els.site || node === els.all) && els.choose.hidden);

    function render(state) {
      const was = doc.activeElement;
      const d = describe(state);
      els.state.textContent = d.text;
      els.site.hidden = d.site === false;
      els.site.textContent = d.site || '';
      els.all.hidden = !d.all;
      els.choose.hidden = d.resume !== null && !d.all;
      els.resume.hidden = d.resume === null;
      els.resume.dataset.id = d.resume || '';
      const notice = state.notice;
      els.notice.hidden = notice === null || notice.seen;
      if (notice !== null) {
        els.noticeText.textContent = notice.notice.text;
        els.hosts.replaceChildren(...notice.notice.blocked.map((b) => Object.assign(doc.createElement('li'), { textContent: blockedLine(b) })));
      }
      // The keyboard's place, if the control it was on went away: Resume, or what pauses.
      if ([els.site, els.all, els.resume, els.seen].includes(was) && gone(was)) [els.resume, els.site, els.all].find((node) => !gone(node)).focus();
      return d;
    }

    /** Shows `forTab`'s state: what it says (null if a newer answer came first). */
    async function show(forTab) {
      tab = forTab;
      asked += 1;
      const mine = asked;
      const state = await ask({ action: 'pause-state', tabId: tab.id });
      return mine === asked ? render(state) : null;
    }

    /** Shows the tab again (a change made elsewhere), saying what failed. */
    const refresh = () => show(tab).catch((error) => said(error.message));

    async function act(message) {
      try {
        await ask(message);
        said('');
      } catch (error) {
        said(error.message);
      }
      return show(tab);
    }

    const pause = (scope) => act({ action: 'pause', scope, tabId: tab.id, until: els.until.value });
    const resume = () => act({ action: 'resume', id: els.resume.dataset.id });
    const seen = () => act({ action: 'notice-seen' });

    els.site.addEventListener('click', () => pause('site'));
    els.all.addEventListener('click', () => pause('everywhere'));
    els.resume.addEventListener('click', () => resume());
    els.seen.addEventListener('click', () => seen());

    // A pause or a notice changed (from the other copy, a pause's hour
    // ending, a run): show it.
    api.storage.onChanged.addListener((changes) => {
      if (tab !== null && KEYS.some((key) => Object.prototype.hasOwnProperty.call(changes, key))) refresh();
    });

    /**
     * Follows the active tab of `windowId` (null: any window's), never
     * `own`'s: the page's own tab, when the panel is opened in one (a
     * sidebar's and a side panel's have none).
     */
    function followTabs(windowId, own) {
      api.tabs.onActivated.addListener((info) => {
        if ((windowId === null || info.windowId === windowId) && info.tabId !== own) show({ id: info.tabId, windowId: info.windowId }).catch((error) => said(error.message));
      });
      api.tabs.onUpdated.addListener((tabId, info) => {
        if (tab !== null && tabId === tab.id && (info.status === 'complete' || typeof info.url === 'string')) refresh();
      });
    }

    /** Shows the active tab of this window, and with `follow` keeps to it. */
    async function start() {
      const [active] = await api.tabs.query({ active: true, currentWindow: true });
      if (follow) {
        const own = api.tabs.getCurrent ? await api.tabs.getCurrent() : undefined;
        followTabs(api.windows ? (await api.windows.getCurrent()).id : null, own ? own.id : null);
      }
      return show(active);
    }

    return { show, render, refresh, pause, resume, seen, said, start, get tab() { return tab; } };
  }

  /** In a page: the controls in `#be-pause-host`, on the active tab (the side panel's, following it). */
  function mount(root, options) {
    const api = root.browser || root.chrome;
    const ui = createPauseUi(root.document, root.document.getElementById('be-pause-host'), api, options);
    return { ui, ready: ui.start().catch((error) => ui.said(error.message)) };
  }

  return { KEYS, DURATIONS, untilText, describe, blockedLine, build, createPauseUi, mount };
});
