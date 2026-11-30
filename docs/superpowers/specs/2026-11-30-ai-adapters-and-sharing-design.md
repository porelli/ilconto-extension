# AI-built adapters in the extension, and sharing them

Status: approved in conversation by the user, 2026-11-30, as approach C
(brainstormed with the operator). For the builder: plan from this. Calls
marked *operator's call* are proposals the user didn't decide. Change
them if you see better, and say so.

## Why

The user, verbatim: "another feature that we might want to add is AI
support to the browser extension so it can build/fix adapters". Asked
what prompted it: "nothing happened, I'm thinking how other people will be
able to use and extended the browser extension". On sharing: "share as
well". On the approaches: "C".

So the aim is that **people with banks and stores nobody has written an
adapter for** can add one themselves, without being developers. They can
repair one that broke when a site changed, and **share** it, so the next
person with that bank doesn't start from scratch. The extension becomes
extensible by its users, not only by the project.

## What exists (build on it)

- **Il Conto's remote browser already has an AI path:**
  - ADR-0293, ADR-0500 and ADR-0630: the AI reads a pruned **page
    outline** (structure, no id-like values) and proposes extraction
    rules. A rule is kept only if, applied to the same page, it reads the
    rows the model extracted.
  - ADR-0600: a successful run becomes a **recipe**, a closed JSON
    format, structure only, refused by `novalues` if anything leaks.
  - ADR-0491 and ADR-0655: drafts are stored, reviewed and installed as
    plugins waiting for approval, with repair versions.
  - ADR-0645: AI-learned statement templates.
- **ADR-0980:** recipes are the no-code subset of code adapters. Real
  banks' adapters live in the extension's repository.
- **The extension** runs bundled and community adapters under its guard
  (ADR-1002: declared hosts, reads only, declared writes only, secrets
  never in outputs). It also publishes a **signed catalogue** (ADR-1016,
  on Il Conto's ADR-0096 and ADR-0996), and Il Conto supports **further
  repositories, each verified with its own key** (ADR-0665, ADR-0996).
- **Its test harnesses** run adapters on synthetic sites (`pages/`,
  `site.json`, canaries, `expected.json`). Every bundled adapter ships
  with one.
- **A model for "the outline"** in practice: on 2026-11-29 the operator
  masked live pages and API answers by hand (digits → 9, words → aaaa,
  class names kept) to write the Amazon (six stores) and AliExpress
  adapters. That masked structure was enough to build them and their
  synthetic sites.

## Goals

1. **Build:** on a bank's or store's page, from the side panel, "This
   site has no adapter: build one". The result is an adapter for that
   site that the person reviews and approves.
2. **Repair:** after a run ends `site_changed` (or fails as a changed
   site), "Repair this adapter". The result is a new version of it, to
   review and approve like any update.
3. **Share, two levels (approach C):**
   - **Publish:** anyone publishes their adapter to **their own signed
     repository**. Others add that repository and see its adapters
     labelled with where they come from and "not reviewed by Il Conto".
   - **Submit:** a published adapter can be **submitted to the official
     catalogue**, where automated checks and a maintainer's review decide.
     Accepted, it ships signed in the next catalogue.
4. **Privacy holds throughout:** no real value (amounts, names, account
   numbers, dates of the person's activity, tokens) ever reaches a model,
   a repository or a submission.
5. **No AI needed:** the extension works fully without AI. AI is off until
   the person turns it on.

## Non-goals

- **AI is never involved in running.** It builds and repairs adapters;
  runs never call a model.
- **No new AI provider in the extension:** no API keys stored in the
  extension.
- **No automatic publishing or submitting.** Each step is the person's.
- **No telemetry,** including for "proven" adapters (see 6).

## Anti-goals (a failure even if it works)

- **Real data reaches a model,** a repository or the official catalogue,
  in any form: a value in an outline, a fixture copied from a live page, a
  log line.
- **An AI-built adapter can do more than a hand-written one:** reach
  undeclared hosts, write, read secrets into outputs, or run before
  approval.
- **A shared adapter from a stranger looks like an official one.**
- **The AI is needed to use the extension.**
- **Building or repairing trips a site's robot checks** because it reads
  too much.

## The approach (chosen by the user: C)

Considered:
- **A. Submit to the official catalogue only, reviewed by maintainers.**
  The safest, but everything waits on review.
- **B. Everyone publishes to their own repository; others opt in.** It
  scales with no gatekeeper, but trust is each user's call.
- **C. Both (chosen).** B by default; A as the path for adapters that
  prove themselves.

## The design

### 1. The model call goes through the person's own Il Conto

*Operator's call:* the extension is already connected to an Il Conto
server, so it asks that server's **AI router** (the receipts' and the
remote browser's), through a new endpoint for "build or repair an
adapter". The model is whatever the household's admin set up, a local
one included. It's off unless the router has a model and the person turns
the feature on in the extension. The server enforces the outline's
limits again, and refuses an outline with values.

### 2. What the model sees: the masked outline

The extension builds, in the run's tab, only from the person's signed-in
page:
- the DOM outline (ADR-0630's rules: tags, word-like classes, structure,
  attribute names; values masked);
- the **site's own API answers** seen during the session, as shapes: keys,
  types, array lengths, and strings masked (digits → 9, letters → a,
  keeping known label words such as "Total", "Order #", "Visa ****"),
  never values;
- the requests the page made: host, path pattern, method, header
  **names** (never values), and GraphQL or RPC operation names;
- the person's description of what they want ("my card's
  transactions", "my orders"), and, for a repair, the old adapter and its
  failure.

A `novalues` check (the recipe's, extended to JS-adapter outlines) runs
in the extension and again on the server. Anything that looks like a
value (digits beyond masks, emails, names from the profile, the
canaries) stops the request.

### 3. What the model produces: an adapter, a manifest and a synthetic site

- **The adapter:** a code adapter (`adapter.js` and `adapter.json`, in
  the runtime's API, under the same SES realm and guard). For sites a
  recipe can read, a **recipe** (the no-code subset), which is safer to
  review.
- **The synthetic site:** fake pages and answers built **from the masked
  shapes** (made-up names, amounts and ids), plus `expected.json`. Every
  shared adapter then has a test that runs anywhere, and the official
  catalogue's review can run it.
- **The manifest** declares hosts, writes and capabilities. The model must
  justify each `page_script` or `capture_header`, which shows as "needs
  trust" at approval.

### 4. The check before saving

The extension runs the draft **on the person's live page**, under the
guard, once, read-only, with nothing sent to Il Conto, and shows:
- what it would import: counts, plus the rows on screen for the person
  only (never sent to the model);
- whether its outputs pass the format's checks (receipts add up, dates
  parse, no card numbers, no secrets);
- every host it reached or was blocked from.

If the run fails, the failure (as a masked shape, never values) goes
back to the model for another attempt, within a step limit (ADR-0630's
pattern). It also runs on its own synthetic site, which must pass.

**Site checks:** a robot check, rate limit or "busy" answer during
building or the check **stops** the session, as runs do. Building makes
as few requests as it can: it learns from what the page already loaded
and asks for at most one page or answer more per step, paced, and its
check run reads only a recent window (`since` a few weeks back), never the
whole history. (The operator tripped AliExpress's slider on 2026-11-29 by
re-reading a whole history several times while debugging.)

### 5. Review and approval

The person sees:
- the manifest in plain words (hosts and what for, what it reads, what
  needs trust);
- the code, folded;
- the check's results.

They approve it as a **local adapter** (the existing community-adapter
path, `userScripts`). Repairs arrive as a new version in "Waiting
updates" (ADR-1095), with a diff.

### 6. Sharing

- **Publish (B):**
  - "Publish" packs the adapter, its synthetic site and `expected.json`
    into the person's **own repository**: a folder or a GitHub repository
    they control, the extension guiding the first setup. It's signed with
    a **key the extension makes for them**, kept in the extension's
    storage with a passphrase, exportable.
  - Before publishing, the same `novalues` and canary scans run over every
    file, plus a scan of the synthetic pages for anything also seen on the
    person's live page (a real value that slipped in).
  - Others add the repository by URL and key (ADR-0665's further
    repositories). Its adapters show the repository's name and **"Not
    reviewed by Il Conto"**, and every install and update needs approval.
- **Submit (A):** from a published adapter, "Submit to Il Conto" opens a
  pull request on the extension's repository (or a prepared issue, if the
  person has no GitHub account), with the adapter, its synthetic site
  and a description. CI runs:
  - the adapter's synthetic tests and the conformance browser tests;
  - the guard and manifest rules;
  - the no-values scans;
  - an AI review of the code (flagged, never deciding).

  A maintainer approves. It then joins the bundled adapters, or the
  catalogue, signed.
- **"Works for me"** (*operator's call*, instead of counting runs, which
  would be telemetry): an optional button on an adapter from a repository.
  It opens a prefilled note (a GitHub issue or reaction) on that
  repository, with the adapter's version and nothing else. Authors and
  maintainers read those when judging a submission.

### 7. Security

- AI-built and shared adapters run under exactly the same guard and
  approvals as hand-written community adapters. No new capability.
- The model's output is **untrusted input**: the extension parses and
  validates the manifest, refuses undeclared capabilities, and never runs
  code before approval.
- A repository's key change, or an adapter gaining hosts or capabilities
  in an update, shows as such at approval.

## Decisions after the builder check

**The user's:**
- **Building Submit now, before the repository is public.** The user,
  2026-11-30, on making the extension public: "not yet, but let's build
  as it was". Build all of it, Submit included, now. Submit's target (the
  extension's repository, catalogue and key) is configuration. Until the
  repository is public, the Submit button explains that submissions open
  when it is, and the CI checks run on the PR path in the private
  repository.
- **Publishing:** the user, on "a prepared folder first, plus optional
  GitHub publishing for those who sign in": "sounds good".
  - **By default,** "Publish" prepares a signed folder (the catalogue's
    pack format) and guides the person to upload it anywhere that serves
    files over https, with no sign-in. Others add it by its https URL and
    key.
  - **Optionally,** for those who sign in to GitHub in the extension,
    one-click publishing to a repository of theirs, with the token kept
    in the extension's storage under the same passphrase as the signing
    key, and revocable.
  - A local folder is only where the files are prepared, never a source
    others add.

**The operator's (from the check):**
- **Repairing a bundled or catalogue adapter** makes a local adapter
  under a new id (`local.<site>`) that takes the original's site while
  the person keeps it. A local adapter never takes a bundled id
  (ADR-1002 decision 6). It's offered back as a fix: Submit, or Publish.
  When the original's official update arrives, the extension asks which
  to keep, defaulting to the official one if its check passes.
- **A repair of someone else's published adapter** is published under the
  person's own repository and id, noting the original, never under the
  other's id.
- **Shared adapters live in the extension's own list of repositories**
  (`runner/catalogue.js`, per browser, open to anyone), with the "Not
  reviewed by Il Conto" labels and key-change warnings there. Il Conto's
  server-side list (ADR-0665, admin-only) and its remote browser are out
  of scope for this design.
- **Who may use it:** any household member, since only masked data is
  sent. It's a new router feature (not `BankPageHelp`), with a household
  setting, set by an admin, for whether a cloud model may serve it. The
  extension's connection gets a new token scope, and existing connections
  re-connect to gain it.
- **The CI's AI review** runs on the project's own runner and model when
  available, and is skipped (with a note) otherwise. It never needs a
  cloud key in CI.

## What's left to the builder

- The endpoint's shape on Il Conto and its limits (outline size, steps,
  tokens), and how the router's model and consent are chosen. Reuse
  ADR-0500 and ADR-0630.
- Recipe or code adapter per site: the rules for preferring a recipe.
- The masking rules' exact word list per language, and the extended
  `novalues`.
- The repository layout for publishing (reuse the catalogue's pack
  format), and key storage and export.
- The submission CI and its review checklist.
- ADRs for the new decisions, and the order of work: build and repair
  first, then publish, then submit.

## Where it went

- **Il Conto's part** (the AI router's feature and endpoint, its limits, the household's
  cloud setting, the connection's new scope, the masked outline's one implementation):
  Il Conto's `docs/superpowers/specs/2026-11-30-ai-adapters-design.md`, its ADR-1135 and
  ADR-1136.
- **The extension's decisions:** ADR-1137 (AI-built adapters as untrusted input, a recipe
  where it can read the site), ADR-1138 (repairs and their ids), ADR-1139 (publishing, the
  extension's list of repositories), ADR-1140 (Submit), ADR-1141 ("Works for me") and
  ADR-1142 (site-check etiquette), in `docs/adr/`.
- **The plan:** Il Conto's `docs/superpowers/plans/2026-11-30-ai-adapters.md` (three
  milestones: build and repair, publish, submit), pointed to by
  `docs/superpowers/plans/2026-11-30-ai-adapters.md` here.
