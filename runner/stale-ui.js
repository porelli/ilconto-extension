// Il Conto extension: "Reload the extension" when a page and the background
// run different builds (ADR-1002, amendment of 2026-11-29), the same notice
// and button in the toolbar popup, the side panel and the sources page (the
// popup's is finding #15 of the usability assessment of 2026-11-29: it is
// the first thing a person opens).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page's build is the id in its build-info.json (scripts/build-info.mjs);
// the background says its own (`build-id`). A page not built (no stamp) asks
// nothing and says nothing; a background that doesn't answer, or knows no
// `build-id` (a build before it), is as stale as one of another build. The
// notice is the page's `#be-stale` (its `#be-stale-text` and
// `#be-stale-reload`), in the extension's words (runner/i18n.js).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoStaleUi = api;
})(globalThis, (I18n) => {
  'use strict';

  /** The build's stamp, beside its manifest (scripts/build-info.mjs's FILE). */
  const FILE = 'build-info.json';

  /** The page's build's id, read with `fetchFile` from the extension's files through `api`; null without one. */
  async function pageBuild(api, fetchFile) {
    try {
      const response = await fetchFile(api.runtime.getURL(FILE));
      const info = response.ok ? await response.json() : null;
      return info && typeof info.id === 'string' ? info.id : null;
    } catch {
      return null;
    }
  }

  /** Whether the background (through `api`) runs another build than `mine`; never for a page not built. */
  async function isStale(api, mine) {
    if (mine === null) return false;
    let theirs = null;
    try {
      theirs = await api.runtime.sendMessage({ action: 'build-id' });
    } catch {
      // No background answering: as stale as one of another build.
    }
    return !(theirs && theirs.ok && theirs.value === mine);
  }

  /**
   * The notice over `doc`, asking the background through `api`: `buildId()`
   * answers the page's build's id (or null), `words()` the extension's words
   * in the page's language. Its button reloads the extension.
   */
  function createStale(doc, api, { buildId, words = () => I18n.words(I18n.here()) }) {
    const $ = (id) => doc.getElementById(id);
    $('be-stale-reload').addEventListener('click', () => api.runtime.reload());

    /** Shows the notice when the builds differ, hides it otherwise; answers whether they differ. */
    async function check() {
      const stale = await isStale(api, await buildId());
      const t = words();
      $('be-stale-text').textContent = t('stale_text');
      $('be-stale-reload').textContent = t('stale_button');
      $('be-stale').setAttribute('lang', t.langOf('stale_text'));
      $('be-stale').hidden = !stale;
      return stale;
    }

    return { check };
  }

  /** The notice in `root`'s page, its build read from its own build-info.json. */
  function mount(root) {
    const api = root.browser || root.chrome;
    const ui = createStale(root.document, api, { buildId: () => pageBuild(api, (url) => root.fetch(url)) });
    return { ui, ready: ui.check() };
  }

  return { FILE, pageBuild, isStale, createStale, mount };
});
