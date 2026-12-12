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

## As built (milestone 3, 2026-12-01; the designer's calls)

- **The target** (`catalogue/submit.json`, copied into both builds as it is): `open`, `forge`
  (`github`), `repository` (its `https://github.com/<owner>/<name>` address), `catalogue`
  (`address`, `key`: Il Conto's own catalogue) and `send_to` (an https address or a
  `mailto:`, where a saved submission goes). As committed it is closed, with nothing set.
  Open needs the repository; a value that doesn't read (http, a user in an address, a key
  that isn't one) is not set, and a file that doesn't read is closed, so a broken file never
  sends anywhere. A test build sets its own (`buildTestExtension({ submit })`).
- **Where it shows:** a "Submit to Il Conto" section of the publishing page
  (`runner/submit.js`), listing the person's own adapters: each published code adapter with
  "Submit <name>", the others with why not ("isn't published yet", "is a recipe", "isn't
  yours"). **Recipes aren't submitted yet:** a bundled adapter's folder holds code
  (ADR-1003), and the extension bundles no recipe; publishing shares them. Bundling recipes
  is its own decision.
- **The folder:** `adapters/<name>/` with `adapter.json` (its id `ilconto.<name>`, `<name>`
  the published id's part after the prefix, the person may change it; the licence
  AGPL-3.0-or-later, the bundled adapters'; `maintainer.name` the repository's name),
  `adapter.js` (its SPDX line first), `harness.json`, `expected.json` and `pages/` as the
  build kept them. The entry is `{description, changes: [{version, summary}]}` in English,
  with French when the person gives it (the repository's own tests ask for both: a
  maintainer adds French otherwise). The description for the maintainers (the pull
  request's, `SUBMISSION.md` in a saved one) is in English, the project's language for
  reviews: what it reads, its institutions, domains, third parties, writes, what needs trust
  and why (the build's reasons), why code, where it was published (address, published id,
  key id), the feedback address with "counted by the maintainer", and what it repairs. An
  id the bundled adapters or the repository already have is refused.
- **Scans:** publishing's, on the adapter as it is now (`publishing.findings`), so a file
  changed since it was published is held to them too; a finding stops it with nothing
  saved or sent, shown as publishing shows it.
- **Saved:** a zip `ilconto-submission-<name>-<version>.zip` of the folder,
  `catalogue/adapters-entry.json` and `SUBMISSION.md`.
- **The pull request** (open, signed in to GitHub, the person ticking that they may submit
  it under its licence, the Developer Certificate of Origin): the kept GitHub token
  (ADR-1182 decision 3, opened with the passphrase) must reach the repository; when it may
  push there (a maintainer, the private repository's case) the branch is made there, else
  on the person's fork (`POST /forks`, then looked for once a second until GitHub made
  it, 30 times). The branch `submit/<name>-<version>` (`-2`, `-3`... when taken) holds
  one commit on the default branch's head, the folder, `catalogue/adapters.json` with
  the entry added in order, and both browsers' manifests granting its hosts (each
  `https://<host>/*` after what they grant: a bundled adapter runs only on hosts its build
  is granted, and the repository's tests hold the lists to the bundled adapters'), signed off as `<repository's name> <id+login@users.noreply.github.com>`
  (GitHub's no-reply address of the token's account; nothing else of the person is asked).
  A token GitHub refuses, or that can't see the repository, is said with what to do.
- **What was submitted** is kept per adapter in `ilconto.submissions` (`{id, name, version,
  at, pull, saved}`), shown on its line, for when the official one arrives (decision 6).
- **CI on a submission (decision 4).** A submitted adapter is every folder of `adapters/` no
  stream of `tests/helpers/bundled.mjs` lists (the four streams that ported the bundled
  adapters); a maintainer moves it to a stream when it merges, or leaves it there. Its
  suites (`tests/adapters-submitted.test.mjs`, `tests/browser/bundled-submitted.e2e.mjs`, a
  harness of their own) run it as the others are run: its manifest under `ilconto.<folder>`
  and the extension's licence, its synthetic run giving its `expected.json` (Il Conto's
  harness's result, outputs and files), only declared hosts and writes, every page served
  by its site, tokens marked SYNTHETIC; the tree, tracked-data, manifest-hosts and coverage
  checks hold it as any bundled adapter (its `adapter.js` at 100% of lines, which a
  maintainer may need more synthetic pages for). The `submission` job (pull requests,
  `scripts/submission.mjs`) lists, in the job's summary, what each new folder adds against
  the other adapters (each host said new when no other reaches it, writes, capabilities
  with how many others have them, third parties) and passes every file through Il Conto's
  pinned `check_fixture` with no `seen` and the token rule: a finding in the synthetic site
  fails the job; one in `adapter.js` or `adapter.json` is listed for the reviewer only (code
  names labels and paths; the bundled adapters' own code would fail it); `expected.json`'s
  file digests are left out (they read as tokens and are the run's own). It also says
  whether the AI review was asked for.
- **The AI review (decision 5)** is its own workflow, `.github/workflows/ai-review.yml`, on
  `pull_request_target` labelled: the base branch's workflow, script and checklist, with a
  token that may comment, never the pull request's code (its commits are fetched as data
  and diffed; nothing is installed or run). It runs only for the `ai-review` label and when
  the repository's variable `AI_REVIEW_RUNNER` is `true`, on a self-hosted runner labelled
  `ilconto-ai-review` (`.github/actionlint.yaml` names it), asking the model at
  `AI_REVIEW_URL` (`AI_REVIEW_MODEL`) through the OpenAI-compatible chat completions API that
  local servers speak; the script refuses any address not on the runner (127.0.0.1, ::1,
  localhost) and sends no key. It comments the flags by checklist item
  (`docs/submission-review.md`), "flags only, a maintainer decides", and a model that fails
  or answers nothing readable is said in the comment; the job never fails for what it says.
  Labelled without the runner set up, a job on a hosted runner writes the note "AI review:
  skipped" in its summary; unlabelled, the `submission` job's summary says how to ask.
- **After acceptance (decision 6).** Il Conto's own catalogue is the one Submit's target
  names (`catalogue.key`), besides the release's `OFFICIAL_KEYS` (the catalogue key since 2026-12-12): the background
  reads it from the build's `catalogue/submit.json`, so a repository someone else publishes
  can never pass for it. Once Il Conto's version of what the person submitted (the
  submission's proposed id) is in their build as a bundled adapter, or they added it from
  Il Conto's catalogue, "On this site" in the panel says "Il Conto's own <name> arrived
  (<version>), accepted from your submission: switch to it, or keep your copy?", AI on or
  off, and runs ADR-1181 decision 3's flow: its check on the person's page (recent window
  only), "Switch to Il Conto's" first when it passed, the copy's files saved as a zip and
  the copy removed on the switch; kept, it isn't asked again for that version. While Il
  Conto's catalogue only lists it, the panel says so and opens the catalogue page, where it
  is added (approved) as any install: an install is the person's approval, never done for
  them.
