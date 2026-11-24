# ADR-1003: The extension's adapters, ported

- Status: Proposed
- Date: 2026-11-24
- Builds on ADR-1002 (the runner in the extension) and Il Conto's ADR-0987 (the adapter
  package, manifest and runtime); streams X-3a, X-3b and X-3c of Il Conto's
  `docs/superpowers/plans/2026-11-23-equity-adapters.md` (calls 7, 13 and 14, design
  Decisions 2 and 7), the equity design's mapping of the RSU providers
  (`docs/superpowers/specs/2026-11-23-equity-grants-design.md`) and Q-3's and Q-4's formats
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)
- This record holds X-3c's part (Wealthsimple, Morgan Stanley at Work, Fidelity
  NetBenefits); X-3a and X-3b add theirs
- **X-3c is not done.** Its first part (this branch) ports Wealthsimple only. Morgan Stanley,
  Fidelity, the grants output, the equity rows and call 7's confirmation wait for the Il Conto
  change and the new pin described under "Not done here". Until they land, the stream stays
  open, and so does Q-3's merge gate (call 7)

## Context

The extension's 14 bank and broker exporters are content scripts (`content/<site>.js`) that
call the site's own APIs with the page's session and write CSV files from the side panel.
The design's Decision 7 ports them to Il Conto's adapter format, so the same code runs under
the same guards in the extension and in Il Conto's browsers (ADR-1002 for the extension's
runner). X-3c takes Wealthsimple, Morgan Stanley at Work and Fidelity NetBenefits, the last two
with RSU grants as an output (Q-4's grants rows), and confirms call 7's investment header.

The runtime is Il Conto's, pinned in `vendor/ilconto/` at `eq/a-3` `5a54ff58c` (ADR-1002,
decision 1).

## Decision

1. **A bundled adapter is a folder `adapters/<id>/`**: `adapter.json` (its manifest, checked by
   the pinned runtime at build time, `scripts/build-adapters.mjs`), `adapter.js`, and
   `fixtures/`: synthetic pages in Il Conto's `site.json` format (the format of Il Conto's
   example site, `adapters/harness/src/site.ts`: routes by method, URL and JSON-pointer
   matches on the body, a bearer the route needs), `harness.json` (the start page, the
   headers the page's own code sends, `since`, the clock), `expected.json` and
   `canaries.json` (the synthetic names and tokens). Ids are `ilconto.<site>`, licence
   AGPL-3.0-or-later (real banks' adapters are the extension's, never Il Conto's, ADR-0980).
2. **Tested twice, on the same fixtures.** `tests/adapters.test.mjs` runs each adapter with the
   pinned runtime in Node (`tests/helpers/adapter-harness.mjs`: the runtime's guards and
   lockdown, the adapter compiled as the build wraps it, in the realm's scope,
   `runner/scope.js`), compares `expected.json`, checks every request against the manifest,
   that no token reaches an output, a log or the progress, and that every fixture file is a
   page the site serves with every token marked `SYNTHETIC`; then each adapter's own cases
   (signed out, the site changed, an account failing alone, errors). The coverage gate holds
   `adapters/*/adapter.js` at 100% of lines, as the runner's. `tests/browser/adapters.e2e.mjs`
   runs each in Chromium and Firefox on the same pages, served at the adapter's own hosts by
   the tests' proxy (`state.hosts`: only for the suite, nothing leaves the machine), and
   expects the same `expected.json`; page code that reaches an undeclared host and POSTs to
   an undeclared path during the run is blocked (neither reaches the site), listed in the
   notice, and the blocked write fails the run.
3. **The existing content scripts stay** beside their ported adapters until the runner's
   "Save files" writes an adapter's outputs (X-5): the person still exports CSV files from
   the panel every day, and nothing else writes them yet. X-5 deletes each content script
   (and its background capture) once its adapter's files replace it.
4. **Wealthsimple** (`ilconto.wealthsimple`): host `my.wealthsimple.com`; one write, its
   GraphQL endpoint, queries only; `capture_header` for `authorization` and
   `x-ws-identity-id` from that host (flagged "needs trust"), since the app no longer keeps
   its token in storage (the content script's own note, and the spike's). The content
   script's fallbacks that read every storage key (a legacy token, the identity from a key's
   name) are not ported: they would need `page_script`. Outputs: the open accounts
   (`chequing`, `savings`, `investment` by their id's prefix, as the content script labels
   them; named by the person's nickname, else by that kind's word, "Savings" or "TFSA", never
   by the API's enum such as `CASH_SAVINGS`), the feed's posted items and cash cashback as `transactions` (the same canonical ids,
   amounts, descriptions; `status` `posted`; the date as Wealthsimple gives it; source the
   adapter's id, institution Wealthsimple), and each cash account's balance today as
   `balances`, which replaces the content script's invented `BALANCE_ADJUSTMENT` row: Il
   Conto's reconciliation shows the gap the feed leaves, as the equity design asks for
   Fidelity's cash. `ctx.since` replaces the panel's per-account range. A card or a balance
   that can't be read (an error, or an answer without an amount) fails its account only
   (`partial`, with the reason), so a missing balance never hides the gap silently; a 401 or
   403 ends the run `signed_out`. The leak check holds every value of the headers it
   captures (the token and the identity) out of everything the run gives, and the holder,
   account ids and payees out of its logs, progress and reasons, as Il Conto's harness does.
5. **Call 7 is not confirmed yet.** The plan asks for the header to be confirmed against the
   ported Fidelity and Morgan Stanley adapters before Q-3 merges, and neither is ported
   here, so no adapter on this branch yields investment or grants rows. What this branch
   holds is the precondition only: the content scripts' header (`content/common.js`,
   `INVESTMENT_CSV_HEADERS`, 18 columns: `registered_type` after the institution,
   `withholding` and `balance` before the currency, `tranche_id` last) is the one Il Conto's
   `ilconto.extension.investments` recognises since Q-3's `dfaa4125c` (both copies), and the
   grants file's header is Q-4's (`docs/imports/grants-csv.md`). `tests/investment-csv.test.mjs`
   holds both. The confirmation itself is X-3c's second part: each ported adapter's investment
   and grants outputs, written as X-5's "Save files" writes them, read back with these
   headers and checked row by row against Q-3's importer fixture
   (`crates/importers/tests/fixtures/csv/ilconto-extension-equity.csv` on `eq/q-3`). Q-3 may
   still merge as designed, as the plan allows, and X-3c then corrects it.
6. **How Fidelity's and Morgan Stanley's rows become records** (for their ports): exactly as
   the equity design's agreed mapping has it (`docs/superpowers/specs/2026-11-23-equity-grants-design.md`,
   "How the extension maps the providers"), which Q-3's importer tests read back
   (`crates/importers/tests/csv_equity.rs` on `eq/q-3`). Where the content scripts differ
   (Fidelity's treats the core money-market fund as cash: its dividends as interest, its
   reinvestments and the switch between sweep funds as no movement), the
   ports follow the design, not the content script:
   - a **vest** is `transfer_in` of the gross units at the fair market value, with its
     `tranche_id` (Q-3's `tranche`), no cash;
   - a **sell to cover** is a `sell` of the units sold, and each tax journal a
     `cash_withdrawal`, memo "tax withheld at vest (local)" or "(CA federal)"; the person's own
     sales are `sell`, a wire from the bank `cash_deposit`;
   - a **money-market dividend** (FDRXX, then FYIXX) is a `dividend` of the fund, the US
     non-resident tax folded into its `withholding`, net of the adjustments that match it; an
     adjustment with no dividend to match is a `cash_tax_refund` (Q-3's `tax_refund` kind);
   - a **reinvestment** is a `buy` of the fund at 1.00;
   - the **FDRXX to FYIXX switch** is a `sell` of the old fund plus a `buy` of the new one,
     both at 1.00;
   - cash the activity doesn't explain is **not invented** as an adjustment: the core balance
     is the last cash row's `balance` in the investment file (a `balances` record, with the
     holdings as its `positions`, in the adapter's outputs), so reconciliation shows the gap;
   - the plans' tranches are `grants` rows (Q-4's schema): `grant_id` the employer's grant
     number, `tranche_id` Fidelity's distribution id or Morgan Stanley's grant number plus the
     release date, a tranche both providers list only in the one that released it.

## Not done here: what Fidelity and Morgan Stanley need from Il Conto first

Both are left as content scripts, not ported, because the pinned runtime and manifest
(Il Conto's `crates/adapter-manifest` and `adapters/runtime`, A-2) can't say what they do, and
widening them is Il Conto's change, not the extension's:

- **Fidelity NetBenefits** reads its plan and grants with two POSTs whose path holds the
  person's client id (`/mybenefitsww/spsplanservices/stockplans/relationships/clients/<id>/grant-summary`
  and `.../plans`). A write is one exact URL ("never a prefix"), so a bundled manifest can't
  declare them for every person, and the guard blocks them. Proposed: a write URL may hold one
  `{n}` path segment matching digits only (`[0-9]{1,32}`), which no read-only rule's word can
  hide in; the manifest crate checks the rules on the URL with the placeholder, the runtime's
  `findWrite`, the extension's DNR rule (`regexFilter`) and Il Conto's CDP closure match it.
- **Morgan Stanley at Work** calls three APIs on one host (`/graphql`, `/sw-ptpapi/`,
  `/rest/participant/`), each with its own bearer token, which the content script keeps per
  API from the app's own requests. `capture_header` keeps the last value per host and header,
  so the adapter would get one token for all three. Proposed: `capture_header` entries may
  name path prefixes (`"paths": ["/graphql", "/sw-ptpapi/", "/rest/participant/"]`) and
  `ctx.headers.captured(name, host, path)` answers the last value the page sent under that
  prefix; the escalation diff counts a new path as it counts a new host.
- **The tax refund** needs Q-3's `tax_refund` line kind in the pinned runtime's import record
  schema; `eq/a-3`'s has none, so the pin moves to an Il Conto commit holding A-3 and Q-3 (and
  the two changes above) before Fidelity is ported.

Once Il Conto has those, the pin moves (`scripts/pin-ilconto.mjs`), and X-3c's second part
ports both as decisions 1 to 6 say, with their grants outputs, fixtures and browser runs,
and confirms call 7 (decision 5). Il Conto's change is its own stream (an Il Conto branch
amending ADR-0987 and A-2's crate and package); this repository can't make it.

## Alternatives considered

- **Port Morgan Stanley with one captured token,** or by trying each token it saw on each API:
  the first fails two APIs of three, the second sends the bank requests with the wrong
  credential and still sees only the last token after the page loads.
- **Declare Fidelity's writes per person** (a local adapter): a bundled adapter is one
  manifest for everyone, and its approval would show a person's id.
- **Delete the content scripts with their ports now:** the panel's CSV export would stop for
  the person until X-5.
- **Keep `BALANCE_ADJUSTMENT`** in Wealthsimple's transactions: a balance is a record of its
  own in Il Conto's import API, and an invented row hides the gap reconciliation would show.

## Consequences

- Wealthsimple runs under the guard in both browsers and in Il Conto's browsers with the same
  code; the panel keeps the content script until X-5.
- Adding an adapter is a folder; the build, the Node harness, the coverage gate, the tree
  check and the browser runs pick it up.
- Fidelity and Morgan Stanley wait for an Il Conto change to the manifest and runtime (A-2's
  crate and package), and a new pin; X-3c, and call 7 with it, stay open until then.
