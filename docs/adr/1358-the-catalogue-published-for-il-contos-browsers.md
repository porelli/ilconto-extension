# ADR-1358: The catalogue published for Il Conto's browsers (pointer)

- Status: Proposed
- Date: 2026-12-12
- Amends ADR-1016 (the pack's manifest as text, `package_sha256`, `runtime`; the key's
  handling; the release's same-bytes check)
- The decision is Il Conto's ADR-1357, with its design
  (`docs/superpowers/specs/2026-12-12-adapter-catalogue-design.md`) and plan
  (`docs/superpowers/plans/2026-12-12-adapter-catalogue.md`, branches X-1 and X-2 here)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

Il Conto's remote browser and in-app browser can run only adapters an instance holds, and the
real ones live here (ADR-0980). ADR-1016 built the signed catalogue and its release workflow,
which has never run. The user (2026-12-12): this extension keeps bundling its code adapters in
each store release and never runs code it downloads; the catalogue is for Il Conto's browsers.

## Decision (what changes here, once ADR-1357 is accepted)

1. **Nothing changes in how the extension gets code**: bundled in each store release, as
   before; only recipes download (ADR-1003, ADR-1016).
2. **The catalogue is the release's**: built by `release.yml` from the tag's commit, and the
   release stops unless every pack's `code`, manifest text and package hash equal the bundled
   copies in `dist/chrome` and `dist/firefox`.
3. **The pack carries `adapter.json`'s text** (not a re-serialised object), the package hash
   `packageOf` computes as `package_sha256`, and the pinned Il Conto runtime's API version as
   `runtime` (from `vendor/ilconto/PIN.json`).
4. **The key**: `CATALOGUE_MINISIGN_KEY`, an unencrypted Ed25519 minisign key in the `release`
   environment (with a required reviewer), checked against the committed
   `catalogue/minisign.pub` and deleted after signing, as the merchants repository's ADR-0009
   does; no password secret. Its public half is compiled into Il Conto.
5. **Published** on this repository's GitHub Pages, the address compiled into Il Conto.

## Amendment of 2026-12-12: the key and Pages, as built (X-2)

The user decided (2026-12-12): the repository is published as `porelli/ilconto-extension`, its
GitHub Pages the catalogue's address; the catalogue is published at the release tag, without
waiting for the stores' reviews; a required reviewer's approval in the `release` environment
comes before signing.

1. **The public key** is committed as `catalogue/minisign.pub`. Until the operator commits the
   real one it is a placeholder marked `PLACEHOLDER`: the release's `newest` job stops on it
   before CI runs or anyone is asked to approve, and `scripts/build-catalogue.mjs` and
   `scripts/verify-catalogue.mjs` refuse it.
2. **The key is made** with `minisign -G -E -W` (Ed25519, no password: minisign 2 makes SLH-DSA
   keys without `-E`, which neither this repository nor Il Conto reads), or
   `node scripts/build-catalogue.mjs --new-key`. The script signs in minisign's classic
   prehashed Ed25519 format (`ED`, BLAKE2b-512 of `index.json`), the only one Il Conto's
   verifier takes. Its command line takes no password (`ILCONTO_CATALOGUE_KEY_PASSWORD` is
   gone): an rsign `-W` key (scrypt over the empty password) still reads, a key with a
   password is refused, saying so.
3. **Signing**: only `release.yml`'s `build` job reads the secret, in the `release`
   environment, which must have a required reviewer (README, "Publishing the catalogue"). It
   stops at once when the secret is missing; writes it to a mode-600 file under
   `$RUNNER_TEMP`, handed to the script as `ILCONTO_CATALOGUE_KEY_FILE`; refuses it unless it is
   `catalogue/minisign.pub`'s secret half (`--check-key`, then `--public-key` on the build);
   deletes the file in an `if: always()` step after signing; then verifies the catalogue with
   the public key alone, twice: the repository's own reader (`scripts/verify-catalogue.mjs`:
   the signature by `runner/minisign.js`, prehashed, the index and packs against Il Conto's
   pinned schemas, their sizes, SHA-256s, code digests and package hashes, and
   `runner/catalogue.js`'s checks) and `minisign -V -H`. CI installs minisign so the tests run
   the same check on a throwaway key.
4. **Deploy**: the `deploy` job runs `actions/deploy-pages` in the `github-pages` environment
   (which must allow the `v*` tags), the only job with `pages: write` and `id-token: write`; the
   release is made public only after it. The address is
   `https://porelli.github.io/ilconto-extension/` (`index.json`, `index.json.minisig`,
   `adapters/<id>.json`).
5. Every action is pinned to a full commit SHA, each checked against its tag with
   `git ls-remote` (2026-12-12).

Il Conto's `DEFAULT_CATALOGUE_URL` and `DEFAULT_CATALOGUE_KEY` are filled in once the key exists
(Il Conto's plan, C-6).

## Consequences

- A release is what both the stores and Il Conto's instances run, byte for byte.
- An Il Conto runtime major needs a pin move and a release here before upgraded instances take
  new versions.
