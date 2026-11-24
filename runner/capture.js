// Il Conto extension: header capture for an adapter declaring capture_header
// (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While its run goes on, the named headers the page itself sends to the named
// hosts are read from the run's tab (webRequest, read-only), the last value of
// each kept in memory for that run only and dropped when it ends: never
// stored, never logged, and never from another host or tab.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoCapture = api;
})(globalThis, () => {
  'use strict';

  /** The match patterns of capture hosts (`api.x`, `*.x`). */
  const patterns = (hosts) => hosts.map((host) => `https://${host}/*`);

  /** Whether `host` is the capture host `pattern` (`*.x` matches under x). */
  function matches(pattern, host) {
    return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
  }

  /**
   * Starts capturing `capture` (`{headers, hosts}`, lower-case names) on tab
   * `tabId`. Answers `{captured(name, hosts), stop()}`.
   */
  function start(env, capture, tabId) {
    const { api, mv3 } = env;
    const seen = new Map(); // `${pattern}\n${name}` -> value
    let order = 0;
    const listener = (details) => {
      if (details.tabId !== tabId || !details.requestHeaders) return;
      const host = new URL(details.url).hostname;
      const pattern = capture.hosts.find((p) => matches(p, host));
      if (pattern === undefined) return;
      for (const header of details.requestHeaders) {
        const name = header.name.toLowerCase();
        if (capture.headers.includes(name) && typeof header.value === 'string') {
          order += 1;
          seen.set(`${pattern}\n${name}`, { value: header.value, order });
        }
      }
    };
    const extra = mv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders'];
    api.webRequest.onSendHeaders.addListener(listener, { urls: patterns(capture.hosts), tabId }, extra);
    return {
      /** The latest value of `name` from any of `hosts` (capture hosts), or null. */
      captured(name, hosts) {
        let best = null;
        for (const pattern of hosts) {
          const got = seen.get(`${pattern}\n${name}`);
          if (got !== undefined && (best === null || got.order > best.order)) best = got;
        }
        return best === null ? null : best.value;
      },
      /**
       * The same, waiting up to `ms` for the page's own call when none came
       * yet: the browser tells the background of a request a moment after
       * the page sent it, which may be after the page has loaded.
       */
      async awaited(name, hosts, ms) {
        for (let waited = 0; ; waited += 50) {
          const value = this.captured(name, hosts);
          if (value !== null || waited >= ms) return value;
          await env.sleep(50);
        }
      },
      stop() {
        api.webRequest.onSendHeaders.removeListener(listener);
        seen.clear();
      },
    };
  }

  return { patterns, matches, start };
});
