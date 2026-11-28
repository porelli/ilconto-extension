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
//
// With `paths` (ADR-1009), a value is kept apart per host and the longest
// declared path prefix of the request's path, and a request under no prefix
// gives nothing: one host's several tokens (Morgan Stanley's three APIs) stay
// apart, and the adapter names the prefix it wants.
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
   * Where a header sent to `path` is kept: `''` without capture paths; with
   * them, the longest prefix of `path` among them, or null (not kept).
   */
  function placeOf(paths, path) {
    if (paths.length === 0) return '';
    const under = paths.filter((prefix) => path.startsWith(prefix)).sort((a, b) => b.length - a.length);
    return under.length === 0 ? null : under[0];
  }

  /**
   * Starts capturing `capture` (`{headers, hosts, paths}`, lower-case names)
   * on tab `tabId`. Answers `{captured(name, hosts, path), stop()}`. `env` is
   * `{api, mv3, ms(), setTimeout(fn, ms), clearTimeout(timer)}`.
   */
  /** The shortest form of a captured value `holds` looks for. */
  const MIN_SECRET = 8;

  /** A captured value's forms, lower case: itself, its credential after a scheme, and their base64 and base64url (no padding). */
  function secretForms(value) {
    const values = [value];
    const scheme = /^[A-Za-z][A-Za-z0-9+.-]*\s+(\S.*)$/.exec(value);
    if (scheme !== null) values.push(scheme[1]);
    const forms = [];
    for (const v of values) {
      forms.push(v);
      const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(v))).replace(/=+$/, '');
      forms.push(b64, b64.replaceAll('+', '-').replaceAll('/', '_'));
    }
    return forms.filter((f) => f.length >= MIN_SECRET).map((f) => f.toLowerCase());
  }

  function start(env, capture, tabId) {
    const { api, mv3 } = env;
    const paths = capture.paths || [];
    const seen = new Map(); // `${pattern}\n${place}\n${name}` -> value
    const waiting = new Set(); // {name, hosts, place, resolve, timer}
    let deadline = null;
    let order = 0;
    const latest = (name, hosts, place) => {
      let best = null;
      for (const pattern of hosts) {
        const got = seen.get(`${pattern}\n${place}\n${name}`);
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
      const url = new URL(details.url);
      const pattern = capture.hosts.find((p) => matches(p, url.hostname));
      const place = placeOf(paths, url.pathname);
      if (pattern === undefined || place === null) return;
      for (const header of details.requestHeaders) {
        const name = header.name.toLowerCase();
        if (capture.headers.includes(name) && typeof header.value === 'string') {
          order += 1;
          seen.set(`${pattern}\n${place}\n${name}`, { value: header.value, order });
        }
      }
      for (const waiter of [...waiting]) {
        const value = latest(waiter.name, waiter.hosts, waiter.place);
        if (value !== null) settle(waiter, value);
      }
    };
    const extra = mv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders'];
    api.webRequest.onSendHeaders.addListener(listener, { urls: patterns(capture.hosts), tabId }, extra);
    return {
      /**
       * The latest value of `name` from any of `hosts` (capture hosts), under
       * `path` (one of the capture paths, or none without them); one not seen
       * yet when the page sends it, or null at the deadline.
       */
      async captured(name, hosts, path) {
        const place = path === undefined ? '' : path;
        const value = latest(name, hosts, place);
        if (value !== null) return value;
        if (deadline === null) deadline = env.ms() + WAIT_MS;
        const left = deadline - env.ms();
        if (left <= 0) return null;
        return new Promise((resolve) => {
          const waiter = { name, hosts, place, resolve };
          waiting.add(waiter);
          waiter.timer = env.setTimeout(() => settle(waiter, null), left);
        });
      },
      /**
       * Whether `text` (a request's path or one of its segments) holds a
       * value captured so far, ASCII case aside: the value, the credential
       * after its scheme (`Bearer <token>`), or either in base64 or
       * base64url; forms shorter than MIN_SECRET are none (Il Conto's
       * `holds_secret`, ADR-1009).
       */
      holds(text) {
        const haystack = String(text).toLowerCase();
        return [...seen.values()].some(({ value }) => secretForms(value).some((form) => haystack.includes(form)));
      },
      stop() {
        api.webRequest.onSendHeaders.removeListener(listener);
        seen.clear();
        for (const waiter of [...waiting]) settle(waiter, null);
      },
    };
  }

  return { WAIT_MS, MIN_SECRET, patterns, matches, placeOf, secretForms, start };
});
