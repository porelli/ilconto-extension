// Il Conto extension: the Settings page (the redesign of 2026-12-19, step 5,
// docs/superpowers/specs/2026-12-19-extension-ux-redesign.md).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One page in a tab, the panel's ⚙, in the order of its links: Your Il
// Conto, Sources and Updating (runner/export-page.js draws those), Pause,
// Catalogue (the updates waiting for approval, runner/waiting-ui.js; the
// repositories, runner/catalogue-page.js), Look and For developers (the
// developer pages, grouped: the site scripts, the catalogue's entries,
// publishing; the build's id, runner/build-info.js). This file has the
// rest: its parts opened from an address (`#ilconto`, `#sources`, `#add`
// with Add sources open, `#updating`, `#pause`, `#catalogue`, `#look`,
// `#developers`: the panel's chip, its Add sources, the popup's "Set up"),
// what is paused (everywhere, or each site, with Resume; a site is paused
// from the popup or the panel, on that site) with Pause everywhere for how
// long, and the theme (the panel's ◐ cycles the same). One status region,
// the page's `#be-status`. Its words are the extension's tables'
// (runner/i18n.js), in the page's language.
(function (root, factory) {
  // runner/pause-ui.js loads before it, as runner/i18n.js does.
  const api = factory(root.IlContoI18n, root.IlContoPauseUi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n, PauseUi) => {
  'use strict';

  /** The page's parts, by their address's fragment: the section each shows (`add`: Sources, with Add sources open). */
  const PARTS = ['ilconto', 'sources', 'add', 'updating', 'pause', 'catalogue', 'look', 'developers'];
  /** The themes, as the panel keeps them (`storage.local.theme`, sidepanel/theme.js). */
  const THEMES = ['system', 'light', 'dark'];

  /** What is paused (runner/pause.js's view: everywhere, or each site), each with its words and what Resume ends. */
  function pausesOf(view, t) {
    if (view.everywhere) return [{ id: 'everywhere', text: t('pause_paused_everywhere', { until: PauseUi.untilText(view.everywhere.until, t) }), name: t('settings_pause_everywhere_name') }];
    return view.sites.map((s) => ({ id: s.id, text: t('pause_paused_on', { site: s.label, until: PauseUi.untilText(s.until, t) }), name: s.label }));
  }

  /**
   * The page over `doc`, talking to the background through `api`; `env`
   * is { theme ({apply(choice), writeCache(choice)}: sidepanel/theme.js's),
   * language() (the extension's words': the browser's by default) }.
   */
  function createSettings(doc, api, env = {}) {
    const $ = (id) => doc.getElementById(id);
    const words = () => I18n.words(env.language ? env.language() : I18n.here());
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      // The background's error, by its code (runner/pause-ui.js says each plainly).
      if (!answer || !answer.error) throw Object.assign(new Error('no answer'), { code: 'no_answer' });
      throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
    };
    /** The page's one status region says `text` (an error, or not). */
    function tell(text, error = false) {
      const node = $('be-status');
      node.textContent = text;
      node.className = error ? 'be-status error' : 'be-status';
    }

    // ---------- Its parts, from the address ----------

    /** Shows part `part` (an address's fragment, without its #): its section's heading focused; `add`, Add sources open. */
    function go(part) {
      if (!PARTS.includes(part)) return false;
      const add = part === 'add';
      const section = $(add ? 'sources' : part);
      if (add) $('be-add').open = true;
      const target = add ? $('be-add-title') : $(`${part}-title`);
      section.scrollIntoView({ block: 'start' });
      target.focus();
      return true;
    }

    // ---------- Pause ----------

    for (const [value, key] of PauseUi.DURATIONS) $('be-settings-until').appendChild(el('option', { value, text: words()(key) }));

    /** What is paused, each with Resume; none, said so. Pause everywhere only while it isn't. */
    async function loadPauses() {
      const t = words();
      const view = await ask({ action: 'pause-view' });
      const paused = pausesOf(view, t);
      $('be-pauses').replaceChildren(...paused.map((p) => {
        const resume = el('button', { type: 'button', class: 'be-action-btn primary', 'aria-label': t('settings_resume_label', { name: p.name }), text: t('pause_resume') });
        resume.addEventListener('click', () => act({ action: 'resume', id: p.id }));
        return el('li', { class: 'be-pause-item', 'data-id': p.id }, el('span', { text: p.text }), resume);
      }));
      $('be-pauses-none').hidden = paused.length > 0;
      $('be-pause-everywhere-box').hidden = view.everywhere !== null;
      return paused;
    }

    /** Pauses everywhere or resumes (`message`), then shows what is paused; what failed said plainly. */
    async function act(message) {
      try {
        tell('');
        const answer = await ask(message);
        // Kept, but not all of it applied yet (tried again later).
        if (answer && answer.done === false) tell(words()(PauseUi.UNFINISHED));
      } catch (error) {
        tell(PauseUi.sentence(error, words()), true);
      }
      return loadPauses().catch((error) => {
        tell(PauseUi.sentence(error, words()), true);
        return null;
      });
    }

    $('be-settings-pause-all').addEventListener('click', () => act({ action: 'pause', scope: 'everywhere', until: $('be-settings-until').value }));

    // ---------- Look ----------

    const radios = () => Array.from(doc.querySelectorAll('input[name="be-theme"]'));

    /** The theme chosen, ticked. */
    function showTheme(choice) {
      const theme = THEMES.includes(choice) ? choice : 'system';
      for (const radio of radios()) radio.checked = radio.value === theme;
      return theme;
    }

    /** The person chose `choice`: kept for every page (the panel follows it at once), applied here. */
    async function chooseTheme(choice) {
      env.theme.apply(choice);
      env.theme.writeCache(choice);
      await api.storage.local.set({ theme: choice });
      return showTheme(choice);
    }
    for (const radio of radios()) radio.addEventListener('change', () => (radio.checked ? chooseTheme(radio.value) : null));

    /** The page's language, said: the words follow the browser's. */
    function showLanguage() {
      const t = words();
      const name = new Intl.DisplayNames([t.lang], { type: 'language' }).of(t.lang);
      $('be-look-language').textContent = t('settings_language', { language: name });
      $('be-look-language').setAttribute('lang', t.langOf('settings_language'));
    }

    // ---------- Catalogue ----------

    /** Whether updates wait (runner/waiting-ui.js draws them): none, said so. */
    function showWaiting(list) {
      $('be-waiting-none').hidden = list.length > 0;
    }

    // What is paused, or the theme, changed elsewhere (the popup, the panel, an hour's pause ending): shown at once.
    api.storage.onChanged.addListener((changes, area) => {
      if (Object.prototype.hasOwnProperty.call(changes, 'ilconto.pause')) loadPauses().catch(() => null);
      if (area === 'local' && changes.theme) showTheme(changes.theme.newValue);
    });

    /** Everything, as the page opens. */
    async function show() {
      showLanguage();
      const got = await api.storage.local.get('theme');
      showTheme(got.theme);
      await loadPauses().catch((error) => tell(PauseUi.sentence(error, words()), true));
    }

    return { go, loadPauses, act, showTheme, chooseTheme, showLanguage, showWaiting, show };
  }

  function start(root) {
    const api = root.browser || root.chrome;
    const page = createSettings(root.document, api, { theme: root.PanelTheme });
    root.IlContoSettings = page;
    // The updates waiting for approval, with Review (runner/waiting-ui.js); none, said so.
    root.IlContoSettingsWaiting = root.IlContoWaitingUi.mount(root, { onDraw: page.showWaiting }).ui;
    const fragment = () => String(root.location.hash || '').replace(/^#/, '');
    root.addEventListener('hashchange', () => page.go(fragment()));
    page.ready = page.show().then(() => page.go(fragment()));
    return page;
  }

  return { PARTS, THEMES, pausesOf, createSettings, start };
});
