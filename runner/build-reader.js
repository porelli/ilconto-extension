// Il Conto extension: what a build reads in the site's tab (ADR-1180
// decision 3, ADR-1185 decisions 1 and 2).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Put into the person's tab (the content scripts' isolated world) by the
// background while the build page is open, only when it asks: `read` gives
// the page as it is loaded (its HTML, the names of its storage keys, never
// their values, and the reads its document already made, from its resource
// timing), nothing fetched; `look` is a model's one GET, as the page sends
// it (its session; Firefox: the page's own fetch). What it answers goes to
// the build page only, which masks it with Il Conto's pinned `shape` before
// anything is shown or sent: a value never leaves this computer.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (!root.__ilcontoBuildReader) root.__ilcontoBuildReader = api.install(root);
})(globalThis, () => {
  'use strict';

  /** The most of a page or an answer read. */
  const TEXT_CHARS = 2 * 1024 * 1024;
  /** The resource timing initiators of a page's reads. */
  const READS = ['fetch', 'xmlhttprequest'];

  function install(root) {
    const send = root.content && typeof root.content.fetch === 'function' ? root.content.fetch.bind(root.content) : root.fetch.bind(root);
    const win = root.window || root;
    const keys = (store) => {
      try {
        return Array.from({ length: store.length }, (_, i) => store.key(i));
      } catch {
        return [];
      }
    };
    return {
      read() {
        const doc = win.document;
        const timing = typeof win.performance === 'object' && typeof win.performance.getEntriesByType === 'function'
          ? win.performance.getEntriesByType('resource').filter((e) => READS.includes(e.initiatorType)).map((e) => ({ url: String(e.name) }))
          : [];
        return {
          url: String(win.location.href),
          html: doc.documentElement.outerHTML.slice(0, TEXT_CHARS),
          storage_keys: [...new Set([...keys(win.localStorage), ...keys(win.sessionStorage)])],
          timing,
        };
      },
      async look(url) {
        const response = await send(String(url), { method: 'GET', credentials: 'include', redirect: 'follow' });
        const text = (await response.text()).slice(0, TEXT_CHARS);
        return { status: response.status, url: response.url, redirected: response.redirected === true, type: response.headers.get('content-type') || '', text };
      },
    };
  }

  return { TEXT_CHARS, READS, install };
});
