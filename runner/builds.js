// Il Conto extension: the background's side of building and repairing
// adapters with the household's AI (ADR-1180, ADR-1181, ADR-1185).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The build page (runner/build.html) drives a build one step at a time
// (runner/build.js); what needs the background is here, as its actions:
// - the switch (`ai-state`, `ai-set`, runner/ai.js);
// - the site's tab: its page as loaded and the requests it sends while the
//   build is open (runner/seen.js), and a model's one look, as the page
//   sends it (runner/build-reader.js), paced by the build page;
// - the endpoint, through the person's Il Conto only (runner/ilconto.js);
// - a draft's checks (runner/draft.js) against the session, the bundled
//   ids and the person's adapters; its check run on the person's page under
//   the guard, read-only, four weeks back; its run on its own synthetic site;
// - approving it as a local adapter of origin `ai` (runner/community.js),
//   a repair of the person's own as a waiting update;
// - a repair of a bundled adapter when the official fix arrives (ADR-1181
//   decision 3), or an adapter they submitted when Il Conto's own version
//   of it arrives (ADR-1183 decision 6): the official one's check on the
//   person's page, and the person's choice.
// Nothing here calls a model but the endpoint, and no run calls one.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoBuilds = api;
})(globalThis, (I18n) => {
  'use strict';

  /**
   * The actions over `env`: { ai, server, seen, runner, community, bundled(),
   * draft (runner/draft.js), runtime, recipes, registrable(host), tab(id),
   * exec(tabId, op, arg) (runner/build-reader.js in the tab), details(id),
   * lastRun(id), busy() (an export goes on), submissions() (what the person
   * submitted, runner/submit.js's), now() (ms) }.
   */
  function createBuilds(env) {
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

    /**
     * Il Conto's own version of the person's adapter `id`: the bundled one
     * its repair repairs (ADR-1181 decision 3), or the official one of what
     * they submitted (ADR-1183 decision 6), bundled or added from Il Conto's
     * catalogue. Answers the run's adapter, the person's record, the
     * version kept over when they keep theirs, and the submitted id.
     */
    async function officialOf(id) {
      const kept = await env.community.get(id);
      if (kept === undefined) throw I18n.fail('adapter_unknown', 'error_no_adapter');
      const bundled = await env.bundled();
      if (kept.repairs) {
        if (!own(bundled, kept.repairs.id)) throw I18n.fail('adapter_unknown', 'error_no_adapter');
        return { kept, adapter: { kind: 'bundled', id: kept.repairs.id }, version: bundled[kept.repairs.id].manifest.version, submitted: null };
      }
      const [found] = (await env.community.accepted(bundled, await env.submissions())).filter((a) => a.id === id && a.accepted !== 'listed');
      if (found === undefined) throw I18n.fail('adapter_unknown', 'error_no_adapter');
      const adapter = found.accepted === 'bundled' ? { kind: 'bundled', id: found.original } : { kind: 'community', id: found.original };
      return { kept, adapter, version: `${found.accepted} ${found.version}`, submitted: found.original };
    }

    /** Tab `tabId`'s https page: its URL, host and site (registrable domain). */
    async function siteOf(tabId) {
      let url;
      try {
        url = new URL((await env.tab(tabId)).url);
      } catch {
        url = null;
      }
      if (url === null || url.protocol !== 'https:') throw I18n.fail('not_https', 'error_build_not_https');
      return { url: url.href, host: url.hostname, domain: env.registrable(url.hostname) || url.hostname };
    }

    /** What a repair of adapter `id` sends: the original's files and how its last run failed, as codes and counts. */
    async function repairOf(id) {
      const found = await env.details(id);
      if (found === null) throw I18n.fail('adapter_unknown', 'error_no_adapter');
      const recipe = found.code.kind === 'recipe' || (found.kept && found.kept.entry);
      const files = [
        { path: 'adapter.json', text: found.json ? found.json.text : JSON.stringify(found.manifest, null, 2) },
        { path: recipe ? 'recipe.json' : 'adapter.js', text: found.code.text },
      ];
      const last = await env.lastRun(id);
      const outcome = last && last.outcome ? last.outcome : null;
      return {
        id,
        origin: found.origin === 'local' && found.kept && found.kept.origin === 'ai' ? 'ai' : found.origin,
        version: found.manifest.version,
        name: found.manifest.name,
        files,
        failure: outcome === null ? 'outcome unknown' : `outcome ${outcome.outcome}; refusals ${(outcome.refusals || []).map((r) => r.code).filter(Boolean).join(', ') || 'none'}`,
      };
    }

    const exportGoesOn = () => {
      if (env.busy()) throw I18n.fail('busy', 'error_busy');
    };

    /** A draft (runner/draft.js's) as a run takes it. */
    const runnable = (draft) => ({ kind: 'draft', manifest: draft.manifest, ...(draft.target === 'code' ? { source: draft.source } : { entry: draft.entry }) });

    const actions = {
      'ai-state': () => env.ai.state(),
      'ai-set': (m) => env.ai.set(m.on === true),
      /** A build page opened for tab `tabId` (a repair of `repair`): the site, and its requests recorded from now. */
      async 'build-open'(m) {
        await env.ai.required();
        const site = await siteOf(m.tabId);
        env.seen.watch(m.tabId);
        return { tabId: m.tabId, ...site, repair: typeof m.repair === 'string' ? await repairOf(m.repair) : null };
      },
      /** The page as loaded and the requests seen: nothing is fetched. */
      async 'build-read'(m) {
        const read = await env.exec(m.tabId, 'read');
        const seen = env.seen.list(m.tabId);
        const known = new Set(seen.map((r) => r.url));
        const timing = (read.timing || []).filter((t) => !known.has(t.url)).map((t) => ({ method: 'GET', url: t.url, headerNames: [] }));
        const requests = [...seen, ...timing];
        const hosts = [...new Set([new URL(read.url).hostname, ...requests.map((r) => new URL(r.url).hostname)])];
        return { url: read.url, html: read.html, storage_keys: read.storage_keys, requests, hosts };
      },
      /** A model's look: one GET, as the page sends it (the build page paced it, ADR-1185 decision 2). */
      'build-look': (m) => env.exec(m.tabId, 'look', String(m.url)),
      /** A new build at the endpoint, counted for its site first (three a day, ADR-1185 decision 5). */
      async 'build-start'(m) {
        await env.ai.required();
        await env.ai.take(String(m.body.domain));
        return env.server.buildStart(m.body);
      },
      'build-step': (m) => env.server.buildStep(String(m.id), m.body),
      /** The build page closed: its requests forgotten, the build ended at the endpoint (whatever it answers). */
      async 'build-end'(m) {
        if (Number.isInteger(m.tabId)) env.seen.unwatch(m.tabId);
        if (typeof m.id === 'string') await env.server.buildEnd(m.id).catch(() => null);
        return null;
      },
      /** A draft's checks before anything of it runs (ADR-1180 decision 4). */
      async 'build-draft'(m) {
        const bundled = Object.keys(await env.bundled());
        const installed = [...Object.keys(await env.community.all()), ...Object.keys(await env.catalogue.allRecipes())];
        return env.draft.checkDraft(m.answer, { ...m.context, bundled, installed }, { runtime: env.runtime, recipes: env.recipes, registrable: env.registrable });
      },
      /** The draft's check run on the person's page (ADR-1180 decision 5): read-only, nothing sent to Il Conto, `since` four weeks back. */
      async 'build-check'(m) {
        exportGoesOn();
        const report = await env.runner.start({ tabId: m.tabId, adapter: runnable(m.draft), since: m.since, check: true });
        return { ...env.draft.results(report), values: env.draft.valuesOf(report.outputs || {}), stopped: env.draft.runStop(report) };
      },
      /** The draft on its own synthetic site: it must give its expected.json exactly. */
      async 'build-synthetic'(m) {
        exportGoesOn();
        const { draft } = m;
        const site = env.draft.syntheticSite(draft.files, draft.harness);
        const where = draft.target === 'code' ? { tabId: m.tabId } : { url: draft.harness.page.url };
        const report = await env.runner.start({ ...where, adapter: runnable(draft), since: draft.harness.since, clock: draft.harness.clock, synthetic: site });
        return { matches: env.draft.matches(report, draft.expected), ...env.draft.results(report) };
      },
      /**
       * "Approve and add" (ADR-1180 decision 6): kept as a local adapter of
       * origin `ai` with its synthetic site, once the person approved its
       * domains (`approved`); a repair of their own waits as an update.
       */
      async 'build-install'(m) {
        return env.community.keepBuilt(m.draft, await env.bundled(), m.approved, m.repair || null, Array.isArray(m.seen) ? m.seen : []);
      },
      /** A waiting repair of the person's own adapter `id`, approved: it replaces the version in use. */
      'build-update-approve': (m) => env.community.applyUpdate(String(m.id)),
      /** The waiting repair of `id`, with its diff, for its approval. */
      'build-update': (m) => env.community.update(String(m.id)),
      /**
       * Il Conto's own fix of a repaired adapter (ADR-1181 decision 3): the
       * official one's check on the person's page, recent window only.
       */
      async 'repair-check'(m) {
        exportGoesOn();
        const { adapter } = await officialOf(String(m.id));
        const report = await env.runner.start({ tabId: m.tabId, adapter, since: m.since, check: true });
        return env.draft.results(report);
      },
      /**
       * The person's choice once the fix arrived: `official` removes the
       * repair (answering its files, which the page saves as a zip first),
       * `repair` keeps it and asks no more for that version.
       */
      async 'repair-choose'(m) {
        const { kept, version, submitted } = await officialOf(String(m.id));
        if (m.keep === 'official') {
          await env.community.remove(String(m.id));
          return { removed: true, files: kept.site || {}, adapter: { 'adapter.json': kept.json, [kept.entry ? 'recipe.json' : 'adapter.js']: kept.entry ? kept.entry.recipe : kept.source } };
        }
        if (submitted) await env.community.keep(String(m.id), { ...kept, accepted: { id: submitted, kept_over: version } });
        else await env.community.keep(String(m.id), { ...kept, repairs: { ...kept.repairs, kept_over: version } });
        return { removed: false };
      },
    };
    return { actions };
  }

  return { createBuilds };
});
