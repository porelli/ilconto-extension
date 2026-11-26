// Il Conto extension: the watcher in a supported site's page, while the
// person browses it (ADR-1021).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Injected by the background into the top frame (the content scripts'
// isolated world) of a tab on a site an installed adapter supports, unless
// the site is paused. It tells the background the hosts the page's
// document reached, from the page's own timing (its navigation and
// resources: what webRequest can't see, the hosts the extension may not
// reach), with the first and last time and how many, every SEND_MS at most
// while they change. Hosts, times and counts only: never a path, a query,
// or anything of the page. It blocks nothing, reads nothing else and
// answers nothing. What loaded before it went in it reads from the page's
// timing buffer, which keeps BUFFER entries unless the page changed it
// (and the page may have cleared it): when it finds the buffer that full,
// it says so (`full`), as hosts may be missing.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (!root.__ilcontoWatch) root.__ilcontoWatch = api.install(root);
})(globalThis, () => {
  'use strict';

  /** How often, at most, the watcher tells the background what changed. */
  const SEND_MS = 500;
  /** The most hosts the watcher lists for one page. */
  const HOSTS = 200;
  /** How many resource timing entries a page's buffer keeps unless the page says otherwise (the spec's default). */
  const BUFFER = 250;
  const PROTOCOLS = /^(?:https?|wss?):$/;

  /** The watcher in `root` (a content script's global). */
  function install(root) {
    const api = root.browser || root.chrome;
    const perf = root.performance;
    const hosts = new Set();
    // What the background hasn't been told yet, by host.
    const waiting = new Map();
    let timer = null;
    // The buffer was full when the watcher went in: earlier entries may have been dropped.
    const full = perf.getEntriesByType('resource').length >= BUFFER;

    function send() {
      timer = null;
      const entries = [...waiting.values()];
      waiting.clear();
      return Promise.resolve()
        .then(() => api.runtime.sendMessage({ ilcontoWatch: 'hosts', entries, full }))
        // The background didn't take it (it is starting again): told with the next ones.
        .catch(() => entries.forEach(add));
    }

    function add(e) {
      const was = waiting.get(e.host);
      if (was === undefined) waiting.set(e.host, { ...e });
      else Object.assign(was, { first: Math.min(was.first, e.first), last: Math.max(was.last, e.last), count: was.count + e.count });
    }

    /** Each timing entry once (the observer gives each one once, the buffered ones first). */
    function note(entries) {
      for (const entry of entries) {
        let host;
        try {
          const url = new URL(entry.name);
          if (!PROTOCOLS.test(url.protocol)) continue;
          host = url.hostname;
        } catch {
          continue;
        }
        if (!hosts.has(host) && hosts.size >= HOSTS) continue;
        hosts.add(host);
        const at = Math.round(perf.timeOrigin + entry.startTime);
        add({ host, first: at, last: at, count: 1 });
      }
      if (waiting.size > 0 && timer === null) timer = root.setTimeout(send, SEND_MS);
    }

    note(perf.getEntriesByType('navigation'));
    new root.PerformanceObserver((list) => note(list.getEntries())).observe({ type: 'resource', buffered: true });
    return { note, send, get waiting() { return waiting; } };
  }

  return { SEND_MS, HOSTS, BUFFER, install };
});
