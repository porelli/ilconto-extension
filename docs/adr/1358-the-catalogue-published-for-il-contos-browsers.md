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

## Consequences

- A release is what both the stores and Il Conto's instances run, byte for byte.
- An Il Conto runtime major needs a pin move and a release here before upgraded instances take
  new versions.
