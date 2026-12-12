# ADR-1016: The extension publishes its signed catalogue

- Status: Proposed
- Date: 2026-11-26
- Builds on Il Conto's ADR-0096 (signed data pack repositories), ADR-0665 (further repositories, each verified with its own key), ADR-0980 (real banks' and stores' adapters live in this repository) and ADR-0996 (the catalogue: pack type `adapters`, one kind of entry), and on ADR-1002 (the runner, the pin, the Details page) and ADR-1003 (the bundled adapters); stream E-1 of Il Conto's `docs/superpowers/plans/2026-11-26-sources-purchases-figures-navigation.md` (the sources design's step 3, the extension's half; S-3 is Il Conto's)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)
- Amended by ADR-1358 (2026-12-12, branch X-1): the pack carries adapter.json's exact text as
  `manifest`, the package hash as `package_sha256` and the pinned runtime API's version as
  `runtime`; the release stops unless every pack is the store zips' bundled copy (decisions 6
  and 7 below, as amended)

## Context

The sources design has Il Conto re-use the extension's adapters, never copy them (the user's
answer of 2026-11-26): the adapters stay here, and Il Conto takes them through the extension's
signed catalogue, by default (S-3, the plan's call B2). Il Conto's ADR-0996 fixed the format
(an `adapters` pack per adapter in a signed `index.json`) and its `docs/adapters/catalogue.md`
says the extension repository's CI builds and signs it; nothing did yet. The plan's call B3
asks that Il Conto run the same package the extension runs, with the digest the extension's
Details page already shows (ADR-1002, decision 15). The repository's URL and signing key wait
for the project's GitHub organisation, which the user deferred (the plan's Q2).

## Decision

1. **`scripts/build-catalogue.mjs` builds the catalogue from the bundled adapters as the
   release builds them**: the folders of `adapters/`, read as `scripts/build-adapters.mjs` reads
   them (no test extras), each manifest checked by Il Conto's pinned runtime. Into a new or
   empty folder it writes:
   - `adapters/<id>.json`, one pack per adapter (ADR-0996's fields): `adapter.json` as its
     `manifest`, `adapter.js` as its `code` with the code's SHA-256 as `sha256`, the manifest's
     `license` as `licence`, the `description` and every version's `changes` (newest first,
     English and French) from **`catalogue/adapters.json`**, the review, the maintainers, the
     `source_repository`, an `icon` (Il Conto's ADR-1282: the file the manifest's `icon`
     names) only where its entry says `"icon_origin": "own"`, the maintainers' own drawing
     (an icon without it stops the build: no institution's mark is shipped), and every other
     file of the adapter's folder
     (`harness.json`, `expected.json`, its synthetic `pages/`) as its `fixtures`, which "Copy
     as a new adapter" hands on;
   - `index.json`: each pack's `type`, `id`, `version`, `schema_version`, `path`, SHA-256 and
     size, sorted by id;
   - `index.json.minisig`: minisign's prehashed signature (BLAKE2b-512, the only kind Il Conto
     takes), trusted comment `timestamp:<seconds>\tfile:index.json\thashed`.
   The same adapters, entries, key and time give the same files.
2. **One entry per bundled adapter, or no catalogue.** An adapter without its entry in
   `catalogue/adapters.json`, an entry of no adapter, a version without its change, changes out
   of order, a fixture that isn't a UTF-8 file of the folder (a link, a binary), an icon that
   isn't `icon.png` (64 KiB at most) or `icon.svg` (32 KiB), or isn't said to be the
   maintainers' own, a pack Il Conto's schema or the extension's own checks
   (`runner/catalogue.js`'s `adapterPackProblems`) refuse, or a pack file over 4 MiB, and a
   file that doesn't read (`catalogue/adapters.json` missing, not JSON or without its `adapters`
   object; an adapter's `adapter.json` missing or not JSON; its `adapter.js` missing): the build
   lists every problem, by adapter (the entries' file once, as its own), and writes nothing; the
   other adapters are still checked. Raising an adapter's version is writing
   its change.
3. **Held to both readers.** Each pack is validated against Il Conto's
   `crates/datapacks/schema/adapters.schema.json` and checked as the extension's catalogue
   checks it; the tests hold the index to `index.schema.json`. The schemas and Il Conto's own
   synthetic pack (`crates/datapacks/tests/fixtures/adapters/example.example-bank.json`) are
   **pinned** with the runtime (`scripts/pin-ilconto.mjs`'s fixtures, held by
   `scripts/check-pin.mjs`), so a change of format in Il Conto shows up as a pin move. ajv
   (MIT, Il Conto's runtime's own validator) is a dev dependency for it, not strict (the
   schemas are Il Conto's).
4. **The review is the release's word.** `--reviewers` names the forge accounts that review
   what merges; every pack is then `reviewed` by them, as a bundled adapter ships reviewed with
   the release (ADR-1005's provenance says the same of a bundled run). Without reviewers a pack
   is `unreviewed` (a fork's own catalogue); the release job refuses to run without them.
   `--maintainers` (required) names the maintainers; `--source-repository` the repository's
   https address.
5. **Keys as minisign writes them.** The secret key is minisign's `.key` file, given in
   `ILCONTO_CATALOGUE_KEY`: unencrypted (`minisign -G -W`, minisign crate's
   `generate_unencrypted_keypair`) or scrypt-encrypted with `ILCONTO_CATALOGUE_KEY_PASSWORD`
   (empty by default, as `rsign generate -W` leaves it), its checksum and public half checked.
   `--new-key <path>` writes an unencrypted pair (`<path>.key`, mode 600, never over an
   existing one, and `<path>.pub`) for test repositories such as S-3's synthetic copy. Ed25519
   is Node's; BLAKE2b and scrypt are @noble/hashes' (already a dev dependency). **No real key is
   in the repository**: a test checks that the only secret key tracked is the fixture's,
   `tests/fixtures/catalogue/rsign-key/test.key`, made by `rsign generate -W`.
6. **The release** (`.github/workflows/release.yml`), on a tag `vX.Y.Z` that is the extension's
   version and the **highest `v*` tag** (an older tag, a patch on an older line or a re-run of an
   older tag's workflow stops before anything, so the catalogue on Pages never rolls back to
   older adapter versions): every CI check first (ci.yml, now callable), both builds zipped with
   their SHA256SUMS and the signed index on the tag's GitHub release, and the catalogue published
   as static files on the repository's **GitHub Pages**. **The release stays a draft until Pages
   serves the catalogue**: the build uploads the Pages artifact, then makes the draft; the Pages
   job deploys; only then a last job makes the release public. A failed deploy leaves a draft,
   never a public index whose packs aren't served (a full re-run replaces its own draft; a
   published release is never made again). Pages and not the release's assets: one
   address that stays from release to release, and an asset's download answers with a redirect
   to another host, which the extension's catalogue refuses (`redirect: 'error'`; Il Conto
   follows up to three public https hops). The key is a
   secret of the `release` environment (`CATALOGUE_MINISIGN_KEY`, and
   `CATALOGUE_MINISIGN_PASSWORD` when encrypted); the reviewers a repository variable
   (`CATALOGUE_REVIEWERS`), the maintainers `CATALOGUE_MAINTAINERS` or the repository's owner.
   They and the Pages URL wait for the organisation (B2): until then Il Conto's compiled-in
   default stays empty and every test uses a synthetic copy signed with a test key.
7. **The same digests** (B3): a pack's `sha256` is the SHA-256 of the bundled adapter's
   `adapter.js`, which is what its Details page shows for adapter.js; an adapter added from the
   catalogue shows that digest as matching the signed entry, and the pack's own SHA-256 as the
   signed index gives it. Its adapter.json digest differs from the bundled file's: the
   catalogue keeps the manifest inside its pack, and the Details page already says it shows it
   as JSON with two-space indents (the bundled files are kept as written).
   *Amended by ADR-1358 (2026-12-12):* the pack's `manifest` is adapter.json's text as
   written, kept as those bytes when added, so its digest is the bundled file's and the Details
   page shows it as matching the signed entry; `package_sha256` is the package hash of the two
   files (`runner/packs.js`'s `packageList`, the one the extension records of a run, Il Conto's
   ADR-1353), and `runtime` the pinned runtime API's version (`vendor/ilconto/PIN.json`). The
   release's build job checks, after zipping both builds, that every pack's code, manifest text,
   package hash and runtime are the zips' bundled copies (`scripts/check-release.mjs`).
8. **The pin moves to Il Conto's `main` at `219270fef`** with the schemas: the old pin
   (`5b3154a28`) is no longer on `main` since it was rewritten for the sign-off. The runtime
   changes in three ways (ADR-1003): an optional host callback the extension doesn't give
   (`host.network.refused`, the guard's report of a refused request's host); the
   `ilconto.receipts` schema and both of its compiled validators take **`source_notes`** (an
   array of at most 20 notes, each 1 to 500 characters, Il Conto's amendment of 2026-11-23), so
   receipt validation changed: a receipt with notes, refused before, now passes; and the
   `tranche` field's description (broker lines, ADR-0984) names `grant_id:tranche_id` for
   providers whose ids are per grant, a description only. Every bundled adapter passes as it
   was; Costco and Loblaw still leave the notes out (ADR-1004, decision 5) until they are
   changed to write them, which isn't this stream's.

## Alternatives considered

- **The release's assets as the repository:** no URL that stays (each tag its own), and the
  download redirect the extension refuses.
- **Each adapter's description and changes in its own folder:** each folder is held to exactly
  its adapter's files and pages (ADR-1003's layout checks), and those files are its fixtures; one
  file beside the adapters keeps the folders as they are.
- **The minisign tool in the release job:** a binary to install and trust in CI, and the tests
  would still need a signer; Node's Ed25519 and @noble/hashes sign as minisign does, which
  rsign verifies (checked when this was built) and the extension's and Il Conto's verifiers
  take.
- **Reviewers from each pull request's approvals** (Il Conto's `catalogue.md`): needs the forge,
  which waits for the organisation; the release's reviewers vouch for what the tag holds.
- **Reformatting the bundled adapter.json files so their digest is the catalogue's:** sixteen
  files rewritten for a digest the Details page already explains.

## Consequences

- Il Conto's S-3 builds its synthetic copy with this script and a key from `--new-key`, and
  installs the extension's Costco adapter from it (that test is S-3's).
- Il Conto's verifier is Rust (`ilconto-datapacks`), which the extension's CI doesn't build, so
  the extension's tests hold the published files to Il Conto's pinned schemas and to the
  extension's own verifier (`runner/catalogue.js`), tampered packs and index included, and
  **Il Conto's S-3 owns the automated cross-check with its own verifier**: its tests build a
  synthetic copy with this script and a `--new-key` key, refresh it whole through
  `ilconto-datapacks`' `refresh` and `PackSet`, and refuse it with a pack changed after
  signing and with the index changed after signing (Il Conto's plan, S-3's Tests). Checked by
  hand when this was built (on `main` at `219270fef`): that refresh took the catalogue built
  here and refused a pack or index changed after signing; rsign verified the signature and
  signed with a key `--new-key` made.
- A new adapter or version needs its entry; a new kind of fixture (a binary page) needs a text
  form, or the build stops.
- Revisit when the project publishes (the URL, key, reviewers and maintainers, Il Conto's
  default constants), or if reviews per version are wanted (a signed review file each).
