// Il Conto extension: the runner's side of the background (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Builds the runner (runner/runs.js) over this browser's APIs (Chrome's
// service worker or Firefox's background page) and listens for:
// - `adapter-run` from the extension's own pages (the panel): one run, from
//   the person's tab; the adapters page's and the toolbar popup's actions
//   (adding a local adapter once the person approved what it may reach;
//   pausing and resuming, runner/pause.js; the catalogue's, runner/catalogue.js); the panel's and Settings' (ADR-1005:
//   the person's Il Conto, runner/ilconto.js; their sources and "Export
//   all", runner/export-all.js); and a domain's registry, asked when the
//   person clicks "Who owns it?" (runner/rdap.js);
// - the realm page's port, for the run that opened it;
// - tabs: one closed ends its run, one opened from the run's tab closes with
//   it.
// It keeps the toolbar badge saying where the extension is paused (or that
// a run's notice is waiting), the run's last notice, and
// each adapter's last run's domains (runner/activity.js: live while a run
// goes on, written at most every ACTIVITY_MS, at once when it ends), and
// each tab's domains while the person browses a supported site
// (ADR-1021: webRequest's observing listeners, never blocking, and the
// watcher, runner/watch.js, put into the page once it loaded).
// Loaded after Il Conto's runtime (vendor/ilconto) and the runner's scripts.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root.IlContoAdapterRuntime) root.IlContoRunner = api.install(root);
})(globalThis, () => {
  'use strict';

  const REALM = 'runner/realm.html';
  const RELOAD_MS = 30_000;
  /** How long a page the run's tab opened stays loaded before it is read: a page that sends the tab on does so sooner. */
  const NAVIGATION_SETTLE_MS = 1_000;
  /** The last run's notice of what the guard blocked (the latest of any adapter: the Details page's, the badge's). */
  const NOTICE = 'ilconto.notice';
  /**
   * Each adapter's last run's notice, by its id (the usability review of
   * 2026-12-11): the popup and the side panel show the one of the tab's
   * site's adapters, never another site's under its name.
   */
  const NOTICES = 'ilconto.notices';
  const ALARM = 'ilconto-pause';
  /** How often a run's live domains are written while it goes on. */
  const ACTIVITY_MS = 500;
  /** A local adapter's user-script world: Il Conto's runtime, then the runner's. */
  const WORLD_FILES = ['vendor/ilconto/adapter-runtime.js', 'runner/scope.js', 'runner/host.js', 'runner/user-world.js'];
  /** The user-script worlds' policy: a local adapter's source is evaluated in a compartment. */
  const WORLD_CSP = "script-src 'self' 'unsafe-eval'";

  /** The runner's environment over `root`'s browser APIs. */
  function environment(root) {
    const api = root.browser || root.chrome;
    const mv3 = api.runtime.getManifest().manifest_version >= 3;
    // Chrome has a `browser` namespace too, without getBrowserInfo.
    const firefox = typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';
    const extension = new URL(api.runtime.getURL('')).host;
    let registry = null;

    const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

    function reloadTab(tabId) {
      return new Promise((resolve, reject) => {
        let loading = false;
        const timer = root.setTimeout(() => {
          api.tabs.onUpdated.removeListener(updated);
          reject(root.IlContoI18n.fail('failed', 'error_page_not_reloaded'));
        }, RELOAD_MS);
        const updated = (id, info) => {
          if (id !== tabId) return;
          if (info.status === 'loading') loading = true;
          if (info.status === 'complete' && loading) {
            api.tabs.onUpdated.removeListener(updated);
            root.clearTimeout(timer);
            resolve();
          }
        };
        api.tabs.onUpdated.addListener(updated);
        api.tabs.reload(tabId);
      });
    }

    /** Resolves once tab `tabId` has loaded a page (not about:blank). */
    function waitLoaded(tabId) {
      return new Promise((resolve, reject) => {
        const ready = (tab) => tab.status === 'complete' && Boolean(tab.url) && tab.url !== 'about:blank';
        let timer;
        const updated = (id, info, tab) => {
          if (id === tabId && ready(tab)) done(resolve);
        };
        const done = (fn, value) => {
          api.tabs.onUpdated.removeListener(updated);
          root.clearTimeout(timer);
          fn(value);
        };
        timer = root.setTimeout(() => done(reject, root.IlContoI18n.fail('failed', 'error_run_page_not_loaded')), RELOAD_MS);
        api.tabs.onUpdated.addListener(updated);
        api.tabs.get(tabId).then((tab) => ready(tab) && done(resolve), (error) => done(reject, error));
      });
    }

    /**
     * Loads `url` in tab `tabId` as a person opens a page (Il Conto's
     * ADR-1228): the tab's own navigation, nothing of the extension's in its
     * request. Resolves once it loaded with its main document's status and
     * response headers (the last hop's, as webRequest saw them; status 0
     * when none came, a page the guard or the network refused) and where it
     * landed. A page that sends the tab on as it loads (a script's
     * redirect, a form it submits: TD EasyWeb's way from its accounts to a
     * card, ADR-1002 decision 43) is followed: the tab has loaded once a
     * document stayed NAVIGATION_SETTLE_MS without another starting. A
     * move within the loaded document (its fragment: Firefox says
     * 'loading' for the `#/` of EasyWeb's redirect and never 'complete'
     * again) starts no other.
     */
    function navigateTab(tabId, url) {
      return new Promise((resolve, reject) => {
        let loading = false;
        let answer = { status: 0, headers: {} };
        let timer;
        let settle;
        let loaded = null;
        const withoutFragment = (address) => String(address || '').split('#')[0];
        const hop = () => {
          loading = true;
          root.clearTimeout(settle);
          settle = undefined;
        };
        const headed = (details) => {
          if (details.tabId !== tabId) return;
          hop();
          const headers = {};
          for (const h of details.responseHeaders || []) headers[String(h.name).toLowerCase()] = String(h.value === undefined ? '' : h.value);
          answer = { status: details.statusCode, headers };
        };
        const updated = (id, info, tab) => {
          if (id !== tabId) return;
          if (info.status === 'loading' && !(settle !== undefined && withoutFragment(tab.url) === loaded)) hop();
          if (info.status === 'complete' && loading) {
            loaded = withoutFragment(tab.url);
            root.clearTimeout(settle);
            settle = root.setTimeout(() => done(resolve, { ...answer, url: tab.url }), NAVIGATION_SETTLE_MS);
          }
        };
        const done = (fn, value) => {
          api.webRequest.onHeadersReceived.removeListener(headed);
          api.tabs.onUpdated.removeListener(updated);
          root.clearTimeout(timer);
          root.clearTimeout(settle);
          fn(value);
        };
        timer = root.setTimeout(() => done(reject, root.IlContoI18n.fail('failed', 'error_page_not_opened')), RELOAD_MS);
        api.webRequest.onHeadersReceived.addListener(headed, { urls: ['<all_urls>'], types: ['main_frame'], tabId }, ['responseHeaders']);
        api.tabs.onUpdated.addListener(updated);
        api.tabs.update(tabId, { url }).catch((error) => done(reject, error));
      });
    }

    /**
     * The run's own tab: a copy of the person's tab `from` (its history and
     * session storage), or a new background tab loading `url`; `onCreated`
     * (its id) guards it before it loads anything of the run's. A copy
     * `behind` gives the front back to the person's tab (a sign-in tab of
     * Export all's, ADR-1351), as the browsers bring a copy to the front.
     */
    async function ownTab(where, onCreated) {
      const tab = where.from !== undefined
        ? await api.tabs.duplicate(where.from)
        : await api.tabs.create({ url: 'about:blank', active: false });
      if (where.behind === true) await api.tabs.update(where.from, { active: true }).catch(() => {});
      await onCreated(tab.id);
      const loaded = waitLoaded(tab.id);
      if (where.from === undefined) await api.tabs.update(tab.id, { url: where.url });
      await loaded;
      return tab.id;
    }

    async function openRealm(runId) {
      const url = `${REALM}?run=${encodeURIComponent(runId)}`;
      if (mv3) {
        if (await api.offscreen.hasDocument()) await api.offscreen.closeDocument();
        await api.offscreen.createDocument({
          url,
          reasons: ['DOM_PARSER'],
          justification: 'Runs a bank adapter, which parses the bank\'s pages, in a realm of its own',
        });
        return { close: () => api.offscreen.closeDocument() };
      }
      const frame = root.document.createElement('iframe');
      frame.src = api.runtime.getURL(url);
      root.document.body.appendChild(frame);
      return { close: async () => frame.remove() };
    }

    const env = {};
    /** A local adapter's world: Chrome's userScripts world of its own, or Firefox's user script. */
    const userWorld = firefox
      ? {
        async before(run, tab) {
          const code = 'IlContoUserWorld.serve(globalThis, { post: __ilcontoPost, listen: __ilcontoListen });';
          const registered = await api.userScripts.register({
            js: [...WORLD_FILES.map((file) => ({ file })), { code }],
            matches: [`${new URL(tab.url).origin}/*`],
            runAt: 'document_idle',
            scriptMetadata: { ilcontoRun: run.id },
          });
          let gone = false;
          const close = async () => {
            if (gone) return;
            gone = true;
            await registered.unregister();
          };
          try {
            await reloadTab(run.tabId);
          } catch (error) {
            await close();
            throw error;
          }
          // It goes once the run's tab connected (`connected`), so another
          // tab of the origin that loads meanwhile gets it for that time only.
          return { close, connected: close, reloaded: true };
        },
        // Its script ran as the page loaded again; it isn't run again elsewhere.
        open: async (run, world) => {
          await world.close();
          return world;
        },
      }
      : {
        async before(run) {
          env.listenUserWorlds();
          const worldId = `ilconto-${run.id}`;
          await api.userScripts.configureWorld({ worldId, csp: WORLD_CSP, messaging: true });
          return { worldId, reloaded: false, close: () => api.userScripts.resetWorldConfiguration(worldId) };
        },
        async open(run, world) {
          const code = `IlContoUserWorld.connect(globalThis, ${JSON.stringify(run.id)});`;
          await api.userScripts.execute({
            target: { tabId: run.tabId, frameIds: [0] },
            world: 'USER_SCRIPT',
            worldId: world.worldId,
            injectImmediately: true,
            js: [...WORLD_FILES.map((file) => ({ file })), { code }],
          });
          return world;
        },
      };

    /** Chrome: a local adapter's page code, as a user script in the page's own world. */
    async function runInPage(tabId, source, args) {
      const [ran] = await api.userScripts.execute({
        target: { tabId, frameIds: [0] },
        world: 'MAIN',
        js: [{ code: `(${source})(...${JSON.stringify(args)})` }],
      });
      if (ran.error !== undefined) throw new Error(String(ran.error));
      return ran.result === undefined ? null : ran.result;
    }

    const sleep = (ms) => new Promise((resolve) => {
      root.setTimeout(resolve, ms);
    });

    /**
     * One of the extension's own JSON files, read once more if the first
     * read fails (a browser may abort a fetch, an AbortError): a failure
     * isn't kept, so the next ask reads it again.
     */
    async function packaged(file, as = 'json') {
      const read = async () => (await root.fetch(api.runtime.getURL(file)))[as]();
      try {
        return await read();
      } catch {
        return read();
      }
    }

    return Object.assign(env, {
      api,
      mv3,
      firefox,
      runtime: root.IlContoAdapterRuntime,
      recipes: root.IlContoRecipeAdapter,
      guard: root.IlContoGuard,
      activity: root.IlContoActivity,
      /** Calls `fn` every `ms` until the answer is called. */
      every: (fn, ms) => {
        const timer = root.setInterval(fn, ms);
        return () => root.clearInterval(timer);
      },
      capture: root.IlContoCapture,
      // A host's registrable domain, by the Public Suffix List (tldts, vendor/libs): the page's own files (ADR-1002 decision 29).
      guardEnv: { api, runtime: root.IlContoAdapterRuntime, firefox, extension, sleep, registrable: (host) => root.IlContoLibs.getDomain(host, { allowPrivateDomains: true }) },
      captureEnv: { api, mv3, ms: () => Date.now(), setTimeout: (fn, ms) => root.setTimeout(fn, ms), clearTimeout: (timer) => root.clearTimeout(timer) },
      async bundled() {
        if (registry === null) registry = (await packaged('runner/adapters/bundled.json')).adapters;
        return registry;
      },
      /** One of the extension's own files, as text. */
      packagedText: (file) => packaged(file, 'text'),
      /**
       * Il Conto's own catalogue's keys: the release's (OFFICIAL_KEYS) and
       * the one Submit's target names (catalogue/submit.json, ADR-1183
       * decision 1), the catalogue that ships accepted submissions.
       */
      async official() {
        const named = root.IlContoSubmit.configOf(await packaged(root.IlContoSubmit.CONFIG).catch(() => null)).catalogue.key;
        return [...root.IlContoCatalogue.OFFICIAL_KEYS, ...(named === null ? [] : [named])];
      },
      /** What the person submitted to Il Conto (runner/submit.js), by their adapter's id. */
      submissions: async () => (await api.storage.local.get(root.IlContoSubmit.KEY))[root.IlContoSubmit.KEY] || {},
      tab: (tabId) => api.tabs.get(tabId),
      tabIds: async () => (await api.tabs.query({})).map((t) => t.id),
      ownTab,
      closeTab: (tabId) => api.tabs.remove(tabId),
      quiet: () => root.IlContoPrivacy.quiet(api, firefox),
      permitted: (origins) => api.permissions.contains({ origins }),
      injectAgent: (tabId) => (mv3
        ? api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['runner/agent.js'] })
        : api.tabs.executeScript(tabId, { file: '/runner/agent.js', frameId: 0 })),
      // The watcher of a supported site's page while the person browses it (runner/watch.js, ADR-1021).
      injectWatch: (tabId) => (mv3
        ? api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['runner/watch.js'] })
        : api.tabs.executeScript(tabId, { file: '/runner/watch.js', frameId: 0 })),
      sendAgent: (tabId, message) => api.tabs.sendMessage(tabId, message, { frameId: 0 }),
      // Export all's sign-in tabs (ADR-1351): one opened, one brought to the
      // front, and its banner (runner/sign-in-banner.js), given its words.
      signInTab: (url, active) => api.tabs.create({ url, active }),
      async front(tabId) {
        const tab = await api.tabs.update(tabId, { active: true });
        await api.windows.update(tab.windowId, { focused: true });
      },
      async banner(tabId, words) {
        if (words === null) return api.tabs.sendMessage(tabId, { ilcontoSignIn: 'hide' }, { frameId: 0 });
        await (mv3
          ? api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['runner/sign-in-banner.js'] })
          : api.tabs.executeScript(tabId, { file: '/runner/sign-in-banner.js', frameId: 0 }));
        return api.tabs.sendMessage(tabId, { ilcontoSignIn: 'show', ...words }, { frameId: 0 });
      },
      // A run in the person's own tab says so there (runner/sign-in-banner.js, without its buttons), in the browser's language.
      async runBanner(tabId, name) {
        if (name === null) return env.banner(tabId, null);
        const t = root.IlContoI18n.words();
        return env.banner(tabId, { lang: t.langOf('run_in_your_tab'), label: t('run_banner_label'), text: t('run_in_your_tab', { name }) });
      },
      // Its captured headers late (ADR-1002 decision 39): "Open any account in this tab now", with the seconds left.
      async waitBanner(tabId, name, seconds) {
        const t = root.IlContoI18n.words();
        return env.banner(tabId, { lang: t.langOf('run_open_account_now'), label: t('run_banner_label'), text: t('run_open_account_now', { name }), countdown: t.plural('run_seconds_left', seconds) });
      },
      reloadTab,
      navigate: navigateTab,
      openRealm,
      userWorld,
      runInPage: firefox ? undefined : runInPage,
      userScripts: () => root.IlContoCommunity.userScripts(api, firefox),
      now: () => new Date().toISOString(),
      ms: () => Date.now(),
      sleep,
      nonce: () => root.crypto.randomUUID(),
      sha256: async (bytes) => hex(await root.crypto.subtle.digest('SHA-256', bytes)),
      // The packs' module (runner/packs.js): the package hash's definition, the catalogue's.
      packs: root.IlContoPacks,
      // A PDF the run saved, read by pdf.js here (Chrome's service worker
      // runs its worker in this thread; Firefox's background page a worker).
      readPdf: (bytes, layout) => root.IlContoPdf.read(root.pdfjsLib, bytes, layout, {
        setTimeout: (fn, ms) => root.setTimeout(fn, ms),
        clearTimeout: (timer) => root.clearTimeout(timer),
      }),
      // The catalogue (runner/catalogue.js): its repositories' files, and their signatures.
      fetch: (url, init) => root.fetch(url, init),
      minisign: root.IlContoMinisign,
      crypto: { subtle: root.crypto.subtle, blake2b: (bytes) => root.IlContoLibs.blake2b(bytes) },
      setTimeout: (fn, ms) => root.setTimeout(fn, ms),
      clearTimeout: (timer) => root.clearTimeout(timer),
      // A build's drafts (runner/draft.js) and what it reads in the site's tab (runner/build-reader.js, ADR-1180).
      draft: root.IlContoDraft,
      async exec(tabId, op, arg = null) {
        if (mv3) {
          const target = { tabId, frameIds: [0] };
          await api.scripting.executeScript({ target, files: ['runner/build-reader.js'] });
          const [ran] = await api.scripting.executeScript({ target, func: (o, a) => globalThis.__ilcontoBuildReader[o](a), args: [op, arg] });
          return ran.result;
        }
        await api.tabs.executeScript(tabId, { file: '/runner/build-reader.js', frameId: 0 });
        const [result] = await api.tabs.executeScript(tabId, { code: `__ilcontoBuildReader[${JSON.stringify(op)}](${JSON.stringify(arg)})`, frameId: 0 });
        return result;
      },
    });
  }

  /**
   * Whether `sender` is one of this extension's own pages (the panel, the
   * adapters page): a content script's URL is its web page's.
   */
  function ownPage(api, sender) {
    return sender.id === api.runtime.id && String(sender.url).startsWith(api.runtime.getURL(''));
  }

  /** How scripts/build-adapters.mjs wraps a bundled adapter's adapter.js (ADR-1002, decision 4). */
  const WRAP_OPEN = '__ilcontoAdapterFile(function (scope) { with (scope) { return (function () { "use strict";\n';
  const WRAP_CLOSE = '\n}).call(undefined); } });\n';

  /** A bundled adapter's adapter.js, from its wrapped file: the code the realm runs, as it is. */
  function unwrapped(text) {
    const at = text.indexOf(WRAP_OPEN);
    if (at < 0 || !text.endsWith(WRAP_CLOSE)) throw new Error("the adapter's file isn't one the build wrote");
    return text.slice(at + WRAP_OPEN.length, text.length - WRAP_CLOSE.length);
  }

  /** What an added adapter's Details page shows of where it came from. */
  function provenance(kept) {
    const from = kept.catalogue;
    return {
      review: kept.review,
      reviewers: kept.reviewers || [],
      added: kept.added,
      catalogue: from === undefined ? null : { name: from.name, url: from.url, keyId: from.keyId || null, official: from.official === true, version: from.version, path: from.path, sha256: from.sha256, code: from.code === undefined ? null : from.code, manifest: from.manifest === undefined ? null : from.manifest, package: from.package === undefined ? null : from.package },
    };
  }

  /**
   * What adapter `id`'s Details page shows, as installed: where it came
   * from, its manifest, its code (a recipe's recipe) and adapter.json's text
   * as kept (as shipped, chosen or signed in its catalogue's pack), or null for no such
   * adapter. Read from the extension's own files and storage only.
   */
  async function details(env, id) {
    const has = (o) => Object.prototype.hasOwnProperty.call(o, id);
    const bundled = await env.bundled();
    if (has(bundled)) {
      const found = bundled[id];
      const [wrapped, json] = await Promise.all([env.packagedText(found.file), env.packagedText(found.json)]);
      return { id, origin: 'bundled', manifest: found.manifest, code: { kind: 'adapter', text: unwrapped(wrapped) }, json: { text: json }, kept: null };
    }
    const local = await env.community.get(id);
    if (local !== undefined) {
      const catalogue = local.origin === 'catalogue';
      const json = { text: local.json };
      // A recipe of the person's own (built with the household's AI) shows its recipe.
      const code = local.entry ? { kind: 'recipe', text: `${JSON.stringify(JSON.parse(local.entry.recipe), null, 2)}\n` } : { kind: 'adapter', text: local.source };
      // "Works for me" for an adapter of someone's repository naming its feedback address (ADR-1184).
      const works = catalogue ? await env.catalogue.worksFor(local) : null;
      return { id, origin: catalogue ? 'catalogue' : 'local', manifest: local.manifest, code, json, works, kept: { ...provenance(local), origin: local.origin || null, repairs: local.repairs || null, entry: Boolean(local.entry) } };
    }
    const recipe = await env.catalogue.recipe(id);
    if (recipe === undefined) return null;
    return { id, origin: 'recipe', manifest: recipe.manifest, code: { kind: 'recipe', text: `${JSON.stringify(JSON.parse(recipe.entry.recipe), null, 2)}\n` }, json: null, works: await env.catalogue.worksFor(recipe), kept: provenance(recipe) };
  }

  /**
   * The SHA-256 (hex) of adapter `id`'s package, as installed (Il Conto's
   * ADR-1353): of its files' list as `sha256sum adapter.js adapter.json`
   * writes it (runner/packs.js's packageList, the catalogue's
   * `package_sha256` and Il Conto's own copy's, ADR-1357; a recipe's, of
   * its recipe as `recipe.json`), so a repaired or someone else's copy of
   * one id is another package.
   */
  async function packageOf(env, id) {
    const found = await details(env, id);
    if (found === null) throw new Error(`no adapter ${id}`);
    const sum = (text) => env.sha256(new TextEncoder().encode(text));
    if (found.json === null) return sum(`${await sum(found.code.text)}  recipe.json\n`);
    return sum(env.packs.packageList(await sum(found.code.text), await sum(found.json.text)));
  }

  /** Every installed adapter's manifest: the bundled ones, the local ones, the catalogue's recipes. */
  async function adapterManifests(env) {
    const bundled = Object.values(await env.bundled()).map((a) => a.manifest);
    const local = Object.values(await env.community.all()).map((a) => a.manifest);
    const recipes = Object.values(await env.catalogue.allRecipes()).map((r) => r.manifest);
    return [...bundled, ...local, ...recipes];
  }

  /**
   * The supported site of a page on `host` with its adapters' manifests
   * (`{site, manifests}`), for a tab's domains while the person browses
   * (ADR-1021), or null: a site no adapter supports. The sites are read
   * again after `SITES_MS` at most, so an adapter added or removed counts
   * soon.
   */
  function siteReader(env, Pause) {
    let cache = null;
    return async (host) => {
      if (cache === null || env.ms() - cache.at > env.activity.SITES_MS) {
        const value = adapterManifests(env).then(async (manifests) => ({ manifests, groups: await siteGroups(env, manifests) }));
        cache = { at: env.ms(), value };
        value.catch(() => {
          cache = null;
        });
      }
      const { manifests, groups } = await cache.value;
      const site = Pause.siteFor(host, groups);
      if (site === null || site.adapters.length === 0) return null;
      return { site, manifests: site.adapters.map((a) => manifests.find((m) => m.id === a.id)) };
    };
  }

  /**
   * Where the guard holds a request, as its own scope says (ADR-1021): for
   * `details` (webRequest's, or `{tabId, initiator}` of a tab's page), the
   * hosts the running adapter's guard allows when it covers the request,
   * with the domains whose files it lets the page load (ADR-1002 decision
   * 29, each with its subdomains: a request there that came was a file)
   * and its third parties' hosts (decision 31: a request there that came was
   * one they may), else null (no run, its guard not on yet, a tab it leaves out).
   */
  function guardedBy(runner) {
    return (details) => {
      const run = runner.current;
      const guard = run === null ? undefined : run.guard;
      return guard && guard.covered(details)
        ? [...guard.hosts, ...(guard.ownDomains || []).flatMap((d) => [d, `*.${d}`]), ...(guard.thirdParties || []).map((p) => p.host)]
        : null;
    };
  }

  /**
   * The sites the extension supports, for the pause: each adapter's
   * institution (with the adapter's id and name, for its Details link).
   */
  async function siteGroups(env, manifests = null) {
    // A manifest names one institution at least (the runtime's schema).
    const adapters = (manifests || await adapterManifests(env)).map((m) => ({
      label: m.institutions[0].name,
      domains: [...new Set([...m.institutions.map((i) => i.domain), ...m.hosts.map((h) => (typeof h === 'string' ? h : h.host))])],
      adapter: { id: m.id, name: m.name },
    }));
    return adapters;
  }

  /**
   * Keeps a run's domains (`record`) as its adapter's last run: live ones at
   * most every ACTIVITY_MS, the last one (`final`) at once; one write at a
   * time, in order, so a live one never comes after the run's end. Its
   * `logAfter(id, started, line)` adds a line to that run's kept log once
   * it ended (activity.logAfter), in the same order.
   */
  function activityWriter(env) {
    const { api, activity } = env;
    let waiting = null;
    let timer = null;
    let chain = Promise.resolve();
    const write = () => {
      const record = waiting;
      waiting = null;
      timer = null;
      chain = chain.then(async () => {
        const kept = (await api.storage.local.get(activity.KEY))[activity.KEY];
        await api.storage.local.set({ [activity.KEY]: activity.keep(kept, record) });
      }).catch(() => {});
      return chain;
    };
    const writer = (record, final) => {
      waiting = record;
      if (final) {
        if (timer !== null) env.clearTimeout(timer);
        return write();
      }
      if (timer === null) timer = env.setTimeout(write, ACTIVITY_MS);
      return chain;
    };
    writer.logAfter = (id, started, line) => {
      chain = chain.then(async () => {
        const kept = (await api.storage.local.get(activity.KEY))[activity.KEY];
        const logged = activity.logAfter(kept, id, started, line);
        if (logged !== kept) await api.storage.local.set({ [activity.KEY]: logged });
      }).catch(() => {});
      return chain;
    };
    return writer;
  }

  /** The runner over `root`, with its listeners. */
  function install(root) {
    const env = environment(root);
    const { api } = env;
    const { IlContoPause: Pause } = root;
    const action = api.action || api.browserAction;
    env.diff = root.IlContoDraft.diffLines;
    env.community = root.IlContoCommunity.createCommunity(env);
    env.catalogue = root.IlContoCatalogue.createCatalogue(env);
    env.pause = Pause.createPause({ api, now: env.ms });
    env.onActivity = activityWriter(env);
    env.onNotice = (notice, adapter) => {
      const record = { notice, adapter, at: env.now(), seen: false };
      api.storage.local.get(NOTICES)
        .then((got) => api.storage.local.set({ [NOTICE]: record, [NOTICES]: { ...(got[NOTICES] || {}), [adapter.id]: record } }))
        .then(() => badges(), () => {});
    };
    const runner = root.IlContoRuns.createRunner(env);
    env.server = root.IlContoServer.createServer({
      fetch: (url, init) => root.fetch(url, init),
      // A request to Il Conto not answered in time is given up (`unreachable`).
      timeout: (ms) => root.AbortSignal.timeout(ms),
      local: api.storage.local,
      session: api.storage.session,
      permitted: env.permitted,
      now: env.ms,
      busy: () => runner.current !== null,
      randomUUID: () => root.crypto.randomUUID(),
      // The names this installation is listed under in Il Conto: the browser's and the system's only.
      platform: async () => {
        const agent = root.navigator && root.navigator.userAgentData;
        return {
          firefox: env.firefox,
          name: env.firefox ? (await api.runtime.getBrowserInfo()).name : null,
          brands: agent && Array.isArray(agent.brands) ? agent.brands.map((b) => b.brand) : null,
          os: (await api.runtime.getPlatformInfo()).os,
        };
      },
    });
    // What the person's Il Conto already has of a run's stores (Il Conto's ADR-1283, ADR-1329): asked through the connection.
    env.known = (manifest, kinds) => env.server.known(manifest, kinds);
    env.exporter = root.IlContoExport.createExporter({
      runner,
      server: env.server,
      // Its files and import bodies: the shared source pages' formats (Il Conto's ADR-1038, ADR-1041).
      formats: root.IlContoSourcePages,
      activity: env.activity,
      // What Il Conto did with a run, added to that run's kept log once it was sent.
      runLog: (id, started, line) => env.onActivity.logAfter(id, started, line),
      runtime: env.runtime,
      recipes: env.recipes,
      bundled: env.bundled,
      community: env.community,
      local: api.storage.local,
      now: env.ms,
      openTab: (url) => api.tabs.create({ url, active: true }),
      // A source waiting for the person to sign in (ADR-1351): its tab, in front, with its banner in the browser's language.
      signInTab: env.signInTab,
      front: env.front,
      banner: (tabId, said, retry = false, page = null) => env.banner(tabId, said === null ? null : bannerWords(said, retry, page)),
      // A source waiting for a page of its site (its adapter's, on its hosts): that page in its tab, at the person's press.
      openIn: (tabId, url) => api.tabs.update(tabId, { url, active: true }),
      // The person's open tabs, for a source's run to copy one on its site.
      tabs: () => api.tabs.query({}),
      sha256: (text) => env.sha256(new TextEncoder().encode(text)),
      // Which package of an adapter brought data, for the person's adapters in Il Conto (its ADR-1353).
      packageOf: (adapter) => packageOf(env, adapter.id),
      // Each source's export, so its batches are one run of it (ADR-0996).
      uuid: () => root.crypto.randomUUID(),
      // An export started or ended, wherever it was started: every open page follows it (runner/live-line.js).
      changed: (said) => api.storage.session.set({ [root.IlContoExport.CHANGED]: said }),
    });
    /** The sign-in banner's words for line `said` (coded), with "Run again" for a step-up's wait (`retry`), "Open <page>" for a page's (`page`, its name). */
    function bannerWords(said, retry, page) {
      const t = root.IlContoI18n.words();
      return { lang: t.langOf('run_waiting_sign_in'), label: t('signin_banner_label'), text: t.word(said), ...(retry ? { retry: t('sources_run_again') } : {}), ...(page ? { open: t('sources_open_page', { page }) } : {}), skip: t('sources_skip_one'), stop: t('sources_stop'), stop_label: t('sources_stop_label') };
    }
    // Building and repairing adapters with the household's AI (ADR-1180): off until the person turns it on.
    env.ai = root.IlContoAi.createAi({ local: api.storage.local, now: env.ms, connected: async () => (await env.server.state()).connected, scopes: () => env.server.scopes() });
    env.seen = root.IlContoSeen.createSeen();
    env.builds = root.IlContoBuilds.createBuilds({
      ...env,
      runner,
      registrable: env.guardEnv.registrable,
      details: (id) => details(env, id),
      lastRun: async (id) => ((await api.storage.local.get(env.activity.KEY))[env.activity.KEY] || { runs: {} }).runs[id] || null,
      busy: () => env.exporter.running,
      now: env.ms,
    });
    // Who registered a domain, asked only when the person clicks (runner/rdap.js, decision 17).
    env.rdap = root.IlContoRdap.createLookup({
      fetch: (url, init) => root.fetch(url, init),
      local: api.storage.local,
      now: env.ms,
      busy: () => runner.current !== null,
      setTimeout: env.setTimeout,
      clearTimeout: env.clearTimeout,
    });
    env.guard.clear(api).catch(() => {});
    // A run that was going on when the background stopped ended then.
    api.storage.local.get(env.activity.KEY).then((got) => {
      const settled = env.activity.settle(got[env.activity.KEY]);
      return settled === null ? undefined : api.storage.local.set({ [env.activity.KEY]: settled });
    }).catch(() => {});
    root.IlContoPrivacy.clear(api, env.firefox).catch(() => {});

    async function notice() {
      return (await api.storage.local.get(NOTICE))[NOTICE] || null;
    }

    /** Every adapter's last notice, by id (the latest alone, as kept before there were several). */
    async function notices() {
      const all = (await api.storage.local.get(NOTICES))[NOTICES];
      if (all) return all;
      const latest = await notice();
      return latest === null ? {} : { [latest.adapter.id]: latest };
    }

    /** The newest of `records` (notices), or null. */
    const newest = (records) => records.reduce((a, b) => (a === null || b.at > a.at ? b : a), null);

    /** Of `all` (notices), the newest of `site`'s adapters', else the newest not seen of another site's. */
    function pickNotice(all, site) {
      const ids = new Set(((site && site.adapters) || []).map((a) => a.id));
      const mine = newest(all.filter((n) => ids.has(n.adapter.id)));
      return { notice: mine, other: mine === null ? newest(all.filter((n) => !n.seen)) : null };
    }

    /**
     * The notices for a tab of `site` (its adapters'): `notice`, the newest
     * of the site's adapters' last runs; `other`, else the newest not seen
     * of another site's, named (its adapter's name, from its kept run).
     */
    async function noticesFor(site) {
      const { notice: mine, other } = pickNotice(Object.values(await notices()), site);
      if (mine !== null || other === null) return { notice: mine, other: null };
      const kept = (await api.storage.local.get(env.activity.KEY))[env.activity.KEY];
      const run = kept && kept.runs ? kept.runs[other.adapter.id] : undefined;
      return { notice: null, other: { ...other, name: run && run.adapter && run.adapter.name ? run.adapter.name : other.adapter.id } };
    }

    /** How many catalogue updates wait for the person's approval (none when the catalogue can't be read). */
    const updatesWaiting = () => env.catalogue.waiting().then((list) => list.length, () => 0);

    /**
     * The toolbar badge, per tab: "off" where a pause holds, "!" for a
     * notice not seen yet, else the number of catalogue updates waiting for
     * approval ("9+" past nine; Design C, ADR-1095): a number, not a dot,
     * so it can't be taken for the notice's "!", and it says how many to
     * review. A pause and a notice come first: they say what the extension
     * does now; the updates wait until the person reviews them.
     */
    async function badges() {
      const all = Object.values(await notices());
      const waiting = all.some((n) => !n.seen);
      const groups = waiting ? await siteGroups(env).catch(() => null) : null;
      const updates = await updatesWaiting();
      const { everywhere } = env.pause.view();
      const count = updates > 9 ? '9+' : updates > 0 ? String(updates) : '';
      // "!" only on a tab of the notice's own site, whose popup shows that run (the redesign of 2026-12-19: nothing of another site).
      const text = everywhere ? 'off' : count;
      const t = root.IlContoI18n.words();
      const title = everywhere ? 'Il Conto extension: paused everywhere' : updates > 0 ? t.plural('updates_badge_title', updates) : 'Il Conto extension';
      await action.setBadgeText({ text });
      await action.setTitle({ title });
      for (const tab of await api.tabs.query({})) {
        const host = Pause.hostOf(tab.url);
        const paused = host === null ? null : env.pause.paused(host);
        const there = paused !== null && paused.scope === 'site';
        // "!" on a tab only for the notice its popup shows: its site's adapters' last, while not seen.
        const said = everywhere || groups === null || host === null ? null : pickNotice(all, Pause.siteFor(host, groups));
        const unseen = said !== null && said.notice !== null && !said.notice.seen;
        const here = said === null ? text : unseen ? '!' : count;
        // A tab may close meanwhile.
        await Promise.all([
          action.setBadgeText({ tabId: tab.id, text: there ? 'off' : here }),
          action.setTitle({ tabId: tab.id, title: there ? `Il Conto extension: paused on ${paused.label}` : title }),
        ]).catch(() => {});
      }
    }

    /** The start's apply of the pause (null: to do, again after one failed). */
    let starting = null;

    /**
     * What the pause asks for, applied: a run going on stops first, then
     * the badge, the tabs' domains and the next timed end,
     * each whatever the others did. Throws the first failure, once all were
     * tried; the next `settled()` applies it all again.
     */
    async function applied() {
      runner.pauseChanged();
      const end = env.pause.nextEnd();
      const parts = [
        badges,
        // A paused site's tabs keep none of their domains (ADR-1021): once
        // the tabs' domains are read, which waits for this start.
        async () => {
          env.browsing.prune();
        },
        async () => {
          if (end === null) await api.alarms.clear(ALARM);
          else await api.alarms.create(ALARM, { when: end });
        },
      ];
      let failed = null;
      for (const part of parts) {
        try {
          await part();
        } catch (error) {
          failed ||= error;
        }
      }
      if (failed !== null) {
        starting = null;
        throw failed;
      }
    }

    /**
     * Loads again the tabs on `domains` (every supported site's, for null):
     * what the extension put in a page that is now paused stands down, and a
     * page that is resumed gets it back.
     */
    async function reloadOn(domains) {
      const all = domains === null ? (await siteGroups(env)).flatMap((g) => g.domains) : domains;
      // A run's own tabs close with it: never loaded again under it.
      const run = runner.current;
      const own = run === null ? [] : [run.tabId, ...run.opened];
      for (const tab of await api.tabs.query({})) {
        const host = Pause.hostOf(tab.url);
        // A tab may close meanwhile.
        if (host !== null && !own.includes(tab.id) && all.some((d) => Pause.matches(d, host))) await api.tabs.reload(tab.id).catch(() => {});
      }
    }

    /**
     * Tab `tabId`'s host and site: `site` null where the extension doesn't
     * run, undefined when the sites it supports couldn't be read now. A tab
     * that closed is a page of no host.
     */
    async function siteOfTab(tabId) {
      let tab;
      try {
        tab = await api.tabs.get(tabId);
      } catch {
        return { host: null, site: null, gone: true };
      }
      const host = Pause.hostOf(tab.url || tab.pendingUrl);
      if (host === null) return { host, site: null };
      try {
        return { host, site: Pause.siteFor(host, await siteGroups(env)) };
      } catch {
        return { host, site: undefined };
      }
    }

    /**
     * Once the pauses are read and applied. Never fails: an apply that
     * failed (the browser aborted a step) is tried again at the next ask,
     * and what is paused is known whatever it did.
     */
    function settled() {
      if (starting === null) {
        starting = env.pause.ready.then(() => env.pause.prune()).then(() => applied());
        starting.catch(() => {
          starting = null;
        });
      }
      return starting.then(() => true, () => env.pause.ready.then(() => false, () => false));
    }
    env.settled = settled;
    env.ready = settled();

    // Each tab's domains while the person browses a supported site (ADR-1021).
    env.browsing = env.activity.createBrowsing({
      session: api.storage.session,
      ready: env.ready,
      site: siteReader(env, Pause),
      paused: (host) => env.pause.paused(host),
      guarded: guardedBy(runner),
      blockedErrors: env.guard.BLOCKED_ERRORS,
      sees: (page, host) => api.permissions.contains({ origins: [`https://${page}/*`, `https://${host}/*`] }),
      inject: env.injectWatch,
      now: env.ms,
      setTimeout: env.setTimeout,
    });
    // Observing only: nothing here blocks, outside a run or in one.
    const everything = { urls: ['<all_urls>'] };
    api.webRequest.onResponseStarted.addListener((details) => {
      env.browsing.reached(details);
    }, everything);
    api.webRequest.onBeforeRedirect.addListener((details) => {
      env.browsing.reached(details);
    }, everything);
    api.webRequest.onErrorOccurred.addListener((details) => {
      env.browsing.failed(details);
    }, everything);
    // A build's tab: its requests while the build page is open (runner/seen.js), observing only.
    api.webRequest.onBeforeRequest.addListener((details) => {
      if (env.seen.watching(details.tabId)) env.seen.request(details);
    }, everything, ['requestBody']);
    api.webRequest.onSendHeaders.addListener((details) => {
      if (env.seen.watching(details.tabId)) env.seen.headers(details);
    }, everything, ['requestHeaders']);
    // The watcher's hosts (runner/watch.js), from a tab's top frame only.
    api.runtime.onMessage.addListener((message, sender) => {
      if (!message || message.ilcontoWatch !== 'hosts' || sender.id !== api.runtime.id || !sender.tab || sender.frameId !== 0) return undefined;
      env.browsing.page(sender.tab.id, String(sender.url), message.entries, message.full === true);
      return undefined;
    });
    // The sign-in banner's "Skip this one", "Stop", a step-up's "Run again" and a page's "Open <page>" (runner/sign-in-banner.js), from a tab's top frame only: heard only from a waiting source's tab.
    api.runtime.onMessage.addListener((message, sender) => {
      if (!message || !['skip', 'stop', 'retry', 'open'].includes(message.ilcontoSignIn) || sender.id !== api.runtime.id || !sender.tab || sender.frameId !== 0) return undefined;
      env.exporter.fromBanner(sender.tab.id, message.ilcontoSignIn).catch(() => {});
      return undefined;
    });
    // The tabs already open: watched (a background started again keeps their domains).
    env.browsingStarted = api.tabs.query({}).then((list) => env.browsing.start(list)).catch(() => {});

    /** After a pause changed: applied, the pages on `domains` loaded again. Answers whether all of it was done. */
    async function changed(domains) {
      let done = true;
      try {
        await applied();
      } catch {
        done = false;
      }
      try {
        await reloadOn(domains);
      } catch {
        done = false;
      }
      return done;
    }

    api.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== ALARM) return;
      env.pause.prune().then(async (ended) => {
        await changed([]);
        for (const pause of ended) await reloadOn(pause.domains).catch(() => {});
      }).catch(() => {});
    });

    const from = (sender) => ({ url: sender.url, tabId: sender.tab && sender.tab.id, frameId: sender.frameId });
    // The realm page, and Firefox's user-script API script for a local adapter.
    api.runtime.onConnect.addListener((port) => {
      const sender = port.sender || {};
      if (port.name === 'ilconto-realm') {
        if (sender.id === api.runtime.id && String(sender.url).startsWith(api.runtime.getURL(REALM))) runner.connect(port, from(sender));
        else port.disconnect();
      } else if (port.name.startsWith('ilconto-user-world:') && env.firefox) {
        if (sender.id === api.runtime.id && sender.tab) runner.connect(port, from(sender));
        else port.disconnect();
      }
    });
    // Chrome's user-script worlds (configureWorld's messaging): its event
    // exists once the person allowed user scripts, which may be after the
    // background started, so it is listened to again before each such run.
    let listening = false;
    env.listenUserWorlds = () => {
      if (listening || !api.runtime.onUserScriptConnect) return;
      listening = true;
      api.runtime.onUserScriptConnect.addListener((port) => {
        const sender = port.sender || {};
        if (port.name.startsWith('ilconto-user-world:') && sender.tab) runner.connect(port, from(sender));
        else port.disconnect();
      });
    };
    env.listenUserWorlds();

    /** An error's code for the extension's pages: its own, `aborted` for a browser's AbortError, else `failed`. */
    const codeOf = (error) => (error && error.code) || (error && error.name === 'AbortError' ? 'aborted' : 'failed');
    const answer = (promise, sendResponse) => {
      promise.then(
        (value) => sendResponse({ ok: true, value: value === undefined ? null : value }),
        // Its words' key and values too, when it has them (runner/i18n.js's `fail`): the page words it in its language.
        (error) => sendResponse({ ok: false, error: { code: codeOf(error), message: String(error && error.message), ...(error && error.word ? { word: error.word, params: error.params || {} } : {}) } }),
      );
      return true;
    };
    /** `promise`'s value, once the badge was drawn again after it (whatever the badge did). */
    const badged = async (promise) => {
      const value = await promise;
      await badges().catch(() => {});
      return value;
    };
    const ACTIONS = {
      // The build this background runs (background/background.js's id), for a page to compare with its own.
      'build-id': () => (typeof root.IlContoBuild === 'string' ? root.IlContoBuild : null),
      'adapter-run': (m) => {
        if (env.exporter.running) throw root.IlContoI18n.fail('busy', 'error_busy');
        return runner.start({ tabId: m.tabId, adapter: m.adapter, since: m.since });
      },
      // The person's Il Conto (ADR-1005).
      'ilconto-state': () => env.server.state(),
      // With AI on, the connection asks for the scope building adapters needs too (ADR-1135 decision 3).
      'ilconto-connect': async (m) => env.server.connect(m.url, { build: m.build === true || (await env.ai.state()).on }),
      'ilconto-poll': () => env.server.poll(),
      'ilconto-disconnect': () => env.server.disconnect(),
      // Their sources and "Export all".
      'export-sources': () => env.exporter.sources(),
      'export-choices': (m) => env.exporter.choices({ windowId: m.windowId, suggest: m.suggest === true }),
      'export-source-add': (m) => env.exporter.add(m.adapter, m.url, m.from),
      'export-source-remove': (m) => env.exporter.remove(m.key),
      'export-source-restore': (m) => env.exporter.restore(m.key),
      'export-source-again': (m) => env.exporter.again(m.key),
      // "Stop suggesting this" and its way back (Il Conto's ADR-1353): while nothing runs, as the guard then holds the background's requests.
      'export-adapter-stop': (m) => {
        if (env.exporter.running) throw root.IlContoI18n.fail('busy', 'error_busy');
        return env.exporter.stopSuggesting(m.id);
      },
      'export-adapter-again': (m) => {
        if (env.exporter.running) throw root.IlContoI18n.fail('busy', 'error_busy');
        return env.exporter.suggestAgain(m.id);
      },
      'export-state': () => env.exporter.state(),
      'export-all': (m) => env.exporter.start({ keys: m.keys, ilconto: m.ilconto, files: m.files }),
      // One file's part per answer: a message holds 64 MiB at most in Chrome.
      'export-files': (m) => env.exporter.files(m.key),
      'export-file-part': (m) => env.exporter.filePart(m.key, m.index, m.part),
      'export-files-saved': (m) => env.exporter.saved(m.key, m.started_at),
      // "Send again": what a run read and Il Conto didn't take, sent without running the site again.
      'export-send-again': (m) => env.exporter.sendAgain(m.key),
      'export-sign-in': (m) => env.exporter.signIn(m.key),
      // Export all's sign-ins (ADR-1351): how many may ask, Stop, Skip this one, Go to its tab.
      'export-sign-ins': (m) => env.exporter.signIns(Array.isArray(m.keys) ? m.keys : undefined),
      'export-stop': () => {
        env.exporter.stop();
        return env.exporter.state();
      },
      'export-skip': async (m) => {
        await env.exporter.skip(m.key);
        return env.exporter.state();
      },
      // A step-up's "Run again" (its site's confirmation loads no page to wake it).
      'export-retry': async (m) => {
        await env.exporter.retry(m.key);
        return env.exporter.state();
      },
      // A page's "Open <page>": the page its adapter named, in the tab the source waits on, at the person's press.
      'export-open-page': async (m) => {
        await env.exporter.openPage(m.key);
        return env.exporter.state();
      },
      'export-front': async (m) => {
        await env.exporter.front(m.key);
        return null;
      },
      // The side panel's "On this site" (ADR-1002 decision 28): what serves tab `tabId`, each
      // adapter's last run (its source's, else its last run's in this browser); and "Export now" there.
      async 'export-here-state'(m) {
        const tab = await api.tabs.get(m.tabId).catch(() => null);
        const here = await env.exporter.here(tab ? tab.url : null);
        const runs = ((await api.storage.local.get(env.activity.KEY))[env.activity.KEY] || { runs: {} }).runs;
        for (const a of here.adapters) {
          const record = runs[a.id];
          if (a.last_run === null && record && record.ended && record.outcome) a.last_run = { at: record.ended, outcome: record.outcome.outcome, reason: record.outcome.reason };
        }
        // With AI on (ADR-1180 decision 2): "build one" and "Repair this adapter"; a repair's official fix that arrived (ADR-1181 decision 3).
        // Il Conto's own version of what the person submitted, once it arrived (ADR-1183 decision 6).
        const ai = (await env.ai.state()).on;
        const ids = new Set(here.adapters.map((a) => a.id));
        const bundled = await env.bundled();
        const repaired = ai ? await env.community.fixes(bundled, env.draft.compareVersions) : [];
        // An adapter the person submitted whose official version arrived (ADR-1183 decision 6), AI on or off.
        const listed = (await env.catalogue.entries(bundled)).filter((e) => e.repository.official && e.installed === null).map((e) => e.id);
        const accepted = await env.community.accepted(bundled, await env.submissions(), listed);
        const fixes = [...repaired, ...accepted].filter((f) => ids.has(f.id));
        return { tabId: tab ? tab.id : null, url: tab ? tab.url : null, ...here, ai, fixes };
      },
      async 'export-here'(m) {
        const tab = await api.tabs.get(m.tabId).catch(() => null);
        if (tab === null) throw new root.IlContoRuns.Refusal('tab_gone', root.IlContoI18n.coded('error_tab_closed'));
        return env.exporter.start({ here: { tabId: tab.id, url: tab.url, adapter: m.adapter }, ilconto: m.ilconto, files: m.files });
      },
      /**
       * A source whose site changed (the usability review of 2026-12-17,
       * S11): what really exists to go on with, by where adapter `id` came
       * from. `report`: its maintainers' tracker (the extension's
       * repository for its own adapters and Il Conto's catalogue's, else
       * the repository's feedback address; none for the person's own);
       * `repository`: the catalogue repository a newer version may come
       * from; `repair`: whether the household's AI may repair it (on).
       */
      async 'export-site-changed'(m) {
        const found = await details(env, String(m.id));
        if (found === null) return null;
        const kept = found.origin === 'bundled' ? undefined : (await env.community.get(found.id)) || (await env.catalogue.recipe(found.id));
        const from = (kept && kept.catalogue) || null;
        const version = found.manifest.version;
        let report = null;
        if (found.origin === 'bundled' || (from !== null && found.kept.catalogue.official)) {
          const { url } = root.IlContoSubmit.configOf(await env.packagedText(root.IlContoSubmit.CONFIG).then(JSON.parse).catch(() => null));
          report = url === null ? null : root.IlContoCatalogue.siteChangedReport(`${url}/issues`, found.id, version);
        } else if (from !== null) {
          report = await env.catalogue.reportFor(kept);
        }
        return { origin: found.origin, version, report, repository: from === null ? null : from.repository, repair: (await env.ai.state()).on };
      },
      /**
       * "Report it" of a run of adapter `id` the extension stopped (`code`,
       * and `field`, a token's field): the address "Report it" of a changed
       * site opens, as a new issue saying the code and the field; null where
       * there is none.
       */
      async 'export-stopped-report'(m) {
        const found = await details(env, String(m.id));
        if (found === null) return null;
        const said = [m.code, m.field].filter((v) => typeof v === 'string' && v !== '').join(': ');
        const address = (feedback, id, version) => root.IlContoCatalogue.stoppedReport(feedback, id, version, said);
        const kept = found.origin === 'bundled' ? undefined : (await env.community.get(found.id)) || (await env.catalogue.recipe(found.id));
        const from = (kept && kept.catalogue) || null;
        if (found.origin === 'bundled' || (from !== null && found.kept.catalogue.official)) {
          const { url } = root.IlContoSubmit.configOf(await env.packagedText(root.IlContoSubmit.CONFIG).then(JSON.parse).catch(() => null));
          return url === null ? null : address(`${url}/issues`, found.id, found.manifest.version);
        }
        return from === null ? null : env.catalogue.worksFor(kept, address);
      },
      /** "Check for an updated adapter" of adapter `id` (S11): its repository read again; `updated` (to `version`), `waiting` for approval (in `repository`), or `none`. */
      async 'export-site-changed-check'(m) {
        const id = String(m.id);
        const kept = (await env.community.get(id)) || (await env.catalogue.recipe(id));
        if (!kept || !kept.catalogue) return { status: 'none' };
        const { updated } = await badged(env.catalogue.refresh(kept.catalogue.repository));
        const mine = updated.find((u) => u.id === id);
        if (mine !== undefined) return { status: 'updated', version: mine.to };
        const waits = (await env.catalogue.waiting()).some((u) => u.id === id);
        return waits ? { status: 'waiting', repository: kept.catalogue.repository } : { status: 'none' };
      },
      async 'adapters-list'() {
        const bundled = await env.bundled();
        const local = await env.community.all();
        const recipes = await env.catalogue.allRecipes();
        const { summary } = root.IlContoCommunity;
        return {
          userScripts: await env.userScripts(),
          adapters: [
            ...Object.entries(bundled).map(([id, a]) => summary(id, a.manifest, 'bundled')),
            ...Object.entries(local).map(([id, a]) => summary(id, a.manifest, a.origin === 'catalogue' ? 'catalogue' : 'local', a)),
            ...Object.entries(recipes).map(([id, r]) => summary(id, r.manifest, 'recipe', r)),
          ],
        };
      },
      'adapter-review': async (m) => env.community.review(m.manifest, await env.bundled()),
      'adapter-install': async (m) => env.community.install(m.manifest, m.source, await env.bundled(), m.approved, m.json),
      // A domain's registry, asked on the person's click (runner/rdap.js): the domain alone goes out.
      'rdap-lookup': (m) => env.rdap.lookup(String(m.host), { hint: typeof m.hint === 'string' ? m.hint : null, consent: m.consent === true }),
      // One adapter's Details page (runner/adapter-details.js).
      'adapter-details': (m) => details(env, String(m.id)),
      async 'adapter-remove'(m) {
        await env.community.remove(m.id);
        await env.catalogue.remove(m.id);
        await badges().catch(() => {});
        return null;
      },
      // The catalogue (runner/catalogue.js, its page runner/catalogue.html).
      'catalogue-repositories': () => env.catalogue.repositories(),
      'catalogue-repository-add': (m) => env.catalogue.addRepository(m.name, m.url, m.publicKey),
      'catalogue-repository-remove': async (m) => badged(env.catalogue.removeRepository(m.id, await env.bundled())),
      // Someone's repository whose index no longer verifies, added again with a new key (ADR-1182 decision 5).
      'catalogue-repository-readd': (m) => badged(env.catalogue.readdRepository(m.id, m.publicKey)),
      // A refresh may bring an update to approve, an install approve one: the badge says how many wait.
      'catalogue-refresh': (m) => badged(env.catalogue.refresh(m.id)),
      'catalogue-entries': async () => env.catalogue.entries(await env.bundled()),
      'catalogue-review': async (m) => env.catalogue.review(m.repository, m.id, await env.bundled()),
      'catalogue-install': async (m) => badged(env.catalogue.install(m.repository, m.id, m.approved, await env.bundled(), m.replace === true)),
      // The catalogue updates waiting for approval (Design C): the popup, the side panel and Details show them.
      // ... and the waiting repairs of the person's own adapters (ADR-1181 decision 1).
      'updates-waiting': async () => [...await env.catalogue.waiting(), ...await env.community.waiting()],
      'catalogue-copy': (m) => env.catalogue.copy(m.repository, m.id),
      'user-scripts-state': () => env.userScripts(),
      /**
       * What the popup shows for tab `tabId`: its site (undefined if the
       * sites couldn't be read now), the pause holding there, the last
       * notice. The pause is answered whatever else failed, so the controls
       * always show it, with Resume.
       */
      /** What is paused (Settings › Pause): everywhere, or each site with its label and until when (runner/pause.js). */
      async 'pause-view'() {
        await settled();
        return env.pause.view();
      },
      async 'pause-state'(m) {
        await settled();
        const { host, site } = await siteOfTab(m.tabId);
        const said = await noticesFor(site).catch(() => ({ notice: null, other: null }));
        return { host, site, paused: env.pause.paused(host === null ? '' : host), ...said };
      },
      /**
       * Pauses on tab `tabId`'s site, or everywhere (`scope`), for `until`.
       * Once kept the pause holds, even if applying it then failed: answers
       * `{done}`, false if something is still to apply (tried again later).
       */
      async pause(m) {
        await settled();
        if (m.scope === 'everywhere') {
          await env.pause.pauseEverywhere(m.until);
          return { done: await changed(null) };
        }
        const { host, site, gone } = await siteOfTab(m.tabId);
        if (gone) throw new root.IlContoRuns.Refusal('tab_gone', root.IlContoI18n.coded('error_tab_closed'));
        if (site === undefined) throw new root.IlContoRuns.Refusal('sites_unknown', root.IlContoI18n.coded('error_sites_unknown'));
        if (site === null) throw new root.IlContoRuns.Refusal('not_supported', host ? root.IlContoI18n.coded('error_not_supported', { host }) : root.IlContoI18n.coded('error_not_supported_page'));
        await env.pause.pauseSite({ label: site.label, domains: site.domains }, m.until);
        return { done: await changed(site.domains) };
      },
      /** Ends the pause `id` (a site's, or 'everywhere'): `{done}` as for a pause. */
      async resume(m) {
        await settled();
        const ended = m.id === 'everywhere' ? null : (env.pause.view().sites.find((s) => s.id === m.id) || { domains: [] }).domains;
        await env.pause.resume(m.id);
        return { done: await changed(ended) };
      },
      /**
       * What the popup and the side panel show of tab `tabId`'s domains
       * (ADR-1021): its supported site's label (null for none), whether a
       * pause holds there, and its record (null before any).
       */
      async 'browsing-state'(m) {
        await settled();
        await env.browsing.ready;
        const { host, site } = await siteOfTab(m.tabId);
        const supported = site && site.adapters.length > 0 ? site.label : null;
        return { host, site: supported, paused: host !== null && env.pause.paused(host) !== null, record: env.browsing.record(m.tabId) };
      },
      /** Adapter `m.adapter`'s last notice seen (none named: the latest's). */
      async 'notice-seen'(m) {
        const latest = await notice();
        const id = m.adapter || (latest === null ? null : latest.adapter.id);
        const all = await notices();
        if (id !== null && all[id]) {
          const set = { [NOTICES]: { ...all, [id]: { ...all[id], seen: true } } };
          if (latest !== null && latest.adapter.id === id) set[NOTICE] = { ...latest, seen: true };
          await api.storage.local.set(set);
        }
        await badges().catch(() => {});
        return null;
      },
    };
    Object.assign(ACTIONS, env.builds.actions);
    const actions = (message, sender, sendResponse) => {
      const act = message && typeof message.action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, message.action)
        ? ACTIONS[message.action] : undefined;
      if (act === undefined || !ownPage(api, sender)) return undefined;
      return answer(Promise.resolve().then(() => act(message)), sendResponse);
    };
    api.runtime.onMessage.addListener(actions);

    api.tabs.onRemoved.addListener((tabId) => {
      runner.tabClosed(tabId);
      env.browsing.closed(tabId);
      env.exporter.tabClosed(tabId).catch(() => {});
    });
    api.tabs.onCreated.addListener((tab) => runner.tabOpened(tab));
    api.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (info.url !== undefined || info.status === 'complete') badges().catch(() => {});
      // A tab's domains follow its page: kept on the site, cleared off it, watched once it loaded.
      if (info.url !== undefined) env.browsing.navigated(tabId, info.url);
      if (info.status === 'complete' && tab && typeof tab.url === 'string') {
        env.browsing.loaded(tabId, tab.url);
        // A sign-in tab of Export all's loaded a page: its source may try again (ADR-1351).
        env.exporter.tabLoaded(tabId, tab.url);
      }
    });
    return { env, runner, actions, badges, applied, reloadOn, settled };
  }

  return { REALM, NOTICE, NOTICES, ALARM, ACTIVITY_MS, WORLD_FILES, WORLD_CSP, WRAP_OPEN, WRAP_CLOSE, environment, ownPage, unwrapped, provenance, details, packageOf, adapterManifests, siteReader, guardedBy, siteGroups, activityWriter, install };
});
