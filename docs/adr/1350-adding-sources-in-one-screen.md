# ADR-1350: Adding sources in one screen

- Status: Accepted
- Date: 2026-12-11; amended 2026-12-21 (Il Conto's day asked as a source runs, not kept, below)
- The user's request (2026-12-11, through the operator): "the way we have to add a source for
  bulk updates is very clunky and forces me to do a million clicks". The operator's suggestion
  shaped here; the details below the designer's call
- Builds on ADR-1005 (the sources and Update all), ADR-1041 (the shared source pages),
  ADR-1095 (the side panel in the order of use), ADR-1002 decision 28 ("On this site") and
  ADR-1329 (what Il Conto already has, `GET /api/v1/import/known`)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

Sources were added one at a time, in the panel's "Add a source" form (open it, choose an
adapter in a list, check the start page, optionally a first day, Add) or with "Add as a
source" on the site's own tab. Counted on main 67b021a, from the panel open, for Il Conto's
three examples (a bank, a broker, a store):

| Way | Clicks for three sources |
|---|---|
| The form, no first day | 10: open it (1), then per source the adapter list (open, pick: 2) and Add (1) |
| The form, a first day each | 13 and up: as above, plus the date field each time, and typing |
| "Add as a source" | 6, with each site already open and signed in: per site its tab (1) and Add as a source (1) |

## Decision

1. **A checklist replaces the form.** "Add sources" lists every adapter the extension has that
   isn't a source yet (bundled and local ones, as the form did). A row is ticked, and says
   why, when the person uses it, by what the extension may already read: a tab of theirs on its
   site in this window ("Open in this window", its page that tab's), receipts their Il Conto
   has from its stores ("Your Il Conto has receipts from it": `GET /api/v1/import/known`
   with `kinds=receipts`, asked only for an adapter that reads receipts, only while connected,
   and only while nothing runs, as the guard then holds the background's requests; its answer
   is counted, never kept), or a run of it in this browser ("You ran it in this browser").
   Suggested rows come first. A ticked row shows its start page, filled in and editable.
   "Add N sources" adds them all; it is off with none ticked. Il Conto is asked only when the
   checklist is opened, which it is by itself while there is no source.
2. **No first-day question by default.** The day is under "Change the start" (a button that
   shows the field); without one, a new source's first export reads as far back as its site
   goes, and Il Conto drops what it already has (ADR-1005).
3. **One click for the open sites.** "On this site" keeps "Add as a source" for the active tab,
   and offers "Add every supported site open in this window (N)" while another tab of the
   window is on a supported site no source covers: each site once, with its tab's page. A site
   several adapters serve takes the one that ran in this browser if only one did; else it is
   left out and said ("choose its own in Add sources").
4. **Bulk remove.** Each source row has a "Select" box; "Remove N sources" removes the ticked
   ones at once, said with one Undo that puts each back in its place (the last removed first).
   A source's own page isn't edited in place: remove it and add it again.
5. **Clicks are a test.** `tests/browser/add-sources.e2e.mjs` adds the three examples in at
   most three clicks from the panel open (two today: none to open the checklist, one Add, as
   the three are ticked), and the open sites in one.

| Way, after | Clicks for three sources |
|---|---|
| "Add sources", the three ticked | 1 (2 when sources exist already: the checklist opened first) |
| "Add sources", none ticked | 5: open it, three ticks, Add |
| "Add every supported site open in this window" | 1 |

## What Il Conto's API would need

The extension's grant (`import:write`, client `ilconto-extension`) reads only
`GET /api/v1/import/known`. `GET /api/v1/browser/sources` and `/browser/banks` hold each bank's
`institution`, its accounts' `covered_to` and its `default_since`, but refuse every token but
the apps' (`person_or_app`). So two of the operator's suggestions wait for a route:

- **Ticking banks and brokers by the person's accounts:** the institutions (registrable
  domains, as the import names them) of the external accounts the person can see, for the
  extension's grant, e.g. `GET /api/v1/import/institutions` → `[{ "domain": "bank.example",
  "last_day": "2026-12-01" }]`.
- **A new source's first export from the day after the last Il Conto has:** that `last_day`
  per institution (the latest transaction or statement end of its accounts, as
  `default_since` is worked out), so a first export asks from it instead of from the start.

Until then a first export reads everything, as before.

## Consequences

- A store's receipts are asked of Il Conto once per opening of the checklist, per store
  adapter (at most 20,000 ids each); nothing is kept.
- The usability harness's "add a source" task uses the checklist.

## Amended 2026-12-11: Il Conto's route, used

Il Conto's ADR-1352 (main 6d6ba2190) added `GET /api/v1/import/institutions?institutions=`
for the extension's grant: each domain asked about (`domain=name`, the name its imports write
in `institution_name`) that the person has an account with, and `last_day`, the last day Il
Conto has of its accounts (null while one has none, an account not mapped yet). The
extension now:

- asks it once per opening of the checklist, under the same conditions as `known` (connected,
  nothing running), with the institutions of every adapter reading accounts (none for a store's
  receipts alone), 64 at a time;
- ticks such an adapter's row with "You have an account with it in Il Conto" (`account`, after
  an open tab and before receipts and runs here);
- starts its first export from the day after its institutions' earliest `last_day`, said under
  its start page ("Its first export starts on ..."); none (null) reads everything, and a day
  under "Change the start" still wins;
- against an Il Conto without the route (404), or when it fails, ticks and starts as before.

## Amended 2026-12-11: other names, and each adapter's countries

From live use: a question by `domain=name` finds the accounts whose `institution_name` is that
name, and the names asked are bare ("Vanguard", "Fidelity", "ING", "TD"), so another
country's institution of the same name, from a file or another tool, would tick the wrong
adapter. Il Conto's ADR-1352 (amended the same day) takes `countries` and the manifest's
`aliases`. The extension now:

- asks, for each institution, its `name` and each of its `aliases` (the other names imports
  write for it), each as a `domain=name` pair (one with a comma not asked; the domain itself
  always is), still 64 a request;
- asks once per set of countries the adapters name (`countries`, sorted), with that set, so a
  name finds an account only in the adapter's countries or one whose country Il Conto doesn't
  know; an adapter naming none is asked without (any country, as before);
- reads each adapter's answer from its own question: two adapters of one domain in different
  countries never share one.

Where the names come from, checked 2026-12-11: each bundled adapter's records write its
manifest's institution `name` as `institution_name` (one constant per adapter, the same in
every record, statement and balance), so BIL ("BIL"), Eurorisparmio ("Eurorisparmio – Fondo
Pensione"), Fidelity NetBenefits ("Fidelity") and Vanguard Australia ("Vanguard") were already
asked by the names their imports write, not by the adapters' own names. Migrations (Firefly's
among them) write no external account; files and plugins write what they say. No bundled
adapter declares aliases yet: none has a name another import is known to write.

## Amended 2026-12-11: grouped by country and type, with a search and filters

The user, after using it (through the operator): "we lost the nice division of adapters per
country and type and now I need to tick the checkbox one by one without being able to search
and filter?" The panel's directory before ADR-1041 grouped banks and stores by country, with
a search over names and aliases; the flat checklist lost both. The checklist now
(`runner/add-sources-ui.js`):

- **Groups by country, then by type.** A country per code an adapter names (its name in the
  page's language), an adapter of several countries under each, its rows sharing one tick; one
  naming none under "Any country", last. The countries with a suggested row come first, by
  name, and open; the others are folded (all open while the list is narrowed; a group the
  person folded or opened stays so). The types, in this order: banks, credit cards,
  investments, pensions, stock plans, crypto, stores. A bundled adapter's is its catalogue
  entry's `type` (`catalogue/adapters.json`, carried into the build's registry by
  `scripts/build-adapters.mjs`, which refuses another word); an adapter without one (a local
  one, Il Conto's examples, a submission) is told from its outputs: receipts alone a store,
  investments, grants a stock plan, else a bank. Il Conto's adapter manifest has no type
  (`additionalProperties: false`), so the type stays the extension's.
- **Each group** (a `details` whose summary is its name and "2 of 9 ticked") has "Tick all",
  "Untick all" once all its rows are ticked, named for the group ("Tick all in Stores in
  Canada", its visible words first, WCAG 2.5.3).
- **A search and two filters** above the groups: the search (each word typed must be found in
  the adapter's name, its institutions' names and aliases, its domains and hosts, its
  countries' names and codes, or its type, accents and case aside), a country and a type. They
  narrow the list as the person types or chooses; a status line says how many show and how many
  ticked rows they hide ("2 ticked adapters aren't shown: they are still added"), and "Clear
  the search" brings every adapter back. A tick survives every filter: "Add N sources" counts
  and adds the hidden ones too, after those shown.
- The background gives each choice what this needs (`export-choices`: `type`, `countries`,
  `outputs`, `terms`), with or without the suggestions.

The click test (`tests/browser/add-sources.e2e.mjs`) now also holds the three suggested
examples to one click (Add), and walks the search, the filters and a group's "Tick all" by
keyboard, with no axe-core violation in the checklist (WCAG 2.0 to 2.2, A and AA).

## Amended 2026-12-11: yours, kept by Il Conto, and "Stop suggesting this"

The user, in the same message: "After I do one import, would ilconto (app) remember what
adapter we used (possibly hash) so that we have an automatic list of favorites? Can we also
allow users to 'de-favorite' adapters they don't want to use anymore?" Il Conto keeps them,
per person (its ADR-1353: `GET /api/v1/import/adapters`, `POST .../used`, `PUT` and
`DELETE .../stopped/{adapter_id}`, with the extension's `import:write` grant):

- **After a run whose data Il Conto took** (a batch of its records answered, kept or held for
  review, or its grants or receipts), the extension says which adapter brought it: its id and
  version, as the run's provenance names them, and its package's SHA-256, of its files' list
  as `sha256sum adapter.js adapter.json` writes it (a recipe's of its `recipe.json`), so a
  repaired or someone else's copy of one id is another package. A failure (an older Il Conto's
  404) changes nothing of the run.
- **"Yours" first.** With the suggestions, Il Conto is asked once for the person's adapters
  (connected, nothing running, as for the other questions). An adapter that brought their
  data and that they didn't stop suggesting is ticked first (`why: 'yours'`, its last day in
  `last_used`), in a "Yours" group above the countries, open, "It brought your data: last used
  2026-12-01", its row in its country sharing its tick. The other signals (a tab, an account,
  receipts, a run here) tick only adapters that haven't brought data. Against an Il Conto
  without the routes there is no "Yours" and the checklist ticks as before.
- **"Stop suggesting this"**, on each of Yours' rows: Il Conto keeps it stopped; the adapter is
  ticked by nothing (still offered, unticked, in its country) and listed under "Stopped
  suggesting (n)", folded, at the bottom, each with "Suggest again". The stop is said with an
  Undo (focused), which is Il Conto's way back (the `DELETE`), as Il Conto's ADR-1323 asks. It
  removes no source and nothing imported. While an export runs, the background refuses both
  (its guard holds the background's requests).

The click test now holds a returning person (the bank and the broker brought data, then stopped
being sources) to one click after opening the panel: "Yours" ticks them, Il Conto's receipts
the store, and "Add 3 sources" adds them; it walks the stop, its Undo and "Suggest again" by
keyboard, with no axe-core violation.

## Amended 2026-12-21: Il Conto's day asked as a source runs, not kept

"Add N sources" kept each ticked row's day after Il Conto's `last_day` as the source's first day
(`from`), a hard lower bound of all its exports. That day goes stale: it never saw a run undone
in Il Conto later, nor rows removed there, and an operator's Vanguard source started a day
after rows Il Conto no longer had (its `last_day` counted a holdings snapshot, fixed in Il
Conto). Now only a day under "Change the start" (the person's own) is kept as `from`. The note
under a row still says where its first export would start by what Il Conto says now; the
export itself asks Il Conto again before it runs (ADR-1005 decision 13): a bank's first export
to Il Conto starts the day after the last day Il Conto then has of its accounts (from the start
when it has none, doesn't answer, or the run is for files too). Sources added before keep the
`from` they have, as a day the person chose: one filled in by this checklist can't be told
apart from one typed under "Change the start", and treating a typed one as Il Conto's could
send rows the person left out. "Export everything again" reads past it (ADR-1052, amended
2026-12-21), and removing the source and adding it again clears it.
