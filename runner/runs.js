// Il Conto extension: adapter runs, as the background drives them (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One run at a time, on the tab the person is on:
//
// 1. the adapter is resolved and its manifest checked (Il Conto's runtime);
//    the tab must be on one of its hosts, and the extension may reach them;
// 2. the network guard goes on the tab (runner/guard.js), and header capture
//    for an adapter declaring capture_header, whose page is then loaded again
//    under the guard so the page's own calls send the headers;
// 3. the agent goes into the tab (runner/agent.js), with the page-world
//    bridge for an adapter declaring page_script;
// 4. the adapter runs in a realm of its own (runner/realm.html), and every
//    operation it asks for comes here, is checked again against the manifest
//    and is done by the agent, the capture or kept as the run's outputs;
// 5. the run ends before the guard does: the realm closes, a page that ran
//    the adapter's page code is loaded again (which ends anything that code
//    left behind), the agent stops, then the capture and the guard go.
//
// What it read is the run's report (the outputs, the files, the outcome):
// the extension's only way out for it is the person's Il Conto or files.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoRuns = api;
})(globalThis, () => {
  'use strict';

  /** How long a run may take, all in. */
  const RUN_MS = 10 * 60_000;
  /** The most a run's files may hold together. */
  const FILES_BYTES = 64 * 1024 * 1024;
  /** The recipe runner, wrapped as bundled adapters are (scripts/build-adapters.mjs). */
  const RECIPE_FILE = 'runner/adapters/recipe-runner.js';

  /** A refusal of the background's: ends the run `failed` with its code. */
  class Refusal extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'Refusal';
      this.code = code;
    }
  }

  const failedRun = (reason) => ({ outcome: 'failed', reason, accounts: [], refusals: [], counts: {} });

  /** `text` (base64) decoded as UTF-8, or undefined for null. */
  function bodyOf(text) {
    if (text === null || text === undefined) return undefined;
    return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  }

  /** A host's match pattern for the permissions API. */
  const origin = (host) => `https://${host}/*`;

  function createRunner(env) {
    const { runtime, recipes, guard, capture } = env;
    let current = null;
    let seq = 0;

    /** The adapter a request names: its checked manifest, its file, the recipe. */
    async function resolve(adapter) {
      if (adapter && adapter.kind === 'bundled') {
        const registry = await env.bundled();
        const found = Object.prototype.hasOwnProperty.call(registry, adapter.id) ? registry[adapter.id] : undefined;
        if (found === undefined) throw new Refusal('adapter_unknown', `no bundled adapter ${adapter.id}`);
        return { manifest: runtime.readManifest(found.manifest), file: found.file, page: found.page, kind: 'bundled' };
      }
      if (adapter && adapter.kind === 'recipe') {
        let manifest;
        try {
          manifest = recipes.recipeManifest(adapter.entry);
        } catch (error) {
          throw new Refusal('recipe_invalid', error.message);
        }
        return { manifest, file: RECIPE_FILE, page: null, recipe: adapter.entry.recipe, kind: 'recipe' };
      }
      throw new Refusal('adapter_unknown', 'a run names a bundled adapter or a recipe');
    }

    async function agent(run, op, fields) {
      const answer = await env.sendAgent(run.tabId, { ...fields, ilcontoAgent: op, run: run.id });
      if (!answer || !answer.ok) {
        const error = (answer && answer.error) || { code: 'page', message: 'the tab didn\'t answer' };
        throw Object.assign(new Error(error.message), { code: error.code });
      }
      return answer.value;
    }

    const capabilities = (run) => run.manifest.capabilities || {};

    /** The background's own check of a request the realm asks for. */
    function checked(run, request, read) {
      const method = String(request.method).toUpperCase();
      if (read && method !== 'GET') throw new Refusal('method_not_allowed', `a download is a GET, not ${method}`);
      const body = bodyOf(request.body);
      try {
        runtime.checkRequest(run.checks, method, String(request.url), request.headers || {}, body);
      } catch (error) {
        throw new Refusal(error.code || 'url_invalid', error.message);
      }
    }

    const OPS = {
      async fetch(run, m) {
        checked(run, m.request, false);
        return agent(run, 'fetch', { request: m.request });
      },
      async download(run, m) {
        if (!capabilities(run).download) throw new Refusal('capability_missing', 'a download needs the download capability');
        checked(run, m.request, true);
        return agent(run, 'download', { request: m.request });
      },
      async page(run, m) {
        if (!capabilities(run).page_script) throw new Refusal('capability_missing', 'page code needs the page_script capability');
        return agent(run, 'page', { source: String(m.source), args: m.args });
      },
      async storage(run, m) {
        const keys = (capabilities(run).read_storage || { keys: [] }).keys;
        if (!keys.includes(m.key)) throw new Refusal('storage_key_not_declared', `storage key ${String(m.key)} isn't declared`);
        return agent(run, 'storage', { key: m.key });
      },
      async captured(run, m) {
        const declared = capabilities(run).capture_header;
        const hosts = Array.isArray(m.hosts) ? m.hosts : [];
        if (!declared || !declared.headers.includes(m.name) || hosts.some((h) => !declared.hosts.includes(h))) {
          throw new Refusal('header_not_declared', `header ${String(m.name)} isn't declared for those hosts`);
        }
        return run.capture.captured(m.name, hosts);
      },
      async output(run, m) {
        if (!run.manifest.outputs.includes(m.kind) || !Array.isArray(m.items)) {
          throw new Refusal('output_not_declared', `${String(m.kind)} isn't one of the manifest's outputs`);
        }
        (run.outputs[m.kind] ||= []).push(...m.items);
        return null;
      },
      async file(run, m) {
        const bytes = Uint8Array.from(atob(m.file.bytes), (c) => c.charCodeAt(0));
        run.fileBytes += bytes.length;
        if (run.fileBytes > FILES_BYTES) throw new Refusal('files_too_large', 'the run\'s files are larger than the extension keeps');
        run.files.push({ id: m.file.id, name: m.file.name, media_type: m.file.media_type, size: bytes.length, sha256: await env.sha256(bytes), bytes: m.file.bytes });
        return null;
      },
    };

    /** One message of the realm. */
    async function handle(run, message) {
      if (run.ended) return;
      if (message.op === 'progress') {
        run.progress.push(message.progress);
        if (run.onProgress) run.onProgress(message.progress);
        return;
      }
      if (message.op === 'log') {
        run.logs.push(String(message.line));
        return;
      }
      if (message.op === 'done') {
        await finish(run, message.result);
        return;
      }
      const op = Object.prototype.hasOwnProperty.call(OPS, message.op) ? OPS[message.op] : undefined;
      let reply;
      try {
        if (op === undefined) throw new Refusal('op_unknown', `${String(message.op)} isn't an operation`);
        reply = { id: message.id, ok: true, value: await op(run, message) };
      } catch (error) {
        if (error instanceof Refusal && run.refusal === null) run.refusal = { code: error.code, message: error.message };
        reply = { id: message.id, ok: false, error: { code: error.code || 'failed', message: error.message } };
      }
      if (!run.ended) run.port.postMessage(JSON.stringify(reply));
    }

    /** Ends `run` with `result`: tears it down, in order, then answers its report. */
    async function finish(run, result) {
      if (run.ended) return;
      run.ended = true;
      env.clearTimeout(run.timer);
      const outcome = run.refusal === null
        ? result
        : { ...result, outcome: 'failed', reason: run.refusal.code, refusals: [...(result.refusals || []), run.refusal] };
      const steps = [
        () => run.realm && run.realm.close(),
        () => run.pageRan && env.reloadTab(run.tabId),
        () => run.agentIn && agent(run, 'end', {}),
        () => run.capture && run.capture.stop(),
        () => run.removeGuard && run.removeGuard(),
      ];
      for (const step of steps) {
        try {
          await step();
        } catch {
          // Each step on its own: a closed tab can't end its agent.
        }
      }
      current = null;
      const { outputs, files, progress, logs } = run;
      run.resolve({ adapter: run.about, result: outcome, outputs, files, progress, logs });
    }

    async function prepare(run) {
      const tab = await env.tab(run.tabId);
      const host = new URL(tab.url).hostname;
      if (!runtime.hostAllowed(run.manifest.hosts, host)) {
        throw new Refusal('tab_not_on_hosts', `the tab is on ${host}, not on one of ${run.manifest.name}'s hosts`);
      }
      const origins = run.manifest.hosts.map(origin);
      if (!(await env.permitted(origins))) {
        throw new Refusal('permission_missing', `the extension may not reach ${run.manifest.hosts.join(', ')}: allow it on the adapter's page`);
      }
      run.removeGuard = await guard.install({ ...env.guardEnv, first: guard.FIRST_ID + (run.seq % 1000) * guard.RUN_IDS }, run.manifest, run.tabId);
      const caps = capabilities(run);
      if (caps.capture_header) {
        run.capture = capture.start(env.captureEnv, caps.capture_header, run.tabId);
        await env.reloadTab(run.tabId);
      }
      await env.injectAgent(run.tabId);
      run.agentIn = true;
      const page = caps.page_script ? [...(run.page ? [run.page] : [])] : null;
      await agent(run, 'hello', { nonce: env.nonce(), page });
      run.pageRan = caps.page_script === true;
      run.realm = await env.openRealm(run.id);
    }

    return {
      /** Runs `request` ({tabId, adapter, since, clock}): answers its report. */
      async start(request, onProgress) {
        if (current !== null) throw new Refusal('busy', 'another adapter is running: wait for it to end');
        const resolved = await resolve(request.adapter);
        seq += 1;
        const run = {
          id: `run-${seq}-${env.nonce()}`,
          seq,
          tabId: request.tabId,
          manifest: resolved.manifest,
          checks: { hosts: resolved.manifest.hosts, writes: runtime.writeRules(resolved.manifest) },
          file: resolved.file,
          page: resolved.page,
          recipe: resolved.recipe,
          about: { kind: resolved.kind, id: resolved.manifest.id, version: resolved.manifest.version },
          options: request.since === undefined ? {} : { since: request.since },
          clock: request.clock,
          outputs: {},
          files: [],
          fileBytes: 0,
          progress: [],
          logs: [],
          refusal: null,
          ended: false,
          onProgress,
        };
        current = run;
        const report = new Promise((done) => {
          run.resolve = done;
        });
        run.timer = env.setTimeout(() => finish(run, failedRun('timeout')), RUN_MS);
        try {
          await prepare(run);
        } catch (error) {
          if (error instanceof Refusal) run.refusal = { code: error.code, message: error.message };
          await finish(run, failedRun(error.message));
        }
        return report;
      },

      /** The realm of the current run connected: send it the run. */
      connect(port, url) {
        const run = current;
        if (run === null || run.ended || run.port || !String(url).endsWith(`realm.html?run=${run.id}`)) {
          port.disconnect();
          return;
        }
        run.port = port;
        // JSON text both ways (runner/realm.js).
        port.onMessage.addListener((text) => {
          let message;
          try {
            message = JSON.parse(text);
          } catch {
            return;
          }
          handle(run, message);
        });
        port.onDisconnect.addListener(() => finish(run, failedRun('the adapter\'s realm closed')));
        const start = { op: 'start', manifest: run.manifest, file: run.file, options: run.options };
        if (run.recipe !== undefined) start.recipe = run.recipe;
        if (run.clock !== undefined) start.clock = run.clock;
        port.postMessage(JSON.stringify(start));
      },

      /** The run's tab closed: the run ends. */
      tabClosed(tabId) {
        if (current !== null && current.tabId === tabId && !current.ended) finish(current, failedRun('the tab closed'));
      },

      get current() {
        return current;
      },
    };
  }

  return { RUN_MS, FILES_BYTES, RECIPE_FILE, Refusal, failedRun, bodyOf, createRunner };
});
