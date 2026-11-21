# ING Australia support — design (approved 2026-11-21)

## Intent

Export every ING Australia account (www.ing.com.au/securebanking) with all
the history ING publishes, reconciling with the balance; anything older
becomes one labelled `BALANCE_ADJUSTMENT` row. Timeframe works like the
other banks.

## What ING provides (recon 2026-11-21)

- JSON services `/api/<Name>/Service/<Name>Service.svc/json/...` require
  `X-AuthToken` + `X-MessageSignature`; unsigned → HTTP 400 (XML page).
  Signature = `document.querySelector('ing-key-store').signMessage('X-AuthToken:'
  + token + body)` — an RSA key generated in page memory at login, callable
  only from the page world. Token: `input[name="X-AuthToken"]` in the DOM.
- Accounts: `Dashboard/loaddashboard` (signed, body `{}`) →
  `Response.Categories[].Accounts[]` with `AccountName`, `AccountNumber`,
  `ProductName`, `CurrentBalance`, `AccountStatus`.
- CSV export (unsigned form POST, token as a field) to
  `ExportTransactions/...ExportTransactions`: fields `X-AuthToken`,
  `AccountNumber`, `Format=csv`, `FilterStartDate`/`FilterEndDate` (ISO or
  empty = everything), `FilterMinValue`, `FilterMaxValue`,
  `FilterProductTransactionTypeId`, `SearchQuery`,
  `ReturnPersonalTransactions`, `ReturnBusinessTransactions`, `IsSpecific`.
  Header `Date,Description,Credit,Debit,Balance`, `DD/MM/YYYY`, newest first,
  debit negative, running balance on every row.
- History: rolling ~7 years (oldest 2019-11-23 on 2026-11-21); accounts opened
  2019-04-21. Statements are also "last 7 years" (from 2020-01-01) → add no
  older data.

## Approaches

1. **Page script signs the two JSON calls; CSV via the export form (chosen).**
2. TransactionHistory JSON API (signed, 25 rows a page) — more calls, same
   horizon, no gain.
3. Statements PDFs — newer than the CSV horizon; no gain.

## Design

- `content/ing-page.js` (page world, web-accessible, injected by
  `content/ing.js`): answers `be-ing-request` messages `{callId, kind:
  'signed'|'form', path, body|fields}` for paths under `/api/` only; reads
  the token itself, signs (`signed`) or adds it as a field (`form`), fetches,
  replies `{callId, status, body}` — never returns the token. No token →
  `{callId, error: 'no-session'}`.
- `content/ing.js` (`registerBank('ing')`): `pageCall(msg)` (stubbable),
  `signed(path, obj)`, `exportCsv(acct, range)`.
  - Session: `no-session`, 401/403, or a non-JSON/non-CSV body → fatal
    `ING: not logged in or session expired. Reload ING, log in, then try
    again.`
  - Accounts: `id = AccountNumber`, `exportKey = id`, name `<AccountName>
    …<last 4>`, `type = ProductName`, `currency 'AUD'`, `balance =
    CurrentBalance`; accounts whose status label says closed are skipped.
  - CSV request: `FilterStartDate = range.from − 1 day` (or empty),
    `FilterEndDate = range.to + 1 day` (or empty); `BE.filterRange` trims.
  - Parse: header check; amount = credit − |debit|; oldest first; running
    balance chain checked (a break → `partial`).
  - IDs `ing_<last 4>_<yyyymmdd>_<amountCents>_<balanceCents>` + `_2`… repeats.
  - Full range: difference vs balance becomes `BALANCE_ADJUSTMENT` dated at
    the oldest row, description `Balance before the earliest transaction ING
    publishes online (7-year limit)`; it must equal the balance before the
    oldest row, else `partial`.
- Wiring: host `https://www.ing.com.au/*` (common.js + ing.js),
  web-accessible `content/ing-page.js`, `detectBank` `ing.com.au → ing`,
  directory entry `ing` → `supported`.

## Constraints

Read-only; never log the token, account numbers, balances beyond the usual
adjustment line, or descriptions. Synthetic fixtures only.
