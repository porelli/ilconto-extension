# Canada Life + Investment CSV Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An investment CSV format, and a Canada Life client producing it with full history and holdings.

**Architecture:** `common.js` gains a second CSV schema chosen by the client's `csvFormat`; `content/canadalife.js` calls Canada Life's Aura Apex actions through `content/canadalife-page.js`, which borrows the app's own Aura context/token.

**Tech Stack:** Plain extension JS, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-21-canadalife-investments-design.md`

## Global Constraints

- Investment header: `Date,Type,Symbol,ISIN,Name,Quantity,Price,Amount,Fee,Currency,External ID,Account`.
- Record keys: `date, type, symbol, isin, name, quantity, price, amount, fee, currency, externalId, account` + non-written `account_id`.
- File name `<bankId>_investments_<suffix>.csv`.
- Bank id `canadalife`; currency `CAD`; activity window ≤ 1 year.

## Review Focus

- A window whose activities don't sum to its contributions line marks the plan partial — Task 2 `canadalife: activity/summary mismatch marks partial`.
- Year windows never exceed one year and cover the range end-to-end without gaps — Task 2 `canadalife: windows are at most one year and contiguous`.
- Holdings only when the range reaches today — Task 2 `canadalife: holdings only for ranges ending today`.
- An unknown activity text is kept and surfaces — Task 2 `canadalife: unknown activity is kept and marks partial`.
- No context captured → clear fatal error — Task 2 `canadalife: no session context is fatal`.

---

### Task 1: Investment CSV format in common.js

**Files:** Modify `content/common.js`; Create `tests/investment-csv.test.mjs`.

- [ ] Step 1: Failing tests: `recordsToCsv investment header and rows` (escaping, empty optional fields); `download uses the investment format and file name` (registered fake client with `csvFormat: 'investment'`); `bank format unchanged`.
- [ ] Step 2: run → FAIL. Step 3: implement (`BE.INVESTMENT_CSV_HEADERS`, `recordsToCsv(records, format)`, `download-csv` picks format + filename). Step 4: `node --test tests/` → PASS. Step 5: commit `feat: investment CSV format`.

### Task 2: Canada Life client

**Files:** Create `content/canadalife.js`, `content/canadalife-page.js`, `tests/canadalife.test.mjs`; Modify `content/common.js` (`detectBank`).

**Interfaces:** client `apex(classname, method, params) → returnValue` via `pageCall` (stubbable); `fetchAccounts(log)`; `fetchTransactions(accounts, log, setProgress, ranges) → {records, status}`; `csvFormat: 'investment'`.

- [ ] Step 1: Failing tests: `detectBank returns canadalife`; `canadalife: plans become accounts`; `canadalife: windows are at most one year and contiguous`; `canadalife: contributions become buys with fund, units and price`; `canadalife: reversals become sells`; `canadalife: holdings only for ranges ending today`; `canadalife: activity/summary mismatch marks partial`; `canadalife: window chain break marks partial`; `canadalife: unknown activity is kept and marks partial`; `canadalife: no session context is fatal`; `canadalife: external ids are stable and unique`.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: PASS. Step 5: commit `feat(canadalife): Canada Life group plans client`.

### Task 3: Wiring + live check

**Files:** manifests (host + content script + web-accessible `content/canadalife-page.js`), `sidepanel/banks.js` (canadalife supported).

- [ ] Step 1: wire; `node --test tests/ && ./scripts/build.sh`.
- [ ] Step 2: live via the port driver on the Canada Life tab (after the user refreshes it): both plans complete, full range from 2022-08-17, holdings rows per fund, file `canadalife_investments_<date>.csv` downloaded.
- [ ] Step 3: commit `feat(canadalife): wire Canada Life`.
