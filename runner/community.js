// Il Conto extension: community adapters, the person's own (ADR-1002,
// design Decision 1).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An adapter the person added (a catalogue entry copied as a new adapter, or
// one they wrote): its adapter.json and adapter.js, kept in the extension's
// local storage, local and unreviewed. It runs only as a user script, so
// only once the person allowed user scripts for the extension (the guide on
// the adapters page says how, per browser).
//
// The person approves what it may reach before it is added: the adapters
// page shows its domains in plain text, its writes and the capabilities that
// need trust (`review`), and the install names the domains the person saw
// (`approved`); an update that adds a domain is refused until the person
// approved the added ones (the user's addition of 2026-11-24). The third
// parties the site can't run without (ADR-1002 decision 31) are approved the
// same way, each as its host and what it may (`partyGrants`): an update that
// adds one, or lets one do more, waits for the person's approval too.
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
    // scripts (from 138 the extension's Allow User Scripts switch, before it
    // Developer mode); one before 135 can't run a script in a tab on demand.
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
    /** The runtime's checks of `manifest`, and its third parties' (decision 31, runner/guard.js). */
    const read = (manifest) => {
      const checked = runtime.readManifest(manifest);
      const problems = env.guard.thirdPartyProblems(checked, env.guardEnv.registrable);
      if (problems.length > 0) throw new Error(`adapter.json's third parties: ${env.guard.problemsText(problems)}`);
      return checked;
    };

    return {
      all,
      async get(id) {
        const kept = await all();
        return Object.prototype.hasOwnProperty.call(kept, id) ? kept[id] : undefined;
      },
      /**
       * What the person approves before `manifest` is added: what it may
       * reach and do, and for an update of a local adapter, the version it
       * replaces and the domains it adds.
       */
      async review(manifest, bundled) {
        const checked = read(manifest);
        if (Object.prototype.hasOwnProperty.call(bundled, checked.id)) throw new Error(`${checked.id} is an adapter the extension ships`);
        const kept = await all();
        const before = Object.prototype.hasOwnProperty.call(kept, checked.id) ? kept[checked.id] : undefined;
        return {
          ...summary(checked.id, checked, 'local'),
          update: before === undefined ? null : { version: before.manifest.version, added: added(before, checked) },
        };
      },
      /**
       * Keeps `manifest` and `source` as a local adapter, once the person
       * approved its domains (`approved`, the hosts they were shown): answers
       * its id. `json` is adapter.json's text as the person chose it (its
       * Details page shows its SHA-256), which must read as `manifest`: the
       * text is kept, as a browser's storage may reorder an object's keys.
       */
      async install(manifest, source, bundled, approved, json) {
        const checked = read(manifest);
        if (typeof source !== 'string' || source.length === 0) throw new Error('adapter.js is empty');
        if (new TextEncoder().encode(source).length > SOURCE_BYTES) throw new Error('adapter.js is larger than 1 MiB');
        if (Object.prototype.hasOwnProperty.call(bundled, checked.id)) throw new Error(`${checked.id} is an adapter the extension ships`);
        const seen = Array.isArray(approved) ? approved : [];
        const unapproved = [...hostNames(checked), ...partyGrants(checked)].filter((h) => !seen.includes(h));
        if (unapproved.length > 0) {
          throw Object.assign(new Error(`approve the domains ${checked.id} may reach first: ${unapproved.join(', ')}`), { code: 'approval_missing' });
        }
        if (!sameJson(json, manifest)) throw new Error("adapter.json's text isn't its manifest");
        const kept = await all();
        kept[checked.id] = { manifest, source, json, review: 'local', added: env.now(), approved: { hosts: hostNames(checked), third_parties: partyGrants(checked), at: env.now() } };
        await api.storage.local.set({ [KEY]: kept });
        return checked.id;
      },
      /** Keeps `record` (a catalogue adapter, runner/catalogue.js) under `id`. */
      async keep(id, record) {
        const kept = await all();
        kept[id] = record;
        await api.storage.local.set({ [KEY]: kept });
      },
      async remove(id) {
        const kept = await all();
        delete kept[id];
        await api.storage.local.set({ [KEY]: kept });
      },
    };
  }

  /** The manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
  const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

  /** `value` as JSON text with every object's keys in order (a browser's messages and storage may reorder them). */
  function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value !== null && typeof value === 'object') {
      return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  }

  /** Whether `text` is JSON reading as `value`, whatever the order of their keys. */
  function sameJson(text, value) {
    try {
      return typeof text === 'string' && canonical(JSON.parse(text)) === canonical(value);
    } catch {
      return false;
    }
  }

  /**
   * What the person approves of the manifest's third parties (decision 31):
   * each as its host and what it may, `scripts` unless it says
   * (`p11.techlab-cdn.com (scripts)`), so one that may do more is new.
   */
  const partyGrants = (manifest) => (manifest.third_parties || []).map((t) => `${t.domain} (${(Array.isArray(t.may) ? t.may : ['scripts']).join(', ')})`);

  /**
   * The domains `manifest` reaches, and the third parties' grants, that the
   * person didn't approve for the kept adapter `before`.
   */
  function added(before, manifest) {
    const parties = before.approved.third_parties || [];
    return [
      ...hostNames(manifest).filter((h) => !before.approved.hosts.includes(h)),
      ...partyGrants(manifest).filter((g) => !parties.includes(g)),
    ];
  }

  /**
   * What the adapters page lists of one adapter: `origin` is 'bundled',
   * 'local', or 'catalogue' and 'recipe' for what was added from the
   * catalogue (`kept`, with its repository and review state).
   */
  function summary(id, manifest, origin, kept) {
    const caps = manifest.capabilities || {};
    const fromCatalogue = origin === 'catalogue' || origin === 'recipe';
    return {
      id,
      name: manifest.name,
      version: manifest.version,
      maintainer: manifest.maintainer.name,
      hosts: hostNames(manifest),
      host_purposes: manifest.hosts.filter((h) => typeof h !== 'string').map((h) => ({ host: h.host, purpose: h.purpose })),
      // The third parties the site can't run without (decision 31), and what the person approves of them.
      third_parties: (manifest.third_parties || []).map((t) => ({ host: t.domain, purpose: t.purpose, may: Array.isArray(t.may) ? [...t.may] : ['scripts'] })),
      grants: partyGrants(manifest),
      known_blocked: (manifest.known_blocked || []).map((k) => ({ host: k.host, note: k.note })),
      known_page_writes: (manifest.known_page_writes || []).map((k) => ({ method: k.method, url: k.url, note: k.note })),
      outputs: manifest.outputs,
      origin,
      review: origin === 'bundled' ? 'shipped' : origin === 'local' ? 'local' : origin === 'recipe' ? 'recipe' : kept.review,
      reviewers: origin === 'catalogue' ? kept.reviewers : [],
      repository: fromCatalogue ? kept.catalogue.name : null,
      // The strongest capabilities, flagged "needs trust" (design, "The guards").
      trust: [caps.page_script && 'page_script', caps.capture_header && 'capture_header'].filter(Boolean),
      reads: [caps.read_storage && 'read_storage', caps.download && 'download', caps.pdf && 'pdf'].filter(Boolean),
      writes: (manifest.writes || []).map((w) => ({
        method: w.method, url: w.url, graphql: w.graphql === true, refresh: w.refresh === true,
        ...(Array.isArray(w.aura_actions) ? { aura_actions: [...w.aura_actions] } : {}),
        ...(Array.isArray(w.server_actions) ? { server_actions: [...w.server_actions] } : {}),
      })),
      storage: caps.read_storage ? caps.read_storage.keys : [],
    };
  }

  return { KEY, SOURCE_BYTES, userScripts, createCommunity, canonical, sameJson, partyGrants, added, summary, hostNames };
});
