# ubank (Australia) support — design

## Intent

Add ubank to the Bank Transaction Extractor with the same "full support" bar as TD and BMO: every account's complete history exported to the shared CSV format, and each account's total reconciled against the balance ubank reports.

## Findings (live session, 2026-11-21)

- Web banking: `https://www.ubank.com.au/welcome/my/...` (single-page app). Login is password + OTP, done by the user.
- Auth: one session key, `sessionStorage["ib-session-store"]` → `.key`, sent as `x-xsrf-token` on `/app/v1/*` and as `Authorization: Bearer <key>` on `/api/*`. Also sent: `x-device-id` (`localStorage["device-id"]`), `x-hardware-id` (`localStorage["tmp-hardware-id"]`), `x-api-version: 37`, `x-request-id` (fresh UUID), `x-request-context` (current path). `x-device-meta` is not required. No per-request signing.
- Accounts: `GET /app/v1/accounts?externalRefresh=false&refresh=false&type=all` → `{ linkedBanks: [{ type: "internal", shortBankName: "ubank", accounts: [...] }], connectedAccounts: [...] }`. Account fields: `id, nickname, type (TRANSACTION|SAVINGS), status, balance {currency, current, available}, bsb, number, openDate, ...`.
- Transactions: `GET /api/transactions/accounts/{id}/transactions?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD&limit=500` → `{ transactions: [...], nextPageId, nextPageRunningBalance }`. Next page: add `paginationToken=<nextPageId>&nextPageRunningBalance=<value>`. Row fields: `id, posted, completed, value {amount, currency} (signed), balance {amount}, debitOrCredit, type, shortDescription, description, longDescription, from, to, ...`.
- History depth: the API returns everything back to account opening (April 2019, opening balance 0.00), including history from before ubank's 2022 platform migration. Verified: Normal account 2,984 rows sum to A$0.00 = balance; Savings 1,775 rows sum to A$5,225.32 = balance.
- Statements exist (`/api/statements/{id}` monthly Oct 2022→, `/api/statements/{id}/ub1` legacy account 2019→Nov 2022) but add nothing the API doesn't already have.

## Goals

- Detect ubank pages and list ubank's own accounts in the side panel.
- Export each selected account's full history (open date → today) as CSV rows (`source=ubank`, currency AUD).
- Reconcile each account: sum of rows vs `balance.current`; add a labelled `BALANCE_ADJUSTMENT` row (source `reconciliation`) only if they differ, and log the result either way.

## Non-goals

- Statement PDF parsing (revisit only if ubank shortens API history).
- External accounts ubank aggregates (`connectedAccounts`) — their own bank modules are the source of truth.
- Payments, transfers, or any write operation.

## Anti-goals

- Using or exposing the session key beyond the page's own API calls (never logged, never sent elsewhere).
- Silently producing totals that don't match the balance.

## Approaches considered

1. **API only (chosen).** The API reaches account opening and reconciles exactly; simplest, and consistent with how the other modules fetch current data.
2. API + statement PDFs (the TD/BMO pattern). Rejected for now: statements duplicate data the API already provides, at the cost of a PDF parser to maintain.
3. ubank's "Custom transaction list" export. Rejected: a user-facing export flow is harder to drive reliably than the JSON API and adds nothing.

## Decisions

- New content script `content/ubank.js` registering bank id `ubank`, name "ubank".
- `manifest.json` and `manifest-chrome.json`: add `https://www.ubank.com.au/*` to permissions/host_permissions, the shared `common.js` content-script match, its own content-script entry, and Chrome `web_accessible_resources` matches. `common.js` `detectBank`: `ubank.com.au` → `ubank`.
- No background changes (auth is readable in the page).
- Fetch through `BE.pageFetch` like the other modules.
- Dates: `posted` (normalised); status: `completed`/`pending` from the row's `completed` field.
- If an API call fails with an auth error, the panel log tells the user to reload the ubank page / log in again; an `x-api-version` rejection is reported explicitly.

## Left to the builder

- Exact mapping of `type`/`debitOrCredit` to `activity_type`, and which description field reads best (`longDescription` → `description` → `shortDescription`).
- Whether pending rows are included in `balance.current` (check against the reconciliation; exclude them from the sum if not).
- The 34 running-balance "breaks" seen when sorting by `posted`: confirm they are same-timestamp ordering (totals already reconcile); keep API order within equal timestamps.
- Verify end-to-end in the real extension (Chrome for Testing) against the live session: both accounts reconcile, no duplicate `canonical_id`s.
