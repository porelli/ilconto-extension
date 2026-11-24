// Il Conto extension: the network guard under an adapter's run (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While a run goes on, every request of the run's tab, the page's own and the
// adapter's, is held to the adapter's manifest at the network layer (design,
// Decision 2), under the runtime's own checks in ctx.fetch:
//
// - declarativeNetRequest session rules for the tab, in both browsers: the
//   manifest's hosts (https only) for GET, HEAD and OPTIONS, each declared
//   write's URL for POST, nothing else; and nothing at all from the
//   extension's own pages outside a tab (the realm the adapter runs in).
//   Chrome checks no more than method and URL there.
// - Firefox also checks bodies and headers (webRequest, blocking): GraphQL
//   mutations, method overrides, a GraphQL-only write taking anything else:
//   the runtime's checkRequest, for the hosts the extension may see.
//
// The rules go when the run ends. A session rule outlives a crashed
// background, so the runner clears the guard's rule ids when it starts.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoGuard = api;
})(globalThis, () => {
  'use strict';

  /** The rule ids the guard uses: one block of RUN_IDS per run. */
  const FIRST_ID = 1_000_000;
  const RUN_IDS = 1_000;
  const READS = ['get', 'head', 'options'];
  const OVERRIDES = ['x-http-method', 'x-http-method-override', 'x-method-override'];

  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

  /** A manifest host (`bank.example`, `*.bank.example`) as RE2 for a URL's host. */
  function hostPattern(host) {
    return host.startsWith('*.') ? `[^/:?#@]+\\.${escape(host.slice(2))}` : escape(host);
  }

  /** The URLs a host's reads may go to. */
  function readFilter(host) {
    return `^https://${hostPattern(host)}(?::443)?/`;
  }

  /** The URLs one declared write may go to: its URL, any query. */
  function writeFilter(url) {
    const parsed = new URL(url);
    return `^https://${escape(parsed.hostname)}(?::443)?${escape(parsed.pathname)}(?:[?#].*)?$`;
  }

  /**
   * The session rules for a run of `manifest` on tab `tabId`, numbered from
   * `first`; `extension` is the extension's own host (its id, or Firefox's
   * internal UUID).
   */
  function rules(manifest, tabId, first, extension) {
    const all = { excludedResourceTypes: [] };
    let id = first;
    const next = () => {
      id += 1;
      return id - 1;
    };
    const list = [
      { id: next(), priority: 1, action: { type: 'block' }, condition: { tabIds: [tabId], ...all } },
      { id: next(), priority: 1, action: { type: 'block' }, condition: { tabIds: [-1], initiatorDomains: [extension], ...all } },
    ];
    for (const host of manifest.hosts) {
      list.push({
        id: next(),
        priority: 2,
        action: { type: 'allow' },
        condition: { tabIds: [tabId], regexFilter: readFilter(host), requestMethods: READS, ...all },
      });
    }
    for (const write of manifest.writes || []) {
      list.push({
        id: next(),
        priority: 2,
        action: { type: 'allow' },
        condition: { tabIds: [tabId], regexFilter: writeFilter(write.url), requestMethods: ['post'], ...all },
      });
    }
    if (list.length > RUN_IDS) throw new Error(`a manifest with more than ${RUN_IDS - 2} hosts and writes`);
    return list;
  }

  /** A webRequest body as the text the runtime checks (raw bytes, or a form). */
  function bodyText(requestBody) {
    if (!requestBody) return undefined;
    if (requestBody.raw) {
      const decoder = new TextDecoder();
      return requestBody.raw.map((part) => (part.bytes ? decoder.decode(part.bytes, { stream: true }) : '')).join('') + decoder.decode();
    }
    if (requestBody.formData) {
      const form = new URLSearchParams();
      for (const [name, values] of Object.entries(requestBody.formData)) for (const value of values) form.append(name, value);
      return form.toString();
    }
    return undefined;
  }

  /**
   * Firefox's verdict on one request of the run's tab (webRequest's
   * onBeforeRequest details): `{cancel: true}` when the runtime's checks
   * refuse it.
   */
  function verdict(runtime, checks, details) {
    const method = details.method.toUpperCase();
    const read = READS.includes(method.toLowerCase());
    try {
      runtime.checkRequest(checks, method, details.url, {}, read ? undefined : bodyText(details.requestBody) ?? '');
      return {};
    } catch {
      return { cancel: true };
    }
  }

  /** The request's headers name a method override: never a read. */
  function overrides(details) {
    const named = (details.requestHeaders || []).some((h) => OVERRIDES.includes(h.name.toLowerCase()));
    return named ? { cancel: true } : {};
  }

  /**
   * Puts the guard on tab `tabId` for `manifest`: answers `remove()`.
   * `env` is { api, runtime, firefox, extension, first }.
   */
  async function install(env, manifest, tabId) {
    const { api, runtime, firefox, extension, first } = env;
    const added = rules(manifest, tabId, first, extension);
    const ids = added.map((r) => r.id);
    await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids, addRules: added });
    const listeners = [];
    if (firefox) {
      const checks = { hosts: manifest.hosts, writes: runtime.writeRules(manifest) };
      const onRequest = (details) => verdict(runtime, checks, details);
      const onHeaders = (details) => overrides(details);
      api.webRequest.onBeforeRequest.addListener(onRequest, { urls: ['<all_urls>'], tabId }, ['blocking', 'requestBody']);
      api.webRequest.onBeforeSendHeaders.addListener(onHeaders, { urls: ['<all_urls>'], tabId }, ['blocking', 'requestHeaders']);
      listeners.push([api.webRequest.onBeforeRequest, onRequest], [api.webRequest.onBeforeSendHeaders, onHeaders]);
    }
    return async function remove() {
      for (const [event, fn] of listeners) event.removeListener(fn);
      await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
    };
  }

  /** Clears every rule id the guard may have left (a background that stopped mid-run). */
  async function clear(api) {
    const left = await api.declarativeNetRequest.getSessionRules();
    const ids = left.map((r) => r.id).filter((id) => id >= FIRST_ID);
    if (ids.length > 0) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
  }

  return { FIRST_ID, RUN_IDS, hostPattern, readFilter, writeFilter, rules, bodyText, verdict, overrides, install, clear };
});
