// Il Conto extension: the catalogue, as Il Conto's (its ADR-0996; stream X-6).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The same entries as the app's catalogue, from the same signed repositories:
// each repository is an https address and its minisign public key, which the
// person adds; its index.json must verify with that key alone
// (index.json.minisig, runner/minisign.js), and each pack it lists must have
// the size and SHA-256 the index gives. Two pack types are read, one kind of
// entry:
//
// - `adapters`: a code adapter (adapter.json's exact text and adapter.js,
//   the code's digest and the package hash of the two checked again, Il
//   Conto's ADR-1357; installed, adapter.json is kept as those bytes), with the repository's review state, its changes
//   per version, maintainers, icon and synthetic fixtures. Added, it runs as
//   a user script (design Decision 1), as a local adapter does, under its
//   manifest; it is kept with the review state the signed index gave it.
// - `site-recipes`: a bank's recipe, data only, run on Il Conto's recipe
//   engine (ADR-0988) as the runner runs any recipe.
//
// Adding asks the person to approve, in plain text, what the entry may reach
// and do: the install names the version and digest they saw (an entry that
// changed meanwhile is refused) and the domains they were shown. **An update
// is a new version**: one that asks for nothing new (no host, capability,
// storage key, captured header, write or kind of `known` the approved
// version lacks) replaces
// the approved one when the repository is refreshed; one that widens any of
// them waits, the approved version still in use, until the person approves
// what it adds (the anti-goal "silent updates"); so does one that adds a
// third party the site can't run without, or lets one do more (ADR-1002
// decision 31). A version only goes up.
// "Copy as a new adapter" makes the files of a local, unreviewed copy, and
// the package an instance admin uploads.
//
// **Someone's repository** (ADR-1182 decisions 5 and 6): every repository
// but Il Conto's own catalogue (its key among OFFICIAL_KEYS, none until the
// project publishes, or the one Submit's target names: catalogue/submit.json,
// ADR-1183) is someone's: its entries carry the repository's name,
// address and key fingerprint, said "Not reviewed by Il Conto" wherever the
// adapter is named; every install and every update of one waits for the
// person's approval, even one asking for nothing new; one never takes a
// bundled id, nor an id another repository (Il Conto's, or one added
// earlier) lists or an adapter of theirs holds (a clash is shown, nothing
// added). An index that no longer verifies with the repository's key is
// read again with the key a signed `key-change.json` beside it names (the
// old key's statement of the new one): the repository then counts that
// key, and the next update's approval says "This repository changed its
// key" with both fingerprints. Without such a statement nothing from the
// repository is used until the person adds it again with a new key, as a
// new repository whose adapters wait for approval again.
//
// The repositories and what they listed are kept in the extension's local
// storage only; the packs' code is fetched again, and checked against the
// verified index, when it is added or copied.
(function (root, factory) {
  // The packs' module (runner/packs.js) is read when used: it holds the package hash's definition.
  const api = factory(root.IlContoI18n, () => root.IlContoPacks);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoCatalogue = api;
})(globalThis, (I18n, Packs) => {
  'use strict';

  const REPOSITORIES = 'ilconto.catalogue.repositories';
  const LISTED = 'ilconto.catalogue.listed';
  const RECIPES = 'ilconto.recipes';

  /** The largest index.json read. */
  const INDEX_BYTES = 1024 * 1024;
  /** The largest pack file read (Il Conto's MAX_PACK_BYTES). */
  const PACK_BYTES = 4 * 1024 * 1024;
  /** An adapter's code, its icon, its fixtures (Il Conto's limits, ADR-0996 and ADR-1282). */
  const CODE_BYTES = 2 * 1024 * 1024;
  const ICON_BYTES = { 'image/png': 64 * 1024, 'image/svg+xml': 32 * 1024 };
  const FIXTURE_FILES = 64;
  const FIXTURE_BYTES = 256 * 1024;
  const FIXTURES_BYTES = 1024 * 1024;
  /** How long one file of a repository may take to arrive. */
  const FETCH_MS = 30 * 1000;
  /** The files a copy writes itself, which no fixture may be. */
  const OWN_FILES = ['adapter.json', 'adapter.js', 'README.md', 'SHA256SUMS'];
  const FIXTURE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*){0,7}$/;
  const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
  const ADAPTER_ID = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
  const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
  /** The pack types read, and their entries' source. */
  const TYPES = { adapters: 'adapter', 'site-recipes': 'recipe' };
  /**
   * Il Conto's own catalogue's public keys (the base64 lines): a repository
   * signed by one is Il Conto's, every other someone's (ADR-1182 decision
   * 6). The release key since 2026-12-12 (ADR-1016 decision 6, ADR-1358).
   */
  const OFFICIAL_KEYS = [
    // catalogue/minisign.pub (key id F4C1550930308C9B), made 2026-12-12.
    'RWSbjDAwCVXB9DGb5pVpILai+WQCp4OGlq/HNK2qumRNC4fM2vtGplqV',
  ];
  /** A signed key change beside the index (ADR-1182 decision 5): its file, and the largest read. */
  const KEY_CHANGE = 'key-change.json';
  const KEY_CHANGE_BYTES = 4096;

  /** A problem with a repository, an index or a pack, said plainly. */
  class CatalogueError extends Error {
    constructor(code, message) {
      super(I18n.word(I18n.BASE, message));
      if (I18n.isCoded(message)) Object.assign(this, { word: message.word, params: message.params });
      this.name = 'CatalogueError';
      this.code = code;
    }
  }

  const own = (object, key) => object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const texts = (v) => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && /^\S{1,64}$/.test(s));
  const localText = (v) => isObject(v) && typeof v.en === 'string' && /\S/.test(v.en)
    && Object.values(v).every((s) => typeof s === 'string');
  const utf8 = (text) => new TextEncoder().encode(text);

  /** -1, 0 or 1 as semantic version `a` is before, the same as or after `b` (build metadata aside). */
  function compareVersions(a, b) {
    const pa = SEMVER.exec(a);
    const pb = SEMVER.exec(b);
    for (let i = 1; i <= 3; i += 1) {
      const d = Number(pa[i]) - Number(pb[i]);
      if (d !== 0) return Math.sign(d);
    }
    if (pa[4] === pb[4]) return 0;
    // A pre-release comes before its release.
    if (pa[4] === undefined) return 1;
    if (pb[4] === undefined) return -1;
    return pa[4] < pb[4] ? -1 : 1;
  }

  /** The repository's base address: https, no user, password, query or fragment, ending in a slash. */
  function baseUrl(text) {
    let url;
    try {
      url = new URL(String(text).trim());
    } catch {
      throw new CatalogueError('repository_invalid', I18n.coded('error_catalogue_not_url'));
    }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
      throw new CatalogueError('repository_invalid', I18n.coded('error_catalogue_https'));
    }
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url.href;
  }

  /** The manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
  const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

  /**
   * What the person approves of the manifest's third parties (ADR-1002
   * decision 31), as runner/community.js says them: each as its host and
   * what it may, `scripts` unless it says (`p11.techlab-cdn.com (scripts)`).
   */
  const partyGrants = (manifest) => (manifest.third_parties || []).map((t) => `${t.domain} (${(Array.isArray(t.may) ? t.may : ['scripts']).join(', ')})`);

  /** What the person approves of the manifest's `known` (ADR-1329), as runner/community.js says it: `known receipts`. */
  const knownGrants = (manifest) => (Array.isArray(manifest.known) ? manifest.known : []).map((k) => `known ${k}`);

  /** Whether one of the hosts `was` covers `host` (a.x under *.x, *.a.x under *.x). */
  const covered = (host, was) => was.some((p) => p === host || (p.startsWith('*.') && host.replace(/^\*/, '').endsWith(p.slice(1))));

  /**
   * What `after` asks for that the approved `before` doesn't: domains,
   * capabilities, storage keys, headers, capture hosts and paths, media types
   * and a larger size for files from bytes, writes (a write's calls are part
   * of it: one naming other calls, or none, is a new write; ADR-1009),
   * third parties (one new, or one that may do more: ADR-1002 decision 31),
   * and kinds of `known` (what Il Conto tells it it has, ADR-1329).
   */
  function widened(before, after) {
    const caps = (m) => m.capabilities || {};
    const missing = (now, was) => now.filter((x) => !was.includes(x));
    // A host the approved hosts already cover is nothing new.
    const capture = (m) => caps(m).capture_header || { headers: [], hosts: [] };
    // Reading under every path where the approved one named some is `/`.
    const paths = (m) => (caps(m).capture_header ? (caps(m).capture_header.paths || ['/']) : []);
    const flags = (m) => ['page_script', 'capture_header', 'read_cookie', 'read_storage', 'download', 'download_bytes', 'pdf', 'navigate'].filter((c) => Boolean(caps(m)[c]));
    const calls = (w) => (Array.isArray(w.aura_actions) ? ` (Aura actions ${w.aura_actions.join(', ')})` : Array.isArray(w.server_actions) ? ` (server actions ${w.server_actions.join(', ')})` : '');
    const writes = (m) => (m.writes || []).map((w) => `${w.method} ${w.url}${w.graphql ? ' (GraphQL queries only)' : ''}${w.refresh ? ' (token refresh)' : ''}${calls(w)}`);
    const storage = (m) => (caps(m).read_storage ? caps(m).read_storage.keys : []);
    const cookies = (m) => (caps(m).read_cookie ? caps(m).read_cookie.names : []);
    const bytes = (m) => caps(m).download_bytes || { media_types: [], max_bytes: 0 };
    const known = (m) => (Array.isArray(m.known) ? m.known : []);
    const was = paths(before);
    return {
      hosts: hostNames(after).filter((h) => !covered(h, hostNames(before))),
      capabilities: missing(flags(after), flags(before)),
      storage: missing(storage(after), storage(before)),
      cookies: missing(cookies(after), cookies(before)),
      headers: missing(capture(after).headers, capture(before).headers),
      captureHosts: missing(capture(after).hosts, capture(before).hosts),
      // A new capture is a new capability: its paths are no more.
      capturePaths: was.length === 0 || was.includes('/') ? [] : missing(paths(after), was),
      fileTypes: missing(bytes(after).media_types, bytes(before).media_types),
      fileSize: bytes(after).max_bytes > bytes(before).max_bytes && bytes(before).max_bytes > 0 ? [String(bytes(after).max_bytes)] : [],
      writes: missing(writes(after), writes(before)),
      thirdParties: missing(partyGrants(after), partyGrants(before)),
      // A kind of `known` the approved version didn't declare (Il Conto's ADR-1283, ADR-1329).
      known: missing(known(after), known(before)),
    };
  }

  const isWider = (w) => Object.values(w).some((list) => list.length > 0);

  /**
   * "Works for me" (ADR-1184 decision 2): what the button opens for adapter
   * `id` at `version` of a repository whose index names `feedback`. A
   * GitHub repository's issues: a new issue, its title and text the
   * adapter's id and version and nothing else; any other address as it is.
   * Null without an https address.
   */
  function worksForMe(feedback, id, version) {
    return issueAt(feedback, 'Works for me', id, version);
  }

  /**
   * "Report it" of a source whose site changed (the usability review of
   * 2026-12-17, S11): as "Works for me", a new issue titled "Site changed:
   * <id> <version>" with the id and version and nothing else, opened only
   * on the person's press.
   */
  function siteChangedReport(feedback, id, version) {
    return issueAt(feedback, 'Site changed', id, version);
  }

  /**
   * "Report it" of a run the extension stopped (its site script broke its
   * rules): as "Site changed", a new issue titled "Stopped by the extension:
   * <id> <version>", its text the id and version and `said` (the code, and
   * the field a token was in: never a value).
   */
  function stoppedReport(feedback, id, version, said) {
    return issueAt(feedback, 'Stopped by the extension', id, version, said);
  }

  /** An https `feedback` address; for a GitHub repository's issues, a new issue `what: <id> <version>` (its text with `more` after, when given). */
  function issueAt(feedback, what, id, version, more) {
    let url;
    try {
      url = new URL(String(feedback));
    } catch {
      return null;
    }
    if (url.protocol !== 'https:') return null;
    const issues = /^\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/issues\/?$/.exec(url.pathname);
    if (url.hostname !== 'github.com' || issues === null || url.search !== '' || url.hash !== '') return url.href;
    const said = `${id} ${version}`;
    return `https://github.com/${issues[1]}/issues/new?${new URLSearchParams({ title: `${what}: ${said}`, body: more ? `${said}\n${more}` : said })}`;
  }

  /** A copy's id: `copy.` and the original's, cut to 64 characters and still an id. */
  function copyId(id) {
    return `copy.${id}`.slice(0, 64).replace(/[.-]+$/, '');
  }

  /** The README a copy carries, in English and French. */
  function copyReadme(id, name, from) {
    return `# ${name}

A copy of ${from}, made by the Il Conto extension's catalogue: a local,
unreviewed adapter of your own, id \`${id}\`, version 0.1.0.

- **In the extension:** open the extension's Adapters page, choose this
  folder's \`adapter.json\` and \`adapter.js\`, read what it may do and
  approve it. It runs as a user script, held to the domains in
  \`adapter.json\`.
- **In Il Conto:** an instance admin uploads \`${id}.ilconto-adapter\`, this
  folder's package, as is (it waits for their approval). After a change,
  raise the version in \`adapter.json\`, rewrite \`SHA256SUMS\` with
  \`sha256sum adapter.js adapter.json > SHA256SUMS\` and package it again
  with \`tar -cf ${id}.ilconto-adapter adapter.json adapter.js SHA256SUMS\`.
- The other files are the original's synthetic test pages. **Never add a
  real page, statement, header value or token.**

---

Une copie de ${from}, faite par le catalogue de l'extension Il Conto : un
adaptateur local à vous, non relu, d'identifiant \`${id}\`, version 0.1.0.

- **Dans l'extension :** ouvrez la page Adaptateurs de l'extension, choisissez
  \`adapter.json\` et \`adapter.js\` de ce dossier, lisez ce qu'il peut faire et
  approuvez-le. Il s'exécute comme script utilisateur, limité aux domaines
  d'\`adapter.json\`.
- **Dans Il Conto :** un administrateur de l'instance téléverse
  \`${id}.ilconto-adapter\`, le paquet de ce dossier, tel quel (il attend son
  approbation). Après une modification, augmentez la version dans
  \`adapter.json\`, réécrivez \`SHA256SUMS\` avec
  \`sha256sum adapter.js adapter.json > SHA256SUMS\` et refaites le paquet avec
  \`tar -cf ${id}.ilconto-adapter adapter.json adapter.js SHA256SUMS\`.
- Les autres fichiers sont les pages de test synthétiques de l'original.
  **N'ajoutez jamais une vraie page, un relevé, une valeur d'en-tête ou un jeton.**
`;
  }

  /** The problems of an `adapters` pack's own fields (its manifest and digest are checked apart). */
  function adapterPackProblems(pack) {
    const problems = [];
    if (typeof pack.code !== 'string' || pack.code.length === 0) problems.push('code: adapter.js is missing');
    else if (utf8(pack.code).length > CODE_BYTES) problems.push('code: adapter.js is larger than 2 MiB');
    if (typeof pack.manifest !== 'string' || pack.manifest.length === 0) problems.push("manifest: adapter.json's text is missing");
    if (typeof pack.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(pack.sha256)) problems.push('sha256: not a SHA-256');
    if (typeof pack.package_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(pack.package_sha256)) problems.push('package_sha256: not a SHA-256');
    if (typeof pack.runtime !== 'string' || !SEMVER.test(pack.runtime)) problems.push("runtime: not the adapter runtime API's version");
    if (!localText(pack.description)) problems.push('description: no English text');
    const review = pack.review;
    if (!isObject(review) || !['reviewed', 'unreviewed'].includes(review.state)) problems.push('review: neither reviewed nor unreviewed');
    else if (review.state === 'reviewed' && !texts(review.reviewers)) problems.push('review: a reviewed version names its reviewers');
    else if (review.state === 'unreviewed' && review.reviewers !== undefined && review.reviewers.length > 0) problems.push('review: an unreviewed version names no reviewer');
    if (!Array.isArray(pack.changes) || pack.changes.length === 0
      || !pack.changes.every((c) => isObject(c) && typeof c.version === 'string' && SEMVER.test(c.version) && localText(c.summary))) {
      problems.push('changes: each version with its summary');
    } else if (!pack.changes.some((c) => c.version === pack.version)) problems.push(`changes: none for ${pack.version}`);
    else if (pack.changes.some((c) => compareVersions(c.version, pack.version) > 0)) problems.push(`changes: one newer than ${pack.version}`);
    if (!texts(pack.maintainers)) problems.push('maintainers: none');
    if (pack.source_repository !== undefined && !/^https:\/\/\S+$/.test(String(pack.source_repository))) problems.push('source_repository: not an https URL');
    if (pack.icon !== undefined) {
      if (!isObject(pack.icon) || !own(ICON_BYTES, pack.icon.media_type) || typeof pack.icon.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(pack.icon.data)) {
        problems.push('icon: a PNG or SVG in base64');
      } else if (Math.floor((pack.icon.data.length * 3) / 4) > ICON_BYTES[pack.icon.media_type] + 2) {
        problems.push(`icon: larger than ${ICON_BYTES[pack.icon.media_type] / 1024} KiB`);
      }
    }
    if (pack.fixtures !== undefined) {
      const files = isObject(pack.fixtures) ? Object.entries(pack.fixtures) : null;
      if (files === null || files.length > FIXTURE_FILES) problems.push('fixtures: at most 64 files');
      else {
        let total = 0;
        for (const [name, text] of files) {
          if (!FIXTURE_NAME.test(name) || OWN_FILES.includes(name) || name.endsWith('.ilconto-adapter')) problems.push(`fixtures: ${name} isn't a name a copy may hold`);
          else if (typeof text !== 'string' || utf8(text).length > FIXTURE_BYTES) problems.push(`fixtures: ${name} isn't text of 256 KiB at most`);
          else total += utf8(text).length;
        }
        if (total > FIXTURES_BYTES) problems.push('fixtures: more than 1 MiB together');
      }
    }
    return problems;
  }

  /** A `site-recipes` pack as the recipe entry the runner runs. */
  function recipeEntry(pack) {
    return {
      domain: pack.id,
      bank: { name: pack.bank, version: pack.version, licence: pack.licence, ...(typeof pack.country === 'string' ? { country: pack.country } : {}) },
      maintainer: { name: pack.maintainers.join(', ').slice(0, 100) },
      recipe: JSON.stringify(pack.recipe),
    };
  }

  function recipePackProblems(pack) {
    const problems = [];
    if (typeof pack.bank !== 'string' || !/\S/.test(pack.bank)) problems.push("bank: the bank's name");
    if (!localText(pack.description)) problems.push('description: no English text');
    if (!texts(pack.maintainers)) problems.push('maintainers: none');
    if (!isObject(pack.recipe)) problems.push('recipe: missing');
    return problems;
  }

  /** A manifest as adapter.json, as a copy writes it: JSON, two-space indents, a last line end. */
  const manifestText = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;

  /** What the catalogue lists of one entry, from its checked pack. */
  function entryOf(repository, item, pack, manifest, icon) {
    const caps = manifest.capabilities || {};
    const adapter = item.type === 'adapters';
    return {
      repository: { id: repository.id, name: repository.name, url: repository.url, keyId: repository.keyId, official: repository.official === true },
      source: TYPES[item.type],
      id: manifest.id,
      pack: { type: item.type, id: item.id, path: item.path, sha256: item.sha256, size: item.size },
      name: manifest.name,
      version: manifest.version,
      licence: pack.licence,
      description: pack.description,
      institutions: manifest.institutions,
      countries: manifest.countries || [],
      outputs: manifest.outputs,
      maintainers: pack.maintainers,
      review: adapter ? { state: pack.review.state, reviewers: pack.review.reviewers || [] } : null,
      changes: adapter ? pack.changes : [],
      hosts: hostNames(manifest),
      host_purposes: manifest.hosts.filter((h) => typeof h !== 'string').map((h) => ({ host: h.host, purpose: h.purpose })),
      third_parties: (manifest.third_parties || []).map((t) => ({ domain: t.domain, purpose: t.purpose, may: Array.isArray(t.may) ? [...t.may] : ['scripts'] })),
      grants: [...partyGrants(manifest), ...knownGrants(manifest)],
      known: Array.isArray(manifest.known) ? [...manifest.known] : [],
      known_blocked: (manifest.known_blocked || []).map((k) => ({ host: k.host, note: k.note })),
      known_page_writes: (manifest.known_page_writes || []).map((k) => ({ method: k.method, url: k.url, note: k.note })),
      trust: [caps.page_script && 'page_script', caps.capture_header && 'capture_header', caps.read_cookie && 'read_cookie'].filter(Boolean),
      reads: [caps.read_storage && 'read_storage', caps.download && 'download', caps.pdf && 'pdf', caps.navigate && 'navigate'].filter(Boolean),
      storage: caps.read_storage ? caps.read_storage.keys : [],
      cookies: caps.read_cookie ? caps.read_cookie.names : [],
      capture: caps.capture_header || null,
      writes: (manifest.writes || []).map((w) => ({
        method: w.method, url: w.url, graphql: w.graphql === true, refresh: w.refresh === true,
        ...(Array.isArray(w.aura_actions) ? { aura_actions: [...w.aura_actions] } : {}),
        ...(Array.isArray(w.server_actions) ? { server_actions: [...w.server_actions] } : {}),
      })),
      icon,
      source_repository: typeof pack.source_repository === 'string' ? pack.source_repository : null,
      // The index's note beside an adapter's pack: its site may refuse remote browsers (Il Conto's ADR-1369).
      ...(adapter && isObject(item.remote_browser) ? { remote_browser: item.remote_browser } : {}),
      manifest,
    };
  }

  function createCatalogue(env) {
    const { api, runtime, recipes } = env;
    const read = async (key) => (await api.storage.local.get(key))[key] || {};
    const write = (key, value) => api.storage.local.set({ [key]: value });
    /** A public key's base64 line (the key's line alone, or minisign's .pub file). */
    const keyLine = (text) => String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '').pop();
    /** Il Conto's own catalogue's keys: `env.official` (keys, or a function answering them), read once; OFFICIAL_KEYS by default. */
    let officialKeys = null;
    const official = () => {
      if (officialKeys === null) {
        officialKeys = Promise.resolve(typeof env.official === 'function' ? env.official() : (env.official || OFFICIAL_KEYS))
          .then((keys) => keys.map(keyLine), () => OFFICIAL_KEYS.map(keyLine));
      }
      return officialKeys;
    };
    /** A kept repository as the pages see it: whether it is Il Conto's, by its key. */
    const withOfficial = async (repo) => ({ ...repo, official: (await official()).includes(keyLine(repo.publicKey)) });

    async function repository(id) {
      const kept = await read(REPOSITORIES);
      if (!own(kept, id)) throw new CatalogueError('repository_unknown', I18n.coded('error_catalogue_no_repository'));
      return withOfficial(kept[id]);
    }

    /** The repositories kept, each as the pages see it. */
    const allRepositories = async () => Object.fromEntries(await Promise.all(Object.entries(await read(REPOSITORIES)).map(async ([id, r]) => [id, await withOfficial(r)])));

    /**
     * The bytes at `url`, fetched without cookies or redirects: refused once
     * more than `limit` of them arrive (or are announced), and given up after
     * FETCH_MS.
     */
    async function fetchBytes(url, limit, what) {
      const controller = new AbortController();
      const timer = env.setTimeout(() => controller.abort(), FETCH_MS);
      const unreachable = (error) => new CatalogueError('repository_unreachable', controller.signal.aborted
        ? I18n.coded('error_catalogue_late', { what, seconds: FETCH_MS / 1000 })
        : I18n.coded('error_catalogue_unfetched', { what, why: error.message }));
      const tooLarge = () => new CatalogueError('too_large', I18n.coded('error_catalogue_too_large', { what, limit }));
      try {
        let response;
        try {
          response = await env.fetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal });
        } catch (error) {
          throw unreachable(error);
        }
        if (!response.ok) throw new CatalogueError('repository_unreachable', I18n.coded('error_catalogue_status', { what, status: response.status }));
        if (Number(response.headers.get('content-length')) > limit) throw tooLarge();
        if (response.body === null) return new Uint8Array(0);
        // Read as it arrives, so a body larger than it said stops at the limit.
        const reader = response.body.getReader();
        const bytes = new Uint8Array(limit);
        let length = 0;
        for (;;) {
          let chunk;
          try {
            chunk = await reader.read();
          } catch (error) {
            throw unreachable(error);
          }
          if (chunk.done) return bytes.slice(0, length);
          if (length + chunk.value.length > limit) throw tooLarge();
          bytes.set(chunk.value, length);
          length += chunk.value.length;
        }
      } finally {
        env.clearTimeout(timer);
        // Whatever is left of the answer isn't read.
        controller.abort();
      }
    }

    /** The repository's index, verified with its key alone: its packs of the types read. */
    async function verifiedIndex(repo) {
      const base = repo.url;
      const bytes = await fetchBytes(new URL('index.json', base).href, INDEX_BYTES, 'index.json');
      const signature = new TextDecoder().decode(await fetchBytes(new URL('index.json.minisig', base).href, 4096, 'index.json.minisig'));
      const key = env.minisign.readPublicKey(repo.publicKey);
      let trusted;
      try {
        trusted = await env.minisign.verify(key, bytes, signature, env.crypto);
      } catch (error) {
        throw new CatalogueError('signature_invalid', I18n.coded('error_catalogue_signature', { why: error.message }));
      }
      let index;
      try {
        index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        throw new CatalogueError('index_invalid', I18n.coded('error_catalogue_index_json'));
      }
      if (!isObject(index) || index.schema_version !== 1 || !Array.isArray(index.packs)) {
        throw new CatalogueError('index_invalid', I18n.coded('error_catalogue_index_schema'));
      }
      return { trusted, packs: index.packs.filter((p) => isObject(p) && own(TYPES, p.type)), feedback: typeof index.feedback === 'string' && /^https:\/\/\S+$/.test(index.feedback) ? index.feedback : null };
    }

    /**
     * The new key a signed key change beside `repo`'s index names
     * (ADR-1182 decision 5): its statement signed by the repository's key,
     * naming that key as the old one; null when there is none, or it
     * doesn't verify. Answers `{ publicKey, keyId, at }`.
     */
    async function keyChange(repo) {
      try {
        const bytes = await fetchBytes(new URL(KEY_CHANGE, repo.url).href, KEY_CHANGE_BYTES, KEY_CHANGE);
        const signature = new TextDecoder().decode(await fetchBytes(new URL(`${KEY_CHANGE}.minisig`, repo.url).href, 4096, `${KEY_CHANGE}.minisig`));
        const old = env.minisign.readPublicKey(repo.publicKey);
        await env.minisign.verify(old, bytes, signature, env.crypto);
        const statement = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (!isObject(statement) || statement.schema_version !== 1 || env.minisign.readPublicKey(String(statement.old)).keyId !== old.keyId) return null;
        const next = env.minisign.readPublicKey(String(statement.new));
        return { publicKey: String(statement.new).trim(), keyId: next.keyId, at: typeof statement.at === 'string' ? statement.at : null };
      } catch {
        return null;
      }
    }

    /**
     * `repo`'s verified index; when it no longer verifies with the
     * repository's key, with the new key of a signed key change, which the
     * repository then keeps (`keyChange`, shown at the next update's
     * approval). Without one the repository is marked `broken` and nothing
     * it listed is offered any more.
     */
    async function verifiedOrChanged(repo) {
      try {
        const got = await verifiedIndex(repo);
        if (repo.broken) await patch(repo.id, { broken: null });
        return { repo, got };
      } catch (error) {
        // Il Conto's own catalogue's key changes with an extension's release, never by a statement.
        if (error.code !== 'signature_invalid' || repo.official) throw error;
        const changed = await keyChange(repo);
        if (changed !== null) {
          const moved = { ...repo, publicKey: changed.publicKey, keyId: changed.keyId };
          try {
            const got = await verifiedIndex(moved);
            const change = { from: repo.keyId, to: changed.keyId, at: changed.at || env.now() };
            await patch(repo.id, { publicKey: changed.publicKey, keyId: changed.keyId, keyChange: change, broken: null });
            return { repo: { ...moved, keyChange: change }, got };
          } catch {
            // A key change whose new key doesn't sign the index either: the files were altered.
          }
        }
        await patch(repo.id, { broken: { at: env.now() } });
        const listed = await read(LISTED);
        delete listed[repo.id];
        await write(LISTED, listed);
        throw new CatalogueError('key_changed', I18n.coded('error_catalogue_key_changed'));
      }
    }

    /** Changes kept repository `id`'s fields. */
    async function patch(id, fields) {
      const kept = await read(REPOSITORIES);
      if (!own(kept, id)) return;
      kept[id] = { ...kept[id], ...fields };
      for (const [k, v] of Object.entries(fields)) if (v === null) delete kept[id][k];
      await write(REPOSITORIES, kept);
    }

    /**
     * Where entry `id` of someone's repository `repoId` would clash (ADR-1182
     * decision 6), or null: a bundled adapter's id, an id Il Conto's
     * catalogue or a repository added earlier lists, or an adapter of the
     * person's (local, or added from another repository still kept) holds.
     * Il Conto's own catalogue clashes with nothing (its entries replace,
     * once confirmed).
     */
    async function clashOf(repoId, id, bundled, context) {
      const { repos, listed, have } = context;
      const repo = repos[repoId];
      if (repo.official) return null;
      if (own(bundled, id)) return { kind: 'bundled' };
      const earlier = (r) => r.official || r.added < repo.added || (r.added === repo.added && r.id < repo.id);
      for (const [otherId, got] of Object.entries(listed)) {
        if (otherId === repoId || !own(repos, otherId) || !own(got.entries, id)) continue;
        if (earlier(repos[otherId])) return { kind: 'repository', name: repos[otherId].name };
      }
      if (own(have, id)) {
        const from = have[id].catalogue;
        if (from === undefined) return { kind: 'local' };
        if (from.repository !== repoId && own(repos, from.repository)) return { kind: 'repository', name: repos[from.repository].name };
      }
      return null;
    }

    /** What clashOf reads, once. */
    const clashContext = async () => ({ repos: await allRepositories(), listed: await read(LISTED), have: await installed() });

    /** A clash, as the refusal says it. */
    const clashError = (id, clash) => new CatalogueError('entry_clash', I18n.coded(clash.kind === 'bundled' ? 'error_shipped' : clash.kind === 'local' ? 'error_catalogue_clash_local' : 'error_catalogue_clash', { id, name: clash.name || '' }));

    /** One pack of a verified index, fetched and checked: its pack, manifest and, for a recipe, its entry. */
    async function checkedPack(repo, item) {
      const label = `${item.type}/${item.id}`;
      const bad = (what) => new CatalogueError('pack_invalid', I18n.coded('error_catalogue_pack', { label, what }));
      if (typeof item.id !== 'string' || typeof item.version !== 'string' || !SEMVER.test(item.version)) throw bad('no id or version');
      if (item.schema_version !== 1) throw bad(`schema_version ${item.schema_version} isn't one this extension reads`);
      if (item.path !== `${item.type}/${item.id}.json`) throw bad(`its path isn't ${item.type}/${item.id}.json`);
      if (!(item.type === 'adapters' ? ADAPTER_ID : DOMAIN).test(item.id)) throw bad('its id names no adapter or bank');
      if (typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(item.sha256)) throw bad('the index gives no SHA-256');
      if (!Number.isInteger(item.size) || item.size < 0 || item.size > PACK_BYTES) throw bad('larger than 4 MiB');
      const bytes = await fetchBytes(new URL(item.path, repo.url).href, Math.min(item.size, PACK_BYTES), label);
      if (bytes.length !== item.size) throw bad("its size isn't the index's");
      if ((await env.sha256(bytes)) !== item.sha256) throw bad("its SHA-256 isn't the index's");
      let pack;
      try {
        pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        throw bad("it isn't JSON");
      }
      if (!isObject(pack) || pack.schema_version !== 1 || pack.type !== item.type || pack.id !== item.id || pack.version !== item.version) {
        throw bad("its manifest isn't the index's (type, id, version)");
      }
      if (typeof pack.licence !== 'string' || pack.licence === '') throw bad('no licence');
      if (item.type === 'adapters') {
        const problems = adapterPackProblems(pack);
        if (problems.length > 0) throw bad(problems.join('; '));
        // adapter.json as written: read from its text, kept as those bytes.
        let raw;
        try {
          raw = JSON.parse(pack.manifest);
        } catch {
          throw bad("adapter.json: it isn't JSON");
        }
        let manifest;
        try {
          manifest = runtime.readManifest(raw);
        } catch (error) {
          throw bad(`adapter.json: ${error.message}`);
        }
        const parties = env.guard.thirdPartyProblems(manifest, env.guardEnv.registrable);
        if (parties.length > 0) throw bad(`adapter.json's third parties: ${env.guard.problemsText(parties)}`);
        if (manifest.id !== pack.id || manifest.version !== pack.version) throw bad("adapter.json's id and version aren't the pack's");
        if ((await env.sha256(utf8(pack.code))) !== pack.sha256) throw bad("adapter.js's SHA-256 isn't the pack's");
        const json = await env.sha256(utf8(pack.manifest));
        if ((await env.sha256(utf8(Packs().packageList(pack.sha256, json)))) !== pack.package_sha256) throw bad("its package hash isn't the pack's");
        return { pack, manifest, raw, json };
      }
      const problems = recipePackProblems(pack);
      if (problems.length > 0) throw bad(problems.join('; '));
      const entry = recipeEntry(pack);
      let manifest;
      try {
        manifest = recipes.recipeManifest(entry);
      } catch (error) {
        throw bad(error.message);
      }
      return { pack, manifest, entry };
    }

    /** What is installed, by entry id: adapters (from the catalogue, kept as local ones are, or local) and recipes. */
    async function installed() {
      const out = {};
      // A local adapter of an entry's id too: adding the entry replaces it.
      for (const [id, kept] of Object.entries(await env.community.all())) out[id] = { ...kept, source: 'adapter' };
      for (const [id, kept] of Object.entries(await read(RECIPES))) out[id] = { ...kept, source: 'recipe' };
      return out;
    }

    /** Keeps `checked` (checkedPack's, from `repo`) as the installed entry, approved as `manifest` asks. */
    async function keep(repo, item, checked) {
      // The pack's place and SHA-256 in the signed index, and for a code adapter its adapter.js's (the pack's own).
      // For a code adapter, adapter.json's too, and the package hash of the two (Il Conto's ADR-1357).
      const from = { repository: repo.id, name: repo.name, url: repo.url, keyId: repo.keyId, official: repo.official === true, version: checked.manifest.version, path: item.path, sha256: item.sha256 };
      if (item.type === 'adapters') Object.assign(from, { code: checked.pack.sha256, manifest: checked.json, package: checked.pack.package_sha256 });
      const approved = { manifest: checked.manifest, at: env.now() };
      if (item.type === 'adapters') {
        await env.community.keep(checked.manifest.id, {
          manifest: checked.raw,
          // adapter.json's bytes as the pack gives them: the package hash Il Conto's copy has too.
          json: checked.pack.manifest,
          source: checked.pack.code,
          review: checked.pack.review.state,
          reviewers: checked.pack.review.reviewers || [],
          origin: 'catalogue',
          catalogue: from,
          added: env.now(),
          approved: { hosts: hostNames(checked.manifest), at: approved.at, manifest: checked.manifest },
        });
      } else {
        const kept = await read(RECIPES);
        kept[checked.manifest.id] = { entry: checked.entry, manifest: checked.manifest, review: null, origin: 'catalogue', catalogue: from, added: env.now(), approved };
        await write(RECIPES, kept);
      }
    }

    /** The approved manifest of an installed entry. */
    const approvedOf = (kept) => kept.approved.manifest || kept.manifest;

    /** A listed entry, by repository and id, or a refusal. */
    async function listedEntry(repoId, id) {
      const listed = await read(LISTED);
      const there = own(listed, repoId) ? listed[repoId].entries : {};
      if (!own(there, id)) throw new CatalogueError('entry_unknown', I18n.coded('error_catalogue_lists_no', { id }));
      return there[id];
    }

    /** The entry fetched again and checked against the verified index, as the person reviewed it (`version`, `sha256`). */
    async function fetchEntry(repoId, id, seen) {
      const repo = await repository(repoId);
      const entry = await listedEntry(repoId, id);
      const { packs } = await verifiedIndex(repo);
      const item = packs.find((p) => p.type === entry.pack.type && p.id === entry.pack.id);
      if (item === undefined) throw new CatalogueError('entry_unknown', I18n.coded('error_catalogue_no_longer', { id }));
      const checked = await checkedPack(repo, item);
      if (seen !== undefined && (checked.manifest.version !== seen.version || item.sha256 !== seen.sha256)) {
        throw new CatalogueError('entry_changed', I18n.coded('error_catalogue_changed', { name: entry.name }));
      }
      return { repo, item, checked };
    }

    const catalogue = {
      async repositories() {
        return Object.values(await allRepositories()).map((r) => ({
          id: r.id, name: r.name, url: r.url, keyId: r.keyId, added: r.added, official: r.official, keyChange: r.keyChange || null, broken: r.broken || null,
        }));
      },
      /** Adds a repository (its address and minisign public key): answers it. */
      async addRepository(name, url, publicKey) {
        const label = String(name || '').trim();
        if (label === '' || label.length > 80) throw new CatalogueError('repository_invalid', I18n.coded('error_catalogue_name'));
        const base = baseUrl(url);
        let key;
        try {
          key = env.minisign.readPublicKey(publicKey);
        } catch (error) {
          throw new CatalogueError('repository_invalid', error.message);
        }
        const kept = await read(REPOSITORIES);
        if (Object.values(kept).some((r) => r.url === base)) throw new CatalogueError('repository_invalid', I18n.coded('error_catalogue_already', { base }));
        const repo = { id: env.nonce(), name: label, url: base, publicKey: String(publicKey).trim(), keyId: key.keyId, added: env.now() };
        kept[repo.id] = repo;
        await write(REPOSITORIES, kept);
        return { id: repo.id, name: repo.name, url: repo.url, keyId: repo.keyId, added: repo.added, official: (await withOfficial(repo)).official };
      },
      /**
       * Adds repository `id` again with a new public key (ADR-1182 decision
       * 5): a new repository, of the same name and address, whose adapters
       * wait for approval again; the old one and its listing go. Answers it.
       */
      async readdRepository(id, publicKey) {
        const old = await repository(id);
        try {
          env.minisign.readPublicKey(publicKey);
        } catch (error) {
          throw new CatalogueError('repository_invalid', error.message);
        }
        await catalogue.removeRepository(id);
        return catalogue.addRepository(old.name, old.url, publicKey);
      },
      /**
       * Removes a repository and what it listed; what was added from it
       * stays, at its approved version. Answers the browser permissions to
       * give back: its host's, unless another repository or an adapter
       * (`bundled`, local, from a catalogue, a recipe) still reaches it.
       */
      async removeRepository(id, bundled = {}) {
        const kept = await read(REPOSITORIES);
        const host = own(kept, id) ? new URL(kept[id].url).host : null;
        delete kept[id];
        await write(REPOSITORIES, kept);
        const listed = await read(LISTED);
        delete listed[id];
        await write(LISTED, listed);
        if (host === null) return { origins: [] };
        const reached = [
          ...Object.values(kept).map((r) => new URL(r.url).host),
          ...Object.values(bundled).flatMap((a) => hostNames(a.manifest)),
          ...Object.values(await env.community.all()).flatMap((a) => a.approved.hosts),
          ...Object.values(await read(RECIPES)).flatMap((r) => hostNames(r.manifest)),
        ];
        return { origins: covered(host, reached) ? [] : [`https://${host}/*`] };
      },
      /**
       * Fetches and verifies repository `id`'s index and packs: answers what
       * it lists, the packs refused (each with why) and the installed entries
       * updated (an update asking for nothing new). An index that doesn't
       * verify changes nothing.
       */
      async refresh(id) {
        const { repo, got: { trusted, packs, feedback } } = await verifiedOrChanged(await repository(id));
        const entries = {};
        const problems = [];
        const updated = [];
        const have = await installed();
        for (const item of packs) {
          let checked;
          try {
            checked = await checkedPack(repo, item);
          } catch (error) {
            problems.push(error.message);
            continue;
          }
          const entryId = checked.manifest.id;
          if (own(entries, entryId)) {
            problems.push(`${item.type}/${item.id}: a second entry ${entryId}`);
            continue;
          }
          const icon = checked.pack.icon === undefined ? null : `data:${checked.pack.icon.media_type};base64,${checked.pack.icon.data}`;
          entries[entryId] = entryOf(repo, item, checked.pack, checked.manifest, icon);
          const kept = own(have, entryId) ? have[entryId] : undefined;
          // A local adapter of that id has no catalogue origin: no update of it.
          // Someone's repository's updates always wait for approval (ADR-1182 decision 6).
          if (repo.official && kept !== undefined && kept.catalogue !== undefined && kept.catalogue.repository === repo.id
            && compareVersions(checked.manifest.version, kept.catalogue.version) > 0
            && !isWider(widened(approvedOf(kept), checked.manifest))) {
            await keep(repo, item, checked);
            // A code adapter's new version may have lost its review: the person is told.
            const unreviewed = item.type === 'adapters' && checked.pack.review.state === 'unreviewed';
            updated.push({ id: entryId, name: checked.manifest.name, from: kept.catalogue.version, to: checked.manifest.version, unreviewed, wasReviewed: unreviewed && kept.review === 'reviewed' });
          }
        }
        const listed = await read(LISTED);
        listed[repo.id] = { checked: env.now(), trusted, feedback, entries, problems };
        await write(LISTED, listed);
        return { entries: Object.keys(entries).length, problems, updated };
      },
      /** Every repository's entries, with what is installed of each and an update waiting for approval. */
      async entries(bundled = {}) {
        const context = await clashContext();
        const { listed, repos, have } = context;
        const out = [];
        for (const [repoId, got] of Object.entries(listed)) {
          if (!own(repos, repoId)) continue;
          for (const entry of Object.values(got.entries)) {
            const kept = own(have, entry.id) ? have[entry.id] : undefined;
            const installedHere = kept !== undefined && kept.catalogue !== undefined ? kept.catalogue : null;
            // The repository as it is now (its key may have changed since it was listed).
            const view = { ...entry, repository: { ...entry.repository, keyId: repos[repoId].keyId, official: repos[repoId].official }, feedback: got.feedback || null, installed: null, waiting: null, elsewhere: null, clash: null };
            delete view.manifest;
            view.clash = await clashOf(repoId, entry.id, bundled, context);
            if (view.clash !== null && !(installedHere !== null && installedHere.repository === repoId)) {
              out.push(view);
              continue;
            }
            if (kept !== undefined) {
              if (installedHere === null || installedHere.repository !== repoId) {
                view.elsewhere = installedHere === null ? 'a local adapter' : installedHere.name;
              } else {
                view.installed = { version: installedHere.version };
                if (compareVersions(entry.version, installedHere.version) > 0) {
                  view.waiting = { version: entry.version, added: widened(approvedOf(kept), entry.manifest) };
                }
              }
            }
            out.push(view);
          }
        }
        return out.sort((a, b) => a.name.localeCompare(b.name) || a.repository.name.localeCompare(b.repository.name));
      },
      /**
       * The updates that wait for the person's approval (each asks for more
       * than the version they approved; Design C of the usability assessment
       * of 2026-11-29, ADR-1095): each entry's repository, id, name, the
       * version waiting, the one in use and what it adds, in the listing's
       * order. The popup, the side panel, the adapter's Details page and the
       * toolbar badge show them.
       */
      async waiting() {
        return (await catalogue.entries()).filter((e) => e.waiting !== null).map((e) => ({
          repository: e.repository.id,
          repository_name: e.repository.name,
          official: e.repository.official,
          id: e.id,
          name: e.name,
          version: e.waiting.version,
          installed: e.installed.version,
          added: e.waiting.added,
        }));
      },
      /**
       * What the person approves before entry `id` of repository `repoId` is
       * added or updated: everything it may reach and do, the version and
       * digest they approve, and for an update what it adds.
       */
      async review(repoId, id, bundled) {
        const entry = await listedEntry(repoId, id);
        if (own(bundled, id)) throw new CatalogueError('entry_bundled', I18n.coded('error_shipped', { id }));
        const context = await clashContext();
        const repo = context.repos[repoId];
        const kept = own(context.have, id) ? context.have[id] : undefined;
        const ours = kept !== undefined && kept.catalogue !== undefined && kept.catalogue.repository === repoId;
        const clash = ours ? null : await clashOf(repoId, id, bundled, context);
        if (clash !== null) throw clashError(id, clash);
        let update = null;
        let replaces = null;
        let keyChanged = null;
        if (kept !== undefined) {
          if (!ours) {
            replaces = kept.catalogue === undefined ? 'your local site script of that id' : `the one from ${kept.catalogue.name}`;
          } else {
            const order = compareVersions(entry.version, kept.catalogue.version);
            if (order <= 0) throw new CatalogueError('entry_installed', I18n.coded('error_catalogue_added', { name: entry.name, version: kept.catalogue.version }));
            update = { version: kept.catalogue.version, added: widened(approvedOf(kept), entry.manifest) };
            // A signed key change since the version in use was approved (ADR-1182 decision 5).
            if (kept.catalogue.keyId !== undefined && kept.catalogue.keyId !== repo.keyId) keyChanged = { from: kept.catalogue.keyId, to: repo.keyId };
          }
        }
        const view = { ...entry, repository: { ...entry.repository, keyId: repo.keyId, official: repo.official }, update, replaces, key_change: keyChanged, approve: { version: entry.version, sha256: entry.pack.sha256 } };
        delete view.manifest;
        return view;
      },
      /**
       * Adds (or updates) entry `id` of repository `repoId` once the person
       * approved it: `approved` is { version, sha256, hosts } as review
       * answered and showed them; `replace` confirms replacing an entry of
       * that id from elsewhere. Answers the id.
       */
      async install(repoId, id, approved, bundled, replace) {
        if (own(bundled, id)) throw new CatalogueError('entry_bundled', I18n.coded('error_shipped', { id }));
        if (!isObject(approved)) throw new CatalogueError('approval_missing', I18n.coded('error_catalogue_approve'));
        // A clash first: nothing of the entry is fetched.
        const context = await clashContext();
        const have = context.have;
        const kept = own(have, id) ? have[id] : undefined;
        if (!(kept !== undefined && kept.catalogue !== undefined && kept.catalogue.repository === repoId)) {
          const clash = own(context.repos, repoId) ? await clashOf(repoId, id, bundled, context) : null;
          if (clash !== null) throw clashError(id, clash);
        }
        const { repo, item, checked } = await fetchEntry(repoId, id, approved);
        const seen = Array.isArray(approved.hosts) ? approved.hosts : [];
        const unapproved = [...hostNames(checked.manifest), ...partyGrants(checked.manifest), ...knownGrants(checked.manifest)].filter((h) => !seen.includes(h));
        if (unapproved.length > 0) {
          throw new CatalogueError('approval_missing', I18n.coded('error_approve_domains', { id, domains: unapproved.join(', ') }));
        }
        if (kept !== undefined) {
          if (kept.catalogue === undefined || kept.catalogue.repository !== repoId) {
            if (replace !== true) throw new CatalogueError('entry_elsewhere', I18n.coded('error_catalogue_elsewhere', { id }));
            if (kept.source === 'recipe') await catalogue.remove(id);
            else await env.community.remove(id);
          } else if (compareVersions(checked.manifest.version, kept.catalogue.version) <= 0) {
            throw new CatalogueError('entry_installed', I18n.coded('error_catalogue_added', { name: checked.manifest.name, version: kept.catalogue.version }));
          }
        }
        await keep(repo, item, checked);
        return id;
      },
      /**
       * Where "Works for me" opens for installed entry `kept` (its
       * `catalogue` record) at its version, or null: someone's repository
       * still added whose index names a feedback address (ADR-1184). Nothing
       * is fetched.
       */
      async worksFor(kept, address = worksForMe) {
        const from = kept && kept.catalogue;
        if (!from) return null;
        const repos = await allRepositories();
        if (!own(repos, from.repository) || repos[from.repository].official) return null;
        const listed = await read(LISTED);
        const feedback = own(listed, from.repository) ? listed[from.repository].feedback : null;
        return feedback ? address(feedback, kept.manifest.id || kept.entry && kept.entry.domain, from.version) : null;
      },
      /** "Report it" of installed `kept` whose site changed (S11): its repository's feedback address, as worksFor's. */
      reportFor: (kept) => catalogue.worksFor(kept, siteChangedReport),
      /** The recipe entry of installed recipe `id`, for a run, or undefined. */
      async recipe(id) {
        const kept = await read(RECIPES);
        return own(kept, id) ? kept[id] : undefined;
      },
      async allRecipes() {
        return read(RECIPES);
      },
      async remove(id) {
        const kept = await read(RECIPES);
        delete kept[id];
        await write(RECIPES, kept);
      },
      /**
       * "Copy as a new adapter": the files of a local, unreviewed copy of
       * code adapter `id` (its folder's name, adapter.json under the copy's
       * id, named "... (copy)", at 0.1.0, adapter.js, SHA256SUMS, a README and
       * the pack's synthetic fixtures), and the copy's manifest and source.
       * The page adds `package`, the name of the package it makes of the
       * three (`<id>.ilconto-adapter`, Il Conto's ADR-0996).
       */
      async copy(repoId, id) {
        const { checked } = await fetchEntry(repoId, id);
        if (checked.pack.type !== 'adapters') throw new CatalogueError('not_an_adapter', I18n.coded('error_catalogue_copy'));
        const copied = copyId(id);
        const manifest = { ...checked.raw, id: copied, name: `${checked.manifest.name.slice(0, 73)} (copy)`, version: '0.1.0' };
        runtime.readManifest(manifest);
        const json = manifestText(manifest);
        const source = checked.pack.code;
        // sha256sum's lines, by name, as Il Conto's packages hold them.
        const sums = Packs().packageList(await env.sha256(utf8(source)), await env.sha256(utf8(json)));
        const files = {
          ...(checked.pack.fixtures || {}),
          'adapter.json': json,
          'adapter.js': source,
          SHA256SUMS: sums,
          'README.md': copyReadme(copied, manifest.name, `${checked.manifest.name} ${checked.manifest.version}`),
        };
        return { id: copied, folder: copied, package: `${copied}.ilconto-adapter`, manifest, source, files };
      },
    };
    return catalogue;
  }

  return {
    REPOSITORIES, LISTED, RECIPES, INDEX_BYTES, PACK_BYTES, CODE_BYTES, FETCH_MS, TYPES, OFFICIAL_KEYS, KEY_CHANGE,
    CatalogueError, manifestText, compareVersions, baseUrl, partyGrants, knownGrants, widened, isWider, worksForMe, siteChangedReport, stoppedReport, copyId, copyReadme,
    adapterPackProblems, recipeEntry, recipePackProblems, entryOf, createCatalogue,
  };
});
