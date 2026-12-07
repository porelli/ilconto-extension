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
// adds one, or lets one do more, waits for the person's approval too; and so
// is each kind of the manifest's `known` (Il Conto's ADR-1283, ADR-1329:
// what Il Conto tells it it already has, `knownGrants`).
//
// An adapter built with the household's AI (ADR-1180 decision 6) is kept the
// same way, review state `local`, origin `ai`, with its synthetic site and
// expected.json (`keepBuilt`): a recipe as its entry, run on the recipe
// engine under its own id. A repair of a bundled or catalogue adapter is one
// under `local.<site>` naming the original (`repairs`, ADR-1181 decision 2),
// which takes its place while kept; a repair of the person's own waits as
// an update of it (`update`, with its diff) until they approve it
// (`applyUpdate`): the approved version runs meanwhile (decision 1). What
// its build saw on the person's page and read in its check run is kept
// with it (`seen`, this browser only), for the scans before it is
// published (ADR-1182 decision 4). One the person submitted (ADR-1183)
// steps aside the same way once Il Conto's own version of it arrives
// (`accepted`), if they choose.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoCommunity = api;
})(globalThis, (I18n) => {
  'use strict';

  const KEY = 'ilconto.adapters';
  /** The largest adapter.js kept. */
  const SOURCE_BYTES = 1024 * 1024;
  /** The most values a build's `seen` keeps, and the longest. */
  const SEEN_VALUES = 5000;
  const SEEN_CHARS = 200;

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
      if (problems.length > 0) throw I18n.fail('failed', 'error_local_third_parties', { problems: env.guard.problemsText(problems) });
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
        if (Object.prototype.hasOwnProperty.call(bundled, checked.id)) throw I18n.fail('failed', 'error_shipped', { id: checked.id });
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
        if (typeof source !== 'string' || source.length === 0) throw I18n.fail('failed', 'error_local_empty');
        if (new TextEncoder().encode(source).length > SOURCE_BYTES) throw I18n.fail('failed', 'error_local_too_large');
        if (Object.prototype.hasOwnProperty.call(bundled, checked.id)) throw I18n.fail('failed', 'error_shipped', { id: checked.id });
        const seen = Array.isArray(approved) ? approved : [];
        const unapproved = [...hostNames(checked), ...partyGrants(checked), ...knownGrants(checked)].filter((h) => !seen.includes(h));
        if (unapproved.length > 0) {
          throw I18n.fail('approval_missing', 'error_approve_domains', { id: checked.id, domains: unapproved.join(', ') });
        }
        if (!sameJson(json, manifest)) throw I18n.fail('failed', 'error_local_text');
        const kept = await all();
        kept[checked.id] = { manifest, source, json, review: 'local', added: env.now(), approved: { hosts: hostNames(checked), third_parties: partyGrants(checked), known: knownGrants(checked), at: env.now() } };
        await api.storage.local.set({ [KEY]: kept });
        return checked.id;
      },
      /**
       * Keeps a build's checked `draft` (runner/draft.js) once the person
       * approved its domains (`approved`): a new local adapter of origin `ai`,
       * or, for a repair of their own (`repair.id` its id), its waiting
       * update. Answers `{id, waiting}`.
       */
      async keepBuilt(draft, bundled, approved, repair, values = []) {
        const checked = read(draft.manifest);
        if (Object.prototype.hasOwnProperty.call(bundled, checked.id)) throw I18n.fail('failed', 'error_shipped', { id: checked.id });
        const seen = Array.isArray(approved) ? approved : [];
        const unapproved = [...hostNames(checked), ...partyGrants(checked), ...knownGrants(checked)].filter((h) => !seen.includes(h));
        if (unapproved.length > 0) throw I18n.fail('approval_missing', 'error_approve_domains', { id: checked.id, domains: unapproved.join(', ') });
        const recipe = draft.target !== 'code';
        if (!recipe && new TextEncoder().encode(String(draft.source)).length > SOURCE_BYTES) throw I18n.fail('failed', 'error_local_too_large');
        const site = Object.fromEntries(Object.entries(draft.files).filter(([path]) => path.startsWith('pages/') || path === 'harness.json' || path === 'expected.json'));
        const record = {
          manifest: draft.manifest,
          source: recipe ? '' : draft.source,
          ...(recipe ? { entry: draft.entry } : {}),
          json: recipe ? `${JSON.stringify(draft.manifest, null, 2)}\n` : draft.json,
          review: 'local',
          origin: 'ai',
          added: env.now(),
          approved: { hosts: hostNames(checked), third_parties: partyGrants(checked), known: knownGrants(checked), at: env.now() },
          site,
          reasons: draft.reasons,
          code_reason: draft.code_reason,
          summary: draft.summary,
          // The values its build saw on the person's page and read in its check run: kept in this
          // browser only, for the scans before it is published (ADR-1182 decision 4).
          seen: values.filter((v) => typeof v === 'string').map((v) => v.slice(0, SEEN_CHARS)).slice(0, SEEN_VALUES),
          ...(repair && (repair.origin === 'bundled' || repair.origin === 'catalogue') ? { repairs: { id: repair.id, version: repair.version, origin: repair.origin } } : {}),
        };
        const kept = await all();
        if (Object.prototype.hasOwnProperty.call(kept, checked.id)) {
          if (!repair || repair.id !== checked.id) throw I18n.fail('id_taken', 'error_build_id_taken', { id: checked.id });
          kept[checked.id] = { ...kept[checked.id], update: { ...record, repairs: kept[checked.id].repairs } };
          if (kept[checked.id].update.repairs === undefined) delete kept[checked.id].update.repairs;
          await api.storage.local.set({ [KEY]: kept });
          return { id: checked.id, waiting: true };
        }
        kept[checked.id] = record;
        await api.storage.local.set({ [KEY]: kept });
        return { id: checked.id, waiting: false };
      },
      /** The waiting repair of `id` (ADR-1181 decision 1): the versions, what it adds, the diff of its code. */
      async update(id) {
        const kept = await all();
        const was = Object.prototype.hasOwnProperty.call(kept, id) ? kept[id] : undefined;
        if (was === undefined || !was.update) throw I18n.fail('no_update', 'error_build_no_update', { id });
        const code = (r) => (r.entry ? r.entry.recipe : r.source);
        return {
          ...summary(id, was.update.manifest, 'local', was.update),
          from: was.manifest.version,
          added: added(was, read(was.update.manifest)),
          diff: env.diff(code(was), code(was.update)),
        };
      },
      /** Every waiting repair of the person's own, as the catalogue's waiting updates are listed. */
      async waiting() {
        return Object.entries(await all()).filter(([, r]) => r.update).map(([id, r]) => ({
          repository: null, repository_name: null, local: true, id, name: r.manifest.name, version: r.update.manifest.version, installed: r.manifest.version, added: added(r, r.update.manifest),
        }));
      },
      /** Approves the waiting repair of `id`: it replaces the version in use. */
      async applyUpdate(id) {
        const kept = await all();
        const was = Object.prototype.hasOwnProperty.call(kept, id) ? kept[id] : undefined;
        if (was === undefined || !was.update) throw I18n.fail('no_update', 'error_build_no_update', { id });
        kept[id] = { ...was.update, added: was.added };
        await api.storage.local.set({ [KEY]: kept });
        return id;
      },
      /**
       * The person's repairs of bundled adapters whose official fix arrived
       * (ADR-1181 decision 3): a bundled version newer than the one repaired,
       * and not one they kept their repair over.
       */
      async fixes(bundled, compare) {
        return Object.entries(await all()).filter(([, r]) => r.repairs && r.repairs.origin === 'bundled'
          && Object.prototype.hasOwnProperty.call(bundled, r.repairs.id)
          && compare(bundled[r.repairs.id].manifest.version, r.repairs.version) > 0
          && r.repairs.kept_over !== bundled[r.repairs.id].manifest.version)
          .map(([id, r]) => ({ id, name: r.manifest.name, original: r.repairs.id, original_name: bundled[r.repairs.id].manifest.name, version: bundled[r.repairs.id].manifest.version }));
      },
      /**
       * The person's submitted adapters whose official version arrived
       * (ADR-1183 decision 6, as ADR-1181 decision 3 does for repairs):
       * `submissions` is runner/submit.js's record of what was submitted
       * (by the person's adapter's id: the proposed `ilconto.<name>`). One
       * arrived once a bundled adapter has that id (a new extension build),
       * or the person added it from Il Conto's own catalogue; `listed` (ids
       * Il Conto's own catalogue lists, not added yet) says it is there to
       * add. Not one whose arrived version they kept their copy over.
       */
      async accepted(bundled, submissions, listed = []) {
        const kept = await all();
        const out = [];
        for (const [id, sub] of Object.entries(submissions || {})) {
          const mine = Object.prototype.hasOwnProperty.call(kept, id) ? kept[id] : undefined;
          if (mine === undefined || !sub || typeof sub.id !== 'string' || mine.origin === 'catalogue') continue;
          const added = Object.prototype.hasOwnProperty.call(kept, sub.id) ? kept[sub.id] : undefined;
          let official = null;
          if (Object.prototype.hasOwnProperty.call(bundled, sub.id)) official = { from: 'bundled', name: bundled[sub.id].manifest.name, version: bundled[sub.id].manifest.version };
          else if (added && added.origin === 'catalogue' && added.catalogue && added.catalogue.official === true) official = { from: 'catalogue', name: added.manifest.name, version: added.manifest.version };
          else if (listed.includes(sub.id)) official = { from: 'listed', name: mine.manifest.name, version: null };
          if (official === null || (mine.accepted && mine.accepted.kept_over === `${official.from} ${official.version}`)) continue;
          out.push({ id, name: mine.manifest.name, original: sub.id, original_name: official.name, version: official.version, accepted: official.from });
        }
        return out;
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
   * What the person approves of the manifest's `known` (Il Conto's
   * ADR-1283, ADR-1329): each kind Il Conto tells it of, as `known <kind>`
   * (`known receipts`), an escalation as a domain is.
   */
  const knownGrants = (manifest) => (Array.isArray(manifest.known) ? manifest.known : []).map((k) => `known ${k}`);

  /**
   * The domains `manifest` reaches, the third parties' grants and its
   * `known`, that the person didn't approve for the kept adapter `before`.
   */
  function added(before, manifest) {
    const parties = before.approved.third_parties || [];
    const known = before.approved.known || [];
    return [
      ...hostNames(manifest).filter((h) => !before.approved.hosts.includes(h)),
      ...partyGrants(manifest).filter((g) => !parties.includes(g)),
      ...knownGrants(manifest).filter((g) => !known.includes(g)),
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
      grants: [...partyGrants(manifest), ...knownGrants(manifest)],
      // What Il Conto tells it it already has (Il Conto's ADR-1283): approved as a domain is.
      known: Array.isArray(manifest.known) ? [...manifest.known] : [],
      // The stores it is told of: its institutions.
      stores: manifest.institutions.map((i) => i.name),
      known_blocked: (manifest.known_blocked || []).map((k) => ({ host: k.host, note: k.note })),
      known_page_writes: (manifest.known_page_writes || []).map((k) => ({ method: k.method, url: k.url, note: k.note })),
      outputs: manifest.outputs,
      origin,
      // Built with the household's AI (ADR-1180 decision 6), and the adapter it repairs (ADR-1181).
      built: Boolean(kept && kept.origin === 'ai'),
      repairs: kept && kept.repairs ? { id: kept.repairs.id, version: kept.repairs.version } : null,
      review: origin === 'bundled' ? 'shipped' : origin === 'local' ? 'local' : origin === 'recipe' ? 'recipe' : kept.review,
      reviewers: origin === 'catalogue' ? kept.reviewers : [],
      repository: fromCatalogue ? kept.catalogue.name : null,
      // Someone's repository's (ADR-1182 decision 6): its address and key, said "Not reviewed by Il Conto".
      repository_url: fromCatalogue ? kept.catalogue.url : null,
      key_id: fromCatalogue ? kept.catalogue.keyId || null : null,
      official: fromCatalogue ? kept.catalogue.official === true : null,
      // The strongest capabilities, flagged "needs trust" (design, "The guards").
      trust: [caps.page_script && 'page_script', caps.capture_header && 'capture_header', caps.read_cookie && 'read_cookie'].filter(Boolean),
      reads: [caps.read_storage && 'read_storage', caps.download && 'download', caps.pdf && 'pdf', caps.navigate && 'navigate'].filter(Boolean),
      writes: (manifest.writes || []).map((w) => ({
        method: w.method, url: w.url, graphql: w.graphql === true, refresh: w.refresh === true,
        ...(Array.isArray(w.aura_actions) ? { aura_actions: [...w.aura_actions] } : {}),
        ...(Array.isArray(w.server_actions) ? { server_actions: [...w.server_actions] } : {}),
      })),
      storage: caps.read_storage ? caps.read_storage.keys : [],
      cookies: caps.read_cookie ? caps.read_cookie.names : [],
    };
  }

  return { KEY, SOURCE_BYTES, userScripts, createCommunity, canonical, sameJson, partyGrants, knownGrants, added, summary, hostNames };
});
