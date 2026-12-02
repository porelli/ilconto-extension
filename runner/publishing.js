// Il Conto extension: publishing the person's own adapters to a signed
// repository of theirs (ADR-1182 decisions 1, 2, 4 and 5; ADR-1181
// decision 4).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Set up once: an id prefix (letters and digits, not `ilconto`, `local` or
// `copy`), a name shown as the repository's (nothing else about the person
// is asked or published) and a passphrase, which makes a minisign key
// (runner/keys.js) kept encrypted under it in `ilconto.publishing`; the
// passphrase is never kept. The key exports as its two files and imports
// back; a new key (a forgotten passphrase, a rotation) signs a
// `key-change.json` with the old key when the old passphrase is given, kept
// and published beside every index from then on.
//
// "Publish" packs the adapters the person chose: their own local ones (built
// with the household's AI, or a repair) that carry a synthetic site, each as
// the catalogue's packs (runner/packs.js): a code adapter as
// `adapters/<prefix>.<site>.json` under the person's own id, a recipe as
// `site-recipes/<domain>.json`; every pack `unreviewed`, its maintainer the
// prefix, its manifest's maintainer the person's name, a repair naming the
// adapter it repairs; then `index.json` and its signature. Before anything
// is written every file of every pack's synthetic site is scanned
// (`scan`): Il Conto's `check_fixture` (pinned, ADR-1136) against the
// values the adapter's build saw on the person's live page and read in its
// check run (`seen`, kept with it), and every token it holds must be
// marked SYNTHETIC. A finding stops the publish and names the file and the
// rule. The files are then the person's to save (a zip) and upload anywhere
// that serves files over https without a sign-in: a local folder is never a
// source others add (`addressOf` refuses `file:` and `http:`).
//
// Optionally, GitHub (runner/github.js, decision 3): a fine-grained token
// for one repository, kept under the same passphrase, commits the same files
// to its default branch; "Forget GitHub" deletes it. The index may name a
// `feedback` address (ADR-1184), the GitHub repository's issues by default.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPublishing = api;
})(globalThis, (I18n) => {
  'use strict';

  const KEY = 'ilconto.publishing';
  /** Where the person's own adapters are kept (runner/community.js's KEY). */
  const ADAPTERS = 'ilconto.adapters';
  /** Prefixes no person may take: Il Conto's, the local and the copies' (ADR-1182 decision 1). */
  const RESERVED = ['ilconto', 'local', 'copy', 'recipe', 'example'];
  const PREFIX = /^[a-z0-9]{2,32}$/;
  /** The files a published synthetic site is made of (runner/community.js keeps them). */
  const SITE = (path) => path.startsWith('pages/') || path === 'harness.json' || path === 'expected.json';
  /** A key whose value is a secret a synthetic site must mark as made up. */
  const SECRET_KEY = /(?:^|[_-])(?:token|access_token|refresh_token|id_token|bearer|authorization|auth|session|sessionid|secret|password|passwd|api_?key|cookie|csrf|xsrf|jwt)$/i;
  const BEARER = /\bBearer\s+([A-Za-z0-9._~+/=-]{8,})/g;
  const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;

  /** Why an adapter can't be published (its words' key), and the refusal's. */
  const NOT_PUBLISHABLE = { publish_not_yours: 'error_publish_not_yours', publish_no_site: 'error_publish_no_site' };

  const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const fail = (code, word, params) => I18n.fail(code, word, params);

  /** A published address: https, no user, password, query or fragment, ending in a slash; or a refusal. */
  function addressOf(text) {
    let url;
    try {
      url = new URL(String(text).trim());
    } catch {
      throw fail('address_invalid', 'error_publish_address');
    }
    if (url.protocol === 'file:') throw fail('address_invalid', 'error_publish_address_file');
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw fail('address_invalid', 'error_publish_address_https');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url.href;
  }

  /** A feedback address (ADR-1184): an issue tracker's, over https. */
  function feedbackOf(text) {
    let url;
    try {
      url = new URL(String(text).trim());
    } catch {
      throw fail('feedback_invalid', 'error_publish_feedback');
    }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw fail('feedback_invalid', 'error_publish_feedback');
    return url.href;
  }

  /** The id an adapter is published under: the person's prefix and its own id's site (ADR-1181 decision 4). */
  function publishedId(id, prefix) {
    const text = String(id);
    if (text.startsWith(`${prefix}.`)) return text;
    const site = text.includes('.') ? text.slice(text.indexOf('.') + 1) : text;
    return `${prefix}.${site}`.slice(0, 64).replace(/[.-]+$/, '');
  }

  /**
   * The tokens in a synthetic site's `files` ({path: text}) not marked
   * SYNTHETIC: the page's stored token, the headers the harness says the
   * page sent, any JSON value under a secret's key, a bearer token or a JWT
   * anywhere. Each `{file, rule: 'token_not_synthetic'}`.
   */
  function tokenProblems(files) {
    const found = new Set();
    const marked = (v) => /SYNTHETIC/.test(String(v));
    const walk = (value, key, file) => {
      if (Array.isArray(value)) value.forEach((v) => walk(v, key, file));
      else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k, file);
      else if (typeof value === 'string' && key !== null && SECRET_KEY.test(key) && value.trim() !== '' && !marked(value)) found.add(file);
    };
    for (const [file, text] of Object.entries(files)) {
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      if (json !== undefined) {
        walk(json, null, file);
        if (file === 'pages/site.json' && own(json, 'page_token') && json.page_token && !marked(json.page_token.value)) found.add(file);
        if (file === 'harness.json' && json && json.page && Array.isArray(json.page.sent_headers) && json.page.sent_headers.some((h) => !marked(h && h.value))) found.add(file);
      }
      for (const [, token] of String(text).matchAll(BEARER)) if (!marked(token)) found.add(file);
      for (const [token] of String(text).matchAll(JWT)) if (!marked(token)) found.add(file);
    }
    return [...found].map((file) => ({ file, rule: 'token_not_synthetic' }));
  }

  /**
   * `files` with expected.json's file digests (`files[].sha256`, the SHA-256
   * of what the synthetic run saved, which the harness computes) out of
   * the scan's way: Il Conto's check_fixture reads a digest as a token, and
   * it is no page's value.
   */
  function withoutDigests(files) {
    if (typeof files['expected.json'] !== 'string') return files;
    let expected;
    try {
      expected = JSON.parse(files['expected.json']);
    } catch {
      return files;
    }
    if (!expected || !Array.isArray(expected.files)) return files;
    const shown = { ...expected, files: expected.files.map((f) => (f && typeof f === 'object' && /^[0-9a-f]{64}$/.test(f.sha256) ? { ...f, sha256: '<sha256>' } : f)) };
    return { ...files, 'expected.json': JSON.stringify(shown, null, 2) };
  }

  /**
   * The publishing over `env`: { api (storage), keys (runner/keys.js's
   * createKeys), packs (runner/packs.js), shape ({checkFixture}, Il
   * Conto's pinned), draft (runner/draft.js, for siteName), runtime (Il
   * Conto's pinned, readManifest), github (runner/github.js's createGitHub)
   * and githubApi (the module), sha256(bytes) (a promise of hex), now()
   * (ISO), seconds() }.
   */
  function createPublishing(env) {
    const read = async () => (await env.api.storage.local.get(KEY))[KEY] || null;
    const write = (value) => env.api.storage.local.set({ [KEY]: value });
    const adapters = async () => (await env.api.storage.local.get(ADAPTERS))[ADAPTERS] || {};
    const utf8 = (text) => new TextEncoder().encode(text);

    /** The state as the page shows it: never the key's text. */
    const view = (kept) => (kept === null ? { set: false } : {
      set: true, prefix: kept.prefix, name: kept.name, keyId: kept.keyId, pub: kept.pub, created: kept.created,
      keyChange: kept.keyChange ? { from: kept.keyChange.from, to: kept.keyChange.to, at: kept.keyChange.at } : null,
      previous: kept.previous || [], published: kept.published || {}, address: kept.address || null,
      feedback: kept.feedback || null,
      // GitHub, never its token (ADR-1182 decision 3).
      github: kept.github ? { repo: kept.github.repo, branch: kept.github.branch, private: kept.github.private, at: kept.github.at } : null,
    });

    function checkPrefix(prefix) {
      const text = String(prefix || '').trim();
      if (!PREFIX.test(text) || RESERVED.includes(text)) throw fail('prefix_invalid', 'error_publish_prefix', { prefix: text });
      return text;
    }
    function checkName(name) {
      const text = String(name || '').trim();
      if (text === '' || text.length > 80) throw fail('name_invalid', 'error_publish_name');
      return text;
    }

    /** Opens the kept key with `passphrase`: a signer, or the refusal said plainly. */
    async function signer(kept, passphrase) {
      try {
        return await env.keys.open(kept.key, passphrase);
      } catch (error) {
        throw fail(error.code || 'key_invalid', error.code === 'passphrase_wrong' ? 'error_publish_passphrase' : 'error_publish_key', { why: error.message });
      }
    }

    /** Whether adapter record `r` (runner/community.js's) can be published, and why not. */
    function readiness(r) {
      if (r.origin === 'catalogue') return 'publish_not_yours';
      const site = r.site || {};
      if (!own(site, 'harness.json') || !own(site, 'expected.json') || !own(site, 'pages/site.json')) return 'publish_no_site';
      return null;
    }

    /**
     * Adapter `id`'s pack (record `r`), as published under the person's
     * prefix and name: `{ pack, fixtures }`. `details` gives its
     * description, what changed, its country (a recipe's, when its manifest
     * names none).
     */
    async function packOf(id, r, kept, details, mine) {
      const fixtures = Object.fromEntries(Object.entries(r.site).filter(([path]) => SITE(path)).sort(([a], [b]) => (a < b ? -1 : 1)));
      const description = { en: String(details.description || r.summary || r.manifest.name).trim().slice(0, 500) || r.manifest.name };
      // A repair names the original, and its repository when it came from one (ADR-1181 decision 4).
      const from = r.repairs && own(mine, r.repairs.id) && mine[r.repairs.id].catalogue ? mine[r.repairs.id].catalogue.url : null;
      const original = r.repairs ? { id: r.repairs.id, version: r.repairs.version, ...(from ? { repository: from } : {}) } : null;
      if (r.entry) {
        const country = String(details.country || (r.manifest.countries || [])[0] || r.entry.bank.country || '').trim().toUpperCase();
        if (!/^[A-Z]{2}$/.test(country)) throw fail('country_missing', 'error_publish_country', { name: r.manifest.name });
        const entry = { ...r.entry, bank: { ...r.entry.bank, country } };
        const pack = env.packs.recipePack({ entry, description, country, maintainers: [kept.prefix], sourceRepository: kept.address || '', fixtures, repairs: original });
        return { pack, publishedAs: pack.id };
      }
      const raw = JSON.parse(r.json);
      const manifest = { ...raw, id: publishedId(id, kept.prefix), maintainer: { ...(raw.maintainer || {}), name: kept.name } };
      // As every reader will read it: Il Conto's pinned runtime.
      try {
        env.runtime.readManifest(manifest);
      } catch (error) {
        throw fail('manifest_invalid', 'error_publish_manifest', { name: r.manifest.name, why: error.message });
      }
      const pack = env.packs.adapterPack({
        manifest,
        code: r.source,
        sha256: await env.sha256(utf8(r.source)),
        description,
        review: { state: 'unreviewed' },
        changes: [],
        maintainers: [kept.prefix],
        sourceRepository: kept.address || '',
        fixtures,
        repairs: original,
      });
      return { pack, publishedAs: pack.id };
    }

    /** The changes of `pack` as published before (`history`), with this version's (ADR-1016 decision 2). */
    function changesOf(pack, history, said) {
      const before = history ? history.changes : [];
      if (history && history.version === pack.version) return before;
      if (history && env.draft.compareVersions(pack.version, history.version) < 0) throw fail('version_older', 'error_publish_older', { id: pack.id, version: pack.version, published: history.version });
      const summary = String(said || '').trim();
      return [{ version: pack.version, summary: summary === '' ? { en: `Version ${pack.version}.`, fr: `Version ${pack.version}.` } : { en: summary.slice(0, 500) } }, ...before];
    }

    /** The hosts and institutions' domains of adapter record `r`: the site's own name is in them. */
    const hostsOf = (r) => [...(r.manifest.hosts || []).map((h) => (typeof h === 'string' ? h : h.host)), ...(r.manifest.institutions || []).map((i) => i.domain)];

    /**
     * The scans of one adapter's synthetic site before anything leaves
     * (ADR-1182 decision 4): `check_fixture` against what its build saw
     * and read (the site's own name aside, as the build left it out;
     * expected.json's file digests aside), and its tokens. Each finding `{file, rule}`.
     */
    async function scan(fixtures, r, hosts) {
      const seen = (r.seen || []).filter((v) => !env.draft.siteName(v, hosts));
      const files = Object.entries(withoutDigests(fixtures)).map(([path, text]) => ({ path, text }));
      const leaks = (await env.shape.checkFixture(files, seen)).map((l) => ({ file: l.field, rule: l.rule }));
      return [...leaks, ...tokenProblems(fixtures)];
    }

    const publishing = {
      /** The id adapter `id` is published under with `prefix` (Submit's, runner/submit.js). */
      publishedId,
      /**
       * The scans of adapter `id`'s synthetic site (ADR-1182 decision 4), as
       * publishing runs them, for Submit (ADR-1183 decision 2): each finding
       * `{id, file, rule, text}`, none when it may leave.
       */
      async findings(id) {
        const mine = await adapters();
        if (!own(mine, id)) throw fail('adapter_unknown', 'error_no_adapter');
        const r = mine[id];
        if (readiness(r) !== null) throw fail('not_publishable', NOT_PUBLISHABLE[readiness(r)], { name: r.manifest.name });
        const fixtures = Object.fromEntries(Object.entries(r.site).filter(([path]) => SITE(path)));
        return (await scan(fixtures, r, hostsOf(r))).map((f) => ({ id, ...f, text: fixtures[f.file] }));
      },
      /** What the publishing page shows: set up or not, the prefix, the name, the key's id and public key, what was published. */
      async state() {
        return view(await read());
      },
      /** Sets up publishing once (ADR-1182 decision 1): the prefix, the name and a new key under `passphrase`. */
      async setup({ prefix, name, passphrase }) {
        if ((await read()) !== null) throw fail('publishing_set', 'error_publish_set');
        const made = await env.keys.make(String(passphrase || '')).catch((error) => {
          throw fail(error.code || 'passphrase_short', 'error_publish_passphrase_short');
        });
        const kept = { prefix: checkPrefix(prefix), name: checkName(name), key: made.key, pub: made.pub, publicKey: made.publicKey, keyId: made.keyId, created: env.now(), published: {} };
        await write(kept);
        return view(kept);
      },
      /** The key's two files as minisign writes them, the secret one still encrypted ("Export the key"). */
      async exportKey() {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        return { [`${kept.prefix}.key`]: kept.key, [`${kept.prefix}.pub`]: kept.pub };
      },
      /**
       * "Import a key": its .key and .pub files' text, opened with
       * `passphrase` (another browser, a new profile); the prefix and name
       * when publishing isn't set up here yet.
       */
      async importKey({ key, pub, passphrase, prefix, name }) {
        const kept = await read();
        const opened = await signer({ key }, passphrase);
        const line = String(pub || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('untrusted comment:'))[0];
        if (line !== opened.publicKey) throw fail('key_invalid', 'error_publish_key_pair');
        const base = kept === null ? { prefix: checkPrefix(prefix), name: checkName(name), published: {} } : kept;
        const next = { ...base, key: String(key), pub: opened.pub, publicKey: opened.publicKey, keyId: opened.keyId, created: env.now() };
        await write(next);
        return view(next);
      },
      /**
       * A new key under `passphrase` (ADR-1182 decision 5): with the old
       * passphrase, the old key signs `key-change.json` (old and new public
       * keys, the time), published beside every index from now on; without
       * it (forgotten), others see the key change unsigned.
       */
      async newKey({ passphrase, oldPassphrase = null }) {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        const old = oldPassphrase === null || oldPassphrase === '' ? null : await signer(kept, oldPassphrase);
        const made = await env.keys.make(String(passphrase || '')).catch((error) => {
          throw fail(error.code || 'passphrase_short', 'error_publish_passphrase_short');
        });
        let keyChange = null;
        if (old !== null) {
          const at = env.now();
          const json = env.packs.packText({ schema_version: 1, old: kept.publicKey, new: made.publicKey, at });
          keyChange = { from: kept.keyId, to: made.keyId, at, json, minisig: await old.sign(utf8(json), 'key-change.json', env.seconds()) };
        }
        const next = {
          ...kept, key: made.key, pub: made.pub, publicKey: made.publicKey, keyId: made.keyId, created: env.now(), keyChange,
          previous: [...(kept.previous || []), { keyId: kept.keyId, pub: kept.pub, signed: keyChange !== null }],
        };
        await write(next);
        return view(next);
      },
      /** The address the files were uploaded to, kept for the next publish's packs (`source_repository`). */
      async setAddress(text) {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        const address = addressOf(text);
        await write({ ...kept, address });
        return view({ ...kept, address });
      },
      /**
       * Where people say an adapter of the repository works for them
       * (ADR-1184 decision 3): an https address the index names as its
       * `feedback`, or none (`null` or empty).
       */
      async setFeedback(text) {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        const feedback = text === null || String(text).trim() === '' ? null : feedbackOf(text);
        const next = { ...kept, feedback };
        if (feedback === null) delete next.feedback;
        await write(next);
        return view(next);
      },
      /**
       * Signs in to GitHub (ADR-1182 decision 3): a fine-grained token for
       * repository `repo` that may write its contents, kept encrypted under
       * the passphrase that opens the signing key. The repository's raw
       * files become the address others add, its issues the feedback address
       * unless one is set.
       */
      async signInGitHub({ token, repo, passphrase }) {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        const name = env.githubApi.repositoryOf(repo);
        const text = String(token || '').trim();
        if (!/^[A-Za-z0-9_]{20,255}$/.test(text)) throw fail('token_invalid', 'error_github_token_form');
        await signer(kept, passphrase);
        const { branch, private: closed } = await env.github.check(text, name);
        const next = {
          ...kept,
          github: { repo: name, branch, private: closed, token: await env.keys.seal(passphrase, text), at: env.now() },
          address: env.githubApi.rawAddress(name, branch),
          feedback: kept.feedback || env.githubApi.issuesAddress(name),
        };
        await write(next);
        return view(next);
      },
      /** "Forget GitHub": the token deleted here; GitHub's own page revokes it there. Answers that page. */
      async forgetGitHub() {
        const kept = await read();
        if (kept !== null && kept.github) {
          const next = { ...kept };
          delete next.github;
          await write(next);
        }
        return { revoke: env.githubApi.TOKENS };
      },
      /**
       * "Publish to GitHub": the adapters `ids` prepared as `prepare` does,
       * then committed to the repository's default branch with the token,
       * opened with `passphrase`. Answers `{ commit, address, index }`, or
       * `{ findings }` with nothing sent.
       */
      async publishGitHub({ ids, passphrase, details = {} }) {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        if (!kept.github) throw fail('not_signed_in', 'error_github_unset');
        let token;
        try {
          token = await env.keys.unseal(kept.github.token, passphrase);
        } catch {
          throw fail('passphrase_wrong', 'error_publish_passphrase');
        }
        const got = await publishing.prepare({ ids, passphrase, details });
        if (got.findings) return got;
        const commit = await env.github.commit(token, kept.github.repo, kept.github.branch, got.files, `Publish ${got.index.packs.map((p) => `${p.id} ${p.version}`).join(', ')}`);
        return { commit, address: kept.address, index: got.index, files: got.files };
      },
      /** The person's adapters, each with the id it is published under and whether it can be (and why not). */
      async publishable() {
        const kept = await read();
        const prefix = kept === null ? 'you' : kept.prefix;
        return Object.entries(await adapters()).map(([id, r]) => ({
          id,
          name: r.manifest.name,
          version: r.manifest.version,
          kind: r.entry ? 'recipe' : 'code',
          as: r.entry ? r.entry.domain : publishedId(id, prefix),
          country: (r.manifest.countries || [])[0] || (r.entry && r.entry.bank.country) || null,
          summary: r.summary || '',
          repairs: r.repairs ? { id: r.repairs.id, version: r.repairs.version } : null,
          why: readiness(r),
        })).sort((a, b) => a.name.localeCompare(b.name));
      },
      /**
       * Packs and signs the adapters `ids` (ADR-1182 decision 2), once the
       * key opens with `passphrase`: `{ files, index }` (each file's text by
       * its path), or `{ findings }` (each `{id, file, rule, text}`) when a
       * scan found something, and nothing is written. `details[id]` holds
       * what the person said of each: description, changes, country.
       */
      async prepare({ ids, passphrase, details = {} }) {
        const kept = await read();
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        if (!Array.isArray(ids) || ids.length === 0) throw fail('nothing_chosen', 'error_publish_none');
        const key = await signer(kept, passphrase);
        const mine = await adapters();
        const made = [];
        const findings = [];
        const taken = new Set();
        for (const id of ids) {
          if (!own(mine, id)) throw fail('adapter_unknown', 'error_no_adapter');
          const r = mine[id];
          const why = readiness(r);
          if (why !== null) throw fail('not_publishable', NOT_PUBLISHABLE[why], { name: r.manifest.name });
          const said = own(details, id) ? details[id] : {};
          const { pack, publishedAs } = await packOf(id, r, kept, said, mine);
          if (taken.has(`${pack.type}/${publishedAs}`)) throw fail('id_twice', 'error_publish_twice', { id: publishedAs });
          taken.add(`${pack.type}/${publishedAs}`);
          if (pack.type === 'adapters') pack.changes = changesOf(pack, (kept.published || {})[publishedAs], said.changes);
          for (const f of await scan(pack.fixtures, r, hostsOf(r))) findings.push({ id, ...f, text: pack.fixtures[f.file] });
          made.push({ id, pack });
        }
        if (findings.length > 0) return { findings };
        const files = {};
        const listed = [];
        for (const { pack } of made) {
          const text = env.packs.packText(pack);
          files[env.packs.pathOf(pack)] = text;
          listed.push({ pack, sha256: await env.sha256(utf8(text)), size: utf8(text).length });
        }
        const index = env.packs.indexOf(listed, kept.feedback || null);
        files['index.json'] = env.packs.packText(index);
        files['index.json.minisig'] = await key.sign(utf8(files['index.json']), 'index.json', env.seconds());
        if (kept.keyChange) {
          files['key-change.json'] = kept.keyChange.json;
          files['key-change.json.minisig'] = kept.keyChange.minisig;
        }
        const published = { ...(kept.published || {}) };
        for (const { pack } of made) published[pack.id] = { type: pack.type, version: pack.version, changes: pack.changes || [], at: env.now() };
        await write({ ...kept, published });
        return { files, index };
      },
    };
    return publishing;
  }

  return { KEY, RESERVED, addressOf, feedbackOf, publishedId, tokenProblems, withoutDigests, createPublishing };
});
