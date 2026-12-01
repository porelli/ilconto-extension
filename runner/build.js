// Il Conto extension: one build or repair of an adapter, step by step, as
// the build page drives it (ADR-1180 decisions 2 to 7, ADR-1185, Il Conto's
// ADR-1135 and ADR-1136).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The loop, over the background's actions (runner/builds.js):
// 1. open: the site's tab, its requests recorded from now; the person says
//    what they want (at most 500 characters) and Il Conto opens the build,
//    saying the engine it will use (a cloud one asked first);
// 2. each step's shape: the page as loaded, the requests seen, the answers
//    of the model's looks and the notes on the last step, masked with Il
//    Conto's pinned `shape` (outlinePage, shapeJson, requestPattern) and
//    checked with `checkShape` against everything the masker replaced and
//    the check runs read (`seen`). A refusal names the part and the rule and
//    stops: nothing is sent. Otherwise the page shows it in full ("What goes
//    to your Il Conto's AI") and the person sends it;
// 3. the model's answer: a `look` is one GET on the build's hosts, at least 5
//    seconds after the build's previous request to the site, stopping the
//    build at a rate limit, a robot check or a sign-in page (ADR-1185); a
//    `draft` is checked (runner/draft.js), run once on the person's page
//    (read-only, four weeks back) and on its own synthetic site, and its
//    fixtures checked with `checkFixture`: each failure goes back as a masked
//    note (codes, field names, counts as shapes, never values); a draft that
//    passes is shown for approval; `give_up` ends it;
// 4. approval keeps it as a local adapter (runner/community.js); closing the
//    page drops a draft left and ends the build at Il Conto.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoBuild = api;
})(globalThis, (I18n) => {
  'use strict';

  /** The person's description, at most (Il Conto's ADR-1135 decision 4). */
  const DESCRIPTION_CHARS = 500;
  /** An outline, and the answers' shapes together, at most (ADR-1135 decision 5). */
  const OUTLINE_CHARS = 30_000;
  const ANSWERS_CHARS = 30_000;
  /** Request patterns, the answers' and the requests' together, at most. */
  const PATTERNS = 200;

  /**
   * A build over `env`: { ask(message) (the background's actions), shape
   * (Il Conto's pinned functions, null when the pin has none), draft
   * (runner/draft.js), ai (runner/ai.js), now() (ms), sleep(ms),
   * onChange(state) }.
   */
  function createBuild(env) {
    const state = {
      phase: 'idle', tabId: null, site: null, repair: null, description: '', target: 'recipe', build: null, confirmed: false,
      step: 0, payload: null, leaks: [], answers: [], notes: [], hosts: [], requests: [], storageKeys: [], seen: [],
      lastRequest: null, looks: 0, checks: 0, draft: null, check: null, synthetic: null, error: null, stop: null, added: null, why: null,
    };
    const seen = new Set();
    const changed = () => {
      state.seen = [...seen];
      if (env.onChange) env.onChange(state);
      return state;
    };
    const fail = (error) => {
      Object.assign(state, { phase: 'failed', error: { code: error.code || 'failed', word: error.word ? { word: error.word, params: error.params || {} } : null, message: String(error.message), setup: error.setup || null } });
      return changed();
    };
    const learn = (masked) => {
      for (const v of masked.seen || []) seen.add(v);
      return masked.text;
    };
    /** A note as sent: words and codes, its digits masked as 9 (novalues refuses any other run of digits). */
    const note = (text) => String(text).replace(/[0-9]/g, '9');

    /** Paces the build's next request to the site: 5 seconds after its previous one (ADR-1185 decision 2). */
    async function paced() {
      if (state.lastRequest !== null) {
        const wait = state.lastRequest + env.ai.PACE_MS - env.now();
        if (wait > 0) await env.sleep(wait);
      }
    }

    const build = {
      state,
      /** Opens the build page's tab `tabId` (a repair of adapter `repair`). */
      async open({ tabId, repair = null }) {
        try {
          const opened = await env.ask({ action: 'build-open', tabId, repair });
          Object.assign(state, { phase: 'opened', tabId, site: { url: opened.url, host: opened.host, domain: opened.domain }, repair: opened.repair });
        } catch (error) {
          return fail(error);
        }
        return changed();
      },

      /** Starts the build at Il Conto with what the person wants (`description`); a recipe is asked for first. */
      async begin({ description }) {
        if (env.shape === null) return fail(I18n.fail('shape_missing', 'error_build_shape_missing'));
        state.description = String(description || '').trim().slice(0, DESCRIPTION_CHARS);
        try {
          const read = await env.ask({ action: 'build-read', tabId: state.tabId });
          state.hosts = read.hosts;
          const repair = state.repair;
          const body = {
            kind: repair === null ? 'build' : 'repair',
            domain: state.site.domain,
            hosts: read.hosts,
            description: state.description,
            target: 'recipe',
            ...(repair === null ? {} : { repair: { adapter_id: repair.id, version: repair.version, files: repair.files, failure: note(repair.failure) } }),
          };
          state.build = await env.ask({ action: 'build-start', body });
        } catch (error) {
          return fail(error);
        }
        state.confirmed = false;
        return build.prepare();
      },

      /** The next step's shape, masked and checked: `ready` to send, or `refused` (nothing is sent). */
      async prepare() {
        let read;
        try {
          read = await env.ask({ action: 'build-read', tabId: state.tabId });
        } catch (error) {
          return fail(error);
        }
        Object.assign(state, { hosts: read.hosts, requests: read.requests, storageKeys: read.storage_keys });
        const outline = learn(await env.shape.outlinePage(read.html)).slice(0, OUTLINE_CHARS);
        const answers = [];
        let size = 0;
        for (const a of state.answers) {
          if (size + a.shape.length > ANSWERS_CHARS) break;
          size += a.shape.length;
          answers.push(a);
        }
        const requests = [];
        for (const r of read.requests.slice(0, Math.max(0, PATTERNS - answers.length))) {
          requests.push(learn(await env.shape.requestPattern({ method: r.method, url: r.url, headerNames: r.headerNames, ...(r.body === undefined ? {} : { body: r.body }) })));
        }
        const payload = { outline, answers, requests: [...new Set(requests)], notes: state.notes.map(note), cloud_confirmed: false };
        // Each answer's shape judged as one (a JSON shape, or an HTML answer's outline), its request with the requests.
        const leaks = await env.shape.checkShape({ outline, answers: answers.map((a) => a.shape), requests: [...payload.requests, ...answers.map((a) => a.request)], notes: payload.notes }, [...seen]);
        Object.assign(state, { payload, leaks, phase: leaks.length > 0 ? 'refused' : state.build.needs_confirmation && !state.confirmed ? 'confirm' : 'ready' });
        return changed();
      },

      /** The person allowed the build's cloud engine (ADR-1135 decision 2): asked once per build. */
      confirm() {
        state.confirmed = true;
        if (state.phase === 'confirm') state.phase = 'ready';
        return changed();
      },

      /** Sends the step shown, and follows the model's answer. */
      async send() {
        if (state.phase !== 'ready') return state;
        state.phase = 'sending';
        changed();
        let answered;
        try {
          answered = await env.ask({ action: 'build-step', id: state.build.id, body: { ...state.payload, cloud_confirmed: state.confirmed } });
        } catch (error) {
          if (error.code === 'needs_confirmation') {
            Object.assign(state.build, { needs_confirmation: true });
            state.phase = 'confirm';
            return changed();
          }
          return fail(error);
        }
        Object.assign(state, { step: answered.step });
        state.build.steps_left = answered.steps_left;
        state.notes = [];
        const answer = answered.answer || {};
        if (answer.kind === 'look') return build.look(answer);
        if (answer.kind === 'draft') return build.draft(answer);
        Object.assign(state, { phase: 'gave_up', why: typeof answer.why === 'string' ? answer.why : '' });
        return changed();
      },

      /** A model's look: one GET on the build's hosts, paced, stopping at a robot check (ADR-1185). */
      async look(answer) {
        let url = null;
        try {
          url = new URL(String(answer.url));
        } catch {
          url = null;
        }
        if (url === null || url.protocol !== 'https:' || !state.hosts.includes(url.hostname)) {
          state.notes.push('look refused: not https on one of the build\'s hosts');
          return build.prepare();
        }
        state.phase = 'looking';
        changed();
        await paced();
        let got;
        try {
          got = await env.ask({ action: 'build-look', tabId: state.tabId, url: url.href });
        } catch (error) {
          state.lastRequest = env.now();
          return fail(error);
        }
        state.lastRequest = env.now();
        state.looks += 1;
        const stop = env.draft.stopOf(got, (h) => state.hosts.includes(h));
        if (stop !== null) {
          Object.assign(state, { phase: 'stopped', stop });
          return changed();
        }
        const json = /json/i.test(String(got.type));
        const shape = learn(json ? await env.shape.shapeJson(got.text) : await env.shape.outlinePage(got.text));
        const request = learn(await env.shape.requestPattern({ method: 'GET', url: url.href, headerNames: [] }));
        state.answers.push({ request, shape });
        return build.prepare();
      },

      /** A model's draft: its checks, its check run, its synthetic site, its fixtures; a failure goes back as a note. */
      async draft(answer) {
        state.phase = 'checking';
        changed();
        const repair = state.repair === null ? null : { id: state.repair.id, origin: state.repair.origin, version: state.repair.version };
        const context = { domain: state.site.domain, hosts: state.hosts, requests: state.requests.map((r) => ({ method: r.method, url: r.url, headerNames: r.headerNames })), storageKeys: state.storageKeys, description: state.description, repair };
        try {
          const checked = await env.ask({ action: 'build-draft', answer, context });
          if (checked.problems.length > 0) {
            state.notes.push(...env.draft.notesOf(checked.problems));
            state.problems = checked.problems;
            return build.prepare();
          }
          state.draft = checked.draft;
          // One check run a step (ADR-1185 decision 3), paced as a request to the site.
          await paced();
          state.checks += 1;
          const check = await env.ask({ action: 'build-check', tabId: state.tabId, draft: checked.draft, since: env.ai.checkSince(env.now()) });
          state.lastRequest = env.now();
          state.check = check;
          for (const v of check.values) seen.add(v);
          if (check.stopped) {
            Object.assign(state, { phase: 'stopped', stop: check.stopped });
            return changed();
          }
          if (!check.ok) {
            const counts = learn(await env.shape.shapeJson(JSON.stringify(check.counts)));
            state.notes.push(`check run: outcome ${check.outcome}; refusals ${check.refusals.join(', ') || 'none'}; counts ${counts}`);
            return build.prepare();
          }
          const synthetic = await env.ask({ action: 'build-synthetic', tabId: state.tabId, draft: checked.draft });
          state.synthetic = synthetic;
          if (!synthetic.matches) {
            state.notes.push(`synthetic site: outcome ${synthetic.outcome}; refusals ${synthetic.refusals.join(', ') || 'none'}; expected.json not matched`);
            return build.prepare();
          }
          // Its synthetic site's pages, answers and expected.json (ADR-1136 decision 7): made up, none of them seen.
          const files = Object.entries(checked.draft.files).filter(([path]) => path.startsWith('pages/') || path === 'expected.json' || path === 'harness.json').map(([path, text]) => ({ path, text }));
          const hosts = [...state.hosts, ...checked.draft.manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host))];
          const leaks = await env.shape.checkFixture(files, [...seen].filter((v) => !env.draft.siteName(v, hosts)));
          if (leaks.length > 0) {
            state.notes.push(...leaks.map((l) => `fixture refused: ${l.rule} at ${l.field}`));
            return build.prepare();
          }
        } catch (error) {
          return fail(error);
        }
        state.phase = 'review';
        return changed();
      },

      /** "Approve and add": the draft kept as a local adapter, once the person approved its domains. */
      async approve(approved) {
        try {
          // What the build saw and read is kept with it, for the scans before it is published (ADR-1182 decision 4).
          state.added = await env.ask({ action: 'build-install', draft: state.draft, approved, seen: [...seen], repair: state.repair === null ? null : { id: state.repair.id, origin: state.repair.origin, version: state.repair.version } });
        } catch (error) {
          return fail(error);
        }
        state.phase = 'added';
        return changed();
      },

      /** The page closes: the draft left is dropped, the build ended at Il Conto. */
      async close() {
        await env.ask({ action: 'build-end', tabId: state.tabId, id: state.build ? state.build.id : null }).catch(() => null);
        state.draft = null;
        return state;
      },
    };
    return build;
  }

  return { DESCRIPTION_CHARS, OUTLINE_CHARS, ANSWERS_CHARS, PATTERNS, createBuild };
});
