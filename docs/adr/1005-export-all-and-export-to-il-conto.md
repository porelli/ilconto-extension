# ADR-1005: Export all, Export to Il Conto, Save files

- Status: Proposed
- Date: 2026-11-24; amended 2026-11-28 (several browsers linked to one Il Conto, below; decisions 6 and 7 by ADR-1041) 2026-12-19 (a run for Il Conto ends once Il Conto took it, Send again, a store's first export, below) and 2026-12-21 (a later export to Il Conto starts from what Il Conto has when that is less, decision 13) and 2026-12-23 (To Il Conto alone by default once connected, decision 14; back past the last export only when Il Conto lacks what it was sent, decision 15) and 2026-12-24 (account by account, decision 15; a run partial only because a part of it stopped, decision 16) and 2026-12-25 (a stop lifted by loading a page in the person's tab waits for that page, decision 17; a site check before any read too, whatever the destinations, below)
- Builds on ADR-1002 (the runner in the extension), Il Conto's ADR-0050 (the OAuth server, the `ilconto-extension` client), ADR-0051 and ADR-0585 (the import API's batches and balances), ADR-0661 (review batches and per-source trust), ADR-0991 (provenance of pushed data), ADR-0952/0953 (`ilconto.receipts` and its import) and ADR-0984 (the grants import); stream X-5 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md`, the bank-adapters design's goals 4 and 5 and Decision 6
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

The bank-adapters design asks the extension for "1-click" exports (goal 4: "Export all" runs
every configured source, opening each site in a tab as needed, asking the person to sign in
only where they're signed out, and shows per site what was fetched, partial or failed) and
for results that reach Il Conto directly (goal 5: "Export to Il Conto", signed in with the
first-party OAuth client `ilconto-extension` by the device or PKCE grant with `import:write`,
pushing rows and balances to the import API and receipts as `ilconto.receipts`; "Save files"
stays). Decision 6 has the extension send the adapter's id, version and review state with each
batch. ADR-1002's runner gives one run at a time in a tab it owns, under a guard that blocks
everything but the adapter's hosts, and a report (outcome, outputs, files, notice, the
adapter's kind, id and version) that is the extension's to send or save.

## Decision

1. **Sources** (`runner/export-all.js`): the adapters the person chose for "Export all"
   (bundled, local, or a recipe entry from the catalogue once X-6 brings it), each with the
   https page its run starts on (on the adapter's hosts; the first host by default), the day
   its first export starts from (optional) and, **per destination**, the moment it last
   reached it (`last.ilconto`, `last.files`), kept in `storage.local`. A run starts a week
   before the earliest of the chosen destinations' last exports (from the first day for one
   that got nothing yet), so rows only ever saved as files still reach Il Conto later, and the
   other way round; Il Conto drops what it already has, by canonical id. A run for Il Conto may
   start earlier still, by what Il Conto has (decision 13). Only a complete run
   moves a destination's day: Il Conto's once it was sent there without error, files' once the
   export page saved them (from a run that was for files).
2. **Export all** runs every source, or the ones named, one after the other, through the
   runner with `trigger: 'all'`: each in a copy of a tab of the person's open on the source's
   site (an `https` page of one of its hosts, its page's host first, then the active tab, then
   the one used last), as the popup's run copies its tab, so a sign-in kept in the tab's
   `sessionStorage` goes with it, never navigating that tab (amended 2026-11-27 and 2026-11-29,
   ADR-1002 decisions 22 and 25); else in a new background tab the runner owns at the source's page
   (ADR-1002's scheduled-run path), so the person's session in the browser goes with it.
   A source ends `complete`, `partial` (each account's reason), `signed_out` (with the
   adapter's reason), `site_changed`, `failed`, or `skipped` (paused by the person, ADR-1002
   decision 13). **Sign-in is asked only where the site signed the person out**: that source
   says so with "Sign in", which opens its page in an ordinary tab of the person's (no guard,
   nothing of the run), and "Export again". The extension never types or submits anything.
   One export at a time, from the moment it is asked for (a double click starts one: the
   second is refused before anything is awaited); no run by hand while it goes on, and it
   doesn't start while one does.
3. **Signing in to Il Conto: the device grant only** (RFC 8628, ADR-0050), client
   `ilconto-extension`, scope `import:write` and nothing else (it reads nothing). The person
   types their instance's address (https, or http on this computer: 127.0.0.1, localhost,
   [::1]); the page asks the browser for that host (`permissions.request`, from the click;
   optional host permissions `https://*/*` and the loopback ones, without a port, which
   Firefox refuses in a pattern), the background asks for a code, the page shows it and opens
   the instance's own approval page (refused if Il Conto names a page on another origin), and
   polls at the interval Il Conto sets (`slow_down` adds 5 s). While an adapter runs, the
   guard blocks the extension's requests outside a tab, these too: a connect is refused,
   saying to connect once the run ends, and a sign-in waiting for approval stays pending
   without asking Il Conto until it ends. PKCE through
   `identity.launchWebAuthFlow` was not taken: its redirect URI names the installed extension,
   which an instance admin would first have to add to `oauth.extension_redirect_uris`, and the
   device grant needs nothing on the instance.
4. **The tokens** (access an hour, refresh rotated at each refresh) are kept in
   `storage.local`; the device code only in `storage.session`. Every request to the instance
   sends no cookie (`credentials: 'omit'`, so a session the person has there in the browser is
   never used), follows no redirect and isn't cached. A token near its end is refreshed first;
   a 401 refreshes once and retries; a refresh Il Conto refuses forgets the connection and
   says "connect it again". "Disconnect" revokes the refresh token at the instance
   (`/oauth/revoke`) and forgets both.
5. **What goes to Il Conto, after each run's guard is gone** (the guard blocks the extension's
   own requests outside a tab while a run goes on), and before the next run starts:
   - transactions and investment activity with the balances as **review batches**
     (`POST /api/v1/import/review-batches`, up to 20,000 records and 1,000 balances each), not
     plain batches: a review batch is what Il Conto's own runners send for a site's run, so its
     clean runs count towards the source's trust (ADR-0661), and records of accounts nobody
     mapped wait in the account-mapping inbox as with batches;
   - every row and balance under **the source Il Conto's own runners give the adapter's**:
     `plugin_<id with dots as underscores>`, or `plugin_` and 32 hex digits of the id's
     SHA-256 past 50 characters (`run_source`). The import API takes no dots in a source, and
     one source for both places lets Il Conto find what it already has, whichever runner read
     it;
   - **provenance** on each batch: the adapter's id and version from the run's report, its
     name from its manifest, and its review state: `reviewed` for a bundled adapter (it ships
     reviewed with the release), `unreviewed` for a recipe, whatever its entry says of itself
     (the entry is data a message gave and storage keeps; only the signed catalogue may say a
     recipe was reviewed, so X-6 looks the state up there when it sends), `local` for a local
     adapter; and the countries its manifest names (`countries`, when it names any; amended
     2026-11-29): Il Conto suggests the one country for an account it doesn't know yet (its
     ADR-1056's `source_country`) and has no pack of a bundled adapter to read them from, so
     Selfwealth's inbox row had none;
   - grants to `POST /api/v1/import/grants` (one request: a provider's rows are its whole list,
     so more than Il Conto's 5,000 are refused, not split);
   - receipts as `ilconto.receipts` files to `POST /api/v1/import/receipts`, the store's
     domain (the manifest's first institution) as the file's source, oldest first, split under
     the route's size limit.
   Statements and other downloaded files aren't sent (no import route takes an adapter's
   files yet); they are saved. What Il Conto did is said per source: rows to review, waiting
   for their account to be mapped, added, already there, refused (with Il Conto's codes),
   the balances sent and what became of each (kept, waiting with the run for review, or
   refused with Il Conto's codes, from the one result per balance Il Conto answers since
   its 8a0526e1a; an older Il Conto's balances that rode the run count as kept), grants and
   receipts added or updated. That line goes in the run's log too, in English as the log is
   (the source's result's, and the run's kept record's, which Activity shows and "Copy log"
   copies), so it outlives the export's line (the operator's Morgan Stanley run of
   2026-12-23 found no balance's outcome in the run's log). A connection that stopped (signed out,
   not connected, no permission) stops sending for the sources after it, whose files stay.
6. **Save files** (`runner/formats.js`, saved from the export page, which has the downloads):
   the bank CSV (Il Conto's extension CSV) for transactions, the investment CSV (ADR-0857,
   the activity's kind as `activity_type`) for investment activity, the grants CSV, the
   `ilconto.receipts` file, and each downloaded file as it is, named
   `<adapter id with dots as hyphens>-<day>-...`, the rows under the same source as in 5.
   The files of the export going on (or the last one) are kept in the background's memory,
   let go when the next export starts; the page asks for them one part per message (8 Mi
   characters, a multiple of 4 of base64), since Chrome refuses a message over 64 MiB and a
   run's files may hold 64 MiB (85 MiB as base64). The background remembers which sources'
   files were saved, so opening the page again doesn't save them again. (Amended by
   ADR-1041, 2026-11-28: `runner/formats.js` is deleted; the files and the import bodies come
   from Il Conto's shared source pages, `vendor/ilconto/source-pages.js`, the same files Il
   Conto's browsers save.)
7. **The export page** (`runner/export.html`, from the toolbar popup and the panel): the
   connection, the sources (add with the page and the first day, export one, remove),
   "Export all" with "Export to Il Conto" and "Save files" (both may be chosen), each
   source's end with its next steps, and the run's notice (ADR-1002) where there was one.
   While it follows an export, only a source whose line changed is drawn again, so a button
   the person moved to (by keyboard or a screen reader) keeps its focus. (Amended by
   ADR-1041, 2026-11-28: the page, and the side panel, draw the shared source pages' rows and
   progress; the action is "Update all", its choices "To Il Conto" and "Save files" in the
   shared words; a source whose data didn't reach Il Conto ends failed, `import_failed`.)

Also, a fix of ADR-1002's header capture found by these tests: the browser tells the
background of the page's own request a moment after the page sent it, sometimes after the page
loaded, so `ctx.headers.captured` waits for a header no request carried yet. X-3b found the
same for single-page apps that sign their calls after the load and made the wait one deadline,
15 s from the run's first ask (ADR-1003, X-3b decision 8); X-5's own 3 s poll was folded into it
when the streams were merged.

### Amendment, 2026-11-28: several browsers linked to one Il Conto

The user links the extension in more than one browser (other machines, other profiles), and
Il Conto kept one grant of `ilconto-extension` per person, so each link signed the other
browser out. Il Conto now keeps one grant per installation of the extension (its change of the same
day): Settings › Extension lists each with its name and signs
each out alone (`GET /api/v1/oauth/extension` answers `grants`, a list; the extension doesn't
call it).

8. **Each installation names itself when it connects.** The device authorization request
   (`POST /oauth/device_authorization`) sends, besides `client_id` and `scope`:
   - `installation_id`: a random id (`crypto.randomUUID()`, lowercase, 36 characters) the
     installation makes at its first connect and keeps in `storage.local` under a key of its
     own, `ilconto.installation`. A disconnect and a sign-out by Il Conto forget the connection
     only, never the id, so the same browser linked again is the same installation: Il Conto
     replaces that installation's earlier grant (revoking its tokens) and no other. Another
     browser, profile or machine makes its own id, and gets its own grant (its own refresh
     tokens, rotated apart).
   - `installation_name`: the name Il Conto lists it under, "<browser> on <OS>" ("Firefox on
     macOS", "Chrome on Windows"): the browser from `runtime.getBrowserInfo()`'s `name` in
     Firefox (letters, digits and spaces, else "Firefox"), else from
     `navigator.userAgentData`'s brands (Edge, Chrome, Brave, Opera, else Chromium), else
     "Browser"; the system from `runtime.getPlatformInfo()`'s `os` (macOS, Windows, Linux,
     ChromeOS, Android, OpenBSD, Fuchsia), left out when unknown. Nothing else of the browser
     is sent: no version, no host name, no user agent. A browser that won't say is "Browser";
     the person renames it in Il Conto.
   Both come from the client's environment (`randomUUID`, `platform`), the background giving
   the browser's APIs, so the unit tests drive every name. Tested in both browsers with two
   profiles linked to one Il Conto (the stand-in, and the release binary with `ILCONTO_BIN`):
   each its name and grant, both exporting and refreshing after the other linked, one linked
   again replacing only its own grant, one disconnected leaving the other linked.

### Amendment, 2026-12-19: a run for Il Conto ends once Il Conto took it

The user's retest: Amazon.ca read 145 orders in 7½ minutes and its line said complete at
16:30:30Z, while its last export to Il Conto stayed unset; Il Conto committed the 145 receipts
at 16:32:28Z. A run's line took how the run read ("complete") the moment the site was read,
before its data went out, and kept it through the sending: Il Conto's import of 145 receipts
took two minutes, with nothing saying it was under way, and the run's last export to Il Conto
was written only once Il Conto answered. Had the sending failed, or the browser stopped the
background meanwhile, the line would still have said complete, and what the run read was in
the background's memory only. Separately, the side panel's "Export now" sent to files alone
unless "To Il Conto" was ticked there (its own default, not Export all's). And a store's first
export in a new browser read its whole history, as `firstDay` looked only at accounts.

10. **"Export now" sends where Export all does** (`ilconto.outputs`, the one choice of the panel
    and the sources page) until the person chooses here, else to Il Conto once connected.
11. **Never "complete" before Il Conto took it.** A run for Il Conto that read stays running
    while it sends, and says so ("Sending to Il Conto…", on its line and the pinned bar), then
    ends as it read; anything that fails once it read (its files, the
    sending, a connection that stopped before it) ends it failed and says why. What it read
    (its outputs, its network report, its times, the adapter's provenance and the manifest's
    part the sending needs) is kept in `storage.local` (`ilconto.unsent`, by source, at most
    8 Mi characters, under Chrome's 10 MiB) from the moment it read until Il Conto took it.
    Its line and its row say so ("Read on Dec 19 and kept in this browser"), with **Send
    again**: the same data sent as it was then, with no run of the site, followed as an
    export of that one source; once taken, its last export to Il Conto is when its run ended.
    A background that stopped while sending loses nothing; removing the source takes it (an
    undo brings it back). Sending again may send part of it twice: Il Conto drops what it
    already has, by id.
12. **A store's first export starts from what Il Conto has.** For an adapter reading receipts
    alone, with no first day chosen and no export to Il Conto yet in this browser, the
    extension asks `GET /api/v1/import/known` (receipts, ids only, the `import:write` token)
    before the run's guard goes on: a week before the newest purchase day Il Conto has of the
    store when it lists `import.known.dates` (each receipt's `date`), else a week before the
    newest `imported_at`; everything only when Il Conto has none, and after "Export everything
    again" (until that export reached Il Conto). The page says it before the
    run, on the source's row, in "Add sources" and in "On this site": "From Nov 27, a week
    before your newest Amazon.ca order in Il Conto". A run for files alone still reads
    everything (a file holds what the run read, whole).
13. **A later export to Il Conto starts from what Il Conto has, when that is less** (amended
    2026-12-21, the operator's ubank run: its run of the day before was undone in Il Conto,
    whose newest rows of its accounts were then of Nov 16 and Nov 18, and today's run read
    from Dec 12 only, a week before its last export, so Nov 19 to Dec 11 would never have been
    read again). Before every export to Il Conto of a source that reached it before (not only
    its first), the extension asks Il Conto, before the run's guard goes on, the newest day it
    has: for a bank (any adapter reading accounts) `GET /api/v1/import/institutions`'s
    `last_day` of its institutions (the earliest among their accounts, as Il Conto's ADR-1352
    gives it), for a store `GET /api/v1/import/known`'s newest purchase day (decision 12's,
    `imported_at` from an Il Conto without `import.known.dates`). The run starts on the earlier
    of a week before its last export (decision 1) and a week before that day; from the start
    when Il Conto has nothing of it (no account with its institutions, an account not mapped
    yet, no receipt), as a first export does; never before the first day the person chose.
    Unchanged: a store's first export (decision 12), a run for files alone (not asked), and an
    Il Conto that doesn't answer (an older one without the route, or a question that failed):
    the run then starts as before, and
    nothing new is said. Il Conto's day is never kept as the source's first day: "Add sources"
    keeps only a day the person chose (ADR-1350, amended 2026-12-21), and a bank's first export
    to Il Conto with none asks Il Conto as it runs (the day after the last it has; from the
    start when it has none, doesn't answer, or the run is for files too). "Export everything
    again" reads everything, the first day aside (ADR-1052, amended 2026-12-21).

### Amendment, 2026-12-23: To Il Conto alone by default

The user's decision of 2026-12-23: where a source's exports go (To Il Conto, Save files, or
both), the default is To Il Conto alone, never both and never files. The one choice is
`ilconto.outputs` (Settings › Updating, the panel's line under Export all, a site's screen and
the toolbar popup all read it; there is no choice per source). Before, connecting chose To Il
Conto and kept files too when files had been ticked while not connected, and a connected
browser with nothing kept (connected from another page, or with no page following the
approval) sent to files alone.

14. **To Il Conto alone unless the person chose otherwise while connected.** Nothing kept and
    connected, every page sends to Il Conto alone (`DEFAULT_OUTPUTS`, `{ilconto: true, files:
    false}`; the popup's own reading the same). Not connected, files are the only place, and
    the boxes there are no choice: ticking files then is not kept. Connecting sets To Il Conto
    alone, unless the kept choice was made while connected before (To Il Conto in it, files
    too or not), which stays as it was, as does any choice already kept. Tested in
    `tests/runner-export-page.test.mjs` (connect, connect again, nothing kept) and
    `tests/runner-popup.test.mjs`.

### Amendment, 2026-12-23: back only when Il Conto lacks what it was sent

The operator's Bitstamp 1.2.3 run of 2026-12-23 ended "Bitstamp refused the session": its
export answered 401 `sca-required`, as it does for a `fromDate` more than 90 days back on the
session alone. The source's last export to Il Conto was Dec 21, so it would have read from Dec
14; decision 13 pulled it back to a week before Il Conto's newest day of the institution's
accounts. That day was missing (an Il Conto bug, fixed apart, answered no account), so it read
everything; with it, it would have been Oct 15, 2025, as the account is dormant (its newest row
of Oct 22, 2025), on every run. Decision 13 took "Il Conto's newest day is before the last
export" as "Il Conto lost something", which a dormant account always is.

15. **A run goes back past its last export only when Il Conto lacks something the source's
    exports sent it.** Each export to Il Conto that ends complete keeps, on the source,
    `delivered`: the newest day of a row it sent that Il Conto took (a review batch's records
    by their results, all but those `held` for their account's mapping or refused; a store's
    receipts by the day each was bought), the later of it and what earlier exports delivered;
    null when none ever did. It starts from nothing on a first export and after "Export
    everything again". Decision 13's `back` then applies only when Il Conto's newest day (the
    institutions' `last_day`, or a store's newest purchase day) is before `delivered`, or Il
    Conto has nothing of it while something was delivered: a run undone there, one still
    waiting for review (a new review batch of the same source and accounts replaces it, so it
    must hold those rows again, Il Conto's ADR-1409), rows deleted. A source whose exports
    delivered nothing lacks nothing. Otherwise the run starts from its last export less a week,
    however old the accounts' newest rows: a last export on Dec 21 of an account unchanged
    since 2025 starts on Dec 14. Unchanged: a first export (decisions 12 and 13), an export
    that never reached Il Conto (its last export didn't move, and "Send again" holds what it
    read), a run for files alone, the person's first day, and "Export everything again" as
    the explicit way to read everything. When either side isn't known, the run goes back as
    decision 13 did: a source last exported before `delivered` was kept (until an export of it
    sends a row), and a store's day from an Il Conto without `import.known.dates` (when it
    imported a receipt, not when it was bought).

    What Il Conto's API offers for this, with the connection's `import:write` (it reads
    nothing else, decision 3): the last day of each institution's accounts, the earliest of
    their newest rows (`GET /api/v1/import/institutions`, ADR-1352), a store's receipts and
    their days (`GET /api/v1/import/known`), and each review batch's run ids and one result per
    record. Whether a run was undone it doesn't say to that scope (`GET /api/v1/imports/{id}`
    needs `ledger:read`), and the extension kept only when the last export ended, not what it
    covered: so the extension keeps what it delivered and sets it against the newest day Il
    Conto has. Il Conto's `GET /api/v1/browser/sources` lists a source's accounts with each
    one's newest day (`covered_to`), but only for an adapter the instance holds from a
    catalogue: not used, as an extension's source may be none.

    Tested in `tests/runner-export.test.mjs` (a dormant account exported two days ago, an
    export undone, a first export, rows held or refused, a source from before, "Export
    everything again", a store) and `tests/runner-export-claims.test.mjs`. A bank that asks for
    a fresh code to read further back says so as a step-up (Bitstamp 1.2.4): a first export
    still reads the whole history, and the person enters the code on the bank's site
    themselves; the extension doesn't guess a bank's limit.

### Amendment, 2026-12-24: account by account

The operator's Bitstamp 1.2.4 run of 2026-12-24 went back past its last export again: the
source held `delivered` 2025-10-23 (its newest row overall, a USD card purchase), and Il
Conto's `last_day` for bitstamp.net was 2025-10-22, the earliest of its accounts' newest days.
Decision 15 set the newest row of any account against the earliest day of all of them, two
unlike days: every run of a source whose accounts' last rows fall on different days looked
behind. The coordinator's call, with Il Conto's institutions answer extended for it in
parallel (contract fixed 2026-12-24).

15. (amended) **Each account's delivered day is set against that account's day in Il Conto.**
    Il Conto's `GET /api/v1/import/institutions` entries list `accounts: [{account_id,
    last_day}]`: each of the institution's accounts by the id its source sent (a record's or a
    balance's `account_id`), its own last day by `last_day`'s rule, null when it isn't mapped
    yet or is empty. The source keeps, beside `delivered`, `deliveredBy`: the newest day of a
    row Il Conto took for each account id (the same review batch results), each the later of
    it and what earlier exports delivered; from nothing on a first export and after "Export
    everything again". A run goes back past its last export only when some account Il Conto
    lists is behind what was delivered to it, or an account delivered rows is one Il Conto has
    nothing of (not listed, or its day null): then from a week before the earliest of those
    accounts' days (or from the start when one has none), never before the person's first
    day. Otherwise, however the accounts' days differ from one another (a dormant account's
    beside an active one's), from its last export less a week. Two accounts whose last days
    differ, each holding what was delivered to it, don't send the run back; one genuinely
    behind does (`tests/runner-export.test.mjs`). When either side can't be compared account
    by account (an Il Conto from before `accounts`, a source kept before `deliveredBy`, which
    starts with its next export to Il Conto), decision 15 applies as first written, with one
    change: when Il Conto lists `accounts` but the source kept no `deliveredBy`, its
    `delivered` (the newest row overall) is set against the latest of the accounts' days, not
    the institution's earliest, like with like. The operator found Bitstamp's source, last
    exported by 1.0.15, going back on its first 1.0.16 run for that alone (2026-12-24). An adapter
    that sends one account id for several currencies (Bitstamp's `bitstamp`, its EUR and USD
    cash) is one account here: its delivered day is the newest of any currency's rows, and
    Il Conto's day for that id is the newest of all the accounts it covers, each currency
    part's too (Il Conto 36962312c, the pin since).

### Amendment, 2026-12-24: a run partial only because a part of it stopped

The operator's Bitstamp 1.2.5 "Export everything again" read 37 windows of the card history
and the 38th landed on Bitstamp's security page: the run ended partial, the card purchases
read back to 2017-11-12 only, everything else read and sent. As only a complete run moved the
source on (decision 15's `delivered`, ADR-1002 decision 41's `kept`), `everything` stayed:
every later run read the whole history again, which past 90 days needs Bitstamp's strong
authentication, and hit the same security page. The operator's decision (2026-12-24).

16. **A run partial only because a part of it stopped counts as delivered.** When a run for Il
    Conto ends partial and its adapter kept, with what it keeps for the source, `resumes`
    (what it reads again next run, in its own form: Bitstamp's `resumes.cards`, the days of its
    card history not read), Export all records it once Il Conto took it as it records a
    complete run (`delivers` in `runner/export-all.js`): `everything` cleared, `delivered` and
    `deliveredBy` from what Il Conto took, `last.ilconto` its end, and what the adapter kept
    (its tolerance's sub-cent counts too) given to the next run. That run starts from its last
    export less a week, as any later export does, and the adapter reads the stopped part again
    from where it stopped (its whole range when nothing of it was read), not the whole export.
    Why the adapter says it, not the extension: only the adapter knows that the rest of its run
    is whole and which days the part lacks; the outcome's reasons are words for the person, and
    an `accounts_failed` entry says neither. Any other partial run (no `resumes` kept: a rate
    missing, an account not read), and a failed one, keep today's behaviour: nothing of the
    source moves, so its next run reads as this one did. Tested in
    `tests/runner-export.test.mjs` (a partial with a stopped card history, its next run from
    since with the part; partials without `resumes` and a failed run changing nothing) and
    `tests/adapter-bitstamp.test.mjs` (the part read again, counted once, the account's
    opening balance sent by the run that completes it).

### Amendment, 2026-12-25: a stop lifted by loading a page in the person's tab

The operator's finding on Bitstamp (adapter 1.2.6, verified live on 2026-12-25): after a fresh
sign-in, its card history (`/api-internal/users/me/history-transactions/`) answers
`/security/request-token/` until the person's tab has loaded Transaction History
(`/account/transactions/`) once with its own scripts. The run's own fetch of that page doesn't
count; after an ordinary load of it in the tab, the same read answers data. The run then ended
partial with the security-stop words, and decision 16 kept the missed card days, so a retry
read only them: but nothing offered that load, and nothing retried. The designer's call.

17. **A stop a page load lifts waits for that load, at the person's press.** An adapter whose
    run ends partial because its site wants a page of its own loaded in the person's tab says
    so by its last progress: `needs_you: "page"`, its `message` what to do, and `page`: `{url,
    title}`, the page and its name on the site (Bitstamp: `https://www.bitstamp.net/account/transactions/`,
    "Transaction History"). Only an https page of the adapter's own hosts counts, without
    credentials in it and with a name of at most 60 characters (`pageOf` in
    `runner/export-all.js`); anything else, and any partial without it, ends as before. When
    such a run went to Il Conto alone and counts as delivered (decision 16, `resumes` kept),
    the source waits as a sign-in does (ADR-1351, "Export now" too, on its tab), on the
    person's tab the run read in or copied. Its line (the panel's screen and the sources'
    rows) and its banner say "<name> stopped before reading everything (1 of 2); what it read
    is sent. <the adapter's words>. Once <page> loads in its tab, it reads the rest by
    itself." (`run_waiting_page`, the six languages), with "Open <page>" first
    (`export-open-page`; the banner's `open`, heard only from that tab's top frame), and "Go
    to its tab", "Skip this one" and "Stop"; the panel's home says "Waiting for you to open a
    page". The press loads that page in that tab (`tabs.update`), in front; a run that opened
    its own tab (no tab of the person's on the site) waits on none, and the press opens the
    page in a new tab. The load, or any page of the adapter's hosts the person loads there
    themselves, runs the source again from that tab as a sign-in's wait does (ADR-1351 decision
    3), from the source as its partial run left it: its last export less a week, with the part
    the adapter kept to read again, so it reads only what it missed. Cut again, it waits again;
    complete, it ends. Skipped, its tab closed, or stopped, it ends partial as its run did,
    with why it no longer waits. Why so: the person's own load is what lifts the check, and
    the hard rules forbid the extension loading a site's page by itself to get past a check, so
    the page loads only at the press (or the person's own); and a wait, not a bare button, as
    the same load that lifts the check already resumes a waiting source, nothing polls, and the
    line can say honestly what happens next. Not for files: a run saved as files isn't
    delivered (decision 16 is Il Conto's), so its retry would read everything again; it ends
    partial with the adapter's words. Tested in `tests/runner-export.test.mjs` (the wait, the
    press loading only that page in that tab, its load reading from what was delivered with the
    part, a second cut, skip and a closed tab ending partial, files not waiting, no tab of the
    person's; `pageOf` refusing other hosts, http, credentials, no name or words),
    `tests/runner-export-page.test.mjs`, `tests/runner-panel-sources.test.mjs`,
    `tests/runner-sign-in-banner.test.mjs`, `tests/runner-background.test.mjs`,
    `tests/adapter-bitstamp.test.mjs` (the stop's last progress, never on a code form), and in
    both browsers `tests/browser/open-page.e2e.mjs` (a synthetic bank whose history answers its
    security page until its History page has loaded in the tab: the run stops partial, the line
    offers Open History, pressing it loads the page, and the run completes reading only the gap).

#### Amendment, 2026-12-25 (later): a site check before any read

The operator's live retest of 1.0.20 (Bitstamp 1.2.6), 2026-12-25: on a tab open 1.2 hours on
Transaction History, the run's own GET of that page and the CSV export answered 200 with
Imperva's 212-byte script page, while the balances answered. The adapter ended signed out
(`SITE_CHECK`, no `needs_you`), so the runner waited for a sign-in ("Sign in to Bitstamp in this
tab ... carries on by itself once you're in"): wrong, the person was signed in, and the adapter's
words weren't shown. One ordinary load of `/account/transactions/` in the tab cleared it, and the
waiting run then completed by itself. The designer's call:

- **A stop before any read waits for its page too.** An adapter that a site check stopped before
  it read anything ends signed out (the runtime's outcomes have none for it), with the same last
  progress as decision 17 (`needs_you: "page"`, its words, `page`); `pageOf` hears it on a
  signed-out end as on a partial one, under the same rules for the page. That source waits for
  the page, never for a sign-in (no sign-in tab is opened; "Export now" waits too), **whatever
  the destinations**: nothing was read, sent or saved, so nothing delivered is needed for the
  run after the load to read what this one would have (the source as it was, its since and what
  it kept). Its line and banner say "<name> stopped before reading anything (1 of 2); nothing
  was sent. <the adapter's words>. Once <page> loads in its tab, it reads by itself."
  (`run_waiting_page_none`, six languages), with "Open <page>" as decision 17's. Its try stopped
  again by the check waits again; one that reads part of it and is cut by a page's stop waits as
  decision 17 says. Skipped, its tab closed or stopped, it is skipped as a sign-in's wait is
  ("... so nothing was read", `run_page_none_skipped`, `run_page_none_closed`), not partial: it
  read nothing. The runner stays generic: it knows only that the adapter named a page of its
  own hosts; Bitstamp supplies the page and the words.
- **Bitstamp 1.2.7 stops at the page.** Its first GET of Transaction History already answers the
  check's script page (Imperva's: its `_Incapsula_Resource` script, or a script with an empty
  body, never Transaction History's): it stops there, before the balances and the export, with
  "Bitstamp's site check stopped the read until its Transaction History has loaded in this tab:
  press Open Transaction History, or open it in this tab" (without "and the export then carries
  on", which the wait's own sentence says; the operator, 2026-12-25). A
  read that answers a page later (the balances, the export) stops the same way; in the card
  history the site check's stop names the page as the security check's does. Nothing of the
  check is fetched, run or answered.

Tested in `tests/runner-export.test.mjs` (a signed-out run naming its page waits to files, to
both and to Il Conto alone, opens no sign-in tab, its load reading as the run would have; a
second stop waits again; skip, a closed tab and Stop skip it; "Export now" waits; `pageOf` on a
signed-out end), `tests/adapter-bitstamp.test.mjs` (the check at the page stops before any read,
its last progress naming Transaction History; at the balances, the export and the card history
too; Transaction History's own page never taken for it), and in both browsers
`tests/browser/open-page.e2e.mjs` (the synthetic bank's first get of its History page answers a
script page until that page has loaded in the tab: the run, to files alone, waits with Open
History and no sign-in; the person's own load of the page completes it, reading everything).

## Alternatives considered

- **Plain batches** (`/import/batches`, the design's words): they commit a reviewed adapter's
  rows at once and don't count towards per-source trust; Il Conto's runners use review
  batches for a run, and the import review is where provenance shows (ADR-0991).
- **The adapter's own `source` in each row** (the examples write the adapter id): refused by
  the import API, and a different source from Il Conto's runners for the same bank.
- **A zip for Save files**: one download instead of several, but a zip writer (a library, or
  in-house code needing its own ADR) for something the browsers do.
- **The background downloading the files** (`downloads` permission): one more permission for
  what the export page can do.

## Consequences

- Tested in both browsers (`tests/browser/export.e2e.mjs`) on Il Conto's three examples served
  at once: against a stand-in Il Conto, exactly what is sent (provenance, sources, grants, the
  receipts file, no cookie), the saved files, a signed-out site and its sign-in, the page; with
  `ILCONTO_BIN`, against Il Conto's release binary: rows held for mapping, then in a run with
  their provenance once mapped, and in review with it when exported again; receipts added.
  CI has no Il Conto binary, so that part runs where Il Conto is built (as the pin's sync check).
  Connecting as a person does is tested too, with a build that has no permission for the
  instance up front: the background refuses, the export page's click asks the browser for the
  manifest's optional pattern; Firefox grants it (a pref answers its prompt) and the device
  grant goes on, at 127.0.0.1 and at `[::1]`; Chromium's prompt can't be answered by a test,
  so there the request is checked to be valid and waiting for the person.
- A scheduled or "Update all" run the person paused is reported `skipped` here; Il Conto has no
  route taking a run's outcome without data yet (A-10 and A-11 count runs by provenance), so
  nothing of it is sent.
- Il Conto's receipt and grant imports don't take provenance yet (ADR-0991 adds it to whichever
  of them merges later); the extension sends it to them once they do.
- The tokens sit in the browser profile's extension storage, unencrypted, as any extension's;
  they are scoped to `import:write`, and the person sees and can revoke the grant in Il Conto.

## Known limits

- The files of a run are kept until the background stops (Chrome may stop its service worker
  when idle) or the next export starts: saved as each source ends when "Save files" was
  chosen, else "export it again".
- What a run read for Il Conto is kept to send again only while it fits `storage.local`'s
  room (8 Mi characters of JSON): a larger one is said not sent, and is exported again.
- `imported_at` is when Il Conto last got a receipt, not when it was bought: from an Il Conto
  without `import.known.dates`, a store's first export may start after orders Il Conto never
  got, if the import that brought the newest left older ones out. "Export everything again" or
  a first day chosen in "Change the start" reads them.
- Decision 13 starts a bank's export a week before the *earliest* last day of its accounts in
  Il Conto, and since decision 15 only when that is before what its exports delivered, the
  newest day of any of its accounts. A bank with a dormant account beside an active one (its
  accounts' newest days apart) still has each export read from the dormant one's day, and one
  with an account not mapped yet each read everything while rows of its other accounts were
  delivered, until it is mapped: Il Conto's route gives the earliest day only, not each
  account's. Il Conto drops what it already has, so this costs reading time, never
  duplicates, though a bank that limits how far back a session reads (Bitstamp, 90 days) asks
  for its code on each such run.
- Decision 15 sees a loss only where it lowers the earliest last day of the accounts below
  what was delivered: rows undone in Il Conto that leave each account's newest row in place
  (an older run's, a day in the middle) aren't read again. "Export everything again" reads
  them.
- The sign-in tab is the person's: "Export again" is pressed by them once they signed in; the
  extension doesn't watch the tab.
