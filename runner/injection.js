// Il Conto extension: the existing content scripts, registered so a paused
// site gets none (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The adapters the extension had before the runner (content/*.js) run as
// content scripts on their banks' and stores' pages. They were the
// manifests' `content_scripts`, which nothing can hold back; they are now
// listed in content/scripts.json and registered by the background (Chrome
// `scripting.registerContentScripts`, kept across sessions; Firefox
// `contentScripts.register`, each time its background starts), with the
// paused sites' domains as `excludeMatches`, and none at all while the
// extension is paused everywhere. Each script set runs `content/common.js`
// first, as the manifests' order had it.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoInjection = api;
})(globalThis, () => {
  'use strict';

  const FILE = 'content/scripts.json';
  const PREFIX = 'ilconto-content-';

  /** A paused domain (`x`, `*.x`) as the match pattern of its pages. */
  const pattern = (domain) => `https://${domain}/*`;

  /** The hosts a content script entry names (its matches, and the hosts its site also calls). */
  function hostsOf(entry) {
    return [...new Set([...entry.matches.map((m) => new URL(m).hostname), ...(entry.also || [])])];
  }

  /** The sites the content scripts support, for the pause: `{label, domains}` each. */
  function groups(scripts) {
    const bySite = new Map();
    for (const entry of scripts) {
      const domains = bySite.get(entry.site) || new Set();
      for (const host of hostsOf(entry)) domains.add(host);
      bySite.set(entry.site, domains);
    }
    return [...bySite].map(([label, domains]) => ({ label, domains: [...domains].sort() }));
  }

  /** What to register: each entry, its paused domains excluded; nothing when `off`. */
  function wanted(scripts, excluded, off) {
    if (off) return [];
    const excludeMatches = [...new Set(excluded.map(pattern))].sort();
    return scripts.map((entry, i) => {
      const script = { id: `${PREFIX}${i}`, matches: entry.matches, js: entry.js, runAt: entry.run_at };
      if (excludeMatches.length > 0) script.excludeMatches = excludeMatches;
      return script;
    });
  }

  const same = (a, b) => JSON.stringify([a.matches, a.excludeMatches || [], a.js, a.runAt])
    === JSON.stringify([b.matches, b.excludeMatches || [], b.js, b.runAt]);

  /**
   * The registrations over `env` ({api, mv3, scripts()}): `sync(excluded,
   * off)` makes them what the pause asks for. Syncs run one after another.
   */
  function createInjection(env) {
    const { api, mv3 } = env;
    let handles = [];
    let queue = Promise.resolve();

    async function chrome(list) {
      const registered = (await api.scripting.getRegisteredContentScripts()).filter((s) => s.id.startsWith(PREFIX));
      const byId = new Map(registered.map((s) => [s.id, s]));
      const gone = registered.filter((s) => !list.some((w) => w.id === s.id)).map((s) => s.id);
      if (gone.length > 0) await api.scripting.unregisterContentScripts({ ids: gone });
      const changed = list.filter((w) => byId.has(w.id) && !same(w, byId.get(w.id)));
      // An update keeps an exclusion it no longer names: those go and come back.
      if (changed.length > 0) await api.scripting.unregisterContentScripts({ ids: changed.map((w) => w.id) });
      const added = list.filter((w) => !byId.has(w.id) || changed.includes(w));
      if (added.length > 0) await api.scripting.registerContentScripts(added.map((w) => ({ ...w, persistAcrossSessions: true })));
    }

    async function firefox(list) {
      for (const handle of handles.splice(0)) await handle.unregister();
      for (const w of list) {
        const details = { matches: w.matches, js: w.js.map((file) => ({ file })), runAt: w.runAt };
        if (w.excludeMatches) details.excludeMatches = w.excludeMatches;
        handles.push(await api.contentScripts.register(details));
      }
    }

    return {
      sync(excluded, off) {
        queue = queue.catch(() => {}).then(async () => {
          const list = wanted(await env.scripts(), excluded, off);
          await (mv3 ? chrome(list) : firefox(list));
        });
        return queue;
      },
    };
  }

  return { FILE, PREFIX, pattern, hostsOf, groups, wanted, createInjection };
});
