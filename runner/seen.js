// Il Conto extension: the requests a site's page sends while a build of an
// adapter for it is open (ADR-1180 decision 3, ADR-1185 decision 1).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While the build page is open for a tab, the background's observing
// webRequest listeners (never blocking) tell this of the tab's requests: the
// method, the URL, the header names (never a value) and a text body's first
// 8 KiB (only for the masker to name a GraphQL operation and its variables,
// Il Conto's `shape::request`; never kept past the build, never sent as
// is). Kept in memory, per tab, at most 200; forgotten when the build ends.
// Nothing is recorded for a tab no build watches.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoSeen = api;
})(globalThis, () => {
  'use strict';

  /** The most requests kept per tab. */
  const MAX = 200;
  /** The most of a body kept, for its operation's name. */
  const BODY_CHARS = 8192;

  /** A webRequest body (`requestBody`) as text: its raw bytes decoded, a form's fields as a query, else undefined. */
  function bodyText(requestBody) {
    if (!requestBody) return undefined;
    if (Array.isArray(requestBody.raw) && requestBody.raw.length > 0 && requestBody.raw[0].bytes) {
      return new TextDecoder().decode(requestBody.raw[0].bytes).slice(0, BODY_CHARS);
    }
    if (requestBody.formData && typeof requestBody.formData === 'object') {
      return new URLSearchParams(Object.entries(requestBody.formData).map(([k, v]) => [k, [].concat(v)[0]])).toString().slice(0, BODY_CHARS);
    }
    return undefined;
  }

  function createSeen() {
    /** By tab: the requests, by request id. */
    const tabs = new Map();
    return {
      /** Starts recording tab `tabId`'s requests (again: what it had is forgotten). */
      watch(tabId) {
        tabs.set(tabId, new Map());
      },
      /** Forgets tab `tabId`'s requests and records no more. */
      unwatch(tabId) {
        tabs.delete(tabId);
      },
      watching: (tabId) => tabs.has(tabId),
      /** webRequest's onBeforeRequest (with `requestBody`). */
      request(details) {
        const kept = tabs.get(details.tabId);
        if (kept === undefined || kept.size >= MAX || !/^https:/.test(String(details.url))) return;
        kept.set(details.requestId, { method: String(details.method).toUpperCase(), url: String(details.url), type: details.type || null, headerNames: [], body: bodyText(details.requestBody) });
      },
      /** webRequest's onSendHeaders (with `requestHeaders`): the names only. */
      headers(details) {
        const kept = tabs.get(details.tabId);
        const entry = kept === undefined ? undefined : kept.get(details.requestId);
        if (entry === undefined) return;
        entry.headerNames = (details.requestHeaders || []).map((h) => String(h.name).toLowerCase());
      },
      /** Tab `tabId`'s requests, oldest first. */
      list(tabId) {
        const kept = tabs.get(tabId);
        return kept === undefined ? [] : [...kept.values()].map((r) => ({ ...r, headerNames: [...r.headerNames] }));
      },
    };
  }

  return { MAX, BODY_CHARS, bodyText, createSeen };
});
