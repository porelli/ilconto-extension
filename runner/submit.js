// Il Conto extension: "Submit to Il Conto", a published adapter offered to
// the extension's own catalogue (ADR-1183 decisions 1 to 3).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a submission goes is configuration, built in (`catalogue/submit.json`):
// the extension's repository (its https address on its forge, GitHub), Il
// Conto's catalogue (its address and key), where a saved submission is sent,
// and whether submissions are open. Until they are (the repository isn't
// public yet), "Submit to Il Conto" says they open when it is, and offers
// only "Save the submission".
//
// A submission is the adapter as a bundled adapter's folder (ADR-1003):
// `adapters/<name>/` with adapter.json under the proposed id
// `ilconto.<name>` (the extension's licence, the person's name as its
// maintainer), adapter.js (its licence's first line), harness.json,
// expected.json and its synthetic site in pages/; with its entry in
// `catalogue/adapters.json` (its description and first change), and a
// description for the maintainers: what it reads, its domains, what needs
// trust and why, where it was published (the address and key) and where
// people said it works for them (ADR-1184: the maintainer counts, never the
// extension), and the browsers' manifests granting its hosts (a bundled
// adapter runs only where its build may reach). The same scans as
// publishing run first (ADR-1182 decision 4).
// Only the person's own published code adapters are submitted: a bundled
// adapter's folder holds code, and the extension bundles no recipe.
//
// With GitHub (the token kept by publishing, ADR-1182 decision 3, which must
// reach the extension's repository): a branch on the repository itself when
// the token may push there (a maintainer), else on the person's fork of it,
// one commit signed off with GitHub's no-reply address of the token's
// account, and a pull request. Without it, or while submissions are closed,
// "Save the submission" gives the same files and the description as a zip,
// for the person to send where the configuration says.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoSubmit = api;
})(globalThis, (I18n) => {
  'use strict';

  /** The configuration's place in the build, and where the person's submissions are kept. */
  const CONFIG = 'catalogue/submit.json';
  const KEY = 'ilconto.submissions';
  /** The person's own adapters (runner/community.js's KEY) and publishing (runner/publishing.js's). */
  const ADAPTERS = 'ilconto.adapters';
  const PUBLISHING = 'ilconto.publishing';
  /** Where the catalogue's entries are, in the extension's repository (scripts/build-catalogue.mjs's ENTRIES). */
  const ENTRIES = 'catalogue/adapters.json';
  /** The bundled adapters' licence, which a submission is offered under. */
  const LICENCE = 'AGPL-3.0-or-later';
  const SPDX = `// SPDX-License-Identifier: ${LICENCE}\n`;
  /** A bundled adapter's folder name (its id is `ilconto.<name>`). */
  const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
  /** A forge repository's address: GitHub's, the only forge for now. */
  const GITHUB = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})\/?$/;
  /** The files of a synthetic site (runner/community.js keeps them with the adapter). */
  const SITE = (path) => path.startsWith('pages/') || path === 'harness.json' || path === 'expected.json';

  const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const fail = (code, word, params) => I18n.fail(code, word, params);
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const https = (v) => {
    try {
      const url = new URL(v);
      return url.protocol === 'https:' && url.username === '' && url.password === '';
    } catch {
      return false;
    }
  };

  /**
   * The configuration as read (`json`, the file's value), checked: `{ open,
   * forge, repository (owner/name, or null), url, catalogue: {address, key},
   * sendTo }`. Open needs the repository; anything else wrong reads as
   * closed with nothing set, so a broken file never sends anywhere.
   */
  function configOf(json) {
    const closed = { open: false, forge: 'github', repository: null, url: null, catalogue: { address: null, key: null }, sendTo: null };
    if (json === null || typeof json !== 'object') return closed;
    const match = typeof json.repository === 'string' ? GITHUB.exec(json.repository.trim()) : null;
    const cat = json.catalogue !== null && typeof json.catalogue === 'object' ? json.catalogue : {};
    const key = text(cat.key);
    const out = {
      open: json.open === true && match !== null && (json.forge === undefined || json.forge === 'github'),
      forge: 'github',
      repository: match ? match[1] : null,
      url: match ? `https://github.com/${match[1]}` : null,
      catalogue: { address: https(cat.address) ? cat.address : null, key: /^[A-Za-z0-9+/]{40,}={0,2}$/.test(key) ? key : null },
      sendTo: typeof json.send_to === 'string' && (https(json.send_to) || /^mailto:[^\s@]+@[^\s@]+$/.test(json.send_to)) ? json.send_to : null,
    };
    return out;
  }

  /** The folder name proposed for published id `id` (its part after the prefix), or the person's `chosen` one, checked. */
  function nameOf(id, chosen) {
    const said = text(chosen);
    if (said !== '') {
      if (!NAME.test(said)) throw fail('name_invalid', 'error_submit_name', { name: said });
      return said;
    }
    const site = String(id).includes('.') ? String(id).slice(String(id).indexOf('.') + 1) : String(id);
    return site.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'adapter';
  }

  /** A manifest's hosts as `host — purpose` lines. */
  const hostLines = (manifest) => (manifest.hosts || []).map((h) => (typeof h === 'string' ? `\`${h}\`` : `\`${h.host}\`: ${h.purpose}`));

  /**
   * What the maintainers read first (the pull request's description, or
   * SUBMISSION.md in a saved one): in English, the project's language for
   * reviews.
   */
  function describe({ manifest, name, record, kept, published }) {
    const caps = manifest.capabilities || {};
    const reasons = Array.isArray(record.reasons) ? record.reasons : [];
    const why = (capability) => {
      const r = reasons.find((x) => x && x.capability === capability);
      return r && r.reason ? `: ${r.reason}` : ': (no reason given)';
    };
    const trust = ['page_script', 'capture_header', 'read_cookie'].filter((c) => caps[c]).map((c) => `\`${c}\`${why(c)}`);
    const reads = ['read_storage', 'download', 'pdf', 'navigate'].filter((c) => caps[c]).map((c) => `\`${c}\``);
    const list = (items, none) => (items.length === 0 ? ` ${none}` : `\n${items.map((i) => `  - ${i}`).join('\n')}`);
    const lines = [
      `## ${manifest.name} (\`ilconto.${name}\` ${manifest.version})`,
      '',
      text(record.summary) || manifest.name,
      '',
      `- **What it reads:** ${(manifest.outputs || []).join(', ')}`,
      `- **Its institutions:** ${(manifest.institutions || []).map((i) => `${i.name} (\`${i.domain}\`)`).join(', ')}`,
      `- **The domains it may reach:**${list(hostLines(manifest), 'none')}`,
      `- **Third parties it needs:**${list((manifest.third_parties || []).map((t) => `\`${t.domain}\`: ${t.purpose}`), 'none')}`,
      `- **What it sends (writes):**${list((manifest.writes || []).map((w) => `${w.method} \`${w.url}\`${w.graphql ? ' (GraphQL queries)' : ''}`), 'nothing')}`,
      `- **What needs trust, and why:**${list(trust, 'nothing')}`,
      `- **Other capabilities:** ${reads.length === 0 ? 'none' : reads.join(', ')}`,
      `- **Why code, not a recipe:** ${text(record.code_reason) || 'not said'}`,
      `- **Published at:** ${kept.address || '(no address said)'}, as \`${published}\`, key ${kept.keyId}`,
      `- **Works for me:** ${kept.feedback ? `${kept.feedback} (counted by the maintainer: the extension counts nothing)` : 'no feedback address'}`,
      ...(record.repairs ? [`- **It repairs:** \`${record.repairs.id}\` ${record.repairs.version}`] : []),
      '',
      `Built with Il Conto's AI and checked by the extension; its synthetic site is \`adapters/${name}/pages/\` with \`harness.json\` and \`expected.json\`. Submitted under ${LICENCE}, signed off (the Developer Certificate of Origin).`,
      '',
    ];
    return lines.join('\n');
  }

  /**
   * The submission's files (text by path, as in the extension's
   * repository): the folder and the catalogue entry, from the person's
   * adapter `record`, their publishing `kept`, and what they said (`said`:
   * name, description and first change in English, French when they can).
   */
  function filesOf({ record, kept, published, said, runtime }) {
    const name = nameOf(published, said.name);
    const id = `ilconto.${name}`;
    const raw = JSON.parse(record.json);
    const manifest = { ...raw, id, license: LICENCE, maintainer: { ...(raw.maintainer || {}), name: kept.name } };
    try {
      runtime.readManifest(manifest);
    } catch (error) {
      throw fail('manifest_invalid', 'error_publish_manifest', { name: raw.name, why: error.message });
    }
    const source = String(record.source).startsWith(SPDX) ? String(record.source) : `${SPDX}${record.source}`;
    const folder = {
      [`adapters/${name}/adapter.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
      [`adapters/${name}/adapter.js`]: source,
    };
    for (const [path, content] of Object.entries(record.site || {}).filter(([p]) => SITE(p)).sort(([a], [b]) => (a < b ? -1 : 1))) folder[`adapters/${name}/${path}`] = content;
    const both = (en, fr) => ({ en, ...(text(fr) === '' ? {} : { fr: text(fr) }) });
    const description = text(said.description) || text(record.summary) || manifest.name;
    const change = text(said.change) || `First version, submitted from ${kept.name}'s repository.`;
    const entry = { description: both(description.slice(0, 500), said.descriptionFr), changes: [{ version: manifest.version, summary: both(change.slice(0, 500), said.changeFr) }] };
    return { name, id, manifest, folder, entry, description: describe({ manifest, name, record, kept, published }) };
  }

  /** `entries` (catalogue/adapters.json's text) with `id`'s entry added, its ids in order, as the file is written. */
  function withEntry(entries, id, entry) {
    const file = JSON.parse(entries);
    if (!file || typeof file.adapters !== 'object' || file.adapters === null) throw fail('answer_invalid', 'error_github_answer');
    if (own(file.adapters, id)) throw fail('id_taken', 'error_submit_taken', { id });
    const adapters = Object.fromEntries([...Object.entries(file.adapters), [id, entry]].sort(([a], [b]) => (a < b ? -1 : 1)));
    return `${JSON.stringify({ ...file, adapters }, null, 2)}\n`;
  }

  /** The browsers' manifests in the extension's repository, and where each lists the hosts it may reach. */
  const MANIFESTS = { 'manifests/chrome.json': 'host_permissions', 'manifests/firefox.json': 'permissions' };

  /**
   * Manifest `text` granting `hosts` too (each as `https://<host>/*`, after
   * what it grants), as the file is written: a bundled adapter runs only on
   * hosts its build is granted (the repository's tests hold the two lists
   * to the bundled adapters' hosts).
   */
  function withHosts(text, field, hosts) {
    const manifest = JSON.parse(text);
    const list = Array.isArray(manifest[field]) ? manifest[field] : null;
    if (list === null) throw fail('answer_invalid', 'error_github_answer');
    const added = hosts.map((h) => `https://${h}/*`).filter((p) => !list.includes(p));
    return `${JSON.stringify({ ...manifest, [field]: [...list, ...added] }, null, 2)}\n`;
  }

  /**
   * Submitting over `env`: { api (storage), config() (a promise of the
   * configuration's value), publishing (runner/publishing.js's, for its
   * scans), runtime (Il Conto's pinned, readManifest), keys (unseal), github
   * (runner/github.js's createGitHub), bundled() (a promise of the bundled
   * adapters by id), now() }.
   */
  function createSubmit(env) {
    const get = async (key, empty) => (await env.api.storage.local.get(key))[key] || empty;
    const config = async () => configOf(await env.config());

    /** The adapter `id` of the person's, published, that can be submitted: its record, publishing and published id; or the refusal. */
    async function submittable(id) {
      const kept = await get(PUBLISHING, null);
      if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
      const mine = await get(ADAPTERS, {});
      if (!own(mine, id)) throw fail('adapter_unknown', 'error_no_adapter');
      const record = mine[id];
      const why = whyNot(record, kept, id);
      if (why !== null) throw fail('not_submittable', why, { name: record.manifest.name });
      return { record, kept, published: env.publishing.publishedId(id, kept.prefix) };
    }

    /** Why `record` can't be submitted (its words' key), or null. */
    function whyNot(record, kept, id) {
      if (record.origin === 'catalogue') return 'error_publish_not_yours';
      if (record.entry) return 'error_submit_recipe';
      const published = env.publishing.publishedId(id, kept.prefix);
      if (!own(kept.published || {}, published)) return 'error_submit_unpublished';
      return null;
    }

    /** The submission of `id` once its scans pass: `{ findings }` or `{ submission }`. */
    async function prepare(id, said = {}) {
      const { record, kept, published } = await submittable(id);
      const findings = await env.publishing.findings(id);
      if (findings.length > 0) return { findings };
      const made = filesOf({ record, kept, published, said, runtime: env.runtime });
      if (own(await env.bundled(), made.id)) throw fail('id_taken', 'error_submit_taken', { id: made.id });
      return { submission: { ...made, files: { ...made.folder } } };
    }

    async function remember(id, made, pull, saved) {
      const all = await get(KEY, {});
      // What was done of this version before stays said: its pull request, its zip.
      const before = own(all, id) && all[id].version === made.manifest.version ? all[id] : { pull: null, saved: false };
      all[id] = { id: made.id, name: made.name, version: made.manifest.version, at: env.now(), pull: pull || before.pull, saved: saved || before.saved };
      await env.api.storage.local.set({ [KEY]: all });
      return all[id];
    }

    return {
      /** What the page shows: the configuration, and each of the person's adapters with whether it can be submitted and what was. */
      async state() {
        const cfg = await config();
        const kept = await get(PUBLISHING, null);
        const mine = await get(ADAPTERS, {});
        const done = await get(KEY, {});
        const adapters = kept === null ? [] : Object.entries(mine).filter(([, r]) => r.origin !== 'catalogue').map(([id, r]) => ({
          id,
          name: r.manifest.name,
          version: r.manifest.version,
          as: nameOf(env.publishing.publishedId(id, kept.prefix)),
          why: whyNot(r, kept, id),
          submitted: own(done, id) ? done[id] : null,
        })).sort((a, b) => a.name.localeCompare(b.name));
        return { config: cfg, adapters };
      },
      /** "Save the submission": its files with the description (SUBMISSION.md) and the entry beside them, for a zip; or the scans' findings. */
      async save({ id, said = {} }) {
        const got = await prepare(id, said);
        if (got.findings) return got;
        const s = got.submission;
        const files = { ...s.files, 'catalogue/adapters-entry.json': `${JSON.stringify({ [s.id]: s.entry }, null, 2)}\n`, 'SUBMISSION.md': s.description };
        await remember(id, s, null, true);
        return { files, name: s.name, id: s.id, version: s.manifest.version, sendTo: (await config()).sendTo };
      },
      /**
       * "Open a pull request" (decision 2): with submissions open and the
       * GitHub token, opened with `passphrase`. Answers `{ pull: {url,
       * number}, branch, repository }` or `{ findings }` with nothing sent.
       */
      async pullRequest({ id, said = {}, passphrase }) {
        const cfg = await config();
        if (!cfg.open) throw fail('submit_closed', 'submit_closed');
        if (said.certify !== true) throw fail('not_certified', 'error_submit_certify');
        const kept = await get(PUBLISHING, null);
        if (kept === null) throw fail('publishing_unset', 'error_publish_unset');
        if (!kept.github) throw fail('not_signed_in', 'error_github_unset');
        const got = await prepare(id, said);
        if (got.findings) return got;
        let token;
        try {
          token = await env.keys.unseal(kept.github.token, passphrase);
        } catch {
          throw fail('passphrase_wrong', 'error_publish_passphrase');
        }
        const s = got.submission;
        const upstream = cfg.repository;
        let about;
        try {
          about = await env.github.about(token, upstream);
        } catch (error) {
          if (error.code === 'denied') throw fail('denied', 'error_submit_no_reach', { repo: upstream });
          throw error;
        }
        const user = await env.github.user(token);
        const base = await env.github.head(token, upstream, about.branch);
        if ((await env.github.text(token, upstream, about.branch, `adapters/${s.name}/adapter.json`)) !== null) throw fail('id_taken', 'error_submit_taken', { id: s.id });
        const entries = await env.github.text(token, upstream, about.branch, ENTRIES);
        if (entries === null) throw fail('answer_invalid', 'error_github_answer');
        const files = { ...s.files, [ENTRIES]: withEntry(entries, s.id, s.entry) };
        const hosts = (s.manifest.hosts || []).map((h) => (typeof h === 'string' ? h : h.host));
        for (const [file, field] of Object.entries(MANIFESTS)) {
          const text = await env.github.text(token, upstream, about.branch, file);
          if (text === null) throw fail('answer_invalid', 'error_github_answer');
          files[file] = withHosts(text, field, hosts);
        }
        const target = about.push ? upstream : await env.github.fork(token, upstream);
        const message = `feat(adapters): Add ${s.manifest.name} (${s.id} ${s.manifest.version})\n\nSubmitted from ${kept.name}'s repository with the extension's\n"Submit to Il Conto" (ADR-1183).\n\nSigned-off-by: ${kept.name} <${user.noreply}>\n`;
        const made = await env.github.branch(token, target, base, files, message, `submit/${s.name}-${s.manifest.version}`);
        const head = target === upstream ? made.branch : `${target.split('/')[0]}:${made.branch}`;
        const pull = await env.github.pull(token, upstream, { title: `Submit ${s.manifest.name} (${s.id} ${s.manifest.version})`, body: s.description, head, base: about.branch });
        await remember(id, s, pull, false);
        return { pull, branch: made.branch, repository: target, files };
      },
    };
  }

  return { CONFIG, KEY, ENTRIES, MANIFESTS, LICENCE, SPDX, NAME, configOf, nameOf, describe, filesOf, withEntry, withHosts, createSubmit };
});
