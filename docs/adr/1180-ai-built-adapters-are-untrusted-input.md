# ADR-1180: AI-built adapters are untrusted input: the same guard and approvals, a recipe where it can read the site

- Status: Proposed
- Date: 2026-11-30
- Decided with the user on 2026-11-30: AI support in the extension to build and repair
  adapters, and sharing them, approach C
  (`docs/superpowers/specs/2026-11-30-ai-adapters-and-sharing-design.md`, §3 to §5 and §7);
  the details below are the designer's call
- Builds on ADR-1002 (the runner, the guard, local adapters as user scripts, decisions 3, 6,
  7 and 15), ADR-1095 (waiting updates, the Details page) and Il Conto's ADR-0600 and
  ADR-0980 (recipes as the no-code subset), ADR-1135 (the model call through the person's
  Il Conto) and ADR-1136 (the masked outline)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

The design's anti-goals: an AI-built adapter that can do more than a hand-written one
(reach undeclared hosts, write, read secrets into outputs, run before approval), real data
reaching a model, and the extension needing AI at all. A model's answer can be wrong, and a
page can inject instructions into what the model reads; everything it returns has to be
treated as a stranger's file.

## Decision

1. **AI is off until the person turns it on** (the adapters page, "Build and repair adapters
   with your Il Conto's AI"), and only offered once the extension is connected to an Il
   Conto. Turning it on connects again for the `adapters:build` scope (ADR-1135). Off, no
   AI button shows anywhere; every run, export and update works as before. Runs never call a
   model.
2. **Where it starts.** "This site has no adapter: build one" in the side panel's "On this
   site" (ADR-1002 decision 28) on a signed-in page with no adapter; "Repair this adapter"
   on a run that ended `site_changed` or failed as a changed site (ADR-1181). Both open a
   build page of their own (`runner/build.html`) beside the site's tab.
3. **What it sends.** The build page asks what the person wants ("my card's transactions",
   "my orders"), then reads, in the site's tab, the DOM, the site's own API answers and the
   requests seen since the panel opened (the runner's existing capture, ADR-1002 decision 2),
   masks them with Il Conto's pinned `shape` module (ADR-1136) and checks them with
   `novalues` before sending, showing "What goes to your Il Conto's AI" (the masked text, in
   full, foldable) and the engine it will use. A refusal says which part held a value and
   stops; nothing is sent.
4. **The model's answer is parsed, never trusted.** A draft's `adapter.json` is checked by
   Il Conto's pinned runtime as any local adapter's (ADR-1002 decision 6); then the
   extension refuses: hosts outside the site's registrable domains and the hosts the
   session saw; any write (`writes`, `known_page_writes`) the person didn't name in the
   description; a `page_script` or `capture_header` without its reason; storage keys and
   third parties not seen in the session; a bundled id or another adapter's id (ADR-1181);
   a file over the local adapter limit. Its `adapter.js` is never evaluated outside the
   runner's SES compartment, and never before the check run (5).
5. **The check before saving**, on the person's live page, once: the draft runs under the
   guard as a local adapter does (user script world, realm `ctx`), read-only, with the
   writes it declares blocked too, nothing sent to Il Conto, with `since` set to the
   recent window of ADR-1185. The build page shows the counts it read, its rows for the
   person only, the format's checks (receipts add up, dates parse, no card numbers, no
   secrets: the runtime's output checks), and every host it reached or was blocked from.
   What it read becomes `seen` for `novalues` (ADR-1136). A failure goes back to the model
   as a masked note (counts, field names, the guard's codes, never values), within the
   build's 12 steps (ADR-1135). The draft also runs on **its own synthetic site** through
   Il Conto's pinned harness, and must give its `expected.json` exactly; its fixtures pass
   `novalues::check_fixture` against `seen`.
6. **Review and approval as for any local adapter** (ADR-1002 decision 7, ADR-1095 decision
   1): the manifest in plain words (domains and what each is for, what it reads and sends,
   what needs trust with the model's reason beside it), the code folded, the check's
   results. "Approve and add" keeps it as a local adapter, review state `local`, with its
   origin `ai` (shown "Built with your Il Conto's AI, not reviewed") and its synthetic site
   and `expected.json` kept with it. A draft the person leaves is dropped when the build
   page closes.
7. **A recipe where it can read the site.** The build asks for a recipe first. The model
   may answer a code adapter only with one of a closed list of reasons: `post_reads` (the
   data comes only from POST reads, such as GraphQL), `header` (a captured header is
   needed), `page_script`, `pdf` (the data is in PDFs), `format_gap` (named: the recipe
   format can't express it). A code adapter whose reason the session's shapes don't bear out
   (no POST read seen, no header the page sent) is refused as a note, and the model tries a
   recipe. The approval page says which it is and why.

## Alternatives considered

- **Trusting the model's manifest:** a page's injected text could then widen an adapter's
  hosts; checking it against what the session saw keeps the model to the site.
- **Code adapters only:** simpler for the model, harder to review; recipes are data, read
  in full on the approval page.
- **Running the draft on the live page without the synthetic site:** the next person, and
  the catalogue's review, would have no test that runs anywhere.

## Consequences

- An AI-built adapter is exactly a local adapter: no capability, path or approval of its
  own. A prompt injection can at most make the model propose something the checks or the
  person refuse.
- Building costs the person one check run on their live page per step that produced a
  draft; ADR-1185 keeps that small.
- Revisit if the reasons list (7) refuses sites a recipe truly can't read, or if a format
  change lets recipes read POSTs.

## As built (milestone 1, 2026-12-01; the designer's calls)

- **What a draft's fixtures are held to.** `checkFixture` gets the draft's synthetic site
  only (`pages/*`, `harness.json`, `expected.json`): a recipe or `adapter.js` has to name
  the page's own labels and paths, so it isn't held to them. Il Conto's server checks the
  same files. `seen` is what the masks replaced and what the check run read, without two
  kinds of value that aren't the person's data: the fields the format or the adapter
  itself gives (`institution_name`, `source`, `kind`, `status` and the like,
  `runner/draft.js` `WORDS_OF_THE_FORMAT`), and the **site's own name** (`siteName`: a
  value whose first six letters or digits are in one of the build's hosts, so "Example
  Bank" on bank.example). Il Conto's first-six-characters rule would otherwise refuse
  every file of every synthetic site, whose addresses all hold that name.
- **A declared write passes** only when the session saw the page send it (a POST read,
  such as GraphQL), or the person's description names its path. In the check run every
  declared write is blocked except GraphQL reads, which Il Conto's runtime holds to
  queries.
- **The synthetic-site run.** A recipe runs in the realm with every request answered from
  the draft's pages, without a tab. A code draft runs as a user script in a copy of the
  person's tab, its requests answered the same way. A synthetic site has no page to run
  code in, so `page_script` calls are refused there.
- **Every step is sent by the person** ("Send step N"), after its shape is shown in full.
- **A note's digits are sent as 9s** (counts as shapes), so a note can't carry a value
  even if the server's rules change.
