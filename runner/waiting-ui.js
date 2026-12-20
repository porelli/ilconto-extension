// Il Conto extension: the catalogue updates that wait for the person's
// approval, where a person looks (Design C of the usability assessment of
// 2026-11-29, approved by the user that day; ADR-1095).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An update from a catalogue that asks for more than the version the person
// approved (a domain, a write, a capability, a third party) waits, the
// approved version still in use, until they approve it on the catalogue
// page. Before, only that page said so. This block says how many wait, by
// name, with "Review", which opens the catalogue page at the first one's
// approval: in the toolbar popup, the side panel and, for its own adapter,
// an adapter's Details page (the toolbar badge shows the count too,
// runner/background.js). It asks the background (`updates-waiting`) and
// again whenever the catalogue's or the adapters' storage changes, so it
// shows an update as soon as a refresh brings it and goes once it is
// approved. Hidden while none waits. Its words are the extension's tables'
// (runner/i18n.js).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoWaitingUi = api;
})(globalThis, (I18n) => {
  'use strict';

  /** The storage keys whose change may change what waits: the catalogue's (runner/catalogue.js), the recipes and the adapters (runner/community.js). */
  const WATCHED = ['ilconto.catalogue.', 'ilconto.recipes', 'ilconto.adapters'];
  const watched = (key) => WATCHED.some((w) => key === w || (w.endsWith('.') && key.startsWith(w)));

  /** The catalogue page opened at update `u`'s approval; a repair of the person's own on the adapters page (ADR-1181 decision 1). */
  const reviewPath = (u) => (u.local
    ? `runner/adapters.html?update=${encodeURIComponent(u.id)}`
    : `runner/catalogue.html?repository=${encodeURIComponent(u.repository)}&review=${encodeURIComponent(u.id)}`);

  /**
   * The block in `host` of `doc`, asking through `api`: `adapter` (an id)
   * keeps only that adapter's update (its Details page); `language` the
   * words' (the browser's by default); `onDraw(list)` told what it drew
   * (Settings says when none waits). `show()` draws it, answering what
   * waits. Its line is no status region: the page's own is.
   */
  function createWaiting(doc, host, api, { adapter = null, language = I18n.here(), onDraw = () => {} } = {}) {
    const t = I18n.words(I18n.language(language));
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    let shown = [];

    function draw(list) {
      shown = list;
      onDraw(list);
      host.hidden = list.length === 0;
      if (list.length === 0) {
        host.replaceChildren();
        return;
      }
      const names = list.map((u) => u.name).join(', ');
      const text = adapter !== null
        ? t('updates_this', { name: list[0].name, version: list[0].version, installed: list[0].installed })
        : t.plural('updates_count', list.length, { names });
      const review = el('button', { class: 'be-action-btn primary', type: 'button', id: 'be-waiting-review', 'aria-label': t('updates_review_label', { names }), text: t('updates_review') });
      review.addEventListener('click', () => open(list[0]));
      host.replaceChildren(el('section', { class: 'be-confirm be-waiting', id: 'be-waiting', 'aria-labelledby': 'be-waiting-text', lang: t.langOf('updates_review') },
        el('p', { class: 'be-note', id: 'be-waiting-text', text }),
        review));
    }

    async function show() {
      let list = [];
      try {
        const answer = await api.runtime.sendMessage({ action: 'updates-waiting' });
        if (answer && answer.ok && Array.isArray(answer.value)) list = answer.value;
      } catch {
        // No background answering: nothing said rather than a wrong count.
      }
      draw(adapter === null ? list : list.filter((u) => u.id === adapter));
      return shown;
    }

    /** "Review": the catalogue page, at `u`'s approval. */
    const open = (u) => api.tabs.create({ url: api.runtime.getURL(reviewPath(u)) });

    // Live: a refresh that brings an update, or an approval, changes what waits.
    if (api.storage && api.storage.onChanged) {
      api.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && Object.keys(changes).some(watched)) show().catch(() => null);
      });
    }
    return { show, open, get shown() { return shown; } };
  }

  /** The block on `root`'s page, in its `#be-waiting-host`, shown at once. */
  function mount(root, options = {}) {
    const ui = createWaiting(root.document, root.document.getElementById('be-waiting-host'), root.browser || root.chrome, options);
    return { ui, ready: ui.show() };
  }

  return { WATCHED, watched, reviewPath, createWaiting, mount };
});
