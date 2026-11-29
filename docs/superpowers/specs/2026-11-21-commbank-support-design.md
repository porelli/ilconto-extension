# CommBank NetBank support — design

## Intent

Export every CommBank (netbank.web.commbank.com.au) account with full history
into the same CSV as the other banks, reconciling with the current balance, so
IlConto has a complete ledger. Older history comes from the bank's own
statement PDFs; only what CommBank doesn't publish online becomes a labelled
`BALANCE_ADJUSTMENT` row. The export timeframe (Full / Since last export /
Custom) applies like every other bank.

Non-goals: credit cards, home loans, term-deposit notices (none on this
profile); ordering paper statements; any write action on NetBank.

## What NetBank provides (recon 2026-11-21)

- Next.js app; data via **server actions**: `POST` with headers
  `next-action: <id>`, `Accept: text/x-component`, body = JSON array of args.
  The response is React Server Components text: rows `<id>:<json>\n` and text
  rows `<id>:T<hexlen>,<raw>` (no trailing newline); `"$<id>"` references a
  row; row `1` is the action's result.
- Action IDs change per release. They are found in the JS chunks referenced by
  `GET /banking/accounts/statements` (HTML), matching
  `createServerReference("<id>", …, "<name>")`. Both actions are accepted when
  posted to `/banking/accounts/statements`, from any NetBank page.
- **Accounts**: `GET /banking` with header `RSC: 1` contains account objects
  `{"id":<uuid>,"number","numberHash","bsb","accountName","productName",…,
  "balances":[{"amount","currency"}],"isClosed"}`.
- **CSV export** `downloadTransactionReport({arrangementId, fromDate, toDate,
  fileFormat:'CSV'})` → `{success, data:{content(base64), filename}}` or
  `{success:false, error}`. Columns `"Transaction Date","Description","Amount",
  "Balance"`, `DD/MM/YYYY`, signed amounts, newest first, a running balance on
  every row. At most 5 calendar years per call. Data starts **2021-06-01** for
  every account (bank cutoff, not the open date). No transaction IDs.
- **Statements**: `GET /banking/accounts/statements?accountId=<uuid>&
  financialYear=<label>` with `RSC: 1` lists the financial years
  (`{"label":"2019 - 2020","value":{"dateFrom","dateTo"}}`) and that year's
  statements `{"id","date","startDate","monthYear","name"}` (half-yearly).
  Online back to FY 2019-20 (July 2019). `downloadStatementPDFBase64({
  accountId, statement:{id, date}})` → `{success, data:{content, filename}}`.
- **Statement PDF**: columns Date (x≈58), Transaction (x≈89), Debit (≈353–385),
  Credit (≈400–420), Balance (≈480, `$1,234.56 CR|DR`); the empty amount column
  prints a lone `$`. A row starts with `DD Mon` in the date column; the
  description can wrap; amounts sit on the row's last line. First row
  `OPENING BALANCE`, last `CLOSING BALANCE`, followed by a summary block.
- Personal account opened April 2017 (user): April 2017–June 2019 isn't online.

## Approaches

1. **Server actions: CSV export + statement PDFs (chosen).** Same calls as the
   site's own buttons; full detail back to July 2019; running balance on
   every row gives checks and stable IDs.
2. Scrape the transactions list UI / `loadMoreTransactionsAction`. Same data
   horizon as the CSV, more calls, more fragile shapes — no gain.
3. Statements only. Simpler single path, but no data for the current half
   year and slower.

## Design

New `content/commbank.js`, registered as `commbank`; host
`netbank.web.commbank.com.au` in both manifests, `detectBank`, and the panel's
supported-banks list.

- **Action discovery**: once per export, scan the statements page's chunks for
  `downloadTransactionReport` and `downloadStatementPDFBase64`; a missing one
  is a fatal, explicit error ("NetBank changed; extension needs updating").
- **Session errors** (redirect to login / HTML instead of RSC / 401–403) are
  fatal for the whole export, like ubank.
- **fetchAccounts**: open accounts from the home RSC payload;
  `exportKey = id`, name `<accountName> …<last 4 of number>`, currency from
  the balance (default AUD), `balance` for reconciliation.
- **Recent history**: CSV windows ending at `range.to || today`, each ≤ 5
  calendar years, stepping back until a window starts at or before
  `range.from` or returns no rows. Records: `date` = ISO date, `amount` from
  the CSV, `status: 'posted'`.
- **Older history**: only when `range.from` is null or earlier than the oldest
  CSV row date. List the financial years overlapping that span, then the
  statements overlapping it, download and parse each (background `parse-pdf`
  with `layout: 'cells'`). Keep statement rows dated before the oldest CSV
  date. Seam check: the last kept statement balance must equal the oldest CSV
  row's balance minus its amount; a mismatch is logged and marks the account
  `partial`.
- **Statement parser** (pure function, unit-tested): rows by date cell; year
  chosen so the date falls within the statement's `startDate…date`; amount
  from the debit/credit column by position, checked against the change in the
  running balance (CR positive, DR negative); OPENING/CLOSING rows are not
  transactions; parsing stops at CLOSING BALANCE. A failed check or PDF marks
  the account `partial`.
- **IDs**: `cba_<first 8 of account id>_<yyyymmdd>_<amount cents>_<balance
  cents>`, with `_2`, `_3` for exact repeats — stable across exports and
  identical for CSV and statement rows.
- **Reconciliation** (full range only): sum of rows vs current balance; a
  difference becomes `BALANCE_ADJUSTMENT` dated at the oldest row, described
  "Opening balance before the earliest statement CommBank publishes online".
- **Status** per account: `complete` / `partial` / `failed`; ranged exports
  skip reconciliation and say so in the log.

## Constraints

- Read-only: only the export and statement-download actions plus GETs.
- Never log account numbers, BSB, balances beyond what other banks log, PDF
  text, names or addresses.
- Tests use synthetic fixtures only (no real statement text).
- NetBank's statements page lists only open accounts (its accounts group with
  `isClosedAccountsGroup` false; the operator's live run of 2026-11-29): a
  closed account's statements, a closed card's, can't be read there.

## Left to the builder

Exact x thresholds (derive from header cell positions per page), progress
messages, and log wording.
