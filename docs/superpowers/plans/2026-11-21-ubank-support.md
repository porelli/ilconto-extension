# ubank Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export every ubank account's full history to the shared CSV format, reconciled against ubank's balance.

**Architecture:** A new content script `content/ubank.js` registers bank `ubank` with the shared `BankExtract` namespace (`content/common.js`), reads the session key and device IDs from the page's storage, and calls ubank's JSON API through `BE.pageFetch`. Unit tests load `common.js` + `ubank.js` into a Node `vm` context with a stubbed `window`/`chrome` and a fake `BE.pageFetch` serving fixture responses.

**Tech Stack:** Plain browser JavaScript (MV2 Firefox / MV3 Chrome extension), Node 26 built-in test runner (`node --test`), no dependencies.

**Spec:** `docs/superpowers/specs/2026-11-21-ubank-support-design.md`

## Global Constraints

- Host: `https://www.ubank.com.au/*`; bank id `ubank`; display name `ubank`; record `source` `ubank`; currency from the row, default `AUD`.
- Session key: `JSON.parse(sessionStorage["ib-session-store"]).key` → `x-xsrf-token` on `/app/v1/*`, `Authorization: Bearer <key>` on `/api/*`.
- Always send: `x-request-id` (fresh `crypto.randomUUID()`), `x-device-id` = `localStorage["device-id"]`, `x-hardware-id` = `localStorage["tmp-hardware-id"]`, `x-api-version: 37`, `x-request-context` = `location.pathname`, `Accept: application/json`.
- Accounts: `GET /app/v1/accounts?externalRefresh=false&refresh=false&type=all`; use only `linkedBanks[type === "internal"].accounts`; never `connectedAccounts`.
- Transactions: `GET /api/transactions/accounts/{id}/transactions?fromDate=<openDate YYYY-MM-DD>&toDate=<today>&limit=500`, then `&paginationToken=<nextPageId>&nextPageRunningBalance=<nextPageRunningBalance>` until `nextPageId` is empty.
- Never log or return the session key.
- Reconciliation adds at most one `BALANCE_ADJUSTMENT` row per account (`source: "reconciliation"`), only when the posted total differs from `balance.current`.

## Review Focus

- Logged out / session expired (no `ib-session-store`, or 401/403): the export fails with "ubank: not logged in or session expired. Reload the ubank page, log in, then try again." — Task 1 test `getAuth throws a clear error when logged out`, Task 2 test `401 maps to the session-expired message`.
- ubank bumps its API version (HTTP 400/406/426 whose body mentions `version`): the error names `x-api-version` so the module can be updated — Task 2 test `api-version rejection is reported explicitly`.
- An account with no transactions (balance 0): exports zero rows and reconciles without an adjustment — Task 3 test `empty account with zero balance reconciles`.
- Pagination that repeats a token: stops instead of looping forever — Task 2 test `stops when nextPageId repeats`.
- Pending rows: kept in the CSV as `status: "pending"` but excluded from the reconciliation sum — Task 3 test `pending rows are excluded from reconciliation`.

---

### Task 1: Registration, auth and accounts

**Files:**
- Create: `content/ubank.js`
- Create: `tests/helpers/load-bank.mjs`
- Create: `tests/ubank.test.mjs`
- Modify: `content/common.js` (`detectBank`, ~line 338)
- Modify: `manifest.json`, `manifest-chrome.json`
- Modify: `scripts/build.sh` only if needed (it copies `content/` already — verify, don't change otherwise)

**Interfaces:**
- Produces `tests/helpers/load-bank.mjs`: `loadBank(files: string[], { sessionStorage: object, localStorage: object, pathname: string, responses: (url: string, opts: object) => {status: number, body: any} }) => { BE, calls: Array<{url, opts}> }` — runs the files in a `vm` context with `window`/`location`/`crypto`/storage stubs and replaces `BE.pageFetch` with one that records calls and returns `{ ok, status, json(), text() }` from `responses`.
- Produces in `content/ubank.js` (client registered as `BE.banks.ubank`):
  - `getAuth(): { key: string, deviceId: string, hardwareId: string }`
  - `headers(kind: 'app' | 'api', auth): object`
  - `fetchAccounts(log): Array<{ id, type, name, currency, balance: number, openDate: string }>` where `type` is ubank's `type` (`TRANSACTION`/`SAVINGS`) and `name` is `nickname` plus the last 4 of `number`.

- [ ] **Step 1: Write the failing tests** in `tests/ubank.test.mjs`
  - `detectBank returns ubank on www.ubank.com.au` (load with `location.hostname = "www.ubank.com.au"`, assert `BE.detectBank() === "ubank"`).
  - `getAuth reads key and device ids` (storage `{ "ib-session-store": JSON.stringify({ key: "K" }) }`, `{ "device-id": "D", "tmp-hardware-id": "H" }` → `{ key: "K", deviceId: "D", hardwareId: "H" }`).
  - `getAuth throws a clear error when logged out` (no `ib-session-store` → throws `/not logged in or session expired/`).
  - `fetchAccounts returns internal accounts only` (fixture: one `internal` bank with `Normal account` TRANSACTION balance `{current: 0}` openDate `2019-04-30`, and Savings SAVINGS `{current: 5225.32}`; plus a `connectedAccounts` entry → returns 2 accounts, balances `0` and `5225.32`, `currency` `AUD`).
  - `fetchAccounts sends xsrf headers` (the recorded call has `x-xsrf-token: "K"`, `x-api-version: "37"`, `x-device-id: "D"`, `x-hardware-id: "H"`, and no `Authorization`).

- [ ] **Step 2: Run to verify they fail**
  Run: `node --test tests/`
  Expected: FAIL (`BE.banks.ubank` undefined / `detectBank` returns null).

- [ ] **Step 3: Implement** `tests/helpers/load-bank.mjs`, the `content/ubank.js` client methods above, `detectBank` (`host.includes('ubank.com.au')` → `'ubank'`), and the manifest entries (`https://www.ubank.com.au/*` in Firefox `permissions`, Chrome `host_permissions`, the shared `common.js` content-script `matches`, a new `{ matches: ["https://www.ubank.com.au/*"], js: ["content/ubank.js"], run_at: "document_idle" }` entry, and Chrome `web_accessible_resources[0].matches`). Follow the existing module shape in `content/bmo.js` (IIFE, `const BE = globalThis.BankExtract`).

- [ ] **Step 4: Run tests and build**
  Run: `node --test tests/ && ./scripts/build.sh`
  Expected: all tests PASS; `Built dist/firefox`, `Built dist/chrome`.

- [ ] **Step 5: Commit**
  `git add content/ubank.js content/common.js manifest.json manifest-chrome.json tests/ && git commit -m "feat(ubank): detect ubank and list accounts"`

### Task 2: Transactions with pagination

**Files:**
- Modify: `content/ubank.js`
- Modify: `tests/ubank.test.mjs`

**Interfaces:**
- Consumes: `getAuth`, `headers` (Task 1); `loadBank` (Task 1).
- Produces:
  - `api(path: string, kind: 'app' | 'api'): Promise<any>` — throws the session-expired message on 401/403, an `x-api-version` message on a 400/406/426 whose body mentions `version`, otherwise `ubank <path> failed (HTTP <status>)`.
  - `fetchAccountTransactions(account, log, setProgress): Promise<Array<rawRow>>` — all pages, oldest-first order not required.
  - `rowToRecord(row, account): record` via `BE.makeRecord` with: `canonical_id` = `"ubank_" + row.id`; `date` = `BE.normalizeDate(row.posted)`; `account_id` = `account.id`; `activity_type` = `row.type`; `sub_type` = `row.debitOrCredit`; `amount` = `BE.formatAmount(parseFloat(row.value.amount))`; `currency` = `row.value.currency || "AUD"`; `status` = `row.completed ? "posted" : "pending"`; `description` = first non-empty of `longDescription`, `description`, `shortDescription`; `source` = `"ubank"`.

- [ ] **Step 1: Write the failing tests**
  - `fetches all pages with paginationToken and nextPageRunningBalance` (page 1 returns 2 rows + `nextPageId: "P2", nextPageRunningBalance: "100"`, page 2 returns 1 row + `nextPageId: ""` → 3 rows; second call URL contains `paginationToken=P2` and `nextPageRunningBalance=100`; first call `fromDate=2019-04-30`, `limit=500`, `Authorization: Bearer K`).
  - `stops when nextPageId repeats` (every page returns `nextPageId: "SAME"` → stops after the second call, no infinite loop).
  - `rowToRecord maps a debit` (row `{ id: "t1", posted: "2026-11-16T22:32:00.563Z", completed: "2026-11-16T22:32:01Z", value: { amount: "-2000", currency: "AUD" }, type: "OutgoingTransfer", debitOrCredit: "DR", shortDescription: "Transfer" }` → `amount "-2000.00"`, `status "posted"`, `canonical_id "ubank_t1"`, `description "Transfer"`, `date "2026-11-16T22:32:00+00:00"`).
  - `401 maps to the session-expired message`.
  - `api-version rejection is reported explicitly` (HTTP 426 body `{ error: "unsupported api version" }` → error matches `/x-api-version/`).

- [ ] **Step 2: Run to verify they fail** — `node --test tests/` → FAIL.

- [ ] **Step 3: Implement** `api`, `fetchAccountTransactions` (date range `account.openDate` → `BE.todayStr()`; loop while `nextPageId` is non-empty and not already seen, max 200 pages; `setProgress` per page) and `rowToRecord`.

- [ ] **Step 4: Run tests** — `node --test tests/` → PASS.

- [ ] **Step 5: Commit** — `git commit -am "feat(ubank): fetch full transaction history"`

### Task 3: fetchTransactions and reconciliation

**Files:**
- Modify: `content/ubank.js`
- Modify: `tests/ubank.test.mjs`

**Interfaces:**
- Consumes: `fetchAccountTransactions`, `rowToRecord` (Task 2).
- Produces: `fetchTransactions(accounts, log, setProgress): Promise<record[]>` — the method `common.js` calls; returns all accounts' records sorted newest first, plus any adjustment rows. One account's failure is logged and the others still export (same as TD).

- [ ] **Step 1: Write the failing tests**
  - `reconciled account gets no adjustment` (rows +100, -100 posted; balance 0 → 2 records, none `BALANCE_ADJUSTMENT`, log contains `reconciles`).
  - `mismatch adds one adjustment row` (rows sum 90.00, balance 100.00 → one record `activity_type "BALANCE_ADJUSTMENT"`, `amount "10.00"`, `source "reconciliation"`, dated at the oldest row's date).
  - `pending rows are excluded from reconciliation` (posted +100, pending -40, balance 100 → no adjustment; the pending row is present with `status "pending"`).
  - `empty account with zero balance reconciles` (no rows, balance 0 → no records, no adjustment).
  - `one failing account does not abort the export` (account A responds 500, account B fine → B's records returned, log mentions A).

- [ ] **Step 2: Run to verify they fail** — `node --test tests/` → FAIL.

- [ ] **Step 3: Implement** `fetchTransactions` (reconcile in integer cents over `status === "posted"` records; adjustment description `"Difference between ubank balance and transaction history"`).

- [ ] **Step 4: Run tests and build** — `node --test tests/ && ./scripts/build.sh` → PASS, built.

- [ ] **Step 5: Commit** — `git commit -am "feat(ubank): export and reconcile accounts"`

### Task 4: Live verification

**Files:** none (verification only; fix in the owning task's file if it fails).

- [ ] **Step 1:** In Chrome for Testing (profile `/tmp/be-chrome-profile`, remote debugging 9333, extension from `dist/chrome`), reload the extension and the logged-in ubank page.
- [ ] **Step 2:** Through the background service worker, send `detect-bank` and `fetch-accounts` to the ubank tab and run the `fetch-transactions` port flow for all accounts (same harness pattern used for BMO/TD; handle port disconnect).
  Expected: bank `ubank`; 2 accounts; Normal account total `0.00` and Savings `5225.32` (or today's live balances), no `BALANCE_ADJUSTMENT`, no duplicate `canonical_id`, earliest dates in April 2019.
- [ ] **Step 3:** Confirm the 34 running-balance "breaks" are same-timestamp ordering only: for each break, the two rows share a `posted` timestamp. If not, report before changing anything.
- [ ] **Step 4:** Ask the user to run one export from the real side panel and confirm the downloaded CSV totals.
