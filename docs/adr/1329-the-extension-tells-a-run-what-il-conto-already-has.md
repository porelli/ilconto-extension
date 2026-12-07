# ADR-1329: The extension tells a run what Il Conto already has

- Status: Accepted
- Date: 2026-12-07
- Decided with the user 2026-12-04 in Il Conto's ADR-1283 ("take all recommendations": Il
  Conto tells a run what it already has, adapters keep no state); this is the extension's
  half, the details below the designer's call
- Builds on Il Conto's ADR-1283 (the manifest's `known`, the runtime's `ctx.known`,
  `GET /api/v1/import/known`), ADR-1002 (runs and their guard), ADR-1005 (the export to
  Il Conto) and ADR-1052 ("Export everything again")
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

Il Conto's pinned runtime (0a37e691b) gives every adapter `ctx.known.receipts()` and
`ctx.known.items()`, answered through the runner's `Host.known`, and its Example Store
calls them. The extension's runners gave no `Host.known`, and a local adapter's
user-script ctx had no `known` at all, so the Example Store's local copy threw and output
nothing. And the extension's Amazon adapters read every order's details and up to 50
product pages a run, again on every run.

## Decision

1. **Every runner answers `known`.** The realm's Host (bundled adapters, recipes) sends
   `known` to the background like any other operation; a local adapter's ctx in its
   user-script world has `ctx.known`, each call relayed to the realm's runtime and back as
   a `Map` by id. The background answers only the kinds the manifest's `known` declares
   (`known_not_declared` otherwise, as Il Conto's runners refuse), ids and flags only, at
   most 20,000 receipts and 50,000 item codes.
2. **Asked once, before the guard.** The guard blocks every request of the extension's own
   outside a tab during a run, so the background asks Il Conto before it goes on:
   `GET /api/v1/import/known?adapter=&kinds=&stores=` with the connection's import token,
   the kinds the manifest declares, its institutions' domains as the stores. The answer is
   kept in the run's memory only and dropped with the run.
3. **Only for a run to Il Conto alone, of a source that reached it before.** A run for
   files is told nothing (its file holds what it read, whole, as Il Conto's ADR-1283 says),
   so is one for both, and so are a source's first export and the one after "Export
   everything again" (ADR-1052: that export sends its whole history). A run by hand, a
   build's check run and a synthetic run are told nothing either. Not connected, a question
   that fails or an answer that isn't one: nothing known, and the run goes on as before.
4. **`known` is an escalation.** Each declared kind is approved as a domain is (a grant
   `known <kind>`, said as Il Conto's approval page says it: "Il Conto tells this adapter
   which orders and receipts it already has from Amazon.ca", with what it is: numbers
   only, the person's own); a local adapter's update or a catalogue entry's that adds one
   waits for the person's approval (`catalogue.widened`'s `known`). The Details page lists
   it as "What Il Conto tells it".
5. **Amazon reads it** (1.6.0, Il Conto's queue item Add-ons 6, the extension's half): an
   order whose receipt Il Conto has complete isn't fetched or sent again, and an item whose
   department it has keeps its product page unread, so the 50 product pages a run go to new
   items only; an item known only by its seller is read, as Il Conto's `item_details` says
   which details it has.

## Alternatives considered

- **Asking from the realm during the run**: the guard would have to let the extension's
  own requests through while the page's code runs, a hole in ADR-1002's guard.
- **Telling a run for files too**: its file would lack what Il Conto had, and a file is
  meant to hold the run's whole reading.

## Consequences

- A new receipt's line for an item whose page was skipped comes without its department; the
  earlier receipt's line keeps it, and Il Conto's product (linked by the item code) its type.
- A complete order Il Conto has isn't sent again, so a later change Amazon shows on it (a
  pending charge that completed) comes only after "Export everything again".
