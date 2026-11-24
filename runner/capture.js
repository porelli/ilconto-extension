// Il Conto extension: header capture for an adapter declaring capture_header
// (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While its run goes on, the named headers the page itself sends to the named
// hosts are read from the run's tab (webRequest, read-only), the last value of
// each kept in memory for that run only and dropped when it ends: never
// stored, never logged, and never from another host or tab.
//
// The run's tab loads its page again for the capture, and a single-page app
// sends its signed-in requests after the load: a header not seen yet is
// waited for, up to WAIT_MS from the run's first ask (ADR-1003), and the
// asks after that one wait only until the same deadline.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoCapture = api;
})(globalThis, () => {
  'use strict';

  /** How long the page has, from the run's first ask, to send a header. */
  const WAIT_MS = 15_000;

  /** The match patterns of capture hosts (`api.x`, `*.x`). */
  const patterns = (hosts) => hosts.map((host) => `https://${host}/*`);

  /** Whether `host` is the capture host `pattern` (`*.x` matches under x). */
  function matches(pattern, host) {
    return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
  }

  /**
   * Starts capturing `capture` (`{headers, hosts}`, lower-case names) on tab
   * `tabId`. Answers `{captured(name, hosts), stop()}`. `env` is
   * `{api, mv3, ms(), setTimeout(fn, ms), clearTimeout(timer)}`.
   */
  function start(env, capture, tabId) {
    const { api, mv3 } = env;
    const seen = new Map(); // `${pattern}\n${name}` -> value
    const waiting = new Set(); // {name, hosts, resolve, timer}
    let deadline = null;
    let order = 0;
    const latest = (name, hosts) => {
      let best = null;
      for (const pattern of hosts) {
        const got = seen.get(`${pattern}\n${name}`);
        if (got !== undefined && (best === null || got.order > best.order)) best = got;
      }
      return best === null ? null : best.value;
    };
    const settle = (waiter, value) => {
      waiting.delete(waiter);
      env.clearTimeout(waiter.timer);
      waiter.resolve(value);
    };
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
      for (const waiter of [...waiting]) {
        const value = latest(waiter.name, waiter.hosts);
        if (value !== null) settle(waiter, value);
      }
    };
    const extra = mv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders'];
    api.webRequest.onSendHeaders.addListener(listener, { urls: patterns(capture.hosts), tabId }, extra);
    return {
      /**
       * The latest value of `name` from any of `hosts` (capture hosts); one
       * not seen yet when the page sends it, or null at the deadline.
       */
      async captured(name, hosts) {
        const value = latest(name, hosts);
        if (value !== null) return value;
        if (deadline === null) deadline = env.ms() + WAIT_MS;
        const left = deadline - env.ms();
        if (left <= 0) return null;
        return new Promise((resolve) => {
          const waiter = { name, hosts, resolve };
          waiting.add(waiter);
          waiter.timer = env.setTimeout(() => settle(waiter, null), left);
        });
      },
      stop() {
        api.webRequest.onSendHeaders.removeListener(listener);
        seen.clear();
        for (const waiter of [...waiting]) settle(waiter, null);
      },
    };
  }

  return { WAIT_MS, patterns, matches, start };
});
