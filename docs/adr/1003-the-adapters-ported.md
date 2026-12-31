# ADR-1003: The extension's adapters, ported

- Status: Proposed
- Date: 2026-11-24; amended 2026-11-25 (the pin moved to Il Conto's ADR-1009, "The ports finished" below, then to Il Conto's `main` at `5b3154a28`) 2026-11-26 (Fidelity's tranches per grant, "Fidelity's tranches are per grant" below), 2026-11-27 (CTFS's statements read again, "CTFS's statements read as code" below) and 2026-11-29 (Fidelity's core fund is the cash, "Fidelity's core money-market fund is the cash" below; Wealthsimple's sources, X-3c decision 4) and 2026-12-02 (CTFS's profile call stays refused, "CTFS's profile call stays refused" below; then CTFS reads its cards from session storage and the call is gone, "CTFS reads its cards from session storage" below; then CTFS takes its csrftoken from its cookie, "CTFS takes its csrftoken from its cookie" below, which supersedes 1.2.0's capture) and 2026-12-27 (Loblaw reads its products' barcodes, "Loblaw's barcodes" near the end, amended for 1.0.14; Amazon sends each order's own document, "Amazon's own documents" at the end) and 2026-12-28 (Amazon 1.7.1: a seller's invoice redirected off Amazon fails only its fetch, same section; then Amazon 1.7.2: the documents of orders Il Conto already has, "The backfill" in the same section) and 2026-12-30 (Amazon 1.7.3: the older orders' documents alone, "The older backfill" in the same section)
- Builds on ADR-1002 (the runner in the extension) and Il Conto's ADR-0987 (the adapter package, manifest and runtime); stream X-3 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md` (three streams: X-3a, X-3b, X-3c; calls 7, 13 and 14), design Decisions 1, 2 and 7
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)
- One record, one part per stream, each as the stream decided it: X-3a (Tangerine, TD EasyWeb, TD WebBroker, BMO, and since 2026-11-25 CTFS, in the extension only until 2026-12-02), X-3b (ubank, ING Australia, CommBank, Vanguard Australia, AustralianSuper, Canada Life), X-3c (Wealthsimple, and since 2026-11-25 Morgan Stanley at Work and Fidelity NetBenefits). The parts below are kept as each stream wrote them; "The ports finished" says what the new pin closed and what is still open


## One layout, a harness per stream (the streams merged, 2026-11-24)

The three streams, and X-4 (ADR-1004), ran at the same time and each chose its own folder
layout and wrote its own harness. When they were merged into the extension's `main`:

- **One layout**: every bundled adapter is `adapters/<name>/` holding `adapter.json`,
  `adapter.js` (all a build takes), `harness.json`, `expected.json` and `pages/` (its
  `site.json` and synthetic pages, and `canaries.json` where its stream's suite reads one); its
  id is `ilconto.<name>`. X-3b's folders were named by the id and X-3c's tests' files sat in a
  `fixtures/` folder; both were moved, their contents unchanged. The tree check allows an
  adapter's `harness.json`, `expected.json` and `pages/` only.
- **A harness per stream, for now**: the four harnesses differ (X-3a's page globals and
  read-only rules, X-3b's page context and form routes, X-3c's leak check, X-4's routes by
  header and card-number scan), and each stream's adapter tests are written against its own. So
  each keeps its harness (`tests/helpers/harness-<stream>.mjs`), its whole-adapter suite
  (`tests/adapters-<stream>.test.mjs`; X-4's are its `tests/adapter-<name>.test.mjs`) and its
  browser suite (`tests/browser/bundled-<stream>.e2e.mjs`; X-4's `stores.e2e.mjs`), each over
  the adapters `tests/helpers/bundled.mjs` lists for it, and the tree check holds every folder
  of `adapters/` to exactly one stream. One harness for every adapter, Il Conto's in
  JavaScript with the four streams' checks, is left to a later change: it rewrites the
  adapters' tests, not the adapters.
- **One wait for a captured header**: X-3b's (decision 8 of its part); X-5 had added its own
  3 s poll for the same race (ADR-1005), folded into X-3b's.

## The ports finished: the pin moves to ADR-1009 (2026-11-25)

Il Conto widened the manifest for the open items below (its ADR-1009: write
placeholders, writes narrowed to named calls, per-path captured headers, files
saved from bytes, host purposes), on its branch `feat/adapter-manifest-2`.
**That branch was not merged into Il Conto's `main` when this was built**, so
the pin is its last commit, `40317c865` (`scripts/pin-ilconto.mjs --rev
40317c865`); it moves to `main`'s merge of it once there is one (the files are
the same, only `PIN.json`'s commit changes). **Since 2026-11-25 the pin is `main`
at `5b3154a28`**, which merged it with ADR-1010 (the runner guard notice) and
ADR-1011 (known blocked hosts, ADR-1002 decision 18): the fixtures and the
conformance cases are unchanged, the runtime adds `known_blocked` and
`knownNote`, and every bundled adapter passes as it was. The pin also takes `main`'s
changes since `eq/a-3`: D-1's receipts schema, the recipe engine's, and the
engine's Example Bank pages, moved to `crates/plugin-sdk/examples/example-site/engine`
(the fixtures list follows; the conformance cases serve them from there).
**Since 2026-11-26 the pin is `main` at `219270fef`** (ADR-1016, which also pins Il
Conto's catalogue schemas): `main` was rewritten for the sign-off, so `5b3154a28` is no
longer on it. The runtime adds the guard's report of a refused request's host
(`host.network.refused`, optional, which the extension doesn't give); its `ilconto.receipts`
schema and both compiled validators take `source_notes` (at most 20 notes of 1 to 500
characters, Il Conto's amendment of 2026-11-23), so a receipt with notes now passes where it
was refused; and the broker `tranche` field's description names `grant_id:tranche_id`
(ADR-0984), a description only. Every bundled adapter passes as it was; Costco and Loblaw
still leave the notes out (ADR-1004, decision 5) until they are changed to write them.

### The runner

- **Placeholders**: a write's `{name}` segment is one segment of `A-Z a-z 0-9
  . _ ~ -` (never `.` or `..`) in the guard's DNR rule, a regex (the runtime's
  `findWrite` holds the length to 128; Chrome refuses a regex compiling past
  2 KB, so the DNR one is unbounded and ends at the query, with no port).
- **Named calls**: Firefox holds a narrowed write to its Aura actions or server
  actions once a request's headers are known (`onBeforeSendHeaders`, the body
  kept from `onBeforeRequest`); a call it doesn't name is a blocked write, and
  fails the run. **Chrome sees neither bodies nor headers**: there the page's
  own requests to a narrowed write are held to its URL only (the adapter's own,
  through `ctx.fetch`, to its calls). The Details page says so for a narrowed
  write; `tests/browser/bundled-x3b.e2e.mjs` checks both browsers.
- **Captured headers per path**: kept per host and the longest declared
  prefix; a capture names one of the prefixes (`runner/capture.js`, `runs.js`).
- **Files from bytes**: a file is a download's only when its bytes are those of
  a download the run answered; any other is held to `download_bytes` (type,
  size), whatever it says it is (`runs.js`).
- **Host purposes** (decision 14's `purposeOf`): a host's own purpose is what
  Details and the run's domains say it is for, before a third party's; an
  institution's own host shows both (`Example Bank's own site: Your
  accounts`). Every other use takes the host's pattern. Bundled adapters
  changed here give their hosts a purpose.
- Updates: a capture path, a media type or a larger size for files from bytes,
  or a write naming other calls (or none), waits for approval again in the
  catalogue (`runner/catalogue.js`); the approval texts name the calls.

### What each open item became

| Item (where it was open) | Now |
|---|---|
| TD EasyWeb's bank-account history (X-3a) | **Ported**: `POST /ms/uainq/v1/accounts/{account}/transactions`, the app's 60-day windows back to the last import or TD's online horizon; the window the horizon falls in (TD answers 400) is read from the earliest day TD still accepts, found by halving the window as the content script did (about six more asks), so no online day before the statements is lost. An account whose online history stops before the last import is complete when its eStatements were saved, failed (with what to do) when EasyWeb didn't open them. |
| TD's eStatements in JSON (X-3a) | **Ported**: saved from their bytes (`download_bytes`, PDF, 16 MiB), a `statements` output each with its period (read from the document's name), those since the last import; the eDelivery API's year-by-year order kept. |
| CTFS (X-3a) | **Ported** (`ilconto.ctfs`, X-3a's stream): the cards from the profile CTFS's app keeps in session storage (since 1.2.0, "CTFS reads its cards from session storage" below; last four digits as ids), each card's posted, pending and statemented transactions back to the last import, its statements saved from bytes, the app's `csrftoken` header from the site's own `csrftoken` cookie (since 1.2.1, `read_cookie`, Il Conto's ADR-1246: "CTFS takes its csrftoken from its cookie" below), as the content script read it. Without the cookie the run sends nothing and ends signed out. Its profile call, `POST /bank/v1/profile/retrieveProfile`, which Il Conto's read-only rules refuse for its word `profile`, is gone: every write left passes the rules, so CTFS is no longer limited to the extension. Its statement dates are its billing dates (the content script probed the 14th of each month): the live check confirms they are the same. |
| Statement rows from PDFs (X-3a, X-3b's CommBank) | **Ported** (2026-11-27, the user: "bring back the PDF support we already build for the other banks!! It was already code and not AI that reads the PDFs"): each adapter declares `pdf` and reads the statements its run saved with Il Conto's `ctx.pdf.read` (ADR-1045; the extension's reader, ADR-1002 decision 23), by code as the content scripts did: TD's (`ilconto.td-easyweb` 1.2.0, "TD's eStatements read" below), CTFS's (`ilconto.ctfs` 1.1.0, "CTFS's statements read as code" below), CommBank's before June 2021 (`ilconto.commbank` 1.2.0, "CommBank's statement PDFs" under X-3b's Known limits) and BMO's (`ilconto.bmo` 1.1.0, its part below). Each statement is checked against its own balances or totals; one that doesn't add up or doesn't read fails its account, never the run. Without a reader (no `ctx.pdf`, or a runner answering `pdf_unavailable`) they go to Il Conto as files, as before. Each reads its synthetic site's PDFs end to end ("The ports read end to end" below). |
| An RPC endpoint opens every action (X-3b, Known limits) | **Narrowed**: Canada Life's Aura write names its three Apex methods (`apex://MclawGrsaActivityPlansController/ACTION$...`) and the app's own route check, `serviceComponent://ui.comm.runtime.components.aura.components.siteforce.qb.QuarterbackController/ACTION$validateRoute`, which the app sends every few seconds while a run waits (its descriptor as the app's request names it; unverified on the live site: in Firefox any other action the app sends during a run is blocked and fails the run, so the live check lists what it sends). CommBank's server action write names its export's id and, since 1.2.0, its statements' (`downloadStatementPDFBase64`): the ids in the bundled manifest are **the synthetic pages' ids**, so the user's live check puts NetBank's current ones in (an adapter update), and every NetBank release that changes them needs one again (the adapter ends `site_changed` saying so for the export, fails the accounts with statements to read for the statements', never sending another id). Chrome holds both to their URL only (above). |
| Morgan Stanley's three tokens (X-3c) | **Ported** (`ilconto.morgan-stanley`): `authorization`, `employeeid` and `rsafootprint` captured apart under `/graphql`, `/sw-ptpapi/` and `/rest/participant/`, each API called with its own. The activity names no account: it is the first account's, and any other is reported failed, never given the same rows twice. The account's cash isn't read (nor was it before): its balance is 0.00 with its shares as the position. |
| Fidelity's writes per person (X-3c) | **Ported** (`ilconto.fidelity`): `.../relationships/clients/{client}/grant-summary` and `/plans`. The client id is read from the page as the content script read it, by page code (`page_script`, flagged "needs trust"); its id is the account number's last four characters and an unkeyed 32-bit checksum of it (FNV-1a), never the number itself, but **not a secret**: the checksum picks the number out of those of its shape (for one like `Z98765432`, about 2.6×10^5 once the last four are known), so whoever has the id has the number in effect, as with ING's and AustralianSuper's (decision 4). A keyed id needs a secret kept per person, and an adapter has nowhere to keep one (`ctx.storage` is the site's). The id differs from the content script's `account_id` (the full number), so the account is mapped once more in Il Conto. History is read from the first grant's year (2015 at the earliest), not always from 2015. |
| The tax refund (X-3c) | **Ported**: the pinned schema has `tax_refund`; an adjustment with no dividend to match is a `tax_refund` line (activity `cash_tax_refund`), a negative one a cash withdrawal. |
| Call 7 (X-3c decision 5) | **Confirmed for the files' headers and tranches**: both adapters' Save files investment file has Q-3's header and every vest its tranche, at the units' fair market value, each tranche a row of the grants file with Q-4's header (`tests/adapters-x3c.test.mjs`). Save files now writes a vest's tranche into `tranche_id` (it left it empty). **Open**: Save files writes cash rows (taxes, wires) to the bank file and the core balance to no row (ADR-1005), where Q-3's fixture holds them in the investment file and the balance on the last cash row; Export to Il Conto sends them as records and a balance, so only the files differ: the plan owner's call. |
| Contributions (X-3b) | **Still open**: the record's `contribution` field is in the pinned schema now; Canada Life's and AustralianSuper's kinds are unchanged until the plan owner says which kind counts toward which cap. |
| The institutions' third-party domains | **Not added**: the user hasn't decided (ADR-1009). |

The rows of the two equity adapters follow decision 6 of X-3c, not the content
scripts: a vest is a `transfer_in` of the gross units with its price the fair
market value and its amount their value (what the units cost; a transfer in
moves no cash), its tranche on the line; a sell to cover a `sell`; tax a cash
withdrawal (`(CA federal)` or `(local)` for Fidelity); Fidelity's money-market
dividends `dividend` of the fund with the US tax as withholding, reinvestments
`buy` at 1.00, the sweep switch a `sell` and a `buy` at 1.00; the core balance
is the balance's amount with every position. Fidelity's canonical ids are the
content script's, so what its files imported is found again. **Amended
2026-11-29: Fidelity's core money-market fund is the cash** (below), as the
content script had it.

### Fidelity's core money-market fund is the cash (2026-11-29)

The first live run to Il Conto (version 1.0.0) wrote the core fund's dividends as
`dividend` lines of the fund, its reinvestments as `buy`s and the FDRXX to FYIXX
switch as a `sell` and a `buy`, so Il Conto booked each dividend as cash in and each
reinvestment and the switch's buy as cash out, while the balance said the core balance
was the cash and listed the fund again as a position. The book's cash was short by the
reinvested total, the dividends doubled 49 `interest` lines the content script's files
had imported (same dates and amounts), and the switch's `sell` was refused
(`activities_inconsistent`: it sold the whole core balance, of which the lines had bought
only the reinvested dividends). The operator deleted the 99 wrong lines.

How Fidelity's data marks the core position, which decides it: the account balance's
`coreBalance` is the core fund's value (the position's `closingMktValue`), and the
activity's cash (sales, tax journals, wires) settles in the fund with no buy of its
units: only its dividends' reinvestments and the switches between sweep funds move its
units. Fidelity counts it as cash. So, in 1.1.0 (decision 6 of X-3c amended for it):

- the core fund (FDRXX, FYIXX, SPAXX, FZFXX, FDLXX) is no security: its **dividend** is an
  `interest` line with no security, the US non-resident tax as its `withholding` (net of
  the adjustments that match it) and the content script's id (`..._interest_<fund>_...`),
  so a content script's line with its values is attached, not doubled; an adjustment with
  no dividend to match is a `tax_refund` with no security (a charge a cash withdrawal);
- its **reinvestments** and the **switches** between sweep funds (`TRANSFERRED FROM`/`TO`,
  `EXCHANGED TO`) give no line: no money moves;
- the **balance** is the core balance with the other holdings as its positions, the core
  fund not among them; the cash the lines move is then Fidelity's core balance.

Rows of shapes Il Conto refuses are no longer sent; each is left out and named in the
account's reason (the account ends `partial`): a vest with no fair market value (a
`transfer_in` needs its cost), a sale or a reinvestment of no units (a trade needs units
above zero). A cash row or a tax adjustment of no money is no movement and gives no line
(Il Conto refuses a cash record of 0.00, `zero_amount`). A reinvestment of a security
without its price is at what it cost per unit, not at 1.00.

Il Conto keeps no tombstone of a deleted transaction or activity (its source ref goes with
it), so sending a deleted line again brings it back: the operator reruns Fidelity on 1.1.0,
which no longer sends the deleted lines' reinvestments and switches.

Tests (`tests/adapters-x3c.test.mjs`): the synthetic history has the core fund's dividends
with their reinvestments (FDRXX, FYIXX) and two switches (FDRXX to FYIXX, FYIXX to SPAXX),
its core balance the SPAXX position's value; the cash the whole history's lines move equals
the balance's amount, no line or position names a core fund, and the refused shapes are
left out and named. `expected.json` regenerated. Version 1.1.0.

### Fidelity's tranches are per grant (2026-11-26)

The user imported the Fidelity grants and investment files on their instance on
2026-11-25 (Il Conto's note `docs/superpowers/notes/2026-11-25-receipts-and-grants-import-findings.md`,
sections 2 and 7). Fidelity's distribution id, the `tranche_id`, is shared by
tranches of different grants: one distribution released shares of two grants,
and the investment file has a `transfer_in` per grant for it. Il Conto keyed
tranches by `(source, tranche_id)` and refused them as "listed twice"; it now
keys them by `(source, grant_id, tranche_id)` (that note's section 2, Il
Conto's change). So, in both the bundled adapter and the content script:

- **The grants file** keeps the distribution id as `tranche_id`, each row with
  its grant's `grant_id` (the employer's grant number, else Fidelity's id, the
  same in every row and every vest). Two grants of one distribution are two
  rows.
- **The investment file**'s vest names its tranche as `grant_id:tranche_id`,
  the form Il Conto's tranche role takes from exporters that know the grant
  (that note, section 2), so a vest is matched to its own grant's tranche. A
  vest whose grant isn't one of the grants file's keeps the distribution id
  alone, for Il Conto to match by its units.
- **A vest's grant**: the plan's tranche with the same units within five days,
  nearest first, of the grant the RSU history names when two grants share the
  distribution; a vest the plan misses takes the grant holding its
  distribution (of two, the one the history names).
- **The RSU history** is read once per vest by its distribution, grant and
  date: keyed by distribution and date only, one grant's vest of a shared
  distribution replaced the other's, and the other vest lost its fair market
  value.

Tests: the synthetic plan has a third grant (`RS3003`) sharing distribution
`D-SYN-103` with `RS1001` (20 and 4 units), so the grants file has two tranches
`D-SYN-103` and the vests name `RS1001:D-SYN-103` and `RS3003:D-SYN-103`
(`tests/adapters-x3c.test.mjs`, `expected.json`, which
`tests/browser/bundled-x3c.e2e.mjs` checks in both browsers); equal units take
the history's grant; `tests/fidelity.test.mjs` the same for the content script.
The vests' `tranche_id` changes from `D-...` to `<grant>:D-...`, which an Il
Conto before that note's section 2 doesn't match.

### TD's eStatements read (2026-11-27)

The user decided (2026-11-27) to bring back the statement rows the content
script read from TD's PDFs, by code as before, through the runtime's PDF
reader: `ctx.pdf.read(file, { layout })` on a file the run saved, `lines`
(text lines per page) or `cells` (text cells with their `x` and `end` per
row), the `pdf` capability ("reads the PDF statements this run saved; makes no
request"). `ilconto.td-easyweb` 1.2.0 asks for it and ports content/td.js's
"TD eStatement PDF parsers" into its adapter.js:

- **Bank statements** (chequing and savings) by cell position, as the content
  script read chequing: the column header names where Withdrawals, Deposits,
  Date and Balance are; a cell is in the column its right edge falls under.
  Savings now take the same parser; the content script read them as text,
  taking any lone amount for a withdrawal.
- **Card statements** by line: `MON DD MON DD -?$AMOUNT PAYEE`, a long payee
  going on in the lines after it (never past the page), the period from
  "STATEMENT PERIOD:", charges turned negative.
- **Checked, each statement**: a bank statement's every printed balance
  against its rows since the one before, from its starting balance, and no
  rows after its last balance; a card's previous balance plus its rows
  against its new balance. One that doesn't add up, or that the reader
  refuses (a scanned PDF, one too large), gives no rows and fails its account
  with the difference or the refusal; the run goes on. The content script
  only logged a mismatch, and kept the rows.
- **Balances**: each statement's opening and closing balance, since the last
  import, one a day; a card's as owed (negative). TD's periods share their
  boundary day, whose rows the earlier statement holds (seen on real
  statements, 2026-12-26: `..._Jun_30-Jul_31_2026`, then `..._Jul_31-Aug_31_2026`),
  so an opening is the balance at the end of its period's first day, or of the
  day before its first row when one is on that day or earlier; a closing at
  the end of its period's last day, or of its last row's when its rows run
  past it (TD EasyWeb 1.2.4).
- **A card row's amount comes before or after its payee** (TD EasyWeb 1.2.5):
  an Aeroplan Visa Infinite prints "MON DD MON DD payee $AMT", at times with
  more after it (a foreign amount, its rate), where content/td.js's layout was
  "MON DD MON DD $AMT payee" (2026-12-26, from a counter of the lines' shapes
  the operator ran: no text read). With figures after the payee, the first
  one is the row's unless the statement's balances need another, and a
  statement that two choices make add up doesn't add up. TD's card API
  answers for the card EasyWeb last opened, so the card is opened last, after
  Statements & Documents. The summary box beside the rows can join a row's
  line after its figure ("... $AMT PREVIOUS BALANCE $AMT"): a row's line ends
  at TD's summary words after its figure (1.2.6), and the new balance may
  have one word between its label and its figure. TD's page code
  (`TDSTM<digits>_<digits>_<digits>`) can be glued to the front of the row
  printed at its height, its dates then unspaced ("APR 12APR 14"): it is
  dropped from a line's front, and the dates may be unspaced. A credit prints
  "- $12.34" (a space after the minus) as well as "-$12.34", in a row or a
  balance (1.2.7).
- **A bank row is dated today at the latest** (TD EasyWeb 1.2.8): TD gives a
  transfer its effective date, the next business day (a transfer to a card on
  Boxing Day was dated three days on, 2026-12-26), while today's balance is
  already without it; dated so, the books counted it days after that balance.
  A history row's `eventDttm` (a date with a time) is the day the money moved,
  where `date` and `postedOnDate` are the effective day (the operator's names
  and comparisons, 2026-12-26): a row is dated by it, as a Toronto day, then
  today at the latest (1.2.9).
- **A card's page and Statements & Documents, opened when EasyWeb needs
  them** (TD EasyWeb 1.3.0, ADR-1002 decision 43): a card whose first cycle
  is refused gets its page opened in the person's tab (NorthStar's
  `TransferInFromNorthStarServlet` with the card's `accountIdentifier`) and
  its cycles asked again; the eStatements' account list refused, the
  eStatements' route opened, then asked again. Where the runner opens no
  pages, `NO_CARD_SESSION` and `NO_STATEMENTS` say what to open, as before.
- **Where the API and a statement both cover a day, the API's rows win**: a
  statement gives only rows dated before the first row the API gave that
  account in the run (every row when it gave none, a card without its
  session), as BMO's adapter fills only before its windows. The content
  script dropped each statement row matching an API row's day and amount;
  this rule needs no match, so a statement's payee spelled otherwise can't
  give a row twice. A statement row's id is the content script's,
  `td_estmt_<posted date>_<payee's first 20 letters and digits>_<cents>`,
  `_2`, `_3` for a repeat in the run, so it is never an API row's id and
  what the content script imported is found again.
- Every statement saved is read (the content script read them only for an
  account whose online history fell short): a statement within the API's
  days gives balances and no rows.
- A runtime without `ctx.pdf` (one pinned before it) saves them as files, as
  1.1.0 did, and its log says so.
- **Dropped**: the content script's guess at the format (`parseTdStatementText`,
  the layout follows the account's type), its text parser for bank
  statements (above), and its year from today's date when a statement shows
  no period: a statement with no period on it or in its name fails its
  account, as a row dated more than five days outside its period does.

Tests: `tests/adapter-td-easyweb-statements.test.mjs`, a fake `ctx.pdf`
(`runPackage`'s `pdf` in `tests/helpers/harness-x3a.mjs`) answering synthetic
text written for it (`tests/fixtures/td-easyweb-statements.mjs`, no real
statement); end to end as "The ports read end to end" below says.

### CTFS's statements read as code (2026-11-27)

The user asked (2026-11-27) for the statements' PDF rows back, read by code as the
content scripts read them, never by AI. Il Conto's runtime gives an adapter
declaring the `pdf` capability `ctx.pdf.read(file, {layout})` on a file its run
saved: `{pages: [{page, lines}]}` for `lines` (the text lines the background's
`parse-pdf` builds), `{pages: [{page, rows: [{y, cells: [{x, end, text}]}]}]}` for
`cells`; at most 200 pages and 32 MiB a file, a time limit, no OCR, and a PDF it
can't read throws a refusal. CTFS (`ilconto.ctfs` 1.1.0) is the first to use it:

- **Its parser is a module beside the adapter**, `adapters/ctfs/statements.js`,
  pure (the `lines` answer in; the period, rows and balances out), the content
  script's parser ported: its period line, sections, transaction lines and
  continuation lines, and its ids (`ctfs_pdf_<posted>_<merchant>_<cents>`, never
  an API row's `ctfs_<referenceNumber>`). An adapter is one file, so `adapter.js`
  holds a copy between its `statements.js` markers, which
  `tests/adapter-ctfs-statements.test.mjs` holds equal to the module
  (`ILCONTO_BLESS=1` copies it) and runs the parser's cases on both; the build,
  Il Conto's harness and "Copy as a new adapter" still take `adapter.js` alone.
- **Every statement is checked**: its opening balance and lines (interest and
  fees included) must come to its closing balance, and each section's printed
  total to its lines; one with neither, without its period or with a line dated
  outside it (by more than the content script's five days) is refused. A
  statement refused, or one `ctx.pdf` can't read, fails its card's account
  with why (the difference when it doesn't add up), and none of it is used; the
  run goes on. A statement read gives its period to the `statements` output and
  its opening and closing balances to a new `balances` output (dated as
  above). The balance, interest and fee lines are
  modelled: the content script read no balances, so they are unverified on a
  real statement, like the transaction layout's own details.
- **The API's rows win**: where both cover a period, a statement's rows are kept
  only before the first transaction the API gave the card (all of them when it
  gave none), as BMO's statements fill only before its API's first. The content
  script instead added each PDF row whose posted date and amount no API row had,
  which dropped a second equal purchase on a day; a repeat in one statement is
  now its own row (`_<n>` on its id).
- **Changed from the content script**: a payment is a credit whatever sign the
  statement prints; a line ending in an amount after a row has its own (a
  foreign amount) or the next page's header no longer joins the row (the
  content script replaced the amount, or the description took the header); a
  row's transaction date isn't resolved (a record takes the posted date). The
  content script's probing of the 14th of each month for statements stays
  dropped: the adapter reads its billing dates.
- **Without `ctx.pdf`** (a runtime before it, or the capability not granted) the
  statements go as files only, as before, and the log says so.

Tests: `tests/adapter-ctfs-statements.test.mjs`, synthetic statements written as
the `lines` answer (never a real statement), a fake `ctx.pdf` for the adapter's
use of them; end to end as "The ports read end to end" below says.

### The ports read end to end (2026-11-27)

Combining the four ports with the extension's reader (ADR-1002 decision 23)
and Il Conto's runtime at its main (`ctx.pdf`, ADR-1045):

- **A runner that reads no PDFs is no statement's fault.** Il Conto's runtime
  gives `ctx.pdf` to every adapter declaring `pdf`, and a runner without a
  reader (Il Conto's apps and harness) answers `pdf_unavailable`. Each port
  takes that as a run without `ctx.pdf`: its statements go as files only,
  unread, and its log says so once; its accounts don't fail for it. Any
  other refusal (`pdf_unreadable`, `pdf_too_large`, `pdf_scanned`,
  `pdf_failed`) still fails the statement's account.
- **Each synthetic site serves real PDFs**: TD's savings and Visa statements,
  CTFS's October statement, BMO's January and February ones and a CommBank
  statement of the half year before its CSV (its site's last import moved to
  2021-05-01 so its run reads it, the CSV's windows and an empty one added).
  `tests/statement-pdfs.test.mjs` writes each from the tests' own synthetic
  answers (`tests/fixtures/*-statements.mjs`, no real statement; the TD and
  BMO ones were JSON, which the tree's private-data guard allows only in an
  adapter's `pages/`) and holds the pages to them (`ILCONTO_BLESS=1` writes
  them).
- **The harnesses read with the extension's reader** (`host.pdf`: runner/pdf.js
  with pdf.js in Node; `pdf: null` gives a runner that reads none), so each
  `expected.json` holds the statements' rows and balances, and the X-3a and
  X-3b browser suites, which compare each run with it in Chromium and
  Firefox, read the same PDFs with the background's pdf.js: the adapter, the
  runtime, the host's `pdf` operation and the reader end to end.
- **BIL reads its statements the same way** (`ilconto.bil` 1.4.0, X-3b's
  stream, written for the runner): a full run reads the statements of account
  and card statements it saves (`lines`), each checked (opening + rows =
  closing, a card's rows = its total), the API's rows winning where both
  cover a day; `pdf_unavailable` saves them as files only, any other refusal
  fails the statement's account. Its synthetic site's run is now a full one
  (no last import), serving three chained statements of account, the last
  straddling the API's first day, and a card statement whose total the
  second debits (`tests/fixtures/bil-statements.mjs`, in French, so
  `statementPdf` writes characters past ASCII in WinAnsi).

### CTFS's profile call stays refused (2026-12-02)

ADR-1009 left one X-3a item open: CTFS's profile call, which Il Conto's read-only
rules refuse. Looked at whole, against Il Conto's `main` at `9ae157def`:

- **What it is.** `POST https://www.ctfs.com/bank/v1/profile/retrieveProfile` with no
  body (the content script sent `undefined`, the adapter an empty string), the JSON
  and `csrftoken` headers of every CTFS call, answering the person's
  `registeredCards` (each card's masked number and its per-session
  `transientReference`, which every other call names). Not GraphQL: no query, no
  operation name. A POST, as all of CTFS's calls are; the other three
  (`retrieveBillingDates`, `retrieveTransactions`, `retrieveStatement`) pass.
- **Whether it changes anything.** Nothing shows it does: no body to carry a change,
  the content script called it first on every export (`fetchProfile`, `content/ctfs.js`
  before ADR-1041), it answers a list, and the synthetic site serves it as a static
  answer (`pages/profile.json`). It is a read in POST form. That rests on the
  content script and the name: no live check of it was made (none may be from here).
- **How the rules classify it.** `SafeActions` (`crates/app-browser/src/safety.rs`)
  splits the path into `bank`, `v1`, `profile`, `retrieve`, `profile` and finds the
  action word `profile` (ADR-0292's list: a `POST` to a profile is where a bank
  changes an address, a phone or an email). Il Conto's manifest check
  (`crates/adapter-manifest`, `writes[0].url: the read-only rules refuse it`) and the
  recipe check the X-3a suite uses (`safe_actions[0] ...: the read-only rules refuse
  it`) both refuse it, so Il Conto's catalogue lists the pack as invalid and its
  browsers never install it. The extension checks a bundled manifest with the
  runtime alone and holds the run to its four declared writes (ADR-1002), so it runs
  here.

**Decided: CTFS stays in the extension only, out of Il Conto's catalogue and
browsers** (superseded the same day by "CTFS reads its cards from session storage" below), until the user decides on a mechanism the rules don't have:

- *Declaring it as a read* isn't possible: Il Conto has no read-POST for a REST
  call. A `graphql` write is judged at its host's root only because every runner
  holds it to queries; a known page write stays blocked; a consented address
  (ADR-0635) is refused without asking when the rules refuse it. Every declared
  REST write is judged by the rules.
- *Fixing the classifier* would weaken it for every adapter, which is never done to
  let one through. A rule reading `retrieve<Word>` as a read (ADR-1003's earlier
  suggestion) wouldn't even pass this call: `profile` is also its own segment,
  `/profile/`. Passing it needs `profile` dropped or every word after a read verb
  ignored, and `retrieve` names actions too (a PIN or a password sent again).
- *It doesn't write*, so there is nothing to replace with a read, and no other call
  known from the content script gives the cards' `transientReference`.

What would let it into Il Conto, each the user's to decide or the operator's to
check:

- **The user:** a reviewed, per-adapter exception to the read-only rules (one exact
  URL, method `POST`, perhaps an empty body only, honoured only for a pack a
  signed repository reviewed), a new mechanism in Il Conto's manifest and every
  runner, with its own ADR.
- **The operator, on the live site:** whether the signed-in CTFS app keeps the
  cards' `transientReference` where an adapter may read it without the call (its
  `sessionStorage` or `localStorage`, under one fixed key, which the `read_storage`
  capability reads), checking only whether such a key exists and its name, never
  copying a value. If one does, the adapter can read the cards from it and drop
  the call.

Tests: `tests/adapters-x3a.test.mjs` keeps CTFS's refusal as the one allowed, its other
writes passing, so a rule change in Il Conto that lets it through fails the suite and is
looked at here.

### CTFS reads its cards from session storage (2026-12-02)

(Its profile read stands; how it got the `csrftoken`, by capture, is superseded by
"CTFS takes its csrftoken from its cookie" below: 1.2.0 was reverted after its live run,
then re-applied in 1.2.1 with the cookie.)

The operator checked the live site, as "CTFS's profile call stays refused" above asked
(the user signed in; key names and two booleans per key only, no value copied,
`~/ilconto-tools/queue/ctfs-storage.md`): on the Account Summary
(`/content/dash/en/private/Summary.html`) the app keeps the retrieveProfile answer in
`sessionStorage` under `profile`, with `registeredCards` and each card's
`transientReference`; `selectedCard` and `cardholder` hold one card's reference. Signed
out, `sessionStorage` is empty. That settles the decision above.

**Decided: CTFS reads its cards from `profile` and the call is gone** (`ilconto.ctfs`
1.2.0):

- **The capability.** `read_storage` with the one key `profile`, shown at approval as
  every adapter's storage keys are; the write `POST /bank/v1/profile/retrieveProfile` is
  dropped. Its three other writes passed the rules already, so the manifest now passes
  Il Conto's read-only rules whole: the runtime's check and the recipe check of the X-3a
  suite, and Il Conto's own manifest check with `SafeActions` (`crates/adapter-manifest`
  with `crates/app-browser`'s rules, at the pinned commit). CTFS is no longer limited to
  the extension: Il Conto's catalogue takes its pack and its browsers may install it.
- **The profile is checked, never said.** It must be JSON with a non-empty
  `registeredCards` list, each card a `transientReference` string and a masked
  `maskedCardNbr` (mask characters and digits, at least four masked, ending in four
  digits: a whole card number is refused, never used). The account is the last four
  digits, as before; a card without its number is no longer named `card-<n>`, the profile
  is refused instead. No value of it is logged or put in a reason; the runtime keeps its
  tokens as secrets, as it keeps any value read from storage.
- **How a run without it ends.** No `profile` (a new tab, or one that never showed the
  Account Summary): `failed`, "Open your Account Summary on CTFS, then run again", before
  any request and without waiting for the `csrftoken` capture. One not as above:
  `site_changed`, the same words and what is wrong ("its card 1 of 2 has no
  transientReference"). Neither is `signed_out`: a signed-out session holds no profile
  either, but so does a signed-in tab that never opened the summary, so only CTFS's own
  answers (401, 403, its sign-in page), and the runner's sign-in redirect check, end a run
  signed out, as before.
- **Where it is read.** The run's tab is a copy of the person's (ADR-1002), which copies
  its session storage, and Update all takes the site's open tab when there is one; a run
  from a new tab finds no profile and says to open the summary. The guard blocks the
  app's own retrieveProfile in the run's tab (an undeclared write), so the run relies on
  the copy, not on the app writing it again.

Not verified live (no live check from here): that the key survives the run's copy and
the reload the `csrftoken` capture makes, and that its cards are the ones the call
answered. The operator's one run of CTFS from a tab on the Account Summary checks both.

Tests: `tests/adapters-x3a.test.mjs` holds CTFS's writes to the rules as every other
adapter's (no refusal is allowed any more) and that the profile call it dropped is still
refused; `tests/adapter-ctfs.test.mjs` covers a present, a missing and a malformed
`profile` (the harness's `session_storage` fixture, which the browser suites put in the
person's tab).

### CTFS takes its csrftoken from its cookie (2026-12-02)

The operator ran 1.2.0 live (the user signed in; values never printed): the profile was
read in the run's copied tab (one card), but the run ended `signed_out` with no
transaction. CTFS's app sent no `csrftoken` header while the run waited, so every request
went out with `undefined`: in the run's tab, a copy of the person's, the app makes no API
call of its own (its session storage already holds its answers; 29 requests to
`www.ctfs.com`, only the adapter's own carried the header). 1.1.0 got the header from the
page's own retrieveProfile, which the page doesn't make there either: after the revert to
1.1.0 it failed the same way. The site's own requests carry `csrfToken`, the value of its
`csrftoken` cookie (36 characters, readable by the page's script, not `HttpOnly`), with
`CSRF-Token: undefined`; retrieveBillingDates answered 200 with that header alone; and
1.2.0's code read one card, six transactions and a statement in a dry run in the page with
the cookie's value.

**Decided: 1.2.0's profile read, and the `csrftoken` from the cookie** (`ilconto.ctfs`
1.2.1):

- **The capability.** Il Conto's `read_cookie` (its ADR-1246, added for this:
  `{"names": ["csrftoken"]}`), the one cookie name; the run reads it from the run's tab's
  `document.cookie` on `www.ctfs.com`, so never an `HttpOnly` cookie or another site's.
  Flagged "needs trust" and shown at approval with its name, as a captured header is; the
  runtime keeps its value as a credential (never logged, output or put in a reason).
- **`capture_header` is dropped**, not kept as a fallback: the cookie is what the header
  carries, and a capture can't see a header the app never sends in the run's tab. With no
  capture the run's tab is no longer loaded again for it, so the copy keeps the profile as
  the person's tab had it.
- **Without the cookie**: the run sends nothing and ends `signed_out`, "CTFS's csrftoken
  cookie isn't set: sign in to CTFS again, then run again". Signed out, the person's tab
  holds no profile either, so that tab ends on the profile first ("Open your Account
  Summary on CTFS, then run again"); a tab with the profile and without the cookie is a
  session whose cookies went, which signing in sets again.
- **The manifest passes Il Conto's read-only rules whole**, checked with its manifest
  parser (`crates/adapter-manifest` with `SafeActions`, at the pin) as well as the
  runtime's check.

Tests: `tests/adapter-ctfs.test.mjs` covers the cookie present (its value the header on
every call, each body JSON with the app's content type, the value never said), missing
or empty (signed out, nothing sent), a name the manifest doesn't declare (refused), and
the profile present, missing and malformed; the synthetic site serves the profile in
session storage and the cookie (`harness.json`'s `page.cookies`, which the browser suites
set in the person's tab), no profile call.

### Consequences

- X-3a, X-3b and X-3c are done but for what the table leaves open; none of the
  new or changed adapters was run against its live site (no real page may be
  used here): the user checks each once, with their own session, and CommBank's
  server action id and CTFS's statement dates come from that check.
- The content scripts stay until X-5's switch, as before. (Retired by ADR-1041, 2026-11-28.)
- The pin moved to Il Conto's `main` (`5b3154a28`) once `feat/adapter-manifest-2` was merged.

## X-3a: Tangerine, TD EasyWeb, TD WebBroker, BMO

### Context

The extension's sites are content scripts (`content/<bank>.js`) against its own
`BankExtract` interface, with no guard of Il Conto's. The bank-adapters design ports them
to Il Conto's adapter package (a manifest of hosts, outputs, capabilities and writes, and
code against `ctx`), so the same adapter runs under the guard in the extension (ADR-1002)
and in Il Conto's browsers. X-3 does it in three streams, each its own adapters' files;
this ADR records what they share and, per stream, what each adapter became. X-3a is the
first.

### Decision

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
   - every adapter's harness run in Node (`tests/helpers/harness-x3a.mjs`, Il Conto's harness
     in JavaScript: `adapter.js` on the pinned runtime, a fake browser whose network layer
     blocks what the guard blocks) gives its `expected.json` (`ILCONTO_BLESS=1` rewrites
     it), with no refusal, nothing blocked and no canary in its logs
     (`tests/adapters-x3a.test.mjs`);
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
   - in both browsers (`tests/browser/bundled-x3a.e2e.mjs`), each adapter as the build bundles
     it gives its `expected.json` on its pages, served at the institution's own hosts by
     the test proxy only (nothing is forwarded, so no request reaches the real site),
     under a strict page policy; page code sending to hosts the adapter doesn't declare
     reaches nothing and is named in the notice while the run goes on; page code sending
     a write it doesn't declare reaches nothing and fails the run (`write_blocked`; since
     2026-11-29 it is listed with its path and the run goes on, ADR-1002 decision 26).
4. **The content scripts stay** until X-5 (Save files from a run, "Export all"): the panel
   exports through them, and they still read the statements' PDFs the adapters can't
   (below). They never share a world with a run (ADR-1002 decision 4). (Retired by
   ADR-1041, 2026-11-28: the adapters read the PDFs, ADR-1045, and the side panel runs them.)
5. **The build's page functions leave methods out** (`scripts/build-adapters.mjs`): a
   class's or object's method has a source (`name() {...}`) that isn't an expression, and
   page code is a function, so a bundled adapter may use classes.

#### X-3a's adapters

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

### What X-3a couldn't port, and what would unblock it

(As of `eq/a-3`; closed but for CTFS's profile and statement rows by "The ports finished" above.)

These are limits of the package format and its rules as pinned (`eq/a-3` at `5a54ff58c`),
which live in Il Conto (A-2's `crates/adapter-manifest` and `adapters/runtime`); this
stream doesn't change them. Each is the user's or Il Conto's to decide.

- **CTFS is not ported.** Every call needs the card's `transientReference`, which only
  `POST /bank/v1/profile/retrieveProfile` gives, and the read-only rules refuse that write:
  `profile` is one of their action words (`retrieveProfile` splits into `retrieve`,
  `profile`). A manifest declaring it fails Il Conto's validation, so the adapter could
  run in the extension but never in Il Conto's browsers or catalogue. It would need the
  rules to read `retrieve<Word>` as a read, or a reviewed exception for that URL.
  (The first wouldn't pass it, its segment `/profile/` holding the word too: "CTFS's
  profile call stays refused", 2026-12-02.)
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

### Consequences

- The four adapters give the same outputs in Node and in both browsers, under the guard,
  on synthetic pages only. **None was run against the live sites** (no real page may be
  used here): the user checks them once, with their own sessions. Two things only a live
  site can show: whether BMO's API needs session headers beyond the two captured (the
  content script replays every header the app sends), and whether a bank's own page sends
  a POST no manifest declares while a run goes on, which fails the run (ADR-1002 decision
  10).
- A TD EasyWeb run with bank accounts ends `partial` until the format can declare its
  history call.
- (Closed, but for CTFS's `retrieveProfile`, by "The ports finished" above.) **X-3a is not done** until Il Conto decides the limits above (a rule change or a
  reviewed exception for CTFS's `retrieveProfile`, a write naming one path segment for
  TD EasyWeb's history, and saving a file from bytes for TD's and CTFS's statements):
  CTFS, TD EasyWeb's bank-account history and TD's and CTFS's statements wait for it.
  These are Il Conto's changes (A-2's `crates/adapter-manifest` and `adapters/runtime`),
  never made from this repository.
- Moving an adapter's expectations is `ILCONTO_BLESS=1 node --test tests/adapters-x3a.test.mjs`
  and reading the diff.

## X-3b: ubank, ING Australia, CommBank, Vanguard Australia, AustralianSuper, Canada Life

### Context

The extension's 14 bank and broker clients are content scripts against `BankExtract`'s
client interface (`content/<bank>.js`, some with a page script), writing CSV files from the
panel. Decision 7 ports them to Il Conto's adapter package (an `adapter.json` naming every
host, capability and write, and an `adapter.js` against the runtime's `ctx`), so the same code
runs under the runner's guard (ADR-1002) here and in Il Conto's own browsers. The plan asks of
each: the package format, its manifest (ING's signing as `page-script`, flagged), synthetic
fixture pages and harness tests; of each stream: every adapter's harness run, and the guard
blocking anything outside its manifest.

### Decision

1. **One folder per adapter, `adapters/<name>/`** (merged: first named by its id, now by its
   name as the other streams' are, the id `ilconto.<name>`): `adapter.json`,
   `adapter.js`, `harness.json` (its synthetic pages, the page a run starts on with what the
   page holds: storage, the headers its own code sends, its own script; the run's `since` and
   `today`), `expected.json` (what the run gives) and `pages/` (a `site.json`, read as Il
   Conto's harness reads one, and its files). Only `adapter.json` and `adapter.js` go into a
   build (`scripts/build-adapters.mjs`); the rest is the adapter's tests, and what "Copy as a
   new adapter" (Il Conto's call 27) zips with it. Ids are `ilconto.<name>`, the licence the
   extension's (`AGPL-3.0-or-later`), the maintainer "Il Conto contributors".
2. **The harness is the extension's** (`tests/helpers/harness-x3b.mjs`): Il Conto's
   `adapters/harness` isn't pinned (it is TypeScript with linkedom), so the extension runs
   its adapters as that harness does, on Il Conto's pinned runtime: `adapter.js` in a context
   with only what the realm's scope gives (JavaScript's globals, URL, URLSearchParams, the
   text codecs, `defineAdapter`: no timers, `fetch`, `crypto` or `atob`), a fixed clock, a
   network layer blocking what the guard blocks (hosts outside the manifest, non-reads that
   aren't declared writes) underneath `ctx`, and page code (`ctx.page.run`) in a page context
   of its own where the page's script runs first. `tests/adapters-x3b.test.mjs` runs every
   adapter's fixtures and compares `expected.json` (`ILCONTO_BLESS=1` writes it); `tests/
   browser/bundled-x3b.e2e.mjs` holds both browsers to the same file, the proxy answering each
   adapter's own hosts locally for the run (they are never reached; `state.hosts` in
   `tests/browser/sites.mjs`), and a route may match a form's field (`/AccountNumber`) as it
   matches a JSON body's. Each adapter has its own unit tests besides (`tests/adapter-<name>.test.mjs`),
   and the coverage gate holds every `adapters/*/adapter.js` to 100% of its lines.
3. **The guard, per adapter, in both browsers**: page code sending to a host the manifest
   doesn't name, and a POST it doesn't declare, reaches nothing, both are in the run's
   notice, and the blocked write fails the run (`write_blocked`; since 2026-11-29 the page's
   own write is listed with its path and the run goes on, ADR-1002 decision 26). In the harness, `ctx` refuses
   them (`host_not_declared`, `write_not_declared`) and the network layer blocks them from
   page code.
4. **Rows keep the ids and sources the content scripts gave them** (`ubank_<id>`,
   `ing_<last4>_...`, `cba_...`, `vg_...`, `as_...`, `cl_...`; `source` `ubank`, `ing`,
   `commbank`, `vanguard`, `australiansuper`, `canadalife`), so what the CSV files imported is
   found again. **Account ids never carry a full account number** (the runtime's accounts
   schema): ING's and AustralianSuper's are now the last four digits and a checksum of the
   number (`1111-d6326329`), so those accounts are mapped once more in Il Conto; the others
   were already the site's own ids. The checksum is unkeyed and 32 bits: it keeps the number
   out of sight, not out of reach (the number can be found again by trying those of its shape).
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
   never share a run (ADR-1002 decision 12). (Done by ADR-1041, 2026-11-28: every content
   script, page script, header capture and their tests are gone; the side panel is the
   sources list with Export all, Export to Il Conto and Save files.)
10. **Synthetic only**: each adapter's pages are the routes of its `site.json`, no file larger
   than 16 KiB, every account, name and token made up (`*.SYNTHETIC-*` for the tokens, which a
   test checks are in no output, log or progress line). The tree check
   (`tests/identity-build.test.mjs`) allows an adapter's `harness.json`, `expected.json` and
   `pages/` only.

### Consequences

- The six adapters run under the guard in both browsers and give what the harness gives.
- Il Conto receives balances and investment lines from these sites, not adjustment rows; the
  CSV files the panel saves are unchanged until X-5.
- What the reviews of the real sites must check, which synthetic pages can't: the session
  carries into the run's tab (a copy of the person's, ADR-1002) for ING's in-memory key and
  Vanguard's and AustralianSuper's in-memory tokens (the copy loads the page again; the app
  must sign its requests again for the capture, or keep its key); the user's own sign-in
  confirms each before X-5 removes a content script.

### Known limits

- (Narrowed by "The ports finished" above; Chrome still holds the page's own requests to the URL only.) **An RPC endpoint declared as a write opens every action it carries.** The guard matches a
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
- (Ported 2026-11-27.) **CommBank's statement PDFs**, its history before June 2021 (from
  July 2019), are read by the adapter as code, the content script's parser ported, now that
  the runtime has a PDF reader (`ctx.pdf.read(file, {layout})`, the `pdf` capability, shown
  at approval as reading the PDF statements the run saved; no OCR, no model). The adapter
  lists each account's statements (the statements page's RSC, by financial year, GETs),
  downloads each with NetBank's second server action, `downloadStatementPDFBase64` (its id
  read from the scripts and declared in `server_actions` like the export's; a release that
  changes it fails only the accounts with statements to read, never the run), saves it
  (`ctx.saveFile`, `download_bytes`, PDF, 32 MiB) and reads it in the `cells` layout: the
  table's columns from each page's header, a debit or credit told by where its amount
  ends, wrapped descriptions joined, a row carried over a page break, the margin's print
  code dropped, the year of each "DD Mon" the one in the statement's period, DR balances
  negative, `Nil` zero, an amount missing taken from the balance change (logged).
  - **The rule where the CSV and the statements both cover a day: the CSV's rows win.**
    Statements fill only before the CSV's first transaction (as BMO's eStatements fill
    before its API's windows), from `since`, and only when the run reaches before both the
    CSV's start (2021-06-01) and its first row; a run whose CSV failed a window reads none
    (they wouldn't join).
  - **Each statement is checked**: its opening balance and its lines must make its closing
    balance. One that doesn't (or the reader refuses, a scanned PDF or a limit) fails its
    account with the difference or the reader's reason and goes to Il Conto as a file
    (`statements`, `commbank_statement`, with its period) instead of rows; the others are
    still read. A statement that doesn't open at the one before's closing, or statements
    that don't end where the CSV starts, fail the account too (their rows stay).
  - Rows read from statements get ids of their own, `cbs_<account>_<date>_<cents>_<balance>`,
    distinct by construction from the CSV's `cba_...` (the content script gave statement
    rows the `cba_` form too, so those it imported aren't matched by id); each statement's
    opening and closing balances are balances. **Amended 2026-11-29: statement rows take the
    content script's `cba_` form again** (`content/commbank.js` before `b5bc2da` gave the
    statements' rows and the CSV's one form), as Costco's and Loblaw's receipts took the
    content scripts' ids (ADR-1004, decision 4, amended): Il Conto keys a row by its account,
    `source` (`commbank` for both) and id, and doesn't match by content a row whose
    transaction already has an id from that source, so each statement row the content
    script imported would have come back as a second transaction. The two never share an
    id: statement rows are dated before the CSV's first row and the id holds the date.
    `tests/adapter-commbank-statements.test.mjs` pins a statement row's id and that two
    runs give the same ids. Version 1.2.2.
  - Without `ctx.pdf` (an older runtime) the statements are only saved as files and the
    log says so. Fixtures are synthetic: the reader's cells written by hand on the
    content script's layout (`tests/fixtures/commbank-statements.mjs`), no real statement.
- **AustralianSuper** reads one page of the ledger, as the client did; more pages fail that
  account, saying so.
- **ubank's `x-request-context`** is `/` (the client sent the page's path; an adapter doesn't
  see the page's URL).
- **Canada Life** waits up to 15 s for the app's next request, ING up to 15 s for the app's
  token and key, and the capture up to 15 s for a header, before each says the session
  can't be joined.


## X-3c: Wealthsimple (Morgan Stanley at Work and Fidelity NetBenefits to come)

- (Its second part, Morgan Stanley and Fidelity, is "The ports finished" above.) **X-3c is not done.** Its first part (this branch) ports Wealthsimple only. Morgan Stanley,
  Fidelity, the grants output, the equity rows and call 7's confirmation wait for the Il Conto
  change and the new pin described under "Not done here". Until they land, the stream stays
  open, and so does Q-3's merge gate (call 7)

### Context

The extension's 14 bank and broker exporters are content scripts (`content/<site>.js`) that
call the site's own APIs with the page's session and write CSV files from the side panel.
The design's Decision 7 ports them to Il Conto's adapter format, so the same code runs under
the same guards in the extension and in Il Conto's browsers (ADR-1002 for the extension's
runner). X-3c takes Wealthsimple, Morgan Stanley at Work and Fidelity NetBenefits, the last two
with RSU grants as an output (Q-4's grants rows), and confirms call 7's investment header.

The runtime is Il Conto's, pinned in `vendor/ilconto/` at `eq/a-3` `5a54ff58c` (ADR-1002,
decision 1).

### Decision

1. **A bundled adapter is a folder `adapters/<name>/`**: `adapter.json` (its manifest, checked by
   the pinned runtime at build time, `scripts/build-adapters.mjs`), `adapter.js`, and
   (merged: first in a `fixtures/` folder, now beside them as the other streams' are)
   `pages/`: synthetic pages in Il Conto's `site.json` format (the format of Il Conto's
   example site, `adapters/harness/src/site.ts`: routes by method, URL and JSON-pointer
   matches on the body, a bearer the route needs), `harness.json` (the start page, the
   headers the page's own code sends, `since`, the clock), `expected.json` and
   `pages/canaries.json` (the synthetic names and tokens). Ids are `ilconto.<site>`, licence
   AGPL-3.0-or-later (real banks' adapters are the extension's, never Il Conto's, ADR-0980).
2. **Tested twice, on the same fixtures.** `tests/adapters-x3c.test.mjs` runs each adapter with the
   pinned runtime in Node (`tests/helpers/harness-x3c.mjs`: the runtime's guards and
   lockdown, the adapter compiled as the build wraps it, in the realm's scope,
   `runner/scope.js`), compares `expected.json`, checks every request against the manifest,
   that no token reaches an output, a log or the progress, and that every fixture file is a
   page the site serves with every token marked `SYNTHETIC`; then each adapter's own cases
   (signed out, the site changed, an account failing alone, errors). The coverage gate holds
   `adapters/*/adapter.js` at 100% of lines, as the runner's. `tests/browser/bundled-x3c.e2e.mjs`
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
   adapter's id, institution Wealthsimple; **amended 2026-11-29**: not the id, which Il
   Conto refuses (a record's `source` is `[a-z0-9_-]`, at most 50 characters, its
   import-core `staged_row` and statement balances, `bad_source`), so every row and balance
   the adapter sent was refused; the feed's rows are `feed` and the cashback
   `spend_cashback`, the content script's sources for the same records
   (`content/wealthsimple.js` before `b5bc2da`), as decision 2 of X-3a keeps the other
   ports'; the accounts and balances, which the content script never wrote, are
   `wealthsimple`. Il Conto keys an import API row by its account, `source` and id, but the
   content script's rows reached it only as CSV files, whose import gives every row the
   source `csv` (`crates/importers/src/csv.rs`): those rows are found again by their
   content, not by id, whatever source the adapter writes. `tests/adapter-sources.test.mjs` holds every bundled
   adapter's code, its run and its signed catalogue pack to Il Conto's rule. Version 1.0.2),
   and each cash account's balance today as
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
   ports follow the design, not the content script (for Fidelity's core fund **amended
   2026-11-29**: the content script was right, "Fidelity's core money-market fund is the
   cash" above):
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

### Not done here: what Fidelity and Morgan Stanley need from Il Conto first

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

### Alternatives considered

- **Port Morgan Stanley with one captured token,** or by trying each token it saw on each API:
  the first fails two APIs of three, the second sends the bank requests with the wrong
  credential and still sees only the last token after the page loads.
- **Declare Fidelity's writes per person** (a local adapter): a bundled adapter is one
  manifest for everyone, and its approval would show a person's id.
- **Delete the content scripts with their ports now:** the panel's CSV export would stop for
  the person until X-5.
- **Keep `BALANCE_ADJUSTMENT`** in Wealthsimple's transactions: a balance is a record of its
  own in Il Conto's import API, and an invented row hides the gap reconciliation would show.

### Consequences

- Wealthsimple runs under the guard in both browsers and in Il Conto's browsers with the same
  code; the panel keeps the content script until X-5.
- Adding an adapter is a folder; the build, the Node harness, the coverage gate, the tree
  check and the browser runs pick it up.
- Fidelity and Morgan Stanley wait for an Il Conto change to the manifest and runtime (A-2's
  crate and package), and a new pin; X-3c, and call 7 with it, stay open until then.

## Loblaw's barcodes (2026-12-27)

Decided with the user 2026-12-27 (the operator's checks in their browser that day); the
numbers below are the designer's call. Loblaw's order history gives no barcode for most
lines, so Il Conto couldn't match its products with other stores' or with its barcode
sources. PC Express' product API has them: `GET
https://api.pcexpress.ca/pcx-bff/api/v1/products/<article>_<unit>?lang=en&date=<DDMMYYYY>&pickupType=STORE&storeId=<store>&banner=<banner>`,
with the headers the page sends the API (the adapter's `CAPTURED` set, as for its order
calls), answers 200 with a top-level `gtin`, a GTIN-14; without the query, 400; a product
no longer sold, 404. `ilconto.loblaw` 1.0.12 reads it:

- **Each article once.** The article number as the order gives it (Il Conto's `item_code`,
  `21428818`, `20070449001`) takes its unit: the order's own suffix alone when it has one,
  else `_EA`, then `_KG` on a 404. The query is today's date, the order's store (`storeId` of its
  pickup location; a line of an order without one isn't asked) and its banner's PC Express
  name (`loblaw`, `nofrills`, `superstore`, ...; `loblaw` for one it doesn't name). Only a
  line with no barcode of the order's own (`upcs`) is asked for.
- **What it puts on the line**: a code with a right GS1 check digit as the line's `gtin` and
  in its product's `gtins`; a produce code, nine zeros, the 4-digit PLU and a last digit
  (`00000000040113`, whose last digit isn't GS1's: that would be 2), as the line's `plu`
  (`4011`), never as a GTIN, and only from 3000 to 4999, the PLUs Il Conto takes (a
  store's own code outside them would hold the whole receipt as `not_a_plu`); since 1.0.14
  never a restricted-circulation number (below); anything else as none.
- **Paced and capped**: each request 1.5 s after the one before (`ctx.extension.wait`,
  ADR-1002 decision 41; back to back in Il Conto's harness, which has no pause), at most
  100 products asked a run; the rest are logged as "N products on the receipts read this run
  still lack a barcode" (a log line, in English as every line of the run's log is; worded so
  since 1.0.14, below), and the receipts Il Conto has that are still to read again as "N
  receipts Il Conto already has still to read again for their barcodes, next run", the
  measure of what is left.
- **Stops without stopping the import**: a 401, 403 or 429, a page in place of JSON (a bot
  check: nothing of it is run or answered), or three failures in a row stop the lookups for
  the run, logged; the receipts go out as they are, and the run ends as it would have.
- **Remembered** in two parts (ADR-1002 decision 41; split in 1.0.13, below). PC Express'
  answers, Loblaw's data and not Il Conto's state, are cached (`ctx.extension.cached`/`cache`,
  kept as the run ends whatever becomes of its export): each barcode found, each product
  without one (404, or no `gtin`) with the day it was asked, asked again after 90 days (a
  product back on the shelves gets its barcode within a season). Compact (numbers in base
  36, the GTIN without its check digit) and held under the extension's 16 KiB: past 15,000
  characters the products gone longest ago are dropped first, then those seen longest ago,
  asked again if seen again. What depends on Il Conto having taken the receipts, the newest
  order still owed barcodes (`owed`), is kept (`ctx.extension.kept`/`keep`), only once Il
  Conto took a complete run. Without both (Il Conto's harness and apps) a run asks for its
  own receipts' lines only, and remembers nothing.
- **Receipts Il Conto already has get them too.** The adapter sends only the receipts from
  `since` on (a week before the last export), so an older one would never carry a barcode.
  With nothing kept yet (the first run of 1.0.12, a first export, one after "Export
  everything again") every order older than the run's is owed its barcodes; after that, the
  orders from the newest one kept as owed. A run walks the orders newest first: its own
  receipts, then each older owed one, its details read again (at most 100 a run) and its
  products asked within the same 100. An older receipt whose lines took a barcode is sent
  again, everything else as before (the same id, lines, amounts); one that took none isn't.
  The walk of older orders stops at the first that still lacks a barcode it couldn't ask for
  (the cap, a stop, a failure, or a newer receipt still lacking one), and that order is
  where the next run starts. **Il Conto takes such a receipt** (one it holds, sent again
  with the same id and nothing new but `gtin`, `plu` and `product.gtins` on its lines) as
  another version of it: its receipts import already writes one (`updated`) while nobody
  changed the receipt there, and holds it (`edited_here`) otherwise; adding the barcodes to
  the lines and products it has, nothing else changed, in both cases is Il Conto's side of
  this change, built apart.

**Amended 2026-12-27 (1.0.13, the user's call after the operator's retest).** In 1.0.12 the
answers were kept with `owed`, so only once Il Conto took a complete run: when the send
failed (Il Conto answered 409, fixed there apart) nothing was kept, and the next run asked
PC Express about the same 100 products again. Since 1.0.13 the answers, found and 404, are
cached however the export ends, through `ctx.extension.cache` (added to the extension's
realm for it, ADR-1002 decision 41 as amended that day), while `owed` still moves only with
a complete run Il Conto took. A failed send therefore sends the same receipts again next
run, the older ones read again from where the walk was, without asking PC Express for a
barcode it already gave.

**Amended 2026-12-27 (1.0.14, the operator's report).** PC Express gives some in-store items
a restricted-circulation number as their `gtin`, EAN-8s from 0 or 2 (`000000260xxxxx`,
`00000000706865`): a store's own number, no product's barcode, which Il Conto keeps out of
its products' barcodes (its ADR-0965) and Open Food Facts matched to unrelated products.
The adapter now treats such a code as none, mirroring Il Conto's `Gtin::restricted`
(crates/item-codes) exactly: after the GTIN-14's indicator digit, an EAN-8 (five zeros
first) from 0 or 2, or the prefixes 02, 04, 05, 20 to 29, 980 to 984 and 99. The produce
case is read first, so a PLU (nine zeros, its four digits and one) stays a PLU. The same
holds for the order's own codes (`upcs`) and for a barcode 1.0.13 cached: a restricted one
is dropped from the cache and its product asked again (then cached as without one). And
the log's count of what is left was misleading: "N products' barcodes still to read, next
run" counted only the products on the receipts the run read (a run that stopped early said
1 with some 280 left), so it now says "N products on the receipts read this run still lack
a barcode", the receipts Il Conto has still to read again being the real measure.

## Amazon's own documents (2026-12-27)

At the user's request, after Il Conto's ADR-1431 (`main` at `773d6cf830`): a receipt keeps
the store's own document (`receipts[].document`: `media_type`, `file_name`, `sha256`,
`data`), sent only to a server whose `GET /api/v1/version` lists `receipts.store_document`,
and only on a receipt with lines. What the operator found on every Amazon store: each
order's "Invoice" menu (`/your-orders/invoice/popover`) offers its "Printable Order Summary"
(`/your-orders/order-details/printable`), and for some orders the seller's own invoice, a
PDF. The six Amazon adapters (one code, ADR-1004) read them since 1.7.0; the numbers are
the designer's call.

- **Only for an Il Conto that keeps them.** The run is told what its Il Conto takes
  (`ctx.extension.takes`, ADR-1002 decision 41 as amended that day); without
  `receipts.store_document` (an older Il Conto, a run for files alone, by hand, Il Conto's
  harness) no document is fetched, and the export drops a receipt's `document` for a server
  that doesn't list it (`receiptsFor`). A run for both keeps them in its file too.
- **Which document.** Each order's menu, by the link its details page gives (an anchor or a
  popover's `url`; else by its number, `?orderId=`), fetched with GET like its other pages.
  One seller's invoice there, on the store's own host (`/documents/download/...` or a
  `.pdf`), is fetched and sent as `application/pdf` when its bytes are a PDF. Several (one a
  shipment), one on another host (its host said in the log, never fetched: the manifest
  declares only the store's host), or one that isn't a PDF: the menu's printable summary
  instead, the whole order's. A summary that doesn't name its order is no document.
- **The saved summary is inert** (`savedPage`), though Il Conto serves it with `sandbox` and
  `default-src 'none'` anyway: its scripts, `noscript`, frames, embeds, style sheets
  (`link`), `base`, `meta`, templates, form fields and buttons, media, what Amazon hides
  (`aok-hidden`, `[hidden]`) and comments are removed; a form keeps its contents without
  the form; every event handler, `data-` attribute (page state) and attribute naming an
  address goes, but an `href` to the page itself and a `data:` picture; a link keeps its
  words; remote pictures go (their host, Amazon's image host, is a third party the run
  doesn't fetch from); its own `<style>` and `style=` stay, without `@import` and every
  `url()` but `data:`. Its head then declares UTF-8, the same policy as a `<meta>`, and a
  few styles of its own (its style sheets are on that other host). What remains is what
  Amazon prints: the order, its items and amounts, the name, address and card ending.
- **Bounded.** At most 30 orders' documents a run, the newest first, after the product pages
  (a limit there costs only documents), each at most 10 MiB (the format's) and 24 MiB a run
  together; one larger is left out (a seller's invoice for its summary). Back to back like
  the adapter's other fetches; a 429 or 503 (its Retry-After said) or the robot check stops
  them, the receipts kept and the run as it was; after the product pages stopped so, none is
  asked for.
- **Fetched once.** The orders sent with their document are kept (`ctx.extension.keep`,
  `{v: 1, documents}`, their numbers without dashes, the newest first, at most 600 under the
  extension's 16 KiB), which the extension holds only once Il Conto took the run (ADR-1002
  decision 41); a later run fetches none of those again. An order Il Conto has complete
  isn't read at all (ADR-1329), so a receipt sent before 1.7.0 gets its document only
  after "Export everything again", 30 a run (until 1.7.2's backfill, below).
- **The hash and base64 in the adapter.** An adapter's scope has no `crypto` and no `btoa`
  (`runner/scope.js`), and the pinned runtime's schema needs `sha256` with the bytes: so
  the adapter holds a SHA-256 (FIPS 180-4) and a base64 encoder of its own, some 50 lines,
  tested against Node's. Giving every adapter `crypto.subtle` was weighed: a wider scope for
  all adapters, which Il Conto's harness and apps don't have either.
- **Privacy.** The document holds the person's name and address as Amazon prints them, the
  one place the format allows them (ADR-1431: its `data` and `sha256` aren't scanned); the
  receipts' other fields still hold none, and the log says counts and hosts only. File
  names use the receipt's id (`amazon_111_..._invoice.pdf`, `..._order_summary.html`), as
  Il Conto's card check scans file names and a dashed order number may read as a card.
- **Not checked live.** No page was loaded for this change: the menu's address and its links'
  shapes are the operator's report; which host serves a seller's invoice isn't known. The
  adapter fetches it only from the store's own host (`www.amazon.<tld>`, declared); if
  Amazon serves it elsewhere, or redirects there, the log names that host, and declaring it
  is a manifest change the person approves on update. The operator's first live run with a
  seller's invoice settles which host it is.
- **A redirect off Amazon fails only its fetch** (amended 2026-12-28, 1.7.1, at the
  coordinator's request before release: in 1.7.0 the guard's block of such a redirect failed
  the person's whole run once, the adapter then sending this version's summaries instead, and
  with the live site unseen that first failed run was the likely case). Each seller's invoice
  is now fetched after `ctx.extension.stay(url)` (ADR-1002 decision 41 as amended that day):
  the guard still blocks a hop to a host the manifest doesn't declare, as it blocks any, but
  the runner then fails only that request (`redirected_away`, with the hop's host), the
  adapter names that host in its log ("a seller's invoice was on or led to ..."), never the
  URL's path or query, and sends the order's printable summary instead; the run goes on.
  Without `stay` (an older extension) no document is fetched. The pinned runtime's
  `ctx.fetch` has no `redirect` option, and a page's `redirect: 'manual'` reports no target,
  so the guard's own record of the blocked hop is what names the host. 1.7.0's mark in
  `ctx.extension.cache` is gone with it: 1.7.1 caches nothing.
- **The backfill** (amended 2026-12-28, 1.7.2, the operator's retest: "2 orders Il Conto
  already has, complete, were not read again", then "Nothing to send", so every receipt sent
  before 1.0.30 kept its drawn receipt for good). Il Conto now says of each known receipt
  whether it keeps the store's own document (`document`, listed as `import.known.documents`,
  Il Conto's ADR-1283 as amended that day; the pin moved to Il Conto's `main` for its
  runtime 0.1.5, whose `ctx.known.receipts()` gives `document` only from an Il Conto that
  sends it). For a run whose Il Conto takes documents, an order Il Conto has complete with
  `document: false`, not kept as sent with one before, is read again like a new order, its
  details, charges and returns as before: only orders of the days the run reads (their
  charges are in this run's Your Payments, so the receipt goes as it was), at most 30, the
  newest first, sharing the run's 30 documents and 24 MiB with the new orders. One that gets
  its document is sent again with it, which Il Conto's import takes as `updated` with
  `changed: ["document"]`, edited receipts too (Il Conto's ADR-1431 decision 3); one that
  doesn't (the limits, a menu that didn't read) isn't sent again. The log says how many were
  read again and sent, and how many Il Conto still has without one, of any day ("a run from
  an earlier day reads it"). An Il Conto without the flag (`document` absent) gets no
  backfill, as before.
- **The older backfill** (amended 2026-12-30, 1.7.3, the operator's live run of 1.7.2: "146
  orders Il Conto has still lack the store's own document: at most 30 a run are read again
  for it, the newest first, of the days the run reads", orders no run's days reach). Il Conto
  now takes a receipt sent before as its store's document alone (`{id, document_only: true,
  document}` among a file's receipts, format 1.4, listed as `receipts.document_only`, Il
  Conto's ADR-1454; the pin moved to Il Conto's `main` for its runtime 0.1.6, whose receipt
  output takes one): nothing else of the receipt is read or changed, so an order outside the
  run's days goes without its charges, and the stored receipt never changes. The rules
  (designer's call within the user's decision of 2026-12-30):
  - Only for a run the person started whose Il Conto lists both `receipts.store_document` and
    `receipts.document_only` (the runner tells the adapter both in `ctx.extension.takes`, and
    sends a document alone to no other server); documents off, an older Il Conto, a run for
    files or the harness: none.
  - The candidates are Il Conto's own (`ctx.known.receipts()`): complete, `document: false`,
    an order number of the store, not kept as sent with a document before, and not of the
    run's days (those listed from the day before `since`, which the 1.7.2 backfill reads). The
    newest first by the day Il Conto has (`date`); one a run tried without getting its document
    (kept as `tried`, at most 50) goes last next run, so one that never gets one blocks no
    other.
  - At most 10 a run (`OLDER_DOCUMENTS`: about a page of orders more a run, each its "Invoice"
    menu by its number and then its invoice or printable summary, two or three requests,
    fetched as the run's other pages are; 146 owed take 15 runs), after the run's own
    documents and inside what they left of the run's 30 documents and 24 MiB. A rate limit's
    answer or the robot check stops them (said, the run's receipts sent as read); so does a
    stop of the product pages or of the run's own documents. Only the manifest's declared
    hosts, as for any document; no sign-in page is read (one stops them as the robot check
    does).
  - Each sent goes after the run's receipts as its document alone (`ctx.output.receipts`), is
    kept as sent with its document (the same list as 1.7.0's), and Il Conto answers it
    `updated` with `changed: ["document"]` (`unchanged` for the same bytes).
  - The log says how many older orders were read for their document and how many were sent,
    why they stopped, and how many Il Conto still has without one.
