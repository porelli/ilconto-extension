# ADR-1182: Publishing: a signed folder by default, GitHub optional; the extension's own list of repositories, "Not reviewed by Il Conto" and key changes

- Status: Proposed
- Date: 2026-11-30
- Decided with the user on 2026-11-30: sharing (approach C, "B" by default), and on
  publishing "a prepared folder first, plus optional GitHub publishing for those who sign
  in": "sounds good"; the repositories living in the extension's own list is the operator's
  call in the design; the details below are the designer's call
- Builds on ADR-1016 (the catalogue's pack format, minisign keys), ADR-1002 (local
  adapters), ADR-1095 (waiting updates), ADR-1136 (`novalues`), ADR-1180 and ADR-1181, and on
  Il Conto's ADR-0096, ADR-0665 and ADR-0996 (signed repositories, each under its own key)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

The design's "Publish" (§6, B): anyone publishes their adapter to their own signed
repository, others add it and see where it comes from and "Not reviewed by Il Conto". The
anti-goals: real data in a repository, and a stranger's adapter looking official.

## Decision

1. **Setting up, once** (the adapters page, "Publish your adapters"): the person picks an
   **id prefix** (letters and digits, not `ilconto`, `local` or `copy`) and a name shown as
   the repository's (any name; nothing else about them is asked or published), and a
   **passphrase**. The extension makes a minisign key pair (Ed25519, ADR-1016's format), and
   keeps the secret key scrypt-encrypted under the passphrase in `storage.local`
   (`ilconto.publishing`); the passphrase is never stored. "Export the key" saves the
   encrypted `.key` and the `.pub`; "Import a key" takes them back (another browser, a new
   profile). A forgotten passphrase means a new key (5).
2. **By default, a signed folder.** "Publish" packs the person's adapters they chose (each
   with its synthetic site and `expected.json`) as the catalogue's packs (ADR-1016
   decision 1: `adapters/<id>.json`, `index.json`, `index.json.minisig`), every pack
   `unreviewed`, with the person's name as maintainer, and saves it as a zip. The page
   guides the upload: anywhere that serves files over `https` with no sign-in (a static
   site, a Git forge's raw files, a file host), then shows the address and the public key
   to give others. A local folder is only where the files are prepared, never a source
   others add (`file:` and `http:` addresses are refused).
3. **Optionally, GitHub.** The person may sign in to GitHub in the extension (a
   fine-grained token for one repository of theirs with contents read and write, pasted, or
   the device flow once the project has an OAuth app: open question 2 of the plan); the
   token is kept encrypted under the same passphrase, used only to commit the pack files
   to that repository's default branch, and "Forget GitHub" deletes it (and links to
   revoke it on GitHub). Others add the repository's raw `https` address. The extension's
   guard allows `api.github.com` only for that, from the publishing page, never in a run.
4. **Scans before anything leaves.** Every file of every pack passes
   `novalues::check_fixture` (ADR-1136) with the person's `seen` values kept from the
   adapter's last check run, the canary list of the extension's tests, and a scan of the
   synthetic pages for any text also seen on the person's live page during the build or the
   last run (a real value that slipped in). A finding stops the publish, names the file and
   the rule, and opens the file for the person to fix or rebuild.
5. **Key changes.** A new key (forgotten passphrase, a rotation) signs a statement
   `key-change.json` with the old key when there is one (old and new public keys, the
   time), published beside the index. Without it, a repository whose index no longer
   verifies with the key a person added says "This repository's key changed or its files
   were altered: nothing from it is used", and offers to re-add it with a new key, which
   then counts as a new repository whose adapters wait for approval again.
6. **Adding someone's repository** is the catalogue's (ADR-1016's reader, `runner/catalogue.js`,
   the extension's own list per browser): an `https` address and a minisign public key.
   Every adapter from a repository other than Il Conto's own catalogue shows, in the
   catalogue, the adapters page, its Details page and its approval: the repository's name
   and address, **"Not reviewed by Il Conto"**, and its key's fingerprint. Every install
   and every update needs the person's approval (ADR-1095), even one that adds nothing.
   A repository's adapter can never take a bundled or catalogue id, nor one another
   repository the person added already uses (a clash is shown and nothing is added).
   A signed key change (5) shows at the next update's approval as "This repository changed
   its key", with both fingerprints.
7. **Il Conto's server-side list and remote browser are out of scope** (ADR-0665's
   admin-only list stays as it is).

## Alternatives considered

- **GitHub as the default:** needs an account and a sign-in; the user chose the folder.
- **A key without a passphrase:** anyone with the profile could sign as the person.
- **A local folder as a source:** it would only ever work on the person's own machine and
  invites `file:` reads of the profile.
- **Labels only on install:** "Not reviewed by Il Conto" must show wherever the adapter is
  named, or a stranger's adapter looks official afterwards (the anti-goal).

## Consequences

- Sharing needs no account and no server of the project; trust in a repository is each
  person's, which the labels say.
- A lost passphrase without an export loses the key; others then see a key change.
- Revisit when Il Conto's own browsers should read these repositories too.

## As built (milestone 2, 2026-12-01; the designer's calls)

- **Il Conto's formats (its task I-4, main `042f0be5c`).** Three optional fields, so what
  is published passes both readers: an `adapters` or `site-recipes` pack's `repairs`
  (`{id, version, repository?}`, ADR-1181 decision 4; a code adapter's repair has an id of
  its own), a `site-recipes` pack's `fixtures` (a published recipe's synthetic site, checked
  as an `adapters` pack's), and the index's `feedback` (ADR-1184). The pin moved there and
  holds `site-recipes.schema.json` too.
- **What is published.** The person's own local adapters that carry a synthetic site (built
  or repaired with the household's AI): a code adapter as `adapters/<prefix>.<site>.json`
  (its id's first part replaced by the prefix, its manifest's `maintainer.name` the
  person's name, the pack's `maintainers` the prefix, a forge-account-like word as Il
  Conto's schema asks), a recipe as `site-recipes/<domain>.json` (Il Conto's recipe packs
  are by bank domain; the country asked when its manifest names none, the account kinds its
  recipe's). An adapter added by hand without its synthetic site, or one from a
  repository, can't be published, and the page says why. `changes` are kept per published
  id: the same version keeps them, a new one adds "what changed" (or "Version X."), an older
  one is refused. The packs and index are written by `runner/packs.js`, which
  `scripts/build-catalogue.mjs` now writes its packs and index with too.
- **The key.** minisign's own encrypted secret key file (`runner/keys.js`): Web Crypto's
  Ed25519, @noble/hashes' scrypt and BLAKE2b, with opslimit 2^21 and memlimit 2^27 written
  in the file (scrypt N=2^16, r=8, p=1, 64 MiB) instead of minisign's 1 GiB, which a page
  can't spare; minisign, rsign and the release's builder read it with its passphrase. A
  passphrase has 8 characters at least. Reserved prefixes: `ilconto`, `local`, `copy`,
  `recipe` (the extension's recipe entries' ids) and `example` (Il Conto's examples').
- **The scans** run in the publishing page with Il Conto's pinned `checkFixture` over each
  pack's synthetic site (`pages/*`, `harness.json`, `expected.json`; the code and recipe
  name the page's own labels, as ADR-1180's as-built notes say) against the adapter's
  `seen`, which its build now keeps with it in this browser's storage (what the masks
  replaced on the live page and what its check run read, at most 5000 values of 200
  characters, the site's own name aside), and a token rule: the page's stored token, the
  headers the harness says were sent, a JSON value under a secret's key (`token`,
  `authorization`, `session`, `password`, `api_key`, `cookie`, `csrf`, ...), a bearer token
  or a JWT must hold `SYNTHETIC`. A finding names the adapter, the file and the rule, and
  shows the file. In the tests, the canaries are what `seen` holds.
- **Il Conto's own catalogue** is the repository whose public key is among `OFFICIAL_KEYS`
  in `runner/catalogue.js`, none until the project publishes (ADR-1016 decision 6); every
  other is someone's. Its updates that ask for nothing new still replace the approved ones
  on refresh, and a signature that fails there leaves its listing (its key changes with a
  release, never by a statement). The labels read "Not reviewed by Il Conto: from
  <name> (<address>), key <key id>" (a catalogue adapter added before this keeps no key id:
  the label then ends "key ."). Clashes: an id a bundled adapter, Il Conto's catalogue or a
  repository added earlier lists, or an adapter of the person's (local, or from another
  repository still added) holds; a repository removed leaves its adapters to be replaced,
  once confirmed. A broken repository's listing is dropped and comes back once its files
  verify again; "Add it again with a new key" removes it and adds a new one of its name and
  address.
- **`key-change.json`**: `{schema_version: 1, old, new, at}` (the public keys' base64
  lines), signed by the old key as `key-change.json.minisig`, at most 4 KiB, made when the
  person gives the old passphrase with the new one and published with every index from
  then on. The reader follows it only when the old key in it is the one the person added and
  the new key signs the index; otherwise the repository is broken.
- **GitHub (decision 3).** A fine-grained token for one repository with Contents read and
  write, pasted with the repository's `owner/name` (the user's decision of 2026-11-30), is
  checked (`GET /repos/{repo}`: it may push; the default branch), then kept as AES-256-GCM
  under a key scrypt makes of the passphrase (the signing key's parameters, a salt of its
  own); the passphrase must open the signing key first, so it is the same one. "Publish to
  GitHub" makes the same files as the zip and commits them in one commit on the default
  branch through the Git data API (the branch's commit, a blob per file, a tree over the
  last one, a commit, the branch moved without force), from the publishing page only
  (`runner/github.js`); the address others add becomes the branch's raw files
  (`raw.githubusercontent.com`, no redirect for a public repository), the feedback address
  its issues unless one is set. The browser's leave to reach `api.github.com` is asked at
  sign-in and given back by "Forget GitHub", which deletes the token and links to GitHub's
  fine-grained tokens page to revoke it. "Never in a run": no adapter may name
  `api.github.com` as a host or a third party (`runner/guard.js`'s `RESERVED_HOSTS`, held
  when it is added, by the catalogue and at each run's start), and a run already blocks
  every request of the extension's own pages outside a tab. The tests use a stand-in of the
  API on 127.0.0.1 (`tests/helpers/github.mjs`; in the browsers the tests' proxy answers
  it), never GitHub.
- **Amended in milestone 3 (2026-12-02):** `expected.json`'s file digests (`files[].sha256`,
  what the synthetic run saved, which the harness computes) are left out of the scan:
  `check_fixture` reads a 64-character digest as a token, so an adapter whose run saves a
  file could never be published. Only the digests are; the rest of the file is scanned as
  before. CI's `submission` job leaves them out the same way (ADR-1183).
  **Amended 2026-12-02:** Il Conto's `check_fixture` leaves them out itself since
  ba698f0ae (its ADR-1136 amendment: a lowercase 64-hex `sha256` of an entry of
  `expected.json`'s top-level `files`, refused anywhere else), so the extension's own
  skip is gone from publishing and the `submission` job; both pass their files to the
  pinned check as they are.
