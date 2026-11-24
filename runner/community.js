// Il Conto extension: community adapters, the person's own (ADR-1002,
// design Decision 1).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An adapter the person added (a catalogue entry copied as a new adapter, or
// one they wrote): its adapter.json and adapter.js, kept in the extension's
// local storage, local and unreviewed. It runs only as a user script, so
// only once the person allowed user scripts for the extension (the guide on
// the adapters page says how, per browser).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoCommunity = api;
})(globalThis, () => {
  'use strict';

  const KEY = 'ilconto.adapters';
  /** The largest adapter.js kept. */
  const SOURCE_BYTES = 1024 * 1024;

  /** Whether user scripts can run: 'on', 'off' (the person hasn't allowed them) or 'unsupported'. */
  async function userScripts(api, firefox) {
    const us = api.userScripts;
    if (firefox) return us && typeof us.register === 'function' ? 'on' : 'unsupported';
    // Chrome hides the API (or has it throw) until the person allows user
    // scripts; one before 135 can't run a script in a tab on demand.
    if (!us) return 'off';
    try {
      await us.getScripts();
    } catch {
      return 'off';
    }
    return typeof us.execute === 'function' ? 'on' : 'unsupported';
  }

  function createCommunity(env) {
    const { api, runtime } = env;
    const all = async () => (await api.storage.local.get(KEY))[KEY] || {};

    return {
      all,
      async get(id) {
        const kept = await all();
        return Object.prototype.hasOwnProperty.call(kept, id) ? kept[id] : undefined;
      },
      /** Keeps `manifest` and `source` as a local adapter; answers its id. */
      async install(manifest, source, bundled) {
        const checked = runtime.readManifest(manifest);
        if (typeof source !== 'string' || source.length === 0) throw new Error('adapter.js is empty');
        if (new TextEncoder().encode(source).length > SOURCE_BYTES) throw new Error('adapter.js is larger than 1 MiB');
        if (Object.prototype.hasOwnProperty.call(bundled, checked.id)) throw new Error(`${checked.id} is an adapter the extension ships`);
        const kept = await all();
        kept[checked.id] = { manifest, source, review: 'local', added: env.now() };
        await api.storage.local.set({ [KEY]: kept });
        return checked.id;
      },
      async remove(id) {
        const kept = await all();
        delete kept[id];
        await api.storage.local.set({ [KEY]: kept });
      },
    };
  }

  /** What the adapters page lists of one adapter. */
  function summary(id, manifest, origin) {
    const caps = manifest.capabilities || {};
    return {
      id,
      name: manifest.name,
      version: manifest.version,
      maintainer: manifest.maintainer.name,
      hosts: manifest.hosts,
      outputs: manifest.outputs,
      origin,
      review: origin === 'bundled' ? 'shipped' : 'local',
      // The strongest capabilities, flagged "needs trust" (design, "The guards").
      trust: [caps.page_script && 'page_script', caps.capture_header && 'capture_header'].filter(Boolean),
      reads: [caps.read_storage && 'read_storage', caps.download && 'download'].filter(Boolean),
      writes: (manifest.writes || []).map((w) => w.url),
    };
  }

  return { KEY, SOURCE_BYTES, userScripts, createCommunity, summary };
});
