// Il Conto extension: the pause's controls, one component for the toolbar
// popup and the side panel (ADR-1002, the user's additions of 2026-11-24).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// For a tab it says whether the extension runs on the tab's site or is
// paused there or everywhere, and offers "Pause on <site>" and "Pause
// everywhere" (until the person resumes, for an hour or until the browser
// restarts) or Resume; and the last run's notice of what the guard blocked,
// until dismissed: that of the tab's site's adapters, kept per adapter;
// on another site, another's not yet dismissed, named ("Example Bank's last
// run", the usability review of 2026-12-11), never under this site's name. The pause itself is the background's (runner/pause.js);
// this asks it and shows its answer. Every copy of it shows the change made
// from another at once: it listens for the pause's and the notice's storage
// changes. The side panel's copy follows the window's active tab.
//
// Where an adapter's details are (the user's request of 2026-11-25: Firefox
// had them only behind the panel's icon): after the site's controls (so
// Resume stays first for the keyboard), "Details of <adapter>" for each
// adapter of the tab's site, and after the notice "Adapters and their
// details", the adapters page; each opens in a tab of its own.
//
// In the popup the controls are a section of their own, "On this site"; in
// the side panel (`embedded`) they open the panel's one "On this site" block,
// which holds the site's export too (Design D, decided with the user
// 2026-11-29). Their words are the extension's tables' (runner/i18n.js), in
// the page's language.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPauseUi = api;
})(globalThis, (I18n) => {
  'use strict';

  /** The storage the background keeps the pause and the last notice in (runner/pause.js, runner/background.js). */
  const KEYS = ['ilconto.pause', 'ilconto.notice', 'ilconto.notices'];
  /** How long a pause lasts, as the person picks it (runner/pause.js's UNTIL), with its words' key. */
  const DURATIONS = [
    ['resume', 'pause_for_resume'],
    ['hour', 'pause_for_hour'],
    ['restart', 'pause_for_restart'],
  ];

  const pad = (n) => String(n).padStart(2, '0');
  /** The words of a language (`t`), English when none is given. */
  const english = () => I18n.words(I18n.BASE);

  /** How long a pause lasts, said plainly. */
  function untilText(until, t = english()) {
    if (until === 'resume') return t('pause_until_resume');
    if (until === 'restart') return t('pause_until_restart');
    const at = new Date(until);
    return t('pause_until_time', { time: `${pad(at.getHours())}:${pad(at.getMinutes())}` });
  }

  /**
   * What the controls say when an ask fails, by the background's code: a
   * plain sentence, never the error's own words. An abort (the browser
   * stopping a step, as a pause loading the pages again can make it do) is
   * no failure of the person's: it is said only if nothing changed.
   */
  const SAID = {
    not_supported: 'pause_said_not_supported',
    tab_gone: 'pause_said_tab_gone',
    sites_unknown: 'pause_said_sites_unknown',
    no_answer: 'pause_said_no_answer',
  };
  const FAILED = 'pause_failed';
  /** What an action that was done, but not all of it, says. */
  const UNFINISHED = 'pause_unfinished';

  /** The sentence for a failed ask's error (`code` from the background). */
  function sentence(error, t = english()) {
    const code = error && error.code;
    return t(Object.prototype.hasOwnProperty.call(SAID, code) ? SAID[code] : FAILED);
  }

  /** What the controls say of a tab's state (the background's `pause-state`). */
  function describe(state, t = english()) {
    const { site, paused } = state;
    if (paused !== null && paused.scope === 'everywhere') {
      return { text: t('pause_paused_everywhere', { until: untilText(paused.until, t) }), resume: 'everywhere', site: false, all: false };
    }
    if (paused !== null) {
      return { text: t('pause_paused_on', { site: paused.label, until: untilText(paused.until, t) }), resume: paused.id, site: false, all: true };
    }
    if (site === undefined) return { text: t('pause_state_unknown'), resume: null, site: false, all: true };
    if (site === null) return { text: t('pause_state_none'), resume: null, site: false, all: true };
    return { text: t('pause_state_runs', { site: site.label }), resume: null, site: t('pause_on', { site: site.label }), all: true };
  }

  /**
   * One blocked host of a notice, as the controls list it: host, the note
   * the adapter gives a known blocked host (ADR-1011), method (a write's
   * with its path, and "with a query", never the query: ADR-1002 decision
   * 27) and time.
   */
  function blockedLine(b, t = english()) {
    const at = new Date(b.at);
    const note = typeof b.note === 'string' ? ` (${b.note})` : '';
    const where = typeof b.path === 'string' ? ` ${b.query ? t('pause_blocked_query', { path: b.path }) : b.path}` : '';
    // A known page write (ADR-1011's amendment of 2026-11-27): its URL as the manifest writes it.
    const what = b.known ? `${b.known.method} ${b.known.url}` : b.method ? `${b.method}${where}` : t('pause_blocked_request');
    return t('pause_blocked_line', { host: `${b.host}${note}`, what, time: `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}` });
  }

  /** The adapters page, and adapter `id`'s Details page (runner/adapter-details.html). */
  const ADAPTERS = 'runner/adapters.html';
  const detailsPage = (id) => `runner/adapter-details.html?id=${encodeURIComponent(id)}`;

  /**
   * The controls' elements, made in `host`: the same in the popup and the
   * panel, in the order the keyboard reaches them (Resume first, then how
   * long, then what to pause, then the site's adapters' Details; the
   * notice's Dismiss; the adapters page's link last), in words `t`.
   * `embedded` (the side panel): the controls open the page's own "On this
   * site" block, so they have no section or heading of their own, and the
   * last run's notice is a part of that block (`h3`); how long and what to
   * pause fold under one "Pause..." (the usability review of 2026-12-11:
   * the state in one line, the full controls on asking). `bare` (the side
   * panel's screen of a source, the redesign of 2026-12-19): the controls
   * alone, the state not a status region of its own (the screen has one),
   * no notice (a run's blocked hosts are on its source's screen) and no
   * links to the adapters page. `details` false (the popup, about its tab's
   * source only, the redesign of 2026-12-19): no "Details of <adapter>"
   * either (the panel has them). `routed` (the page's one status region
   * says what failed): the status line is no alert of its own.
   */
  function build(doc, host, t = english(), { embedded = false, bare = false, details = true, routed = false } = {}) {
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
      state: el('p', bare ? { id: 'be-pause-state', class: 'be-pause-state' } : { id: 'be-pause-state', class: 'be-pause-state', role: 'status' }),
      details: el('p', { id: 'be-site-details', class: 'be-site-details', hidden: true }),
      resume: button('be-resume', 'primary', t('pause_resume'), true),
      until: el('select', { id: 'be-until', class: 'be-until' }, ...DURATIONS.map(([value, key]) => el('option', { value, text: t(key) }))),
      site: button('be-pause-site', 'secondary', '', true),
      all: button('be-pause-all', 'secondary', t('pause_everywhere')),
      status: el('p', routed ? { id: 'be-pause-status', class: 'be-status' } : { id: 'be-pause-status', class: 'be-status', role: 'alert' }),
      noticeTitle: el('span', { id: 'be-notice-title', text: t('pause_notice_title') }),
      noticeText: el('p', { id: 'be-notice-text' }),
      hosts: el('ul', { id: 'be-notice-hosts', class: 'be-notice-hosts', 'aria-label': t('pause_blocked_list') }),
      seen: el('button', { class: 'be-link', id: 'be-notice-seen', type: 'button', text: t('pause_dismiss') }),
    };
    els.choose = el('div', { id: 'be-pause-choose', class: 'be-pause-choose' },
      el('label', { class: 'be-note', for: 'be-until', text: t('pause_how_long') }), els.until, els.site, els.all);
    els.notice = el('section', { class: embedded ? 'be-pause be-subsection' : 'be-panel be-pause', id: 'be-notice', 'aria-labelledby': 'be-notice-title', hidden: true },
      el(embedded ? 'h3' : 'h2', { class: 'be-section-title' }, els.noticeTitle),
      els.noticeText, els.hosts, els.seen);
    els.moreSummary = embedded ? el('summary', { id: 'be-pause-more-title', text: t('pause_menu') }) : null;
    els.more = embedded ? el('details', { class: 'be-fold be-pause-more', id: 'be-pause-more' }, els.moreSummary, els.choose) : null;
    const controls = [els.state, els.resume, els.more || els.choose, els.status, ...(details ? [els.details] : [])];
    host.appendChild(embedded
      ? el('div', { class: 'be-pause', id: 'be-pause' }, ...controls)
      : el('section', { class: 'be-panel be-pause', id: 'be-pause', 'aria-labelledby': 'be-pause-title' },
        el('h2', { class: 'be-section-title' }, el('span', { id: 'be-pause-title', text: t('pause_title') })), ...controls));
    els.adapters = el('a', { id: 'be-open-adapters', class: 'be-adapters-link', text: t('pause_adapters') });
    if (bare) return els;
    host.appendChild(els.notice);
    host.appendChild(el('p', { class: 'be-adapters-row' }, els.adapters));
    return els;
  }

  /**
   * The controls in `host` of `doc`, talking to the background through
   * `api`. `follow` (the side panel): show the window's active tab as it
   * changes; `embedded` (the side panel): within the page's "On this site"
   * block; `bare` (the side panel's screen of a source): the controls
   * alone (`build`); `language`: its words' (the browser's by default);
   * `say` (the page's one status region, the redesign of 2026-12-19): what
   * failed is said there too, the status line no alert of its own.
   */
  function createPauseUi(doc, host, api, { follow = false, embedded = false, bare = false, details = true, language = I18n.here(), say = null } = {}) {
    const t = I18n.words(I18n.language(language));
    const els = build(doc, host, t, { embedded, bare, details, routed: say !== null });
    /** A link to the extension's page `file`, opened in a tab of its own. */
    const link = (node, file) => {
      const url = api.runtime.getURL(file);
      node.setAttribute('href', url);
      node.addEventListener('click', (event) => {
        if (event) event.preventDefault();
        return api.tabs.create({ url });
      });
      return node;
    };
    link(els.adapters, ADAPTERS);
    const failure = (code, message) => Object.assign(new Error(message), { code });
    /** The background's answer: asked again once if none came (Chrome's worker starting again). */
    const ask = async (message) => {
      let answer;
      for (let i = 0; i < 2 && !answer; i += 1) {
        try {
          answer = await api.runtime.sendMessage(message);
        } catch {
          answer = undefined;
        }
      }
      if (answer && answer.ok) return answer.value;
      if (!answer || !answer.error) throw failure('no_answer', t('pause_said_no_answer'));
      throw failure(answer.error.code || 'failed', String(answer.error.message));
    };
    let tab = null;
    let asked = 0;
    let state = null;

    /** Says `text` in the status line (`kind`: what failed, so a later success clears it). */
    function said(text, kind = '') {
      els.status.textContent = text;
      els.status.className = text ? 'be-status error' : 'be-status';
      els.status.dataset.failed = text ? kind : '';
      if (text && say !== null) say(text);
    }

    /** Whether a control is out of sight now. */
    const gone = (node) => node.hidden || (node === els.seen && els.notice.hidden) || ((node === els.site || node === els.all) && (els.choose.hidden || (els.more !== null && !els.more.open)));

    function render(shown) {
      state = shown;
      const was = doc.activeElement;
      const d = describe(shown, t);
      els.state.textContent = d.text;
      // The site's adapters, each a link to its Details page.
      const adapters = (shown.site && shown.site.adapters) || [];
      els.details.replaceChildren(...adapters.map((a) => link(Object.assign(doc.createElement('a'), {
        className: 'be-link be-site-adapter', textContent: t('pause_details', { name: a.name }),
      }), detailsPage(a.id))));
      els.details.hidden = adapters.length === 0;
      els.site.hidden = d.site === false;
      els.site.textContent = d.site || '';
      els.all.hidden = !d.all;
      els.choose.hidden = d.resume !== null && !d.all;
      if (els.more !== null) els.more.hidden = els.choose.hidden;
      els.resume.hidden = d.resume === null;
      els.resume.dataset.id = d.resume || '';
      // This site's adapters' last notice; else another site's not dismissed, named.
      const other = shown.notice === null && shown.other ? shown.other : null;
      const notice = other || shown.notice;
      els.notice.hidden = notice === null || notice.seen;
      els.noticeTitle.textContent = other === null ? t('pause_notice_title') : t('pause_notice_title_other', { name: other.name });
      els.seen.dataset.adapter = notice === null || !notice.adapter ? '' : notice.adapter.id;
      if (notice !== null) {
        // Its words, coded by the background (runner/runs.js), in the page's language; else its text.
        els.noticeText.textContent = notice.notice.words ? t.word(notice.notice.words) : notice.notice.text;
        els.hosts.replaceChildren(...notice.notice.blocked.map((b) => Object.assign(doc.createElement('li'), { textContent: blockedLine(b, t) })));
      }
      // The keyboard's place, if the control it was on went away: Resume, or what pauses.
      if ([els.site, els.all, els.resume, els.seen].includes(was) && gone(was)) ([els.resume, els.site, els.all].find((node) => !gone(node)) || els.moreSummary).focus();
      return d;
    }

    /**
     * Shows `forTab`'s state: what it says (null if a newer ask came
     * first). A failure throws, the last state shown staying as it was.
     */
    async function show(forTab) {
      tab = forTab;
      asked += 1;
      const mine = asked;
      try {
        const shown = await ask({ action: 'pause-state', tabId: tab.id });
        return mine === asked ? render(shown) : null;
      } catch (error) {
        if (mine !== asked) return null;
        throw error;
      }
    }

    /** Shows the tab again (a change made elsewhere), saying plainly what failed. */
    const refresh = () => show(tab).then(
      (d) => {
        if (d !== null && els.status.dataset.failed === 'state') said('');
        return d;
      },
      (error) => {
        said(sentence(error, t), 'state');
        return null;
      },
    );

    /** Whether the state shown is what `message` asked for: then nothing failed for the person. */
    function took(message) {
      if (state === null) return false;
      if (message.action === 'pause') return state.paused !== null && (message.scope !== 'everywhere' || state.paused.scope === 'everywhere');
      if (message.action === 'resume') return state.paused === null || (state.paused.scope === 'everywhere' ? 'everywhere' : state.paused.id) !== message.id;
      const left = [state.notice, state.other].find((n) => n && (n.adapter ? n.adapter.id : '') === (message.adapter || ''));
      return left === undefined || left.seen;
    }

    /**
     * Does `message`, then shows the tab's state again whatever happened, so
     * Resume is there wherever something is paused. A failure is said
     * plainly, and only if the state doesn't show the change asked for.
     */
    async function act(message) {
      let failed = null;
      let done = true;
      try {
        const answer = await ask(message);
        done = !(answer && answer.done === false);
      } catch (error) {
        failed = error;
      }
      let d = null;
      try {
        d = await show(tab);
      } catch (error) {
        failed ||= error;
      }
      if (took(message) && (failed === null || d !== null)) said(done ? '' : t(UNFINISHED));
      else said(sentence(failed, t));
      return d;
    }

    const pause = (scope) => act({ action: 'pause', scope, tabId: tab.id, until: els.until.value });
    const resume = () => act({ action: 'resume', id: els.resume.dataset.id });
    const seen = () => act({ action: 'notice-seen', adapter: els.seen.dataset.adapter });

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
        if ((windowId === null || info.windowId === windowId) && info.tabId !== own) {
          tab = { id: info.tabId, windowId: info.windowId };
          refresh();
        }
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

    /** Shows `forTab` from now on, saying plainly what failed (the side panel's one follower of its tab, S16). */
    function showFrom(forTab) {
      tab = forTab;
      return refresh();
    }

    return { show, showFrom, render, refresh, pause, resume, seen, said, start, words: t, get tab() { return tab; }, get state() { return state; } };
  }

  /** In a page: the controls in `#be-pause-host`, on the active tab (the side panel's, following it). */
  function mount(root, options) {
    const api = root.browser || root.chrome;
    const ui = createPauseUi(root.document, root.document.getElementById('be-pause-host'), api, options);
    return { ui, ready: ui.start().catch((error) => ui.said(sentence(error, ui.words), 'state')) };
  }

  return { KEYS, DURATIONS, SAID, FAILED, UNFINISHED, ADAPTERS, sentence, untilText, describe, blockedLine, detailsPage, build, createPauseUi, mount };
});
