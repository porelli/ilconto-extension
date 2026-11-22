# Vanguard AU Personal Investor — design (2026-11-22)

## Intent

Export every Vanguard AU account (active Personal Investor `IDPS` and the
closed `LEGACY` account) with full history in the investment CSV format,
mirroring the cash ledger and the fund activity separately so Il Conto's
cash and holdings both reconcile (format agreed with the 💰 ilconto session).

## Format change (all investment exports)

Header gains `balance` after `withholding`:
`canonical_id,date,account_id,institution_name,registered_type,activity_type,security_name,symbol,isin,quantity,price,amount,fee,withholding,balance,currency,memo`.
`balance` = provider's running cash balance, on `cash_*` rows only.

## Vanguard data (recon 2026-11-22)

- Auth: the app's Okta Bearer token exists only in memory → a page-world
  script (`content/vanguard-page.js`, injected at document_start by
  `content/vanguard-boot.js`) records `Authorization` and `x-xsrf-token`
  from the app's own requests and performs allow-listed GETs.
- `GET /personal/vanguardonline/api/accounts` → accounts (`accountId`,
  `accountNumber`, `accountName`, `offering` IDPS|LEGACY, `status`).
- `GET /invest/product/api/account-transactions/{id}/cash-transactions?fromDate&toDate&orderBy=transactionDate&orderDirection=asc`
  → cash ledger with `transactionId`, `amount`, running `balance`,
  `cashTransactionType` DEPOSIT|BUY|INTEREST|CHARGE|…
- `…/order-transactions?…` → fund rows: `transactionId`, `productName`,
  signed `quantity`, `value.value`, `apir`, `productTransactionType`
  MANAGED_FUND_TRANSACTION|DRP|DIFFERENT_OWNER.
- `GET /personal/vanguardonline/api/accounts/{id}/portfolio` → holdings
  (`productCode` "<APIR>.AU", `productName`, `quantity`, `price.value`,
  `marketValue.value`; an AUDCash entry).
- Verified: both accounts' cash opens from 0, chains, ends at the current
  balance; units per fund = holdings. DIFFERENT_OWNER moved all units
  LEGACY → IDPS in 2020. DRP has no cash rows.

## Mapping

- Cash ledger → `cash_<type>` (`cash_deposit`, `cash_withdrawal`,
  `cash_buy`, `cash_sell`, `cash_distribution`, `cash_interest`,
  `cash_fee` for CHARGE; other types `cash_<lowercase>` + logged), amount
  signed by the running balance change, `balance` filled, security blank
  (`symbol` = the product's APIR when the row names one is not needed),
  canonical_id `vg_<accountId>_cash_<transactionId>`.
- Orders: MANAGED_FUND_TRANSACTION → `buy` (qty > 0, amount −value) /
  `sell` (qty < 0, amount +value); DRP → `distribution` (+value) and `buy`
  (−value, qty) with ids `…_dist` / `…_buy`; DIFFERENT_OWNER →
  `transfer_in` (qty > 0) / `transfer_out` (qty < 0), amount = |value|;
  other types kept raw + `partial`. `symbol` = APIR without `.AU`,
  `security_name` = product name, `price` = |value| / |qty|. canonical_id
  `vg_<accountId>_<transactionId>`.
- Holdings (range reaching today): every non-cash portfolio entry, plus
  zero rows for funds seen in the orders but not held (the closed account
  gets zero rows for everything it held).
- registered_type `none` (individual, non-super).
- Checks: cash running balance breaks → `partial`; on a full export the
  ledger must open at 0 and fund units must equal holdings, else
  `partial`.
- Errors: no captured token within 15 s → fatal "open any Vanguard page …";
  401/403 → fatal session error.

## Approaches

1. **Page-captured token + the app's JSON endpoints (chosen).**
2. Statement PDFs — quarterly, no unit detail per transaction.
3. sessionStorage token — not the live Bearer (401).

## Left open (ilconto session asking the user)

Whether the 2020 LEGACY → IDPS move was a CGT event; the export sends the
stated value either way.
