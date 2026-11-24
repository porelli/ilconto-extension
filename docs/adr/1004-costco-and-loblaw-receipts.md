# ADR-1004: Costco and Loblaw receipts as adapters

- Status: Proposed
- Date: 2026-11-24
- Builds on Il Conto's ADR-0987 (the adapter package, manifest and runtime) and this repository's ADR-1002 (the runner in the extension); the receipts format of Il Conto's stream W1-6 (`docs/receipts/ilconto.receipts.md`, `ilconto.receipts` version 1); stream X-4 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md`, design Decision 7 ("Costco and Loblaw receipts are new adapters") and the spikes' per-site facts (`notes/2026-11-23-spike-adapters-as-recipes.md`, `notes/2026-11-23-spike2-all-adapters.md`)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

The extension already exports Costco and Loblaw (PC Express) receipts as `ilconto.receipts`
v1 files, from content scripts (`content/costco.js`, `content/loblaw.js`) with the page's
session. The design makes them adapters of Il Conto's package format, run under the guard
of ADR-1002 in the extension and, unchanged, in Il Conto's own runners. The spikes give what
each site needs: Costco's orders GraphQL API with the page's `idToken` from its storage in
Costco's own header, static headers, and a token that lives about 15 minutes, renewed by the
page; Loblaw's PC Express REST API with a bearer and an API key the page's own code sends.

## Decision

1. **Two bundled adapters**, `adapters/costco` (`ilconto.costco`) and `adapters/loblaw`
   (`ilconto.loblaw`), each an `adapter.json` and an `adapter.js` (AGPL-3.0-or-later,
   maintained by Il Conto's contributors), output `receipts` only, wrapped into both builds by
   `scripts/build-adapters.mjs`. Each folder also holds its synthetic pages (`pages/`, with
   `site.json` and `canaries.json` as Il Conto's examples have them), `harness.json` and
   `expected.json`; none of those is in a build.
2. **Costco** (`costco.ca`): hosts `www.costco.ca`, `ecom-api.costco.com` and
   `signin.costco.com`.
   - `read_storage` of `idToken` and `clientID`, read again before every call; the bearer goes
     in `costco-x-authorization`, with the page's static headers (`client-identifier`, the web
     app's id; `costco.service`, `costco.env`).
   - Writes: the orders GraphQL endpoint, queries only (`graphql`), and **Costco's token
     endpoint as the site's own refresh** (`refresh`), the URL from Costco's public OpenID
     configuration of its sign-in policy (read 2026-11-24). Declared, the page's own renewal
     passes the guard while a run goes on (DNR's rule 3 allows a POST to a declared write's
     URL), so a run longer than the token's life keeps the page's session. The adapter can't
     renew the token itself: the refresh token's key in the sign-in library's cache names the
     person's account, and `read_storage` names exact keys. A call refused once is sent again
     only if the page renewed the token in the meantime (the person's own costco.ca tab shares
     the storage), else the run ends `signed_out`. With a kept session (A-8's `ctx.refresh`)
     the page's own renewal when it loads does it.
   - A token **already expired when the run starts** (the page's storage keeps the last
     visit's until the page renews it) ends the run `signed_out` before any call, asking the
     person to open or reload costco.ca so it renews their sign-in: the adapter reads the
     token's `exp` (the JWT's payload, decoded in the adapter, nothing else of it kept). Sent,
     it would be refused and read again unchanged, ending the run `signed_out` with a reason
     that doesn't say the person only has to reload the page. A token whose `exp` can't be
     read is sent.
   - The list a year at a time from `since` (else 2015) to today, each barcode once, then each
     receipt's details with `documentType: warehouse`, as the content script did. The detail
     query never asks for the membership number, approval or authorization codes.
   - A receipt as the format's "Sources seen so far" says: `id` the transaction barcode,
     merchant "Costco Wholesale", instant savings as `discount` lines with `applies_to`,
     `department` and `tax_codes` as Costco gives them, taxes from its lettered tax block, a
     card by its last four digits only. A gas station receipt is `fuel`; the format has no unit
     for a volume, so the litres stay in the line's description and its quantity is empty.
3. **Loblaw** (`pcexpress.ca`, one source for every banner): hosts the 13 banners' sites and
   `api.pcexpress.ca`, GETs only, no writes.
   - `capture_header` from `api.pcexpress.ca` of `authorization`, `x-apikey`,
     `business-user-agent`, `x-application-type` and `x-loblaw-tenant-id`. **Not
     `site-banner`**: its value is the banner's name, and the runtime keeps every captured
     value out of outputs (case-insensitive, from eight characters), so "Real Canadian
     Superstore", "Your Independent Grocer" or "Fortinos" in a receipt's merchant would fail the
     run. The list holds the orders of every banner, so the adapter sends the group's own
     (`loblaw`).
   - The list once, then each order's details from `since` less a day (the list's instant
     against the store's day), each receipt dated in its store's time zone (else the browser's),
     its merchant the banner's name, product links on the banner's own site, a line's discount,
     deposit and environmental fee as lines of their own with `applies_to` on the discount,
     weighed produce's weight with `kg` or `lb` as Loblaw's `baseUnit` says; a weight in grams
     as kilograms, without the unit price (whether Loblaw's is then per gram or per 100 g isn't
     known); a weight in any other unit has neither quantity, unit nor unit price. Loblaw
     gives no payment details: no tenders, `amount_charged` empty. The order's `user` block
     and the store's owner and contact are never read into a receipt.
4. **A receipt's `id` is the format's**: Costco's bare transaction barcode, Loblaw's bare
   order id, as `ilconto.receipts` v1 and its design's example have them. The content
   scripts' files prefix them (`costco_<barcode>`, `loblaw_<id>`), and Il Conto keys a
   receipt by (`source`, `id`) with the same sources, so a receipt imported from a content
   script's file and again from an adapter's would be two receipts. Il Conto's receipts
   import (W1-6) isn't on Il Conto's main yet, so no released Il Conto holds the prefixed
   ids. To confirm with the user before X-5 switches the panel's export to these adapters
   (else the adapters take the prefixes).
5. **What the format can't hold isn't written.** The content scripts' `source_notes` (a
   receipt that doesn't add up as printed) isn't a field of `ilconto.receipts` v1: the
   receipts are kept as the store gives them, for Il Conto's import to flag, and the run's log
   says how many, never an amount. Logs, progress and reasons hold no value of the pages
   (counts, years and HTTP statuses only). A receipt that can't be read (no detail, no date,
   no lines) is left out and the run ends `partial`, naming how many.
6. **Tests.** `tests/helpers/harness-x4.mjs` (ADR-1003, "One layout, a harness per stream") runs an adapter as Il Conto's harness does
   (`adapters/harness` there: its site, fake browser and canaries, read the same way, with a
   route's required `headers` for a token that isn't a bearer `Authorization`, and the run's
   clock `today`): `adapter.js` in a context of its own, its `ctx` the pinned runtime's, loaded
   into the test process's own realm, which its first run locks (SES), as Il Conto's harness
   does. `tests/adapter-costco.test.mjs` and `tests/adapter-loblaw.test.mjs` check
   `expected.json`; a valid `ilconto.receipts` file (the runtime's `receiptsFile`, W1-6's
   schema); the canaries (no membership number, card number by Il Conto's own check, token,
   API key or person in any output, nothing of the pages in logs or progress); signed out,
   refused and renewed tokens; changed pages; every line, tender and banner shape. The
   coverage gate holds `adapters/*/adapter.js` to 100% of lines. `tests/browser/stores.e2e.mjs`
   runs both bundled adapters in Chromium and Firefox under the guard and compares them with
   the same `expected.json`: the test sites serve the adapters' own hosts from their synthetic
   pages while a test names them, and reach nothing outside the machine.
7. **Permissions added**: `https://ecom-api.costco.com/*` and `https://signin.costco.com/*`
   (a run needs the extension to reach every host of its adapter, ADR-1002 decision 2).
8. **The content scripts stay for now.** `content/costco.js`, `content/loblaw.js` and the
   background's Loblaw header capture keep the panel's receipts export working until the panel
   runs bundled adapters and saves their receipts (X-5's "Save files"); that stream deletes
   them.

## Alternatives considered

- **A recipe for each** (spike 1): needs a receipts output, static headers, a bearer in its own
  header and computed lines that recipes don't have (the design's call 29: a code adapter
  covers them).
- **Costco's refresh made by the adapter, the refresh token read with `page_script`**: the
  strongest capability for a store that needs none otherwise, reading a credential the page
  renews by itself anyway.
- **Capturing `site-banner`**: fails the run on the banners named above (decision 3).
- **The content scripts' prefixed ids** (decision 4): files from both exporters would key a
  receipt the same, at the cost of ids the format and its design don't give.

## Known limits (to confirm on the live sites)

- **The page's own writes during a run.** The guard fails a run when it blocks a write to a
  declared host (ADR-1002 decision 10). If costco.ca's or a banner's page posts to its own
  host while it loads (a bot check's sensor, analytics on the same host), the run fails
  `write_blocked` and that endpoint has to be declared, or the page left out of `hosts`.
- **Costco's sign-in policy** is in the refresh URL: if Costco moves to another policy, the
  page's renewal is blocked during a run and a run past the token's life ends `signed_out`.
- **Costco's online orders** (`getOnlineOrders`) aren't read, as the content script didn't.
- **Loblaw's headers changed in the port, unverified.** The content script's exporter
  captured seven headers from the page's calls to `api.pcexpress.ca`
  (`background/background.js`) and sent only those: these five, `site-banner` with the page's
  own value and `accept-language`. The adapter captures the five and sends a fixed
  `site-banner: loblaw` and `accept-language: en` on every banner's site, values the old
  exporter never sent as such; on No Frills, Superstore and the other banners the page's own
  `site-banner` differs. To confirm on the live sites, a banner other than Loblaws first, that
  the API answers the same (else the adapter has to name each banner's own value, kept out of
  the captured headers for decision 3's reason).
- **The receipt ids** (decision 4) differ from the content scripts' files: to decide with the
  user before X-5.
