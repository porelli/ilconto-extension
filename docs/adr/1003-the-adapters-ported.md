# ADR-1003: The extension's adapters, ported

- Status: Proposed
- Date: 2026-11-24
- Builds on ADR-1002 (the runner in the extension) and Il Conto's ADR-0987 (the adapter package, manifest and runtime); stream X-3 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md` (three streams: X-3a, X-3b, X-3c), design Decisions 1, 2 and 7
- This record: X-3b (ubank, ING Australia, CommBank, Vanguard Australia, AustralianSuper, Canada Life); X-3a and X-3c add their sections
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

The extension's 14 bank and broker clients are content scripts against `BankExtract`'s
client interface (`content/<bank>.js`, some with a page script), writing CSV files from the
panel. Decision 7 ports them to Il Conto's adapter package (an `adapter.json` naming every
host, capability and write, and an `adapter.js` against the runtime's `ctx`), so the same code
runs under the runner's guard (ADR-1002) here and in Il Conto's own browsers. The plan asks of
each: the package format, its manifest (ING's signing as `page-script`, flagged), synthetic
fixture pages and harness tests; of each stream: every adapter's harness run, and the guard
blocking anything outside its manifest.

## Decision

1. **One folder per adapter, `adapters/<id>/`**, named by its id: `adapter.json`,
   `adapter.js`, `harness.json` (its synthetic pages, the page a run starts on with what the
   page holds: storage, the headers its own code sends, its own script; the run's `since` and
   `today`), `expected.json` (what the run gives) and `pages/` (a `site.json`, read as Il
   Conto's harness reads one, and its files). Only `adapter.json` and `adapter.js` go into a
   build (`scripts/build-adapters.mjs`); the rest is the adapter's tests, and what "Copy as a
   new adapter" (Il Conto's call 27) zips with it. Ids are `ilconto.<name>`, the licence the
   extension's (`AGPL-3.0-or-later`), the maintainer "Il Conto contributors".
2. **The harness is the extension's** (`tests/helpers/adapter-harness.mjs`): Il Conto's
   `adapters/harness` isn't pinned (it is TypeScript with linkedom), so the extension runs
   its adapters as that harness does, on Il Conto's pinned runtime: `adapter.js` in a context
   with only what the realm's scope gives (JavaScript's globals, URL, URLSearchParams, the
   text codecs, `defineAdapter`: no timers, `fetch`, `crypto` or `atob`), a fixed clock, a
   network layer blocking what the guard blocks (hosts outside the manifest, non-reads that
   aren't declared writes) underneath `ctx`, and page code (`ctx.page.run`) in a page context
   of its own where the page's script runs first. `tests/adapters.test.mjs` runs every
   adapter's fixtures and compares `expected.json` (`ILCONTO_BLESS=1` writes it); `tests/
   browser/bundled.e2e.mjs` holds both browsers to the same file, the proxy answering each
   adapter's own hosts locally for the run (they are never reached; `state.hosts` in
   `tests/browser/sites.mjs`), and a route may match a form's field (`/AccountNumber`) as it
   matches a JSON body's. Each adapter has its own unit tests besides (`tests/adapter-<name>.test.mjs`),
   and the coverage gate holds every `adapters/*/adapter.js` to 100% of its lines.
3. **The guard, per adapter, in both browsers**: page code sending to a host the manifest
   doesn't name, and a POST it doesn't declare, reaches nothing, both are in the run's
   notice, and the blocked write fails the run (`write_blocked`). In the harness, `ctx` refuses
   them (`host_not_declared`, `write_not_declared`) and the network layer blocks them from
   page code.
4. **Rows keep the ids and sources the content scripts gave them** (`ubank_<id>`,
   `ing_<last4>_...`, `cba_...`, `vg_...`, `as_...`, `cl_...`; `source` `ubank`, `ing`,
   `commbank`, `vanguard`, `australiansuper`, `canadalife`), so what the CSV files imported is
   found again. **Account ids never carry a full account number** (the runtime's accounts
   schema): ING's and AustralianSuper's are now the last four digits and a checksum of the
   number (`1111-d6326329`), so those accounts are mapped once more in Il Conto; the others
   were already the site's own ids.
5. **Outputs as the import API takes them, not as the CSV files had them**:
   - balances (`BalanceRecord`) in place of the "balance adjustment" rows the clients added to
     reconcile: the site's balance on the run's day (ubank, ING, CommBank), the ledger's
     running total (AustralianSuper, on its last day; Vanguard's cash), with a broker's
     positions (Vanguard's funds, Canada Life's, whose plans hold no cash);
   - investment activity as `investments` with its `investment` line: Vanguard's buys,
     sells, unit transfers (no cash), reinvested distributions (a dividend and a buy), interest
     and fees on cash; Canada Life's contributions as buys with the employer's cash coming in
     beside them, reversals as sells; cash that is no activity's (deposits, withdrawals,
     a buy paid straight into a fund) as `transactions`;
   - AustralianSuper's ledger as `transactions` with the kinds its investment file named
     (`cash_contribution`, `cash_contribution_personal`, `cash_tax`, ...), `registered_type`
     `au.super`, the split over investment options in the description; Canada Life's
     employer cash keeps its file's kinds too (`cash_contribution`, a reversal
     `cash_withdrawal`), which Il Conto's mapping of the extension's files counts toward the
     contribution caps;
   - one account that failed, or whose history doesn't add up (a running balance broken,
     units held that don't match those bought and sold, a kind of row it doesn't know, rows
     left out or pages not read: ubank's repeated page, its 200-page cap, a row without an
     amount), is
     `ctx.accountFailed` with the reason, and the run is `partial`, as the clients' per-account
     `partial` was; a refused session or a sign-in page is `signed_out`, a changed export or
     API `site_changed`.
6. **Capabilities, per adapter**:
   - ubank: `read_storage` of its session key and device ids;
   - ING: `page_script` (needs trust), for the signature only: ING's key is in the page's
     memory (`<ing-key-store>`), so `ingSession` returns the token and the signature of the
     body, and the request is `ctx.fetch`'s, under its checks; its two POSTs (the dashboard,
     the CSV export) declared as writes; the run's tab loads the app again, so `ingSession`
     waits up to 15 s in the page for the token and the key store, as Canada Life's does;
   - CommBank: its server action (a POST to the statements page) declared as a write, its id
     read from the page's scripts as before; the declaration opens every server action
     NetBank has, not only this one (Known limits);
   - Vanguard: `capture_header` of `authorization` and `x-xsrf-token` from its own host (the
     app's in-memory Okta token), in place of the page script that wrapped `fetch`; an
     `x-xsrf-token` the app doesn't send goes empty, as the page script's last resort did;
   - AustralianSuper: `capture_header` of `authorization`, `x-api-key` and
     `x-correlation-app` from apis-v5, in place of the background's listener;
   - Canada Life: `page_script` (needs trust): `auraSession` reads `aura.context` and
     `aura.token` from the body of the app's next Aura request (it sends one every few
     seconds; up to 15 s), as its page script did; the Apex calls are `ctx.fetch` POSTs to
     `/s/sfsites/aura`, declared as a write, three reads of one controller
     (`getBasicUserData`, `getPlanSelectionScreenData`, `getActivityReportByPlanCode`); the
     declaration opens every Aura action, not only those (Known limits).
   Request ids the apps send (`x-request-id`, `x-correlation-id`) are made with `Math.random`
   in UUID form, the realm having no `crypto`.
7. **The guard's write rules are DNR url filters** (`runner/guard.js` `writeConditions`): the
   URL alone (`|https://host/path|`) and with a query (`|https://host/path?`), case-sensitive.
   ING's export URL as a regex compiled past the 2 KB Chrome allows one, and Chrome refused the
   rule, so no run of ING could start. A path with a filter's own characters (`*`, `^`, `|`)
   keeps the regex. ADR-1002's decision 3 is otherwise unchanged.
8. **A captured header waits for the page** (`runner/capture.js`): the run's tab loads its
   page again for the capture and the runner starts the adapter when the load completes, but
   a single-page app sends its signed-in API calls after that. A header not seen yet is waited
   for, up to 15 s from the run's first ask; the asks after it wait only until the same
   deadline, so a header the app never sends costs one wait, not one each. The runtime's
   contract (Il Conto's `docs/adapters/runtime.md`: the last value, or `null`) holds: `null`
   now means "not sent in time". Il Conto's own runners should wait the same way. The
   browser tests' synthetic apps send their headers a second after the load.
9. **The content scripts stay until the panel runs the adapters** (X-5, "Export all" and
   "Export to Il Conto"): today only the runner's messages start a run, and the user exports
   from the panel daily. X-5 removes each ported adapter's content script, page script,
   background header capture and tests with the panel's switch; until then both exist and
   never share a run (ADR-1002 decision 12).
10. **Synthetic only**: each adapter's pages are the routes of its `site.json`, no file larger
   than 16 KiB, every account, name and token made up (`*.SYNTHETIC-*` for the tokens, which a
   test checks are in no output, log or progress line). The tree check
   (`tests/identity-build.test.mjs`) allows an adapter's `harness.json`, `expected.json` and
   `pages/` only.

## Consequences

- The six adapters run under the guard in both browsers and give what the harness gives.
- Il Conto receives balances and investment lines from these sites, not adjustment rows; the
  CSV files the panel saves are unchanged until X-5.
- What the reviews of the real sites must check, which synthetic pages can't: the session
  carries into the run's tab (a copy of the person's, ADR-1002) for ING's in-memory key and
  Vanguard's and AustralianSuper's in-memory tokens (the copy loads the page again; the app
  must sign its requests again for the capture, or keep its key); the user's own sign-in
  confirms each before X-5 removes a content script.

## Known limits

- **An RPC endpoint declared as a write opens every action it carries.** The guard matches a
  write by method and URL (`runner/guard.js` `writeConditions`; Firefox's body check, the
  runtime's `checkRequest`, only refuses GraphQL mutations and method overrides), and Chrome
  sees no bodies or headers at all. Two of these adapters declare such endpoints:
  - Canada Life's `POST https://my.canadalife.com/s/sfsites/aura` runs whichever Apex action
    or Aura controller the form's `message` names, those that change things included;
  - CommBank's `POST .../banking/accounts/statements` runs whichever Next.js server action the
    `next-action` header names, and NetBank's action ids are the whole app's, not the page's.

  So during their runs, the adapter's `ctx.fetch` and any page code in the run's tab could
  send a write to the bank through the declared URL and the guard would let it through. The
  adapters' own calls are the reads above (reviewed code), but the guard doesn't hold the
  page to that. Il Conto's design (ADR-0980) declares writes "by method, host and path",
  which can't tell these apart: narrowing them needs the manifest to name the actions (an
  Aura write's classes and methods, a server action's ids, which change with each release),
  checked in Firefox's body check and Il Conto's CDP guard, and in Chrome not at all. That is
  the plan owner's call (flagged in X-3b's review, 2026-11-24); until then both adapters'
  approval rests on their review, as `page_script`'s does.
- **Canada Life's and AustralianSuper's contributions** keep the kinds Il Conto's mapping of
  the extension's files reads as contributions (`cash_contribution`), but the import
  record's own `contribution` field (ADR-0893, on Il Conto's main) isn't in the pinned
  runtime's schema; the adapters set it when the pin moves past it, the plan owner deciding
  which kind (RRSP, DPSP, super) counts toward which cap.
- **Vanguard's `x-xsrf-token`** comes only from the app's own requests: its page script's
  fallback to the `XSRF-TOKEN` cookie needs page code (a cookie is no storage key), which the
  adapter doesn't ask for. If the app sends the header on none of its requests while the
  run waits, the adapter sends it empty, as the page script did without either; the review
  of the real site confirms the app's reads carry it.
- **CommBank's history before June 2021** came from statement PDFs, parsed with pdf.js in the
  background; an adapter has no PDF reader and `ctx.download` takes GET URLs, not the
  server action that answers the PDF. The adapter reads the CSV export (back to June 2021);
  the panel's CommBank export keeps the statements until the runtime can read them.
- **AustralianSuper** reads one page of the ledger, as the client did; more pages fail that
  account, saying so.
- **ubank's `x-request-context`** is `/` (the client sent the page's path; an adapter doesn't
  see the page's URL).
- **Canada Life** waits up to 15 s for the app's next request, ING up to 15 s for the app's
  token and key, and the capture up to 15 s for a header, before each says the session
  can't be joined.
