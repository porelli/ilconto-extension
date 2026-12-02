// Il Conto extension: a model's draft adapter, parsed and checked, never
// trusted (ADR-1180 decisions 4, 5 and 7, ADR-1181, ADR-1185).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A draft (the build endpoint's `draft` answer, Il Conto's ADR-1135) is a
// bundled adapter's folder (ADR-1003): `adapter.json`, `recipe.json` (a
// recipe, preferred) or `adapter.js` (a code adapter, with one reason of a
// closed list), `harness.json`, `expected.json` and its synthetic site in
// `pages/` (Il Conto's `site.json` format). Before anything of it runs the
// extension refuses, each as a problem `{code, field}` that goes back to the
// model as a masked note (a code and a field's name, never a value):
// - its manifest as Il Conto's runtime reads any local adapter's;
// - hosts outside the site's registrable domain and the hosts the session saw;
// - a write the page wasn't seen sending (a POST read, such as GraphQL) and
//   the person didn't name in their description;
// - `page_script` or `capture_header` without the model's reason; a captured
//   header the page didn't send; storage keys and third parties the session
//   didn't see;
// - a bundled id or another adapter's id; a repair of a bundled or
//   catalogue adapter under any id but `local.<site>` (ADR-1181 decision 2),
//   of the person's own under any but its own with its version raised;
// - a file past the local adapter limit (1 MiB), a path outside the folder;
// - a code adapter whose reason the session doesn't bear out (no POST read
//   seen, no header the page sent): the model tries a recipe (decision 7).
// It also holds the synthetic site a draft runs on (its pages answering
// its requests, nothing reaching the network), what a run must give to
// match `expected.json`, a check run's results for the build page, and how
// a look's answer stops a build (a rate limit, a robot check, a sign-in).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoDraft = api;
})(globalThis, () => {
  'use strict';

  /** Why a draft may be a code adapter (ADR-1180 decision 7), the only reasons. */
  const REASONS = ['post_reads', 'header', 'page_script', 'pdf', 'format_gap'];
  /** The largest file of a draft: the local adapter limit (ADR-1002 decision 6). */
  const FILE_BYTES = 1024 * 1024;
  /** A draft's file paths: its folder's, nothing above it. */
  const PATH = /^(?:adapter\.json|adapter\.js|recipe\.json|harness\.json|expected\.json|pages\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*)$/;
  /** A known robot check's page or script (ADR-1185 decision 4; the bundled adapters' own detection, ADR-1002). */
  const ROBOT = /captcha|validateCaptcha|challenge-platform|cf-chl|punish|baxia|x5sec|_Incapsula_|perimeterx|px-captcha|datadome|recaptcha|hcaptcha|turnstile/i;
  /** A page asking to sign in, by its path. */
  const SIGN_IN = /(?:^|\/)(?:sign-?in|log-?in|log-?on|auth(?:enticate)?)(?:\/|$|\.)/i;

  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const bytes = (text) => new TextEncoder().encode(String(text)).length;
  const hostNames = (manifest) => (manifest.hosts || []).map((h) => (typeof h === 'string' ? h : h.host));
  const bare = (host) => String(host).replace(/^\*\./, '').toLowerCase();

  /**
   * A repair's id for a bundled or catalogue adapter `id` (ADR-1181 decision
   * 2): `local.` and the original's id without its prefix, cut to 64
   * characters and still an id (the rule of the catalogue's `copyId`).
   */
  function repairId(id) {
    const site = String(id).includes('.') ? String(id).slice(String(id).indexOf('.') + 1) : String(id);
    return `local.${site}`.slice(0, 64).replace(/[.-]+$/, '');
  }

  /** `a` compared with `b`, as semantic versions (numbers only): <0, 0, >0. */
  function compareVersions(a, b) {
    const parts = (v) => String(v).split(/[.+-]/).slice(0, 3).map((p) => Number.parseInt(p, 10) || 0);
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
  }

  /** `version` with its patch number raised (a repair of the person's own, ADR-1181 decision 1). */
  function raisedPatch(version) {
    const [major = 0, minor = 0, patch = 0] = String(version).split('.').map((p) => Number.parseInt(p, 10) || 0);
    return `${major}.${minor}.${patch + 1}`;
  }

  /** A path and its query, without the query's values: what a write and a seen request are compared by. */
  function place(url) {
    try {
      const u = new URL(String(url));
      return `${u.hostname.toLowerCase()}${u.pathname}`;
    } catch {
      return null;
    }
  }

  /** The draft's files as a map, with the problems of their paths and sizes. */
  function filesOf(answer, problems) {
    const files = {};
    const list = Array.isArray(answer.files) ? answer.files : [];
    list.forEach((f, i) => {
      if (!f || typeof f.path !== 'string' || typeof f.text !== 'string' || !PATH.test(f.path) || own(files, f.path)) {
        problems.push({ code: 'file_path', field: `files[${i}]` });
        return;
      }
      if (bytes(f.text) > FILE_BYTES) {
        problems.push({ code: 'file_too_large', field: `files[${i}]` });
        return;
      }
      files[f.path] = f.text;
    });
    return files;
  }

  /** `text` as JSON, or a problem `code` at `field`. */
  function parsed(text, field, problems) {
    try {
      return JSON.parse(text);
    } catch {
      problems.push({ code: 'json_invalid', field });
      return undefined;
    }
  }

  /**
   * The manifest of a recipe draft: the recipe's (its hosts and outputs, as
   * Il Conto's recipe adapter makes them) under the draft's own id, name
   * and version from its adapter.json, and the catalogue entry it runs as.
   */
  function recipeDraft(meta, text, deps, problems) {
    const institution = Array.isArray(meta.institutions) && meta.institutions[0] ? meta.institutions[0] : {};
    const entry = {
      domain: String(institution.domain || ''),
      bank: { name: String(meta.name || ''), version: String(meta.version || ''), licence: String(meta.license || ''), ...(Array.isArray(meta.countries) && meta.countries[0] ? { country: meta.countries[0] } : {}) },
      maintainer: meta.maintainer,
      recipe: text,
    };
    let manifest;
    try {
      manifest = deps.runtime.readManifest({ ...deps.recipes.recipeManifest(entry), id: meta.id });
    } catch {
      problems.push({ code: 'recipe_invalid', field: 'recipe.json' });
      return null;
    }
    return { manifest, entry };
  }

  /** The problems of the draft's id (ADR-1181), for a build or a repair. */
  function idProblems(id, ctx) {
    if (ctx.bundled.includes(id)) return [{ code: 'id_bundled', field: 'adapter.json id' }];
    const repair = ctx.repair;
    if (repair === null || repair === undefined) {
      return ctx.installed.includes(id) ? [{ code: 'id_taken', field: 'adapter.json id' }] : [];
    }
    if (repair.origin === 'bundled' || repair.origin === 'catalogue') {
      return id === repairId(repair.id) ? [] : [{ code: 'id_not_repair', field: 'adapter.json id' }];
    }
    return id === repair.id ? [] : [{ code: 'id_not_repair', field: 'adapter.json id' }];
  }

  /** The problems of what the manifest reaches and does, against what the session saw. */
  function reachProblems(manifest, answer, ctx, deps) {
    const problems = [];
    const site = deps.registrable(bare(ctx.domain));
    const seenHosts = new Set([...(ctx.hosts || []), ...(ctx.requests || []).map((r) => place(r.url) && new URL(r.url).hostname)].filter(Boolean).map((h) => h.toLowerCase()));
    hostNames(manifest).forEach((h, i) => {
      const under = site !== null && deps.registrable(bare(h)) === site;
      if (!under && !(h === bare(h) && seenHosts.has(h.toLowerCase()))) problems.push({ code: 'host_not_seen', field: `adapter.json hosts[${i}]` });
    });
    const requests = Array.isArray(ctx.requests) ? ctx.requests : [];
    const sent = new Set(requests.map((r) => `${String(r.method).toUpperCase()} ${place(r.url)}`));
    const description = String(ctx.description || '');
    (manifest.writes || []).forEach((w, i) => {
      const at = place(w.url);
      const named = at !== null && description.includes(new URL(w.url).pathname) && new URL(w.url).pathname !== '/';
      if (!sent.has(`${String(w.method).toUpperCase()} ${at}`) && !named) problems.push({ code: 'write_not_asked', field: `adapter.json writes[${i}]` });
    });
    const caps = manifest.capabilities || {};
    const reasons = Array.isArray(answer.reasons) ? answer.reasons : [];
    const reasoned = (capability) => reasons.some((r) => r && r.capability === capability && typeof r.reason === 'string' && r.reason.trim() !== '');
    if (caps.page_script && !reasoned('page_script')) problems.push({ code: 'reason_missing', field: 'adapter.json capabilities.page_script' });
    if (caps.capture_header) {
      if (!reasoned('capture_header')) problems.push({ code: 'reason_missing', field: 'adapter.json capabilities.capture_header' });
      const names = new Set(requests.flatMap((r) => (Array.isArray(r.headerNames) ? r.headerNames : []).map((n) => String(n).toLowerCase())));
      caps.capture_header.headers.forEach((h, i) => {
        if (!names.has(String(h).toLowerCase())) problems.push({ code: 'header_not_seen', field: `adapter.json capabilities.capture_header.headers[${i}]` });
      });
    }
    // A cookie the page's script reads may be the session's credential: said why, as a captured header is.
    if (caps.read_cookie && !reasoned('read_cookie')) problems.push({ code: 'reason_missing', field: 'adapter.json capabilities.read_cookie' });
    if (caps.read_storage) {
      const keys = new Set(ctx.storageKeys || []);
      caps.read_storage.keys.forEach((k, i) => {
        if (!keys.has(k)) problems.push({ code: 'storage_not_seen', field: `adapter.json capabilities.read_storage.keys[${i}]` });
      });
    }
    (manifest.third_parties || []).forEach((t, i) => {
      if (!seenHosts.has(bare(t.domain))) problems.push({ code: 'third_party_not_seen', field: `adapter.json third_parties[${i}]` });
    });
    return problems;
  }

  /** A code adapter's reason, borne out by the session (ADR-1180 decision 7), or its problem. */
  function reasonProblems(answer, manifest, ctx) {
    const reason = answer.code_reason;
    if (!REASONS.includes(reason)) return [{ code: 'code_reason_unknown', field: 'code_reason' }];
    const caps = manifest.capabilities || {};
    const requests = Array.isArray(ctx.requests) ? ctx.requests : [];
    const borne = {
      post_reads: requests.some((r) => String(r.method).toUpperCase() === 'POST'),
      header: Boolean(caps.capture_header) && requests.some((r) => Array.isArray(r.headerNames) && r.headerNames.length > 0),
      page_script: Boolean(caps.page_script),
      pdf: Boolean(caps.pdf),
      format_gap: typeof answer.code_reason_detail === 'string' && answer.code_reason_detail.trim() !== '',
    }[reason];
    return borne ? [] : [{ code: 'code_reason_not_seen', field: 'code_reason' }];
  }

  /** The problems of the synthetic site: its site.json reads, its routes on the draft's hosts, its files there. */
  function siteProblems(files, manifest, deps) {
    const problems = [];
    const site = parsed(files['pages/site.json'], 'pages/site.json', problems);
    if (site === undefined) return problems;
    const routes = site && Array.isArray(site.routes) ? site.routes : null;
    if (routes === null || routes.length === 0) return [{ code: 'site_invalid', field: 'pages/site.json routes' }];
    routes.forEach((r, i) => {
      let host = null;
      try {
        host = new URL(r.url).hostname;
      } catch {
        host = null;
      }
      if (host === null || !deps.runtime.hostAllowed(manifest.hosts, host) || typeof r.file !== 'string' || !own(files, `pages/${r.file}`)) {
        problems.push({ code: 'site_invalid', field: `pages/site.json routes[${i}]` });
      }
    });
    return problems;
  }

  /**
   * Draft `answer` checked against the session `ctx` ({ domain, hosts,
   * requests [{method, url, headerNames}], storageKeys, description,
   * bundled [ids], installed [ids], repair: null or {id, origin, version} })
   * with `deps` ({ runtime, recipes, registrable(host) }): `{problems}`,
   * and the draft as it would run and be kept when there are none.
   */
  function checkDraft(answer, ctx, deps) {
    const problems = [];
    const target = answer && answer.target === 'code' ? 'code' : 'recipe';
    const files = filesOf(answer || {}, problems);
    const needed = ['adapter.json', target === 'code' ? 'adapter.js' : 'recipe.json', 'harness.json', 'expected.json', 'pages/site.json'];
    for (const path of needed) if (!own(files, path)) problems.push({ code: 'file_missing', field: path });
    if (problems.length > 0) return { problems };
    const meta = parsed(files['adapter.json'], 'adapter.json', problems);
    const harness = parsed(files['harness.json'], 'harness.json', problems);
    const expected = parsed(files['expected.json'], 'expected.json', problems);
    if (problems.length > 0) return { problems };
    let manifest;
    let entry;
    if (target === 'code') {
      try {
        manifest = deps.runtime.readManifest(meta);
      } catch {
        return { problems: [{ code: 'manifest_invalid', field: 'adapter.json' }] };
      }
    } else {
      const made = recipeDraft(meta || {}, files['recipe.json'], deps, problems);
      if (made === null) return { problems };
      ({ manifest, entry } = made);
    }
    problems.push(...idProblems(manifest.id, ctx));
    if (ctx.repair && ctx.repair.origin !== 'bundled' && ctx.repair.origin !== 'catalogue' && compareVersions(manifest.version, ctx.repair.version) <= 0) {
      problems.push({ code: 'version_not_raised', field: 'adapter.json version' });
    }
    problems.push(...reachProblems(manifest, answer, ctx, deps));
    if (target === 'code') problems.push(...reasonProblems(answer, manifest, ctx));
    problems.push(...siteProblems(files, manifest, deps));
    if (!harness || !harness.page || typeof harness.page.url !== 'string' || !onHosts(harness.page.url, manifest, deps)) {
      problems.push({ code: 'harness_invalid', field: 'harness.json page.url' });
    }
    if (problems.length > 0) return { problems };
    return {
      problems,
      draft: {
        target,
        id: manifest.id,
        manifest,
        json: target === 'code' ? files['adapter.json'] : null,
        source: target === 'code' ? files['adapter.js'] : null,
        entry: target === 'code' ? null : entry,
        code_reason: target === 'code' ? answer.code_reason : null,
        code_reason_detail: target === 'code' && typeof answer.code_reason_detail === 'string' ? answer.code_reason_detail : null,
        summary: typeof answer.summary === 'string' ? answer.summary : '',
        reasons: (Array.isArray(answer.reasons) ? answer.reasons : []).filter((r) => r && typeof r.capability === 'string').map((r) => ({ capability: r.capability, name: String(r.name || ''), reason: String(r.reason || '') })),
        harness,
        expected,
        files,
      },
    };
  }

  /** Whether `url` is https on one of the manifest's hosts. */
  function onHosts(url, manifest, deps) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && deps.runtime.hostAllowed(manifest.hosts, u.hostname);
    } catch {
      return false;
    }
  }

  /** A JSON pointer's value in `value` (a synthetic route's `match`, as Il Conto's harness reads it). */
  function pointer(value, at) {
    return at.split('/').slice(1).map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce((v, key) => (v !== null && typeof v === 'object' ? v[key] : undefined), value);
  }

  const MEDIA = { html: 'text/html', json: 'application/json', js: 'text/javascript', css: 'text/css', csv: 'text/csv', txt: 'text/plain' };
  const mediaOf = (file) => MEDIA[String(file).split('.').pop().toLowerCase()] || 'application/octet-stream';

  /**
   * The draft's synthetic site, as Il Conto's harness serves one (its
   * `site.json`): `respond(method, url, body, navigation)` answers `{status, url,
   * headers, text}` from its pages (a route marked `navigation` answers only a
   * page the tab opens, ADR-1228, which takes it before one that isn't) (`not_found`'s page, else 404, for any
   * other), `storage(key)` the page's stored token, `header(name, host)` a
   * header the harness says the page sent, `cookie(name)` a cookie it says
   * the page holds (Il Conto's ADR-1246). Nothing reaches the network.
   */
  function syntheticSite(files, harness) {
    const site = JSON.parse(files['pages/site.json']);
    const routes = site.routes.map((r) => ({ method: String(r.method || 'GET').toUpperCase(), url: new URL(r.url), match: r.match || {}, file: r.file, navigation: r.navigation === true }));
    const token = site.page_token;
    return {
      respond(method, url, body, navigation = false) {
        const at = new URL(url);
        let json;
        try {
          json = body === undefined || body === null ? undefined : JSON.parse(body);
        } catch {
          json = undefined;
        }
        const fits = (r) => r.method === String(method).toUpperCase() && r.url.hostname === at.hostname
          && r.url.pathname === at.pathname && r.url.search === at.search
          && Object.entries(r.match).every(([p, want]) => pointer(json, p) === want);
        const route = (navigation ? routes.find((r) => r.navigation && fits(r)) : undefined) || routes.find((r) => !r.navigation && fits(r));
        if (route === undefined) {
          const page = site.not_found && own(files, `pages/${site.not_found}`) ? files[`pages/${site.not_found}`] : '';
          return { status: 404, url: at.href, headers: { 'content-type': 'text/html' }, text: page };
        }
        return { status: 200, url: at.href, headers: { 'content-type': mediaOf(route.file) }, text: files[`pages/${route.file}`] };
      },
      storage(key) {
        if (!token || token.name !== key) return null;
        return token.field ? JSON.stringify({ [token.field]: token.value }) : String(token.value);
      },
      header(name, host) {
        const sent = harness && harness.page && Array.isArray(harness.page.sent_headers) ? harness.page.sent_headers : [];
        const found = sent.find((h) => String(h.name).toLowerCase() === String(name).toLowerCase() && (host === undefined || host === null || h.host === host));
        return found === undefined ? null : String(found.value);
      },
      cookie(name) {
        const jar = harness && harness.page && harness.page.cookies !== null && typeof harness.page.cookies === 'object' ? harness.page.cookies : {};
        return Object.hasOwn(jar, name) ? String(jar[name]) : null;
      },
    };
  }

  /** What a run gives that `expected.json` holds (Il Conto's harness): its result, outputs and files' digests. */
  function expectedOf(report) {
    return JSON.parse(JSON.stringify({
      result: report.result,
      outputs: report.outputs,
      files: (report.files || []).map(({ id, name, media_type, size, sha256 }) => ({ id, name, media_type, size, sha256 })),
    }));
  }

  /** `value` as JSON text with every object's keys in order. */
  function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    return JSON.stringify(value);
  }

  /** Whether a synthetic run's report gives `expected` exactly. */
  const matches = (report, expected) => canonical(expectedOf(report)) === canonical(expected);

  /**
   * A check run's report as the build page shows it (ADR-1180 decision 5):
   * how it ended, what it read by output (counts), the rows (the person's
   * only, never sent), the runtime's refusals by code, and every host it
   * reached or was blocked from; `ok` when it ended complete or partial
   * and read something.
   */
  function results(report) {
    const result = report.result || { outcome: 'failed', reason: 'skipped', refusals: [] };
    const outputs = report.outputs || {};
    const counts = Object.fromEntries(Object.entries(outputs).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0]));
    const network = report.network || {};
    const hostsOf = (list) => (Array.isArray(list) ? list.map((h) => (typeof h === 'string' ? h : h.host)).filter(Boolean) : []);
    const read = Object.values(counts).some((n) => n > 0);
    return {
      ok: (result.outcome === 'complete' || result.outcome === 'partial') && read,
      outcome: result.outcome,
      refusals: (result.refusals || []).map((r) => r.code).filter(Boolean),
      counts,
      rows: outputs,
      contacted: hostsOf(network.contacted),
      blocked: hostsOf(network.blocked),
      stopped: report.stopped || null,
    };
  }

  /**
   * The output fields whose values the format or the adapter itself gives
   * (a kind, a status, the adapter's own name as the institution's, its
   * source), not the page: never anyone's data, and in every draft's own
   * expected.json.
   */
  const WORDS_OF_THE_FORMAT = /^(?:institution_name|source|kind|activity_type|sub_type|status|currency|registered_type|format|version|media_type)$/;

  /**
   * Every value a run read (its outputs' strings of four characters or more
   * and numbers past 9), for `novalues`' `seen` (Il Conto's ADR-1136
   * decision 6): none of them may reach the model, nor a draft's fixtures.
   */
  function valuesOf(outputs) {
    const out = new Set();
    const walk = (v) => {
      if (typeof v === 'string' && v.trim().length >= 4) out.add(v.trim());
      else if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) > 9) out.add(String(v));
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === 'object') for (const [k, item] of Object.entries(v)) if (!WORDS_OF_THE_FORMAT.test(k)) walk(item);
    };
    walk(outputs);
    return [...out];
  }

  /**
   * Why a look's answer stops the build (ADR-1185 decision 4), or null: a
   * rate limit or busy answer (429, 503), a known robot check's page or
   * script, or a sign-in page (a redirect off the build's `hosts`, or to a
   * sign-in path). `answer` is `{status, url, redirected, text}`;
   * `allowed(host)` whether a host is the build's.
   */
  function stopOf(answer, allowed) {
    if (answer.status === 429 || answer.status === 503) return 'busy';
    if (ROBOT.test(String(answer.url || '')) || ROBOT.test(String(answer.text || '').slice(0, 200_000))) return 'robot_check';
    let at = null;
    try {
      at = new URL(String(answer.url));
    } catch {
      at = null;
    }
    if (at !== null && (!allowed(at.hostname) || (answer.redirected === true && SIGN_IN.test(at.pathname)))) return 'signed_out';
    return null;
  }

  /** A run's stop code as the build says it (ADR-1185 decision 4): the run's own signed-out, else what the check saw. */
  const runStop = (report) => (report.stopped ? report.stopped : report.result && report.result.outcome === 'signed_out' ? 'signed_out' : null);

  /** The most lines a diff compares line by line; past it, the whole text is said replaced. */
  const DIFF_LINES = 4000;

  /**
   * The lines of `after` against `before` (a waiting repair's diff, ADR-1181
   * decision 1), each `{op, line}`: ' ' kept, '-' gone, '+' added (the
   * longest common subsequence of their lines).
   */
  function diffLines(before, after) {
    const a = String(before).split('\n');
    const b = String(after).split('\n');
    if (a.length > DIFF_LINES || b.length > DIFF_LINES) return [...a.map((line) => ({ op: '-', line })), ...b.map((line) => ({ op: '+', line }))];
    const n = a.length;
    const m = b.length;
    const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
    const out = [];
    let [i, j] = [0, 0];
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) {
        out.push({ op: ' ', line: a[i] });
        i += 1;
        j += 1;
      } else if (j < m && (i === n || table[i][j + 1] >= table[i + 1][j])) {
        out.push({ op: '+', line: b[j] });
        j += 1;
      } else {
        out.push({ op: '-', line: a[i] });
        i += 1;
      }
    }
    return out;
  }

  /**
   * Whether `value` starts as the site's own name does (its first six
   * letters or digits in one of the build's `hosts`, "Example Bank" on
   * bank.example): the institution's name, which its pages show and every
   * synthetic site of it holds in its addresses, never the person's data.
   * Left out of what a draft's fixtures are held to (Il Conto's
   * check_fixture refuses a value's first six characters anywhere).
   */
  function siteName(value, hosts) {
    const key = String(value).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6);
    return key.length >= 4 && hosts.some((h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '').includes(key));
  }

  /** Problems as the notes sent to the model: codes and fields' names, never a value. */
  const notesOf = (problems) => problems.map((p) => `draft refused: ${p.code} at ${p.field}`);

  return {
    REASONS, FILE_BYTES, PATH, ROBOT, SIGN_IN,
    repairId, compareVersions, raisedPatch, place, checkDraft, syntheticSite, expectedOf, canonical, matches, results, valuesOf, stopOf, runStop, notesOf, diffLines, DIFF_LINES, WORDS_OF_THE_FORMAT, siteName,
  };
});
