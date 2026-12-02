# ADR-1004: Costco and Loblaw receipts as adapters

- Status: Proposed
- Date: 2026-11-24; amended 2026-11-26 (the user's import of 2026-11-25, "What the user's import found" below) and 2026-11-29 ("Loblaw's quantities of 0", "Loblaw's order-level amounts", "AliExpress through the page's own client")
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
   - A receipt as the format's "Sources seen so far" says: `id` the transaction barcode
     (`costco_<barcode>` since 2026-11-29, decision 4),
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
     known); a weight in any other unit has neither quantity, unit nor unit price (amended
     2026-11-29, below: the unit from `sellingUnit` or `formattedDisplayUOM` first). Of how
     an order was paid, only its PC Optimum points and gift cards, as tenders (amended
     2026-11-29, "Loblaw's order-level amounts" below; before, no tenders and
     `amount_charged` empty). The order's `user` block, its `paymentInfo` and `giftCardInfo`,
     and the store's owner and contact are never read into a receipt.
4. **A receipt's `id` is the format's**: Costco's bare transaction barcode, Loblaw's bare
   order id, as `ilconto.receipts` v1 and its design's example have them. The content
   scripts' files prefix them (`costco_<barcode>`, `loblaw_<id>`), and Il Conto keys a
   receipt by (`source`, `id`) with the same sources, so a receipt imported from a content
   script's file and again from an adapter's would be two receipts. Il Conto's receipts
   import (W1-6) isn't on Il Conto's main yet, so no released Il Conto holds the prefixed
   ids. To confirm with the user before X-5 switches the panel's export to these adapters
   (else the adapters take the prefixes). **Amended 2026-11-29: Loblaw's adapter takes the
   prefix** (`loblaw_<order id>`, the content script's `content/loblaw.js` before `b5bc2da`):
   the user had imported the content script's files, and sending the adapter's receipts made a
   second copy of 287 of them in Il Conto. An order whose prefixed id would pass the format's
   100 characters is left out, as one without an id is. `tests/adapter-loblaw.test.mjs` pins
   the id of a synthetic order. **Amended again 2026-11-29: Costco's adapter takes the prefix
   too** (`costco_<transaction barcode>`, the content script's `content/costco.js` before
   `b5bc2da`), for the same reason: the receipts Il Conto holds from the content script's
   files would otherwise be sent again as new ones. A barcode whose prefixed id would pass
   the format's 100 characters is left out and never asked for. `tests/adapter-costco.test.mjs`
   pins the id of a synthetic receipt and that two runs give the same ids. Both adapters now
   write the content scripts' ids; the bare ids are no longer written by anything.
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

## What the user's import found (2026-11-26)

The user imported their Costco and Loblaw files (from the content scripts) on
their instance on 2026-11-25 (Il Conto's note
`docs/superpowers/notes/2026-11-25-receipts-and-grants-import-findings.md`,
section 7). The format was right; the exporters weren't. Both paths, the
adapters and the content scripts, now write what the format takes
(`docs/receipts/ilconto.receipts.md` in Il Conto):

- **Loblaw's `unit`**: the content script wrote `"ea"` on every count line (841
  of them), which the format refuses. A count has `unit` null; a weight `kg` or
  `lb` as Loblaw's `baseUnit` says, grams as kilograms without the unit price,
  any other unit neither quantity, unit nor unit price (decision 3, as the
  adapter already did).
- **Loblaw's lines without a name** (9 lines, 8 with an empty `product`): the
  description comes from the order's own item data: the product's name, else
  the entry's own (`name`, `productName`, `description`: which of them Loblaw
  fills is unverified), else the product's brand and size, else `Item
  <article number>`; with none of them, `Item without a name on <banner's
  site>` (`pcexpress.ca` for a banner the adapter doesn't know). The content
  script adds a `source_notes` entry naming the lines. **The adapter can't**:
  `source_notes` isn't in the pinned runtime's `ilconto.receipts` schema (it
  refuses the receipt), nor yet in Il Conto's import (that note, section 5), so
  decision 5 holds and the run's log counts the lines. It writes the notes once
  both take them. Since the pin of 2026-11-26 (`main` at `219270fef`, ADR-1016)
  both do: the runtime's schema takes `source_notes` (at most 20, each 1 to 500
  characters) and Il Conto's receipts import keeps them; writing them is a
  change of these adapters still to make.
- **Loblaw's items with quantity 0 and amount 0** (4 receipts, ordered and not
  supplied): `status: cancelled`, the format's way, with no quantity (the
  format refuses a quantity of 0), so the line counts for nothing. A quantity of
  0 with an amount stays as given, for Il Conto to flag (amended 2026-11-29,
  below: no longer written).
- **Costco's line arithmetic** (2 receipts, amounts 1.30 and 1.048 times
  quantity × unit price): Costco's item gives a quantity, a unit price and an
  amount, and no split of a charge folded into the amount (an eco fee, a
  deposit) or a weight. Without the split nothing is made up: **the amount is
  kept and the unit price left out** when quantity × unit price is more than
  Il Conto's 2 cents from the amount (in magnitude, so a return's negative
  amount compares with its positive price), so Il Conto doesn't flag
  arithmetic Costco never printed. The adapter's log counts those lines; the
  content script adds a `source_notes` entry naming them.
- **The content scripts, also against the format**: Loblaw's deposit and
  environmental fee lines no longer carry `applies_to` (the format refuses it
  on a line that isn't a discount), a product's image and link only when https;
  Costco's fuel line keeps its litres in its description (it wrote the volume's
  code as `unit`), and a line without text is described by its item number.

Tests: each adapter's synthetic pages have a receipt of these shapes (Loblaw's
`70005`: a count, a line with nothing of its item, one with only a brand and
size, an item not supplied; Costco's `21134300501122609051530`: 1 × 10.00
charged 13.00 and 1 × 21.99 charged 23.05), in `expected.json`, which the
adapter tests and `tests/browser/stores.e2e.mjs` (Chromium and Firefox) check;
`tests/loblaw.test.mjs` and `tests/costco.test.mjs` the same for the content
scripts.

## Loblaw's quantities of 0 (2026-11-29)

A live run found in-store orders whose entries have `quantity: "0"` (a string;
others have a number) with an amount, in two shapes: a count (`isWeighted` and
`weighted` false, `weight` null, `unitPrice`, `totalPrice` and
`totalPriceWithoutDiscount` numbers, `formattedDisplayUOM` a string,
`numberOfItems`, `estimatedContentPerEach` and `netContent` null); and a weighed
item (`weight` a number, `weighted` true but `isWeighted` false,
`productTitleSizeDetail` empty) whose `baseUnit` is neither kg, lb nor g. The
adapter (1.0.3) never writes a quantity of 0 with an amount:

- **A count** takes Loblaw's quantity when it is a number other than 0; when it
  is 0 or none and the line has an amount, the amount (before discount) over the
  unit price, rounded, when that is within 0.5% of a whole number; else no
  quantity (`ilconto.receipts` v1 takes `quantity: null`), the amount and unit
  price kept. The run's log counts both kinds of line. The user checked the run's
  10 such lines: all were bought and in the receipt's total, all water or one
  brand's canned drinks, cases sold as one unit with a container deposit. So the
  count is the cases, as the amount over the unit price says (never the cans
  inside), the fallback is rare, and a deposit (`depositFee1`, `depositFee2`) stays
  a line of its own, outside the item's amount and its count. The synthetic order
  `80006` has two such cases, one with deposits and one without, and one that
  doesn't divide.
- **A weighed line** (`weighted` or `isWeighted`) takes its unit from the first
  of `baseUnit`, `sellingUnit` and `formattedDisplayUOM` that is a weight, in
  the forms Loblaw writes them (`KG`, `/kg`, `$/lb`, `per lb`, `100 g`, `grams`,
  any case and spacing): kg and lb as they are, with the unit price; g and 100 g
  as grams written as kilograms, without the unit price. None a weight (`EA`):
  the line is a count, as above. A `baseUnit` or `sellingUnit` the adapter
  doesn't know is named in the run's log (the unit's name only, never a value;
  a name that isn't short letters and digits is "a unit it can't name").
- Unverified on the live site: that `unitPrice` is per the selling unit, and
  that a weight beside a 100 g unit is in grams (so that line has no unit price).

## Loblaw's order-level amounts (2026-11-29)

A live run of 1.0.3 wrote receipts whose lines don't reach Loblaw's own
subtotal, as the operator checked against what the adapter read: two entries
of 5.00 against a subtotal of 6.00 (-4.00, likely a multi-buy offer such as
"2 for 6" not itemised per entry), and lines 0.34, 0.11 and 0.15 short of their
subtotals; and an order whose every entry was cancelled, total 0.00, written as
a receipt with no line that counts. 1.0.4 wrote order-level lines from field
names guessed from the API's platform (SAP Commerce: `orderDiscounts`, a bag
fee, order-level deposits, rounding), and logged the fields of the orders whose
gap remained, **names only**.

**The names, verified from the run log of 2026-11-29** (1.0.5, 8 receipts whose
lines didn't reach the subtotal; names only, no values). The order
(`orderDetails`) has `appliedVouchers`, `bannerImage`, `bannerName`, `booking`,
`cardTypeImage`, `comment`, `deliveryStatus`, `entries`, `giftCardInfo`,
`orderNumber`, `orderType`, `paymentInfo`, `paymentType`, `shippingAddress`,
`status`, `subTotal`, `taxEntries`, `taxSavings`, `totalDiscounts`,
`totalGiftCardAmount`, `totalItems`, `totalPointsToRedeem`, `totalPrice`,
`totalPriceWithTax`, `totalTax`, `totalUnitCount` and `user`; an entry
`activePrice`, `aisleCategoryCode`, `aisleName`, `availabilityStatus`,
`carbonFee`, `consignmentEntries`, `creationTime`, `customization`,
`depositFee1`, `depositFee2`, `dynamicPrice`, `ecologyFee`, `electronicFee`,
`entryNumber`, `formattedDisplayUOM`, `hazardousFee`, `lastModified`,
`numberOfItems`, `originalTotalPrice`, `product`, `promoSavingsBadgesForCartEntry`,
`quantity`, `selectedSubstitution`, `substitutionData`, `sugarFee`,
`totalEcologyFee`, `totalPrice`, `totalPriceWithoutDiscount`, `unitPrice` and
`weight`. None of the guessed order-level names but `totalDiscounts` exists:
Loblaw's order has no bag, deposit, environmental, service, pickup or delivery
fee of its own, nor rounding. The adapter (1.0.6) reads only these:

- **An entry's fees**: `carbonFee`, `electronicFee`, `hazardousFee` and
  `sugarFee` are `fee` lines of their own after the item, as `depositFee1` and
  `depositFee2` (a `deposit` line) and the environmental fee (`totalEcologyFee`,
  else `ecologyFee`) already were. They likely close the short gaps (positive
  amounts outside the item's price).
- **An entry's reduced price**: the item is written at what it came to before,
  the reduction a `discount` line with `applies_to`: `totalPriceWithoutDiscount`
  when it differs from `totalPrice` (a "discount", as before); else
  `originalTotalPrice` when further from 0 than `totalPrice`; else, for a count
  that isn't weighed, quantity × `unitPrice` when `activePrice` (else
  `dynamicPrice`) is below `unitPrice` and quantity × it is `totalPrice` within a
  cent (a "price reduction" for both). The lines add up the same either way.
- **The order's discounts**: `totalDiscounts` holds every discount on the order,
  the entries' own among them, as SAP Commerce's does: written as one `discount`
  line without `applies_to` ("Order discount"), less what the entries' lines
  already hold. Each of `appliedVouchers` is a `discount` line ("Voucher: <its
  name or description>", never its code), its amount `appliedValue`, else its
  `value` unless `absolute` is false (a percentage); at most 8. Whether
  `totalDiscounts` counts the vouchers and the reduced prices isn't known, so
  the adapter keeps 1.0.4's rule over the choices (the vouchers it writes, and
  the total less the entries' discounts, all of them or only the
  `totalPriceWithoutDiscount` ones, less the vouchers or not): it writes the
  choice that brings the lines nearest the subtotal without passing it (the
  most lines when several do as well), none when no choice brings them nearer.
  Never a balancing line: a remaining gap stays for Il Conto to show, and the
  log still names the fields of those orders, their entries and their vouchers.
- **PC Optimum points and gift cards are tenders**, not lines: Il Conto takes
  a `voucher` or `gift_card` tender off what the card was charged.
  `totalPointsToRedeem` is a `voucher` tender ("PC Optimum points"):
  points when a whole number of 10,000 (the program's step, $10 for 10,000
  points, so 1,000 points a dollar); else dollars when a whole number of $10;
  `totalGiftCardAmount` a `gift_card` tender. `amount_charged` is the total
  less them. A tender that would pass what is left of the total, or that reads
  as neither, isn't written (the log counts them); a total of 0 or a refund has
  none. `giftCardInfo`, `paymentInfo`, `paymentType` and `cardTypeImage` aren't
  read (no card is named), so without points or a gift card a receipt has no
  tenders and `amount_charged` empty, as before.
- **`taxSavings` isn't written.** Most likely the tax a discount saved (tax on
  the amount taken off); `totalTax` is the tax charged, so counting it as well
  would count it twice. Unverified, as is whether `totalPriceWithTax` is before
  the points and gift cards (taken here as before: they are tenders).
- **The line's `department`** is the entry's `aisleName`, else its
  `aisleCategoryCode` (at most 50 characters, the format's), for Il Conto's
  product types from store departments.
- Unverified on the live site: whether the four new fees are per item or the
  entry's total (taken as the total, as the deposits are), what
  `appliedVouchers`' items hold (SAP Commerce's voucher: `appliedValue`, `value`,
  `absolute`, `name`, `description`, `code`), and the points' unit.
- **An order whose every entry is cancelled** (nothing bought, nothing
  charged) **and whose total is 0 is no receipt** (1.0.4): left out, not counted
  as a receipt that couldn't be read (the run stays complete), its lines not
  counted in the log's cancelled items; the log counts such orders. An order
  with every item cancelled and something charged stays a receipt.

**1.0.6 changed nothing live** (2026-11-29: the same 8 of 307 receipts short).
The page reads the API from a worker, so only the adapter sees the orders: 1.0.7
logs one line per order whose lines don't reach the subtotal, types, keys, yes
or no, `totalPointsToRedeem` over `totalPriceWithTax` to 2 decimals and the gap
as a whole percentage of the subtotal, never a value, name, code or id (names
of letters only, so the line holds no other digit): `totalPointsToRedeem`'s
type; one voucher's keys and their types; for each carbon, electronic,
hazardous or sugar fee whether it over the entry's quantity is whole cents
(per item or the entry's total); whether `subTotal` less the entries'
`totalPrice` is, within a cent, `totalDiscounts`, the entries' fees or their
`totalPriceWithoutDiscount` less `totalPrice`; and the shapes of
`totalDiscounts`, `taxSavings`, `taxEntries` and the entries'
`promoSavingsBadgesForCartEntry`, `originalTotalPrice`, `activePrice` and
`dynamicPrice`.

**The gaps aren't in Loblaw's data** (verified 2026-11-29, 1.0.7's shape lines
on all 8 receipts short): on each of them every candidate field above is null
or absent and the entries carry no fee. The in-store purchase history doesn't
carry what the till added or took off: bag fees, deposits not listed on the
entry and multi-buy savings applied at the till. Those receipts stay short by
the store's own gap, which Il Conto flags with its store's-gap wording and lets
the person accept; the adapter doesn't guess the missing lines. 1.0.8 logs the
shapes once per run instead of once per order: how many receipts, each one's gap
as a share of its subtotal, the shape most of them share, and the others' only
where they differ from it (still types, keys, yes or no and ratios, never a
value, name, code or id).

The synthetic orders `90007` (two entries at 5.00, `totalDiscounts` 4.00 of
which a named voucher of 1.00, subtotal 6.00), `91008` (every entry fee, a price
reduced by `originalTotalPrice`, by `activePrice` and by
`totalPriceWithoutDiscount`, an order discount, the aisles, 10,000 points and a
gift card, `taxSavings`) and `92009` (every entry cancelled, total 0) are in
`pages/` and `expected.json`; `tests/adapter-loblaw.test.mjs` checks that every
receipt's lines, fees and discounts add up to its subtotal but `40002`'s, whose
order has no field for its gap, that its tenders and `amount_charged` add up to
its total, and every field, shape and choice above; `tests/browser/stores.e2e.mjs`
the same `expected.json` in both browsers.

## AliExpress through the page's own client (2026-11-29)

The user asked for an AliExpress importer. The operator wrote the adapter and ran it live
(163 orders from 2014 to 2026 added, none flagged, no security check in about 360 calls).
`adapters/aliexpress` (`ilconto.aliexpress`, 1.0.0, receipts only):

- **The page's own client, as the page asks** (`page_script`). AliExpress's My Orders page
  asks for the orders through its app's client, `lib.mtop` (the "mtop" API on
  `acs.aliexpress.com`), which signs every request and adds the site's security to it. The
  adapter calls that client, in the page, for exactly what the page asks:
  `mtop.aliexpress.trade.buyer.order.list` (a GET with `renderType: "init"`, then each next
  page as the "View orders" button sends it: a POST carrying the last answer's state with the
  next page index, until an order placed before `since`), then
  `mtop.aliexpress.trade.buyer.order.detail` for each order (a GET of its `tradeOrderId`), one
  at a time, 400 ms apart. It never signs, builds or replays a request, a token or a security
  answer itself, and reads nothing of the page but that client. When the answer's `ret` says
  AliExpress wants to confirm the person (`RGV587`, `USER_VALIDATE`, a punish or captcha page),
  the run stops, failed, asking the person to open My Orders and answer it there; nothing
  answers or avoids it. An expired session, or a page whose app never booted, ends it
  `signed_out`.
- **Read-only.** The one non-GET is the list's next page, a read, declared in `writes`
  (`POST https://acs.aliexpress.com/h5/mtop.aliexpress.trade.buyer.order.list/1.0/`); the
  guard blocks every other write, the details and any order action (cancel, confirm) included.
- **Hosts and third parties** (ADR-1002 decision 31, the user's rule "why don't we simply
  allow these sites?"): `www.aliexpress.com` (the page) and `acs.aliexpress.com` (its API) are
  hosts, granted in both builds. The page's scripts come from `assets.alicdn.com` (its app
  and client) and `assets.aliexpress-media.com` (its scripts, the security SDK `lzd_sec`
  among them), declared as third parties, scripts only; the adapter itself reaches neither.
- **Ids that never read as a card.** An order number and a product id are 16 digits, which
  pass the card check digit about once in ten: ids are written in groups of eight joined by
  `_` (`aliexpress_81700000_00000106`), a link that would still read as a card is left out,
  and a title's or option's digits that would read as one are parted (groups by commas, a
  run of 13 digits or more in groups of eight). A card is named by its last four digits; the
  address, the buyer's name and the full card number are never read into a receipt.
- **Amounts as printed.** The order's shipping, discounts, coupons and fees are lines, its
  taxes taxes; items whose prices don't make the order's own subtotal share it (by largest
  remainder, without unit prices); a total more than 2 cents from the lines and taxes is
  kept as printed, for Il Conto to flag; an old order that shows no total any more is its
  items at the prices shown, without what was charged. The run's log counts each.

The review of the operator's code changed three things: a title's or option's unbroken run
of card-like digits (a model number) is now parted too (it only parted groups split by spaces
or dashes, so Il Conto would have refused the file); a protocol-relative image address
(`//...`) is left out rather than written with `https:` (the runtime takes a long string the
page answered for a token and would refuse the receipt, failing the run); and a price row
without a label is written "Discount" or "Charge" (the format refuses an empty description).

Tested on a synthetic site (`pages/`): the My Orders page boots its app from the two third
parties' scripts, its synthetic `lib.mtop` asks `acs.aliexpress.com` and answers the list's
three pages and seven orders' details. `tests/adapter-aliexpress.test.mjs` (harness-x4, which
now runs page code in the start page with its scripts loaded under the guard's rules, its
`fetch` through the same network layer) covers each path at 100% of lines; and
`tests/browser/stores.e2e.mjs`, in both browsers, that the run gives the same
`expected.json` with every API request from the page's own origin, and that an undeclared
third party, a lookalike of a declared host and a declared script host's fetch and write
stay blocked.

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
  (Amended 2026-11-29, the user's decision, ADR-1002 decision 26: the page's own writes stay
  blocked, are listed with their method, host and path, and stop nothing.)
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

## Amended 2026-12-02: Costco US is not supported

The adapter reads costco.ca only: its hosts are `www.costco.ca` and
Costco's shared services (`ecom-api.costco.com`, `signin.costco.com`).
The `costco.com` in its merchant entry names the brand, not the US store.
costco.com (US) isn't supported: the user has no US account to check it
against (asked 2026-12-02), and it isn't built blind. A US adapter would be
its own folder with its own synthetic site, once someone can check it.
