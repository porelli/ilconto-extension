# ADR-1003: The extension's adapters, ported to the package format

- Status: Proposed
- Date: 2026-11-24
- Builds on ADR-1002 (the runner in the extension) and Il Conto's ADR-0987 (the adapter package, manifest and runtime); stream X-3 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md` (X-3a: Tangerine, TD EasyWeb, TD WebBroker, CTFS, BMO), design Decision 7
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

The extension's sites are content scripts (`content/<bank>.js`) against its own
`BankExtract` interface, with no guard of Il Conto's. The bank-adapters design ports them
to Il Conto's adapter package (a manifest of hosts, outputs, capabilities and writes, and
code against `ctx`), so the same adapter runs under the guard in the extension (ADR-1002)
and in Il Conto's browsers. X-3 does it in three streams, each its own adapters' files;
this ADR records what they share and, per stream, what each adapter became. X-3a is the
first.

## Decision

1. **One folder per adapter, `adapters/<name>/`**, as Il Conto's examples are laid out:
   `adapter.json`, `adapter.js`, `harness.json` (the pages, the page a run starts on,
   `since`, and `now`, the run's clock), `expected.json` (what the run gives) and `pages/`
   (a `site.json` read as Il Conto's harness reads it, the synthetic pages it serves, and
   `canaries.json`). Ids are `ilconto.<name>`, licence AGPL-3.0-or-later, maintainer "Il
   Conto contributors". The build bundles every folder (ADR-1002 decision 4), so "Copy as
   a new adapter" (plan call 27) has the whole package in one place.
2. **The same records as the content script**: the canonical ids and `source` strings stay
   (`tangerine`, `td_banking`, `td_creditcard`, `td_webbroker`, `bmo_banking`,
   `bmo_estatement`), so what the person already imported from the extension's CSV files
   is recognised when the adapter's rows arrive. Dates are the day the bank prints
   (`YYYY-MM-DD`, never converted between time zones), as the import API takes them.
   Changes, each where the import record says better: a pending row is `pending` (TD's
   `authorized`, Tangerine's `PENDING`); TD's bank balances are a `balances` output, so
   Il Conto reconciles them, instead of the `BALANCE_ADJUSTMENT` row the content script
   made up; a run ends with the common outcomes (`signed_out` for a refused session,
   `partial` with the accounts that failed and why). Logs and progress name no account,
   person, payee or amount (the canaries test).
3. **Tests** (the plan's "ext" kind):
   - every adapter's harness run in Node (`tests/helpers/harness.mjs`, Il Conto's harness
     in JavaScript: `adapter.js` on the pinned runtime, a fake browser whose network layer
     blocks what the guard blocks) gives its `expected.json` (`ILCONTO_BLESS=1` rewrites
     it), with no refusal, nothing blocked and no canary in its logs
     (`tests/adapters-bundled.test.mjs`);
   - its manifest passes the runtime and **Il Conto's read-only rules** (the safe-action
     rules the pinned recipe adapter holds a recipe's writes to, as
     `crates/adapter-manifest` holds an adapter's), and `ctx` refuses an undeclared host,
     write, method and method override;
   - its pages are only what its site serves (no stray file can be committed beside them;
     the tree check allows `adapters/*/pages/` as synthetic pages);
   - `tests/adapter-<name>.test.mjs` for the rest (sign-outs, changed answers, failed
     accounts, paging, dates), and the coverage gate holds every `adapter.js` to 100% of
     its lines, its page functions included (the harness runs each in the page as a
     script placed where it is in `adapter.js`);
   - ESLint holds `adapters/**` to an adapter's scope (JavaScript's globals,
     `DOMParser`, `URL`, `URLSearchParams`, the text codecs, `defineAdapter`); page
     functions reach the page through `globalThis`;
   - in both browsers (`tests/browser/bundled.e2e.mjs`), each adapter as the build bundles
     it gives its `expected.json` on its pages, served at the institution's own hosts by
     the test proxy only (nothing is forwarded, so no request reaches the real site),
     under a strict page policy; page code sending to hosts the adapter doesn't declare
     reaches nothing and is named in the notice while the run goes on; page code sending
     a write it doesn't declare reaches nothing and fails the run (`write_blocked`).
4. **The content scripts stay** until X-5 (Save files from a run, "Export all"): the panel
   exports through them, and they still read the statements' PDFs the adapters can't
   (below). They never share a world with a run (ADR-1002 decision 4).
5. **The build's page functions leave methods out** (`scripts/build-adapters.mjs`): a
   class's or object's method has a source (`name() {...}`) that isn't an expression, and
   page code is a function, so a bundled adapter may use classes.

### X-3a's adapters

| Adapter | Hosts | Outputs | Capabilities | Writes |
|---|---|---|---|---|
| `ilconto.tangerine` | `www.tangerine.ca`, `secure.tangerine.ca` | accounts, transactions | none | none |
| `ilconto.td-webbroker` | `webbroker.td.com` | accounts, transactions | none | the activity search |
| `ilconto.td-easyweb` | `easyweb.td.com` | accounts, transactions (cards), balances | none | none |
| `ilconto.bmo` | `www1.bmo.com` | accounts, transactions, statements | `page_script`, `capture_header` (`authorization`, `x-bmo-mfa-device-token`), `download` | entitlements, account details, the two eStatement access calls |

- **Tangerine**: the web app's JSON API, paged (200 rows), from `since` (never before
  2018) to today; an account that fails is reported and the others still come.
- **TD WebBroker**: the investment accounts and their activity, a search paged by restart
  token, from `since` but never before the 24 months WebBroker serves (said in the log);
  an expired session (an `Ajax-Response` page) is `signed_out`.
- **TD EasyWeb**: the accounts, the bank accounts' balances, and the cards' transactions by
  billing cycle back to `since`; a card without its EasyWeb card session is reported
  with what to do. The bank accounts' history is not read (limits, below): each is
  reported failed with why, so a run with a bank account ends `partial`.
- **BMO**: DPoP (RFC 9449). The token is captured from the app's own requests (waiting up
  to ten seconds for its first one after the runner loads the page again), and each
  request's proof is signed in the page with the app's own non-extractable key
  (`page_script`, flagged "needs trust"), so the key never leaves the page; the page also
  gives the XSRF cookie, fresh request ids and its user agent. Transactions come in eight
  windows of 180 days back to `since`; history older than the API's comes as its
  eStatements, saved as files (`statements`, with their periods) for the person's Il
  Conto or their folder (X-5). When today's window fails (a closed account's included,
  which BMO answers "history is not available") the account is reported failed, never
  dropped: no window is older than the API serves, and the statements are files, not
  rows. With a last import its statements since then are still saved, and said so.
  Statements download one at a time; when one fails, those saved before it are still
  output, and the account's reason names the one that failed and how many were saved.

## What X-3a couldn't port, and what would unblock it

These are limits of the package format and its rules as pinned (`eq/a-3` at `5a54ff58c`),
which live in Il Conto (A-2's `crates/adapter-manifest` and `adapters/runtime`); this
stream doesn't change them. Each is the user's or Il Conto's to decide.

- **CTFS is not ported.** Every call needs the card's `transientReference`, which only
  `POST /bank/v1/profile/retrieveProfile` gives, and the read-only rules refuse that write:
  `profile` is one of their action words (`retrieveProfile` splits into `retrieve`,
  `profile`). A manifest declaring it fails Il Conto's validation, so the adapter could
  run in the extension but never in Il Conto's browsers or catalogue. It would need the
  rules to read `retrieve<Word>` as a read, or a reviewed exception for that URL.
- **TD EasyWeb's bank-account history** is a `POST /ms/uainq/v1/accounts/<accountKey>/transactions`,
  one URL per account. A write is one exact URL (never a prefix), and the keys are known
  only at run time, so it can't be declared. It would need a write naming one path
  segment by pattern (`/ms/uainq/v1/accounts/{segment}/transactions`), the read-only rules
  judging its fixed parts.
- **Statements sent inside JSON** (TD's eStatements, CTFS's statement PDFs) can't be
  outputs: `statements` name a file `ctx.download` saved, and these come base64 in a JSON
  answer. It would need `ctx` to save a file from bytes the adapter was answered. BMO's
  come as files and are ported as files.
- **Statement rows**: the content scripts turn BMO's, TD's and CTFS's PDFs into rows with
  pdf.js; an adapter has no PDF reader, so BMO's statements go to Il Conto as files.

## Consequences

- The four adapters give the same outputs in Node and in both browsers, under the guard,
  on synthetic pages only. **None was run against the live sites** (no real page may be
  used here): the user checks them once, with their own sessions. Two things only a live
  site can show: whether BMO's API needs session headers beyond the two captured (the
  content script replays every header the app sends), and whether a bank's own page sends
  a POST no manifest declares while a run goes on, which fails the run (ADR-1002 decision
  10).
- A TD EasyWeb run with bank accounts ends `partial` until the format can declare its
  history call.
- **X-3a is not done** until Il Conto decides the limits above (a rule change or a
  reviewed exception for CTFS's `retrieveProfile`, a write naming one path segment for
  TD EasyWeb's history, and saving a file from bytes for TD's and CTFS's statements):
  CTFS, TD EasyWeb's bank-account history and TD's and CTFS's statements wait for it.
  These are Il Conto's changes (A-2's `crates/adapter-manifest` and `adapters/runtime`),
  never made from this repository.
- Moving an adapter's expectations is `ILCONTO_BLESS=1 node --test tests/adapters-bundled.test.mjs`
  and reading the diff.
