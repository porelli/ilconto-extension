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
