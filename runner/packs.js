// Il Conto extension: a signed repository's packs and index, as the
// catalogue's (ADR-1016 decision 1, Il Conto's ADR-0996), shared by the
// release's catalogue (scripts/build-catalogue.mjs) and the person's own
// published repository (runner/publishing.js, ADR-1182 decision 2).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// - `adapters/<id>.json`: a code adapter (adapter.json's exact text as
//   `manifest`, adapter.js as `code` with its SHA-256, the package hash
//   both give as `package_sha256`, and the adapter runtime API it was
//   tested against as `runtime`: Il Conto's ADR-1357), its licence, description,
//   review, changes per version, maintainers, source repository, icon,
//   synthetic fixtures and, for a published repair, the adapter it repairs;
// - `site-recipes/<domain>.json`: a recipe, as Il Conto's catalogue lists
//   banks' recipes (its ADR-0665), with its synthetic site as fixtures;
// - `index.json`: each pack's type, id, version, schema_version, path,
//   SHA-256 and size, sorted by type and id, and the repository's
//   `feedback` address when it names one (ADR-1184).
// Every file is JSON with two-space indents and a last line end, so the
// same packs give the same bytes. Digests are given (Node's are
// synchronous, a browser's not).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPacks = api;
})(globalThis, () => {
  'use strict';

  /** A pack's or the index's file text. */
  const packText = (value) => `${JSON.stringify(value, null, 2)}\n`;

  /** A pack's place in its repository. */
  const pathOf = (pack) => `${pack.type}/${pack.id}.json`;

  /**
   * An adapter package's file list (Il Conto's ADR-1353, as ADR-1357 defines
   * it for every runner): `sha256sum adapter.js adapter.json`'s two lines, of
   * the files' SHA-256s (lower-case hex) over their UTF-8 bytes. Its own
   * SHA-256 is the package hash: the catalogue's `package_sha256`, and the
   * one the extension records of an adapter that brought data.
   */
  const packageList = (codeSha256, manifestSha256) => `${codeSha256}  adapter.js\n${manifestSha256}  adapter.json\n`;

  /**
   * An `adapters` pack: `manifest` is adapter.json's text, as written (its
   * id and version the pack's), `code` adapter.js and `sha256` its digest,
   * `packageSha256` the package hash of the two (packageList's SHA-256)
   * and `runtime` the adapter runtime API's version it was tested against.
   */
  function adapterPack({ manifest, code, sha256, packageSha256, runtime, description, review, changes, maintainers, sourceRepository = '', icon, fixtures, repairs }) {
    const about = JSON.parse(manifest);
    return {
      schema_version: 1,
      type: 'adapters',
      id: about.id,
      version: about.version,
      licence: about.license,
      manifest,
      code,
      sha256,
      package_sha256: packageSha256,
      runtime,
      description,
      review,
      changes,
      maintainers,
      ...(sourceRepository ? { source_repository: sourceRepository } : {}),
      ...(icon === undefined ? {} : { icon }),
      ...(fixtures === undefined ? {} : { fixtures }),
      ...(repairs === undefined || repairs === null ? {} : { repairs }),
    };
  }

  /** The account kinds Il Conto's site-recipes packs name. */
  const ACCOUNT_KINDS = ['chequing', 'savings', 'credit-card', 'investment'];

  /**
   * A `site-recipes` pack of a recipe `entry` (the catalogue's recipe entry,
   * runner/catalogue.js's recipeEntry: domain, bank, recipe text): its
   * domains and safe actions the recipe's, its account kinds the recipe's
   * kinds Il Conto lists.
   */
  function recipePack({ entry, description, country, maintainers, sourceRepository = '', fixtures, repairs }) {
    const recipe = JSON.parse(entry.recipe);
    return {
      schema_version: 1,
      type: 'site-recipes',
      id: entry.domain,
      version: entry.bank.version,
      licence: entry.bank.licence,
      bank: entry.bank.name,
      description,
      country,
      account_kinds: ACCOUNT_KINDS.filter((k) => Object.prototype.hasOwnProperty.call(recipe.kinds || {}, k)),
      domains: recipe.domains,
      ...(Array.isArray(recipe.safe_actions) && recipe.safe_actions.length > 0 ? { safe_actions: recipe.safe_actions } : {}),
      maintainers,
      ...(sourceRepository ? { source_repository: sourceRepository } : {}),
      recipe,
      ...(fixtures === undefined ? {} : { fixtures }),
      ...(repairs === undefined || repairs === null ? {} : { repairs }),
    };
  }

  /**
   * The index of `made` ([{pack, sha256, size, remoteBrowser}], each pack's
   * file's digest and length, and an adapters entry's `remote_browser` note
   * if it has one, Il Conto's ADR-1369: beside the pack, never in it),
   * sorted by type and id; `feedback` its https address, if any.
   */
  function indexOf(made, feedback = null) {
    const sorted = [...made].sort((a, b) => (a.pack.type === b.pack.type ? (a.pack.id < b.pack.id ? -1 : 1) : a.pack.type < b.pack.type ? -1 : 1));
    return {
      schema_version: 1,
      packs: sorted.map(({ pack, sha256, size, remoteBrowser }) => ({
        type: pack.type, id: pack.id, version: pack.version, schema_version: pack.schema_version, path: pathOf(pack), sha256, size,
        ...(remoteBrowser ? { remote_browser: remoteBrowser } : {}),
      })),
      ...(feedback ? { feedback } : {}),
    };
  }

  return { ACCOUNT_KINDS, packText, pathOf, packageList, adapterPack, recipePack, indexOf };
});
