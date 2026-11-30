# ADR-1183: Submitting an adapter to Il Conto's catalogue: a pull request or a prepared submission, CI's checks, an AI review on the project's own runner or skipped

- Status: Proposed
- Date: 2026-11-30
- Decided with the user on 2026-11-30: Submit (approach C, "A" for adapters that prove
  themselves), and building it now, before the repository is public: "not yet, but let's
  build as it was"; the AI review on the project's own runner, skipped otherwise, is the
  operator's call in the design; the details below are the designer's call
- Builds on ADR-1003 (a bundled adapter's folder), ADR-1016 (the catalogue, the review as
  the release's word), ADR-1136, ADR-1182 and ADR-1184
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

A published adapter that works for people should be able to join the official catalogue,
after automated checks and a maintainer's review (design §6, A). The repository isn't
public yet; the user asked to build Submit anyway, its target being configuration.

## Decision

1. **The target is configuration** (`catalogue/submit.json`, built in): the repository's
   `https` address, its forge (`github`), the catalogue's address and key, and whether
   submissions are open. Until they are, "Submit to Il Conto" says "Submissions open when
   the extension's repository is public" and offers only "Save the submission" (3).
2. **With GitHub** (the person signed in, ADR-1182 decision 3, with a token that may fork
   and open pull requests): Submit forks the repository, adds the adapter as a bundled
   adapter's folder (`adapters/<name>/`: `adapter.json` under the id `ilconto.<name>`
   proposed, `adapter.js`, `harness.json`, `expected.json`, `pages/`, ADR-1003) and its
   `catalogue/adapters.json` entry with its first change, signed off, and opens a pull
   request whose description says what it reads, its domains, what needs trust and why,
   where it was published (its repository and key fingerprint) and its "Works for me"
   count (ADR-1184). The same scans as publishing run first (ADR-1182 decision 4).
3. **Without GitHub,** "Save the submission" saves the same files as a zip with the
   description, for the person to send where `submit.json` says (an issue form or an
   address). A prepared GitHub issue still needs an account, so it is not the fallback
   (open question 3 of the plan).
4. **CI on a submission** (`.github/workflows/ci.yml`, the pull request path, which already
   runs in the private repository): the adapter's synthetic tests and the conformance
   browser tests (the bundled adapters' suites pick the new folder up through
   `tests/helpers/bundled.mjs`), the guard and manifest rules, the tracked-data and
   `SYNTHETIC` token checks, `novalues::check_fixture` over every file, and a new job,
   `submission`, that lists for the reviewer what the adapter adds (hosts, writes,
   capabilities, third parties) against the repository's other adapters.
5. **The AI review** (job `ai-review`): on the project's own self-hosted runner with a
   local model, only when a maintainer labels the pull request `ai-review` (a fork's pull
   request never starts a self-hosted job by itself). It reads the diff with a fixed
   checklist (`docs/submission-review.md`: undeclared hosts, writes, secrets into outputs,
   obfuscated code, network outside `ctx`, fixtures that look real) and comments its
   findings, flagged, never approving or failing the check. Without the runner it is
   skipped with a note in the job summary. No cloud key in CI, ever.
6. **A maintainer decides.** Accepted, it merges as a bundled adapter and ships signed in
   the next catalogue (ADR-1016, `reviewed` by the release's reviewers). The person's
   published copy keeps its own id; once the official one is in their catalogue, the
   extension offers to switch as ADR-1181 decision 3 does.

## Alternatives considered

- **Submitting packs instead of folders:** the catalogue is built from folders; a pack
  would have to be unpacked by a maintainer.
- **AI review on every pull request on a hosted runner:** needs a cloud key in CI, and a
  fork's code would run near it.
- **Waiting with Submit until the repository is public:** the user chose to build it now.

## Consequences

- Submit works end to end in the private repository from a maintainer's own GitHub
  account; strangers can submit once it is public, by changing `submit.json`.
- Maintainers review folders that already pass every check bundled adapters pass.
- Revisit when the project has a GitHub organisation and OAuth app (the device flow), and
  when another forge is wanted.
