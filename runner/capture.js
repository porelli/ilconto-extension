// Il Conto extension: header capture for an adapter declaring capture_header
// (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While its run goes on, the named headers the page itself sends to the named
// hosts are read from the run's tab (webRequest, read-only), the last value of
// each kept in memory for that run only and dropped when it ends: never
// stored, never logged, and never from another host or tab.
//
// A copy of the person's tab loads its page again for the capture (their own
// tab, for an adapter run there, doesn't), and a single-page app
// sends its signed-in requests after the load: a header not seen yet is
// waited for, up to WAIT_MS from the run's first ask (ADR-1003), and the
// asks after that one wait only until the same deadline (`deadline`, which
// the person's own tab counts down in its banner, runner/runs.js).
//
// What it saw is counted for the run's log when a header never came
// (`summary`, ADR-1002 decision 30): each header that didn't, with the path
// it was asked under, and, for a required one, the requests to the capture
// hosts from the run's tab and those the site's workers sent (no tab, from
// the run page's origin), each with the declared header names they
// carried. Names and counts only: a worker's values are never read or kept
// (a site's service worker serves all its tabs, the person's too). A header
// the manifest names `optional` (Il Conto's ADR-1411: the site sends it to
// some of its APIs only) is only noted (ADR-1002 decision 30, amended
// 2026-12-22).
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
  /**
   * How long in the person's own tab (runner/runs.js), which is loaded again
   * only once a header is late (ADR-1002 decision 39), and not at all on its
   * sign-in page or with a form being filled in: the page's next request may
   * wait for the person to open a page of it, as its banner asks.
   */
  const OWN_TAB_WAIT_MS = 60_000;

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
   * on tab `tabId`, waiting `wait` ms from the first ask. Answers `{captured(name, hosts, path), stop()}`. `env` is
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

  /** The origin of a request's initiator (Chrome's initiator, Firefox's document or origin URL), or null. */
  function initiatorOrigin(details) {
    try {
      return new URL(details.initiator || details.documentUrl || details.originUrl).origin;
    } catch {
      return null;
    }
  }

  function start(env, capture, tabId, origin = null, wait = WAIT_MS) {
    const { api, mv3 } = env;
    const paths = capture.paths || [];
    const seen = new Map(); // `${pattern}\n${place}\n${name}` -> value
    // For the run's log (`summary`): requests and the declared header names they carried, never a value.
    const counts = { tab: { requests: 0, headers: new Set() }, workers: { requests: 0, headers: new Set() } };
    const optional = new Set(capture.optional || []);
    // `${name}\n${place}` -> {header, path}: each ask the page never answered.
    const missed = new Map();
    const miss = (name, place) => missed.set(`${name}\n${place}`, { header: name, path: place === '' ? null : place, optional: optional.has(name) });
    const named = (details) => (details.requestHeaders || []).map((h) => h.name.toLowerCase()).filter((name) => capture.headers.includes(name));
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
      if (details.tabId !== tabId) return;
      counts.tab.requests += 1;
      for (const name of named(details)) counts.tab.headers.add(name);
      if (!details.requestHeaders) return;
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
    // The site's workers' requests (no tab) from the run page's origin: counted, their header names only.
    const workers = (details) => {
      if (details.tabId !== -1 || origin === null || initiatorOrigin(details) !== origin) return;
      counts.workers.requests += 1;
      for (const name of named(details)) counts.workers.headers.add(name);
    };
    const extra = mv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders'];
    api.webRequest.onSendHeaders.addListener(listener, { urls: patterns(capture.hosts), tabId }, extra);
    api.webRequest.onSendHeaders.addListener(workers, { urls: patterns(capture.hosts), tabId: -1 }, extra);
    return {
      /**
       * The latest value of `name` from any of `hosts` (capture hosts), under
       * `path` (one of the capture paths, or none without them); one not seen
       * yet when the page sends it, or null at the deadline.
       */
      async captured(name, hosts, path) {
        const place = path === undefined ? '' : path;
        const value = latest(name, hosts, place);
        // One asked again and answered this time isn't missing.
        if (value !== null) {
          missed.delete(`${name}\n${place}`);
          return value;
        }
        if (deadline === null) deadline = env.ms() + wait;
        const left = deadline - env.ms();
        if (left <= 0) {
          miss(name, place);
          return null;
        }
        return new Promise((resolve) => {
          const waiter = { name, hosts, place, resolve: (got) => {
            if (got === null) miss(name, place);
            resolve(got);
          } };
          waiting.add(waiter);
          waiter.timer = env.setTimeout(() => settle(waiter, null), left);
        });
      },
      /** When the asks' wait ends (epoch ms), or null before the first ask that waited. */
      deadline: () => deadline,
      /**
       * What the capture saw, once a header asked for never came (else
       * null): each such header with the path it was asked under (null
       * without capture paths) and whether the manifest names it optional,
       * in the order asked; the requests to its hosts from the run's tab
       * and from the site's workers, each with the declared header names
       * they carried (sorted). Names and counts only.
       */
      summary() {
        if (missed.size === 0) return null;
        const out = (c) => ({ requests: c.requests, headers: [...c.headers].sort() });
        return { hosts: [...capture.hosts], missing: [...missed.values()], tab: out(counts.tab), workers: out(counts.workers) };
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
        api.webRequest.onSendHeaders.removeListener(workers);
        seen.clear();
        for (const waiter of [...waiting]) settle(waiter, null);
      },
    };
  }

  /** The run's tab, by where it ran (runner/runs.js): the person's own, a copy of theirs, or a new one. */
  const TABS = {
    own: 'your own tab, which the run read in without loading it again',
    copy: "the run's tab (a copy of yours, loaded again)",
    new: "the run's tab (a new one, opened on its start page)",
  };

  /** `header under path` (or `header` without capture paths), each once, joined. */
  const named = (missing) => missing.map((m) => (m.path === null ? m.header : `${m.header} under ${m.path}`)).join(', ');

  /**
   * The run's log line of a capture's `summary` (null for none), for a run
   * in `tab` ('own', 'copy' or 'new', TABS). A required header that never
   * came is a warning, naming each with its path, then where the requests
   * to the capture hosts came from and the declared headers they carried,
   * by name (the tab's count holds the adapter's own requests: its fetches
   * go from the tab); the optional ones that didn't follow as a note. Only
   * optional ones missing: the note alone.
   */
  function summaryLine(summary, tab = 'copy') {
    if (summary === null) return null;
    const missing = summary.missing || [];
    const required = missing.filter((m) => !m.optional);
    const optional = missing.filter((m) => m.optional);
    const note = optional.length === 0 ? null : `the page sent no ${named(optional)}, which the adapter marks optional: it went on without ${optional.length === 1 ? 'it' : 'them'}.`;
    if (required.length === 0) return note === null ? null : `Captured headers, a note: ${note}`;
    const part = (c, where) => `${c.requests} from ${where}${c.requests > 0 ? ` (${c.headers.length === 0 ? 'none of its headers' : c.headers.join(', ')})` : ''}`;
    const warning = `Captured headers: a header the adapter needs never came: ${named(required)}. The page's requests to ${summary.hosts.join(', ')} during the run, the adapter's own among them: ${part(summary.tab, TABS[tab] || TABS.copy)}, ${part(summary.workers, "the site's workers")}.`;
    return note === null ? warning : `${warning} Also ${note}`;
  }

  return { WAIT_MS, OWN_TAB_WAIT_MS, MIN_SECRET, patterns, matches, placeOf, secretForms, initiatorOrigin, start, summaryLine };
});
